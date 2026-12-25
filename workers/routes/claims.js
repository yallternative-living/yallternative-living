/**
 * @fileoverview POST /api/orders/claims -- self-serve order exchange & damage claims.
 *
 * Verified buyers arrive from /orders.html holding a short-lived `order_claim`
 * session token minted by GET /api/orders (60-minute TTL, sealed email_hash).
 *
 * DESIGN & GUARDRAILS
 *   - D1-first: the structured claim record (`order_claims`) is written with a
 *     generated `YL-RC-XXXX-XXXX` reference BEFORE any notification email goes
 *     out. If D1 fails, the caller gets 503 rather than a false confirmation.
 *   - No binary data in D1 or R2: validated photos (up to 3 JPEG/PNG/WebP,
 *     4 MB each, 10 MB total, checked by both MIME type and magic bytes) are
 *     base64-encoded and forwarded solely as Resend email attachments to
 *     ORDER_NOTIFY_EMAIL (`orders@yallternativeliving.com`).
 *   - Review-ask suppression: when `claim_type` is `damaged` or `wrong_item`,
 *     pending post-purchase retention/review emails for that order are marked
 *     `skipped` via `cancelPendingOrderEmails`.
 *   - Zero PII in logs: only the `YL-RC-...` reference, claim type, and
 *     delivery status are logged.
 */

import { ClientError, clientIp, escapeHtml, json, readJson } from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { ensureSchema } from "../state/migrations.js";
import { openSubject, verifyToken } from "../state/magic-link.js";
import { cancelPendingOrderEmails, emailForHash } from "../state/orders.js";
import {
  CLAIM_RESOLUTIONS,
  CLAIM_TYPES,
  findActiveClaim,
  findOrderForClaim,
  recordClaim
} from "../state/claims.js";
import { loadSiteSettings } from "../state/site-data.js";
import { CODE_ALPHABET, fromAddress, sendEmail } from "./gift-cards.js";
import { CANONICAL_ORDERS_EMAIL, emailP, renderEmailShell } from "./email-shell.js";
import { retentionConfig } from "./retention-emails.js";

export const ORDER_CLAIM_TOKEN_PURPOSE = "order_claim";
export const ORDER_CLAIM_TOKEN_TTL_SECONDS = 60 * 60;

export const CLAIM_IP_RATE_LIMIT = { limit: 5, period: 600 };
export const CLAIM_EMAIL_RATE_LIMIT = { limit: 5, period: 3600 };

export const MAX_CLAIM_PHOTOS = 3;
export const MAX_PHOTO_BYTES = 4 * 1024 * 1024;
export const MAX_TOTAL_PHOTO_BYTES = 10 * 1024 * 1024;
const MAX_REQUEST_BYTES = 11 * 1024 * 1024;
const MAX_NOTES_LENGTH = 2000;

export const ALLOWED_PHOTO_MIMES = ["image/jpeg", "image/png", "image/webp"];

const MIME_EXTENSIONS = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp"
};

const CLAIM_TYPE_LABELS = {
  damaged: "Damaged item",
  wrong_item: "Wrong item received",
  exchange: "Exchange request"
};

const RESOLUTION_LABELS = {
  replacement: "Replacement",
  refund: "Refund",
  exchange: "Exchange"
};

const BAD_SESSION_MESSAGE =
  "Your order session has expired or is invalid. Request a fresh link on Your Orders to submit a claim.";

/** Strips ASCII control characters so nothing breaks email headers or logs. */
function cleanText(value, max) {
  return String(value === null || value === undefined ? "" : value)
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, " ")
    .trim()
    .slice(0, max);
}

/** Short 8-char order reference matching orders.js / stripe-webhook.js. */
function shortOrderRef(sessionId) {
  const clean = String(sessionId || "").replace(/[^A-Za-z0-9]/g, "");
  return clean ? clean.slice(-8).toUpperCase() : "";
}

/**
 * Generates a Crockford base32 claim reference (`YL-RC-XXXX-XXXX`), matching
 * the convention established by `safetyReference` in routes/safety-report.js.
 */
