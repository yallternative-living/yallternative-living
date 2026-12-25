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

import { ClientError, cleanText, escapeHtml, readJson } from "./http.js";
import { shortOrderRef } from "../state/orders.js";
import {
  CLAIM_RESOLUTIONS,
  CLAIM_TYPES,
  findActiveClaim,
  findOrderForClaim,
  recordClaim
} from "../state/claims.js";
import { generateReferenceCode } from "./gift-cards.js";
import { CANONICAL_ORDERS_EMAIL, emailP, renderEmailShell } from "./email-shell.js";
import { ORDER_CLAIM_TOKEN_PURPOSE, runOrderSelfService } from "./order-self-service.js";

export { ORDER_CLAIM_TOKEN_PURPOSE };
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

/**
 * Generates a Crockford base32 claim reference (`YL-RC-XXXX-XXXX`), matching
 * the convention established by `safetyReference` in routes/safety-report.js.
 */
export function claimReference(getRandomValues) {
  return generateReferenceCode("RC", getRandomValues);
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
  return runOrderSelfService(request, env, origin, ctx, {
    unavailableMessage:
      "Claims are temporarily unavailable. Please email orders@yallternativeliving.com so we can help right away.",
    rateLimitPrefix: "order-claims",
    logPrefix: "order-claims",
    emailIdempotencyPrefix: "order-claim",
    ipRateLimit: CLAIM_IP_RATE_LIMIT,
    ipRateLimitMessage: "Too many claim submissions from this connection. Please wait ten minutes.",
    emailRateLimit: CLAIM_EMAIL_RATE_LIMIT,
    emailRateLimitMessage:
      "Too many claim submissions for this email address. Please wait an hour or email orders@yallternativeliving.com.",
    badSessionMessage: BAD_SESSION_MESSAGE,
    writeFailureMessage:
      "We could not save your claim right now. Please email orders@yallternativeliving.com so we can take care of it.",
    responseKey: "claim",
    successStatus: 200,
    parsePayload: parseClaimRequest,
    validateFields(fields) {
      const sessionId = cleanText(fields.session_id || fields.sessionId, 255);
      if (!sessionId) {
        throw new ClientError("Order session_id is required.", 400);
      }

      const claimType = cleanText(fields.claim_type || fields.claimType, 32).toLowerCase();
      if (!CLAIM_TYPES.includes(claimType)) {
        throw new ClientError(
          "Please choose a valid claim type (damaged, wrong_item, or exchange).",
          400
        );
      }

      const resolution = cleanText(fields.resolution, 32).toLowerCase();
      if (!CLAIM_RESOLUTIONS.includes(resolution)) {
        throw new ClientError(
          "Please choose a valid preferred resolution (replacement, refund, or exchange).",
          400
        );
      }

      const notes = cleanText(fields.notes, MAX_NOTES_LENGTH);

      return {
        sessionId,
        actionType: claimType,
        claimType,
        resolution,
        notes,
        rawItems: fields.items
      };
    },
    findOrder: findOrderForClaim,
    async prepareRecord(db, { order, validated, parsed }) {
      const selectedItems = validateSelectedItems(validated.rawItems, order.items);
      const attachments = await validateAndEncodePhotos(parsed.files, validated.claimType);

      const existing = await findActiveClaim(db, validated.sessionId, validated.claimType);
      if (existing) {
        return {
          conflict: {
            status: 409,
            body: {
              error: `A ${CLAIM_TYPE_LABELS[validated.claimType].toLowerCase()} claim is already on file for this order (${existing.id}).`,
              reference: existing.id
            }
          }
        };
      }

      return { selectedItems, attachments };
    },
    generateReference: claimReference,
    writeRecord(db, { reference, sessionId, emailHash, validated, prepared, now }) {
      return recordClaim(
        db,
        {
          id: reference,
          sessionId,
          emailHash,
          claimType: validated.claimType,
          resolution: validated.resolution,
          items: prepared.selectedItems,
          notes: validated.notes,
          photoCount: prepared.attachments.length,
          status: "submitted"
        },
        now
      );
    },
    // Stop pending automated review-request emails for damaged or wrong-item claims.
    shouldSuppressEmails(validated) {
      return validated.claimType === "damaged" || validated.claimType === "wrong_item";
    },
    buildOwnerEmail({ reference, order, validated, prepared, buyerEmail, createdAt }) {
      return ownerClaimEmailBody({
        reference,
        order,
        claimType: validated.claimType,
        resolution: validated.resolution,
        items: prepared.selectedItems,
        notes: validated.notes,
        photoCount: prepared.attachments.length,
        buyerEmail,
        createdAt
      });
    },
    buildBuyerEmail({ reference, orderRef, validated }) {
      return buyerClaimConfirmationEmail(reference, orderRef, validated.claimType);
    }
  });
}
