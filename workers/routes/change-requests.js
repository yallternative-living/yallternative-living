/**
 * @fileoverview POST /api/orders/change-request -- authenticated pre-fulfillment
 * cancel and shipping-address edit requests from /orders.html.
 *
 * Verified buyers arrive from /orders.html holding the signed 60-minute
 * `order_claim` bearer token minted by GET /api/orders (sealed `email_hash`).
 *
 * DESIGN & GUARDRAILS
 *   - D1-first: the non-PII change request record (`order_change_requests`) is
 *     written with a generated `YL-CR-XXXX-XXXX` reference BEFORE any Resend
 *     email goes out. If D1 fails, the caller gets 503 rather than a false
 *     confirmation.
 *   - Zero PII in D1 or logs: customer street addresses, recipient names, raw
 *     email addresses, and free-text notes are NEVER stored in D1 or logged to
 *     Worker console output. Replacement shipping address fields are delivered
 *     ONLY in the urgent Resend email to ORDER_NOTIFY_EMAIL.
 *   - Post-purchase email suppression: on `cancel_order`, pending retention /
 *     review emails for that order are marked `skipped` via
 *     `cancelPendingOrderEmails`.
 *   - Rate limits: IP (5 / 10 min) and per-`email_hash` (5 / hour), matching
 *     workers/routes/claims.js to prevent email flooding.
 */

import { ClientError, clientIp, escapeHtml, json, readJson } from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { ensureSchema } from "../state/migrations.js";
import { openSubject, verifyToken } from "../state/magic-link.js";
import { cancelPendingOrderEmails, emailForHash } from "../state/orders.js";
import {
  CHANGE_REQUEST_TYPES,
  findActiveChangeRequest,
  findOrderForChangeRequest,
  recordChangeRequest
} from "../state/change-requests.js";
import { loadSiteSettings } from "../state/site-data.js";
import { CODE_ALPHABET, fromAddress, sendEmail } from "./gift-cards.js";
import { CANONICAL_ORDERS_EMAIL, emailP, renderEmailShell } from "./email-shell.js";
import { retentionConfig } from "./retention-emails.js";
import { ORDER_CLAIM_TOKEN_PURPOSE } from "./claims.js";

export const CHANGE_REQUEST_IP_RATE_LIMIT = { limit: 5, period: 600 };
export const CHANGE_REQUEST_EMAIL_RATE_LIMIT = { limit: 5, period: 3600 };

const MAX_NOTES_LENGTH = 1000;
const MAX_FIELD_LENGTH = 160;

/** 50 US states + DC + US territories accepted for domestic shipping. */
export const US_STATE_CODES = new Set([
  "AL",
  "AK",
  "AZ",
  "AR",
  "CA",
  "CO",
  "CT",
  "DE",
  "DC",
  "FL",
  "GA",
  "HI",
  "ID",
  "IL",
  "IN",
  "IA",
  "KS",
  "KY",
  "LA",
  "ME",
  "MD",
  "MA",
  "MI",
  "MN",
  "MS",
  "MO",
  "MT",
  "NE",
  "NV",
  "NH",
  "NJ",
  "NM",
  "NY",
  "NC",
  "ND",
  "OH",
  "OK",
  "OR",
  "PA",
  "PR",
  "RI",
  "SC",
  "SD",
  "TN",
  "TX",
  "UT",
  "VT",
  "VA",
  "WA",
  "WV",
  "WI",
  "WY",
  "VI",
  "GU",
  "AS",
  "MP"
]);

const REQUEST_TYPE_LABELS = {
  cancel_order: "Cancel order",
  edit_address: "Update shipping address"
};

const BAD_SESSION_MESSAGE =
  "Your order session has expired or is invalid. Request a fresh link on Your Orders to submit a change request.";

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

function bearerToken(request) {
  const auth = request.headers.get("Authorization") || "";
  const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
  return match ? match[1] : "";
}

function money(cents, currency) {
  const value = Number(cents);
  if (!Number.isFinite(value)) return "";
  const code = String(currency || "usd").toUpperCase();
  const whole = Math.round(value);
  if (code === "USD") {
    return whole % 100 === 0 ? `$${whole / 100}` : `$${(whole / 100).toFixed(2)}`;
  }
  return `${code} ${(whole / 100).toFixed(2)}`;
}

/**
 * Generates a Crockford base32 change-request reference (`YL-CR-XXXX-XXXX`),
 * matching `claimReference` (`YL-RC-...`) and `safetyReference` (`YL-AE-...`).
 */