export function claimReference(getRandomValues) {
  const rng = getRandomValues || ((array) => crypto.getRandomValues(array));
  const bytes = new Uint8Array(8);
  rng(bytes);
  let out = "";
  for (let i = 0; i < 8; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return `YL-RC-${out.slice(0, 4)}-${out.slice(4, 8)}`;
}

/**
 * Inspects file magic bytes to verify JPEG, PNG, or WebP headers.
 *
 * @param {Uint8Array} bytes
 * @returns {"image/jpeg"|"image/png"|"image/webp"|null}
 */
export function detectImageMime(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) return null;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

/** Chunked Uint8Array -> base64 conversion safe for multi-megabyte buffers. */
export function bytesToBase64(bytes) {
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode.apply(null, slice);
  }
  return btoa(binary);
}

/** Extracts bearer token from Authorization header if present. */
function bearerToken(request) {
  const header = String(request.headers.get("Authorization") || "").trim();
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : "";
}

/**
 * Parses multipart/form-data or application/json submissions.
 *
 * @returns {Promise<{fields: object, files: Array<File>}>}
 */
async function parseClaimRequest(request) {
  const contentLength = Number(request.headers.get("Content-Length") || 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
    throw new ClientError(
      "Uploaded photos exceed the 10 MB total size limit. Please upload smaller photos.",
      413
    );
  }

  const contentType = String(request.headers.get("Content-Type") || "").toLowerCase();
  if (contentType.includes("multipart/form-data")) {
    let form;
    try {
      form = await request.formData();
    } catch {
      throw new ClientError("Invalid form submission. Please try again.", 400);
    }
    const fields = {};
    const files = [];
    for (const [key, value] of form.entries()) {
      if (typeof value === "string") {
        fields[key] = value;
      } else if (value && typeof value.arrayBuffer === "function") {
        if (key === "photos" || key === "photo" || key.startsWith("photo")) {
          if (value.size > 0 || value.name) files.push(value);
        }
      }
    }
    return { fields, files };
  }

  const body = await readJson(request, "Invalid claim payload.");
  return { fields: body, files: [] };
}

/**
 * Validates uploaded files against count, size, MIME type, and magic bytes,
 * and returns Resend-ready base64 attachments.
 */
async function validateAndEncodePhotos(files, claimType) {
  const list = Array.isArray(files) ? files : [];
  if ((claimType === "damaged" || claimType === "wrong_item") && list.length === 0) {
    throw new ClientError(
      "Please attach at least one photo of the item and packaging for damaged or wrong-item claims.",
      400
    );
  }
  if (list.length > MAX_CLAIM_PHOTOS) {
    throw new ClientError(`You can attach up to ${MAX_CLAIM_PHOTOS} photos per claim.`, 400);
  }

  let totalBytes = 0;
  const attachments = [];

  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    const declaredMime = String(file.type || "")
      .trim()
      .toLowerCase();
    if (!ALLOWED_PHOTO_MIMES.includes(declaredMime)) {
      throw new ClientError("Photos must be JPEG, PNG, or WebP images.", 400);
    }
    if (typeof file.size === "number" && file.size > MAX_PHOTO_BYTES) {
      throw new ClientError("Each photo must be 4 MB or smaller.", 413);
    }
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (bytes.length === 0) {
      throw new ClientError("One of the uploaded photos is empty.", 400);
    }
    if (bytes.length > MAX_PHOTO_BYTES) {
      throw new ClientError("Each photo must be 4 MB or smaller.", 413);
    }
    totalBytes += bytes.length;
    if (totalBytes > MAX_TOTAL_PHOTO_BYTES) {
      throw new ClientError("Total photo size must be 10 MB or smaller.", 413);
    }
    const detectedMime = detectImageMime(bytes);
    if (!detectedMime || detectedMime !== declaredMime) {
      throw new ClientError(
        "Photo file contents did not match a valid JPEG, PNG, or WebP image.",
        400
      );
    }
    const ext = MIME_EXTENSIONS[detectedMime] || "jpg";
    attachments.push({
      filename: `claim-photo-${i + 1}.${ext}`,
      content: bytesToBase64(bytes),
      content_type: detectedMime
    });
  }

  return attachments;
}

/**
 * Validates selected line items against the order's stored `line_items_json`.
 */
function validateSelectedItems(rawItems, orderItems) {
  let parsed = rawItems;
  if (typeof rawItems === "string") {
    try {
      parsed = JSON.parse(rawItems);
    } catch {
      throw new ClientError("Selected items could not be read.", 400);
    }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new ClientError("Please select at least one item from this order.", 400);
  }
  if (!Array.isArray(orderItems) || orderItems.length === 0) {
    throw new ClientError(
      "This order has no itemized lines on file. Please email orders@yallternativeliving.com for help.",
      400
    );
  }

  const matchedIndices = new Set();
  const validated = [];

  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") {
      throw new ClientError("Invalid item selection.", 400);
    }
    const qty = Number(entry.quantity);
    if (!Number.isInteger(qty) || qty < 1) {
      throw new ClientError("Item quantity must be at least 1.", 400);
    }

    let matchIdx = -1;
    if (Number.isInteger(entry.index) && entry.index >= 0 && entry.index < orderItems.length) {
      const candidate = orderItems[entry.index];
      const pidMatches =
        !entry.productId || !candidate.productId || entry.productId === candidate.productId;
      const nameMatches = !entry.name || entry.name === candidate.name;
      if (pidMatches && nameMatches) matchIdx = entry.index;
    }

    if (matchIdx === -1) {
      const wantPid = typeof entry.productId === "string" ? entry.productId.trim() : "";
      const wantVariant = typeof entry.variant === "string" ? entry.variant.trim() : "";
      const wantName = typeof entry.name === "string" ? entry.name.trim() : "";
      matchIdx = orderItems.findIndex((line, idx) => {
        if (matchedIndices.has(idx)) return false;
        if (wantPid && line.productId) {
          return line.productId === wantPid && (!wantVariant || line.variant === wantVariant);
        }
        return Boolean(wantName && line.name === wantName);
      });
    }

    if (matchIdx === -1) {
      throw new ClientError("One or more selected items do not belong to this order.", 400);
    }
    if (matchedIndices.has(matchIdx)) {
      throw new ClientError("Duplicate item selection is not allowed.", 400);
    }

    const orderedLine = orderItems[matchIdx];
    if (qty > orderedLine.quantity) {
      throw new ClientError(
        `Selected quantity for ${orderedLine.name} exceeds the quantity ordered (${orderedLine.quantity}).`,
        400
      );
    }

    matchedIndices.add(matchIdx);
    validated.push({
      name: orderedLine.name,
      quantity: qty,
      productId: orderedLine.productId || "",
      variant: orderedLine.variant || "",
      unitCents: orderedLine.unitCents || 0
    });
  }

  return validated;
}