export function changeRequestReference(getRandomValues) {
  const rng = getRandomValues || ((array) => crypto.getRandomValues(array));
  const bytes = new Uint8Array(8);
  rng(bytes);
  let out = "";
  for (let i = 0; i < 8; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return `YL-CR-${out.slice(0, 4)}-${out.slice(4, 8)}`;
}

/**
 * Validates US shipping address fields for `edit_address` requests.
 * Throws ClientError (400) if required fields are missing or invalid.
 *
 * @param {object} raw
 * @returns {{name: string, line1: string, line2: string, city: string, state: string, postalCode: string}}
 */
export function validateUsShippingAddress(raw) {
  const addr = raw && typeof raw === "object" ? raw : {};
  const name = cleanText(addr.name || addr.recipient_name || addr.recipientName, MAX_FIELD_LENGTH);
  const line1 = cleanText(addr.line1 || addr.street || addr.address1, MAX_FIELD_LENGTH);
  const line2 = cleanText(addr.line2 || addr.apt || addr.address2, MAX_FIELD_LENGTH);
  const city = cleanText(addr.city, 100);
  const state = cleanText(addr.state, 16).toUpperCase();
  const postalCode = cleanText(
    addr.postal_code || addr.postalCode || addr.zip || addr.zipCode,
    20
  );

  if (!line1) {
    throw new ClientError("Street address is required to update your shipping address.", 400);
  }
  if (!city) {
    throw new ClientError("City is required to update your shipping address.", 400);
  }
  if (!state || !US_STATE_CODES.has(state)) {
    throw new ClientError(
      "Please enter a valid 2-letter US state code (for example, SC or NC).",
      400
    );
  }
  if (!/^\d{5}(-\d{4})?$/.test(postalCode)) {
    throw new ClientError("Please enter a valid 5-digit US ZIP code (or ZIP+4).", 400);
  }

  return { name, line1, line2, city, state, postalCode };
}

/* ------------------------------------------------------------------- emails */

function ownerChangeRequestEmailBody({
  reference,
  order,
  requestType,
  address,
  notes,
  buyerEmail,
  createdAt
}) {
  const orderRef = shortOrderRef(order.sessionId);
  const typeLabel = REQUEST_TYPE_LABELS[requestType] || requestType;
  const submitted = new Date(createdAt).toISOString().replace("T", " ").slice(0, 19) + " UTC";
  const orderTotal = money(order.amountTotalCents, order.currency);

  const itemsLines = (order.items || []).map((item) => {
    const qty = Number(item.quantity) > 0 ? Math.round(Number(item.quantity)) : 1;
    return `• ${item.name || "Item"} × ${qty}`;
  });
  const itemsHtml = itemsLines.length
    ? `<ul style="margin:6px 0 0 18px;padding:0;">${itemsLines
        .map((line) => `<li style="margin:0 0 4px;">${escapeHtml(line.slice(2))}</li>`)
        .join("")}</ul>`
    : "<p style='margin:6px 0 0;'>No line items stored.</p>";

  const addressTextLines = [];
  if (requestType === "edit_address" && address) {
    if (address.name) addressTextLines.push(address.name);
    addressTextLines.push(address.line1);
    if (address.line2) addressTextLines.push(address.line2);
    addressTextLines.push(`${address.city}, ${address.state} ${address.postalCode}`);
    addressTextLines.push("US");
  }

  const addressHtml =
    addressTextLines.length > 0
      ? `<div style="margin:14px 0;padding:12px 14px;border:1px solid #d4b895;border-radius:6px;background:#faf5ef;">` +
        `<p style="margin:0 0 6px;font-weight:700;color:#2b1e16;">Requested replacement US shipping address (email-only, not stored in D1):</p>` +
        `<p style="margin:0;white-space:pre-line;color:#2b1e16;">${escapeHtml(addressTextLines.join("\n"))}</p>` +
        `</div>`
      : "";

  const notesHtml = notes
    ? `<p style="margin:14px 0 0;"><strong>Buyer notes:</strong><br>${escapeHtml(notes).replace(/\n/g, "<br>")}</p>`
    : "";

  const actionReminder =
    requestType === "cancel_order"
      ? "Action needed: Do NOT print a shipping label. Review this order in Stripe and the fulfillment queue to issue any refund (and restore any partial gift-card balance if applicable), then reply to the buyer."
      : "Action needed: Hold packing until you update the shipping label to the corrected address above, then reply to the buyer to confirm.";

  const bodyHtml =
    emailP(
      `<strong>HOLD SHIPMENT:</strong> A buyer submitted a pre-fulfillment <strong>${escapeHtml(typeLabel.toLowerCase())}</strong> request for <strong>Order #${escapeHtml(orderRef || order.sessionId)}</strong>. This order is now flagged on hold in the fulfillment queue.`
    ) +
    `<table role="presentation" cellpadding="6" cellspacing="0" style="width:100%;border-collapse:collapse;margin:12px 0;font-size:14px;">` +
    `<tr><td style="font-weight:700;width:160px;">Reference</td><td>${escapeHtml(reference)}</td></tr>` +
    `<tr><td style="font-weight:700;">Request type</td><td>${escapeHtml(typeLabel)}</td></tr>` +
    `<tr><td style="font-weight:700;">Order</td><td>#${escapeHtml(orderRef)} (${escapeHtml(order.sessionId)})</td></tr>` +
    `<tr><td style="font-weight:700;">Order total</td><td>${escapeHtml(orderTotal || "—")}</td></tr>` +
    `<tr><td style="font-weight:700;">Buyer email</td><td>${escapeHtml(buyerEmail || "(not on file in order_signals)")}</td></tr>` +
    `<tr><td style="font-weight:700;">Submitted</td><td>${escapeHtml(submitted)}</td></tr>` +
    `</table>` +
    addressHtml +
    `<div style="margin:12px 0;"><strong>Order items:</strong>${itemsHtml}</div>` +
    notesHtml +
    emailP(actionReminder);

  const html = renderEmailShell({
    preheader: `HOLD SHIPMENT — ${typeLabel} for Order #${orderRef} (${reference})`,
    heading: `[URGENT] ${typeLabel} — Order #${orderRef}`,
    bodyHtml
  });

  const textParts = [
    `HOLD SHIPMENT — PRE-FULFILLMENT ${typeLabel.toUpperCase()} REQUEST`,
    `Reference: ${reference}`,
    `Request type: ${typeLabel}`,
    `Order: #${orderRef} (${order.sessionId})`,
    `Order total: ${orderTotal || "—"}`,
    `Buyer email: ${buyerEmail || "(not on file in order_signals)"}`,
    `Submitted: ${submitted}`,
    ""
  ];
  if (addressTextLines.length > 0) {
    textParts.push(
      "Requested replacement US shipping address (email-only, not stored in D1):",
      ...addressTextLines,
      ""
    );
  }
  if (itemsLines.length > 0) {
    textParts.push("Order items:", ...itemsLines, "");
  }
  if (notes) {
    textParts.push("Buyer notes:", notes, "");
  }
  textParts.push(actionReminder, "");

  return {
    subject: `[URGENT — HOLD SHIPMENT] ${typeLabel} — Order #${orderRef} (${reference})`,
    html,
    text: textParts.join("\n")
  };
}

function buyerChangeRequestConfirmationEmail(reference, orderRef, requestType) {
  const isCancel = requestType === "cancel_order";
  const noun = isCancel ? "cancellation request" : "shipping address update request";
  const orderLine = orderRef ? ` for Order #${orderRef}` : "";
  const nextSteps = isCancel
    ? "We have placed a hold flag on your order so it does not ship while we review your cancellation. A real person will follow up once your cancellation and any refund are processed."
    : "We have placed a hold flag on your order and sent your updated shipping address to our packing desk. A real person will update your label before it ships and reply to confirm.";

  const bodyHtml =
    emailP(`We received your ${escapeHtml(noun)}${escapeHtml(orderLine)}.`) +
    emailP(
      `Your reference number is <strong>${escapeHtml(reference)}</strong>. Keep it handy — you can reply to this email or write to ${escapeHtml(CANONICAL_ORDERS_EMAIL)} with that reference if you need to add anything.`
    ) +
    emailP(nextSteps);

  const html = renderEmailShell({
    preheader: `Request received: ${reference}`,
    heading: isCancel ? "We got your cancellation request" : "We got your address update request",
    bodyHtml
  });

  const text =
    `We received your ${noun}${orderLine}.\n\n` +
    `Your reference number is ${reference}. Keep it handy — you can reply to this email ` +
    `or write to ${CANONICAL_ORDERS_EMAIL} with that reference if you need to add anything.\n\n` +
    `${nextSteps}\n\n` +
    "— Y'allternative Living, Landrum, SC\n";

  return {
    subject: `We got your ${noun} (${reference})`,
    html,
    text
  };
}

/* ------------------------------------------- POST /api/orders/change-request */

export async function handleOrderChangeRequest(request, env, origin, ctx) {
  const config = retentionConfig(env);
  if (!env.STATE_DB || !config.signingSecret) {
    return json(
      {
        error:
          "Order change requests are temporarily unavailable. Please email orders@yallternativeliving.com so we can help right away."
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

  const ipLimit = await checkRateLimit(env, `order-change:${clientIp(request)}`, {
    ...CHANGE_REQUEST_IP_RATE_LIMIT,
    failOpen: true
  });
  if (!ipLimit.success) {
    return json(
      {
        error: "Too many change requests from this connection. Please wait ten minutes."
      },
      429,
      origin,
      env
    );
  }

  const body = await readJson(request);
  const fields = body && typeof body === "object" ? body : {};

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

  const emailLimit = await checkRateLimit(env, `order-change:h:${emailHash}`, {
    ...CHANGE_REQUEST_EMAIL_RATE_LIMIT,
    failOpen: true
  });
  if (!emailLimit.success) {
    return json(
      {
        error:
          "Too many change requests for this email address. Please wait an hour or email orders@yallternativeliving.com."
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

  const requestType = cleanText(fields.request_type || fields.requestType, 32).toLowerCase();
  if (!CHANGE_REQUEST_TYPES.includes(requestType)) {
    throw new ClientError(
      "Please choose a valid request type (cancel_order or edit_address).",
      400
    );
  }

  const notes = cleanText(fields.notes, MAX_NOTES_LENGTH);
  let shippingAddress = null;
  if (requestType === "edit_address") {
    const rawAddress =
      fields.shipping_address || fields.shippingAddress || fields.address || fields;
    shippingAddress = validateUsShippingAddress(rawAddress);
  }

  await ensureSchema(env.STATE_DB);

  const order = await findOrderForChangeRequest(env.STATE_DB, sessionId, emailHash);
  if (!order) {
    return json(
      { error: "That order could not be verified for your current session." },
      403,
      origin,
      env
    );
  }

  if (order.status !== "processing" || Boolean(order.trackingUrl)) {
    return json(
      {
        error:
          "This order has already shipped or is no longer eligible for pre-fulfillment changes."
      },
      409,
      origin,
      env
    );
  }

  const existing = await findActiveChangeRequest(env.STATE_DB, sessionId);
  if (existing) {
    return json(
      {
        error: `A pre-fulfillment change request is already open for this order (${existing.id}).`,
        reference: existing.id
      },
      409,
      origin,
      env
    );
  }

  const reference = changeRequestReference();
  const now = Date.now();

  let record;
  try {
    record = await recordChangeRequest(
      env.STATE_DB,
      {
        id: reference,
        sessionId,
        emailHash,
        requestType,
        status: "pending"
      },
      now
    );
  } catch (err) {
    console.error("order-change: D1 write failed:", err && err.message);
    return json(
      {
        error:
          "We could not save your change request right now. Please email orders@yallternativeliving.com so we can take care of it."
      },
      503,
      origin,
      env
    );
  }

  if (requestType === "cancel_order") {
    try {
      await cancelPendingOrderEmails(env.STATE_DB, sessionId, now);
    } catch {
      console.error(`order-change: ${reference} (${requestType}) failed to cancel pending emails`);
    }
  }

  const buyerEmail = await emailForHash(env.STATE_DB, emailHash);
  const ownerTo = env.ORDER_NOTIFY_EMAIL || env.RESTOCK_NOTIFY_EMAIL || CANONICAL_ORDERS_EMAIL;
  const from = fromAddress(env);
  const orderRef = shortOrderRef(sessionId);

  let ownerDelivered = false;
  let buyerDelivered = false;

  if (!env.RESEND_API_KEY) {
    console.error(`order-change: ${reference} (${requestType}) stored; resend=unconfigured`);
  } else {
    const ownerMail = ownerChangeRequestEmailBody({
      reference,
      order,
      requestType,
      address: shippingAddress,
      notes,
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
        text: ownerMail.text
      };
      const ownerRes = await sendEmail(env, ownerPayload, `order-change-owner-${reference}`);
      ownerDelivered = Boolean(ownerRes && ownerRes.ok);
      if (!ownerDelivered) {
        console.error(
          `order-change: ${reference} (${requestType}) owner_email=refused_${ownerRes && ownerRes.status}`
        );
      }
    } catch {
      console.error(`order-change: ${reference} (${requestType}) owner_email=error`);
    }

    if (buyerEmail) {
      const buyerMail = buyerChangeRequestConfirmationEmail(reference, orderRef, requestType);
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
          `order-change-buyer-${reference}`
        );
        buyerDelivered = Boolean(buyerRes && buyerRes.ok);
        if (!buyerDelivered) {
          console.error(
            `order-change: ${reference} (${requestType}) buyer_email=refused_${buyerRes && buyerRes.status}`
          );
        }
      } catch {
        console.error(`order-change: ${reference} (${requestType}) buyer_email=error`);
      }
    }

    console.log(
      `order-change: ${reference} (${requestType}) stored; owner=${ownerDelivered ? "sent" : "failed"} buyer=${buyerDelivered ? "sent" : "skipped_or_failed"}`
    );
  }

  return json(
    {
      ok: true,
      reference,
      changeRequest: record,
      emailed: buyerDelivered
    },
    201,
    origin,
    env
  );
}