/** Builds the owner notification email (sent to ORDER_NOTIFY_EMAIL with attachments). */
export function ownerClaimEmailBody({
  reference,
  order,
  claimType,
  resolution,
  items,
  notes,
  photoCount,
  buyerEmail,
  createdAt
}) {
  const orderRef = shortOrderRef(order.sessionId);
  const typeLabel = CLAIM_TYPE_LABELS[claimType] || claimType;
  const resolutionLabel = RESOLUTION_LABELS[resolution] || resolution;
  const daysSinceOrder = order.placedAt
    ? Math.max(0, Math.floor((createdAt / 1000 - order.placedAt) / 86400))
    : null;

  const rows = [
    ["Claim reference", reference],
    ["Order", orderRef ? `#${orderRef} (${order.sessionId})` : order.sessionId],
    ["Order placed", order.placedAt ? new Date(order.placedAt * 1000).toISOString().slice(0, 10) : "unknown"],
    ["Days since order", daysSinceOrder !== null ? `${daysSinceOrder} day(s)` : "unknown"],
    ["Claim type", typeLabel],
    ["Preferred resolution", resolutionLabel],
    ["Buyer email", buyerEmail || "not found in order_signals"],
    ["Photos attached", String(photoCount)]
  ];

  const tableHtml =
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin:0 0 18px;">' +
    rows
      .map(
        (r) =>
          "<tr>" +
          `<td width="144" class="yl-muted" style="width:144px;padding:5px 12px 5px 0;font-size:13px;color:#5b4d3d;vertical-align:top;">${escapeHtml(r[0])}</td>` +
          `<td class="yl-body" style="padding:5px 0;font-size:14px;color:#221a14;vertical-align:top;word-break:break-word;">${escapeHtml(r[1])}</td>` +
          "</tr>"
      )
      .join("") +
    "</table>";

  const itemsHtml =
    '<div class="yl-rule" style="border-top:1px solid #e3d8c4;padding-top:14px;margin-bottom:16px;">' +
    '<p class="yl-muted" style="margin:0 0 8px;font-size:13px;font-weight:600;color:#5b4d3d;">Selected items</p>' +
    '<ul style="margin:0;padding-left:18px;font-size:14px;line-height:1.6;color:#221a14;">' +
    items
      .map(
        (item) =>
          `<li>${escapeHtml(item.name)}${item.variant ? ` (${escapeHtml(item.variant)})` : ""} &times; ${escapeHtml(String(item.quantity))}</li>`
      )
      .join("") +
    "</ul></div>";

  const notesHtml = notes
    ? '<div class="yl-rule" style="border-top:1px solid #e3d8c4;padding-top:14px;">' +
      '<p class="yl-muted" style="margin:0 0 8px;font-size:13px;font-weight:600;color:#5b4d3d;">Customer notes</p>' +
      '<div class="yl-body" style="font-size:14px;line-height:1.6;color:#221a14;white-space:pre-wrap;word-break:break-word;">' +
      escapeHtml(notes).replace(/\n/g, "<br>") +
      "</div></div>"
    : "";

  const html = renderEmailShell({
    preheader: `${typeLabel} claim ${reference} for order #${orderRef}`,
    heading: `Order claim ${reference}`,
    bodyHtml: tableHtml + itemsHtml + notesHtml,
    footerHtml: "Self-serve order claim &middot; Y&#39;allternative Living, Landrum, SC"
  });

  const itemsText = items
    .map((item) => `- ${item.name}${item.variant ? ` (${item.variant})` : ""} x ${item.quantity}`)
    .join("\n");

  const text =
    `Order claim ${reference}\n\n` +
    rows.map((r) => `${r[0]}: ${r[1]}`).join("\n") +
    `\n\nSelected items:\n${itemsText}\n` +
    (notes ? `\nCustomer notes:\n${notes}\n` : "");

  return {
    subject: `[Claim ${reference}] ${typeLabel}${orderRef ? ` — Order #${orderRef}` : ""}`,
    html,
    text
  };
}

/**
 * Fixed-text buyer confirmation email (never echoes raw user-supplied notes
 * so the endpoint cannot be abused as an email-content relay).
 */
export function buyerClaimConfirmationEmail(reference, orderRef, claimType) {
  const typeLabel = CLAIM_TYPE_LABELS[claimType] || "Order claim";
  const orderLine = orderRef ? ` for order #${orderRef}` : "";
  const bodyHtml =
    emailP(`We received your ${escapeHtml(typeLabel.toLowerCase())}${escapeHtml(orderLine)}.`) +
    emailP(
      `Your claim reference number is <strong>${escapeHtml(reference)}</strong>. Keep it handy — you can reply to this email or write to ${escapeHtml(CANONICAL_ORDERS_EMAIL)} with that reference if you need to add anything.`
    ) +
    emailP(
      "A real person reviews every request and will follow up within 1–2 business days with next steps."
    ) +
    '<p class="yl-muted" style="margin:20px 0 0;font-size:14px;line-height:1.55;color:#5b4d3d;">Y&#39;allternative Living<br>Landrum, SC</p>';

  const html = renderEmailShell({
    preheader: `Claim received: ${reference}`,
    heading: "We got your claim",
    bodyHtml
  });

  const text =
    `We received your ${typeLabel.toLowerCase()}${orderLine}.\n\n` +
    `Your claim reference number is ${reference}. Keep it handy — you can reply to this email ` +
    `or write to ${CANONICAL_ORDERS_EMAIL} with that reference if you need to add anything.\n\n` +
    "A real person reviews every request and will follow up within 1-2 business days with next steps.\n\n" +
    "— Y'allternative Living, Landrum, SC\n";

  return {
    subject: `We got your claim (${reference})`,
    html,
    text
  };
}

/* ----------------------------------------------------- POST /api/orders/claims */

export async function handleOrderClaim(request, env, origin, ctx) {
  const config = retentionConfig(env);
  if (!env.STATE_DB || !config.signingSecret) {
    return json(
      {
        error:
          "Claims are temporarily unavailable. Please email orders@yallternativeliving.com so we can help right away."
      },
      503,
      origin,
      env
    );
  }

  const site = await loadSiteSettings(env, ctx);
  if (site.enableOrderHistory === false) {
    return json({ error: "Order history is switched off." }, 404, origin, env);
  }

  const ipLimit = await checkRateLimit(env, `order-claims:${await clientIp(request, env)}`, {
    ...CLAIM_IP_RATE_LIMIT,
    failOpen: true
  });
  if (!ipLimit.success) {
    return json(
      { error: "Too many claim submissions from this connection. Please wait ten minutes." },
      429,
      origin,
      env
    );
  }

  const { fields, files } = await parseClaimRequest(request);
  const token =
    bearerToken(request) ||
    (typeof fields.claim_token === "string" ? fields.claim_token.trim() : "") ||
    (typeof fields.token === "string" ? fields.token.trim() : "");

  const check = await verifyToken(config.signingSecret, token, {
    purpose: ORDER_CLAIM_TOKEN_PURPOSE
  });
  if (!check.valid || !check.subject) {
    return json({ error: BAD_SESSION_MESSAGE }, 403, origin, env);
  }
  const emailHash = await openSubject(config.signingSecret, check.subject);
  if (!emailHash) {
    return json({ error: BAD_SESSION_MESSAGE }, 403, origin, env);
  }

  const emailLimit = await checkRateLimit(env, `order-claims:h:${emailHash}`, {
    ...CLAIM_EMAIL_RATE_LIMIT,
    failOpen: true
  });
  if (!emailLimit.success) {
    return json(
      {
        error:
          "Too many claim submissions for this email address. Please wait an hour or email orders@yallternativeliving.com."
      },
      429,
      origin,
      env
    );
  }

  const sessionId = cleanText(fields.session_id || fields.sessionId, 255);
  if (!sessionId) {
    throw new ClientError("Order session_id is required.", 400);
  }

  const claimType = cleanText(fields.claim_type || fields.claimType, 32).toLowerCase();
  if (!CLAIM_TYPES.includes(claimType)) {
    throw new ClientError("Please choose a valid claim type (damaged, wrong_item, or exchange).", 400);
  }

  const resolution = cleanText(fields.resolution, 32).toLowerCase();
  if (!CLAIM_RESOLUTIONS.includes(resolution)) {
    throw new ClientError(
      "Please choose a valid preferred resolution (replacement, refund, or exchange).",
      400
    );
  }

  const notes = cleanText(fields.notes, MAX_NOTES_LENGTH);

  await ensureSchema(env.STATE_DB);

  const order = await findOrderForClaim(env.STATE_DB, sessionId, emailHash);
  if (!order) {
    return json(
      { error: "That order could not be verified for your current session." },
      403,
      origin,
      env
    );
  }

  const selectedItems = validateSelectedItems(fields.items, order.items);
  const attachments = await validateAndEncodePhotos(files, claimType);

  const existing = await findActiveClaim(env.STATE_DB, sessionId, claimType);
  if (existing) {
    return json(
      {
        error: `A ${CLAIM_TYPE_LABELS[claimType].toLowerCase()} claim is already on file for this order (${existing.id}).`,
        reference: existing.id
      },
      409,
      origin,
      env
    );
  }

  const reference = claimReference();
  const now = Date.now();

  let claimRecord;
  try {
    claimRecord = await recordClaim(
      env.STATE_DB,
      {
        id: reference,
        sessionId,
        emailHash,
        claimType,
        resolution,
        items: selectedItems,
        notes,
        photoCount: attachments.length,
        status: "submitted"
      },
      now
    );
  } catch (err) {
    console.error("order-claims: D1 write failed:", err && err.message);
    return json(
      {
        error:
          "We could not save your claim right now. Please email orders@yallternativeliving.com so we can take care of it."
      },
      503,
      origin,
      env
    );
  }

  // Stop pending automated review-request emails for damaged or wrong-item claims.
  if (claimType === "damaged" || claimType === "wrong_item") {
    try {
      await cancelPendingOrderEmails(env.STATE_DB, sessionId, now);
    } catch {
      console.error(`order-claims: ${reference} (${claimType}) failed to cancel pending emails`);
    }
  }

  const buyerEmail = await emailForHash(env.STATE_DB, emailHash);
  const ownerTo = env.ORDER_NOTIFY_EMAIL || env.RESTOCK_NOTIFY_EMAIL || CANONICAL_ORDERS_EMAIL;
  const from = fromAddress(env);
  const orderRef = shortOrderRef(sessionId);

  let ownerDelivered = false;
  let buyerDelivered = false;

  if (!env.RESEND_API_KEY) {
    console.error(`order-claims: ${reference} (${claimType}) stored; resend=unconfigured`);
  } else {
    const ownerMail = ownerClaimEmailBody({
      reference,
      order,
      claimType,
      resolution,
      items: selectedItems,
      notes,
      photoCount: attachments.length,
      buyerEmail,
      createdAt: now
    });
    try {
      const ownerPayload = {
        from,
        to: ownerTo,
        ...(buyerEmail ? { reply_to: buyerEmail } : {}),
        subject: ownerMail.subject,
        html: ownerMail.html,
        text: ownerMail.text,
        ...(attachments.length > 0 ? { attachments } : {})
      };
      const ownerRes = await sendEmail(env, ownerPayload, `order-claim-owner-${reference}`);
      ownerDelivered = Boolean(ownerRes && ownerRes.ok);
      if (!ownerDelivered) {
        console.error(
          `order-claims: ${reference} (${claimType}) owner_email=refused_${ownerRes.status}`
        );
      }
    } catch {
      console.error(`order-claims: ${reference} (${claimType}) owner_email=error`);
    }

    if (buyerEmail) {
      const buyerMail = buyerClaimConfirmationEmail(reference, orderRef, claimType);
      try {
        const buyerRes = await sendEmail(
          env,
          {
            from,
            to: buyerEmail,
            reply_to: CANONICAL_ORDERS_EMAIL,
            subject: buyerMail.subject,
            html: buyerMail.html,
            text: buyerMail.text
          },
          `order-claim-buyer-${reference}`
        );
        buyerDelivered = Boolean(buyerRes && buyerRes.ok);
        if (!buyerDelivered) {
          console.error(
            `order-claims: ${reference} (${claimType}) buyer_email=refused_${buyerRes.status}`
          );
        }
      } catch {
        console.error(`order-claims: ${reference} (${claimType}) buyer_email=error`);
      }
    }

    console.log(
      `order-claims: ${reference} (${claimType}) stored; owner=${ownerDelivered ? "sent" : "failed"} buyer=${buyerDelivered ? "sent" : "skipped_or_failed"}`
    );
  }

  return json(
    {
      ok: true,
      reference,
      claim: claimRecord,
      emailed: buyerDelivered
    },
    200,
    origin,
    env
  );
}
