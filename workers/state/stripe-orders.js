/**
 * @fileoverview Real order lookup against Stripe, sanitised for public display.
 *
 * WHY
 * Audit H-6: `order-status.html` previously made no request at all. Any email,
 * any `cs_…` string, any `YL-…` string rendered "Order Confirmed, payment
 * processed via Stripe" over a hardcoded two-item order, complete with a
 * printable packing slip and a reorder button that put the fabricated items in
 * the real cart. This module is the real lookup that page needs.
 *
 * STRIPE AS SOURCE OF TRUTH
 * This module reads Stripe directly for order-status lookups, keeping Stripe
 * authoritative for payment/fulfillment state. (D1 now also maintains an
 * `orders` mirror/projection for order-history queries in
 * workers/state/orders.js.)
 *
 * AUTHORISATION
 * Knowing a session id is not authorisation -- ids appear in browser history,
 * shared links and referrer headers. The caller must also supply the email on
 * the order, compared case-insensitively against `customer_details.email`.
 * A mismatch returns exactly the same `{found: false, error: "not_found"}` as a
 * session that does not exist, so the endpoint cannot be used to test whether a
 * session id is real. Pair it with a per-IP rate limit in the caller
 * (checkRateLimit) -- a shared-secret check still allows guessing at speed.
 *
 * WHAT COMES BACK
 * Only what the customer already knows or is entitled to: status, total, line
 * item names and quantities, the shipping CITY and STATE (enough to confirm the
 * right address without reprinting the street), the three fulfilment keys
 * the merchant writes on the PaymentIntent, how the order reaches its buyer
 * (a parcel, a market pick-up and which market, or an emailed digital order)
 * and whether the charge has been refunded. Never the street address, never
 * the phone, never customer or payment-method ids, never gift-card codes,
 * never raw metadata.
 */

import { ensureSchema } from "./migrations.js";
import { findSessionIdByShortRef, normalizeShortOrderRef } from "./orders.js";
import { hashEmail } from "./retention.js";

const STRIPE_API_VERSION = "2026-06-24.dahlia";
const STRIPE_API_BASE = "https://api.stripe.com/v1";

const NOT_FOUND = Object.freeze({ found: false, error: "not_found" });

function isSessionId(value) {
  return typeof value === "string" && /^cs_[A-Za-z0-9_]{8,255}$/.test(value);
}

export function isPaymentIntentId(value) {
  return typeof value === "string" && /^pi_[A-Za-z0-9_]{8,255}$/.test(value);
}

export function isOrderId(value) {
  return isSessionId(value) || isPaymentIntentId(value);
}

function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/**
 * Only http(s) links are echoed back; a `javascript:` tracking_url would be an
 * XSS gift. Exported because routes/ship-notice.js mails the same value the
 * status page renders, and the two must agree on what counts as a usable link.
 */
export function safeUrl(value) {
  if (typeof value !== "string" || value.length > 500) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function trimText(value, max) {
  return typeof value === "string" ? value.slice(0, max) : null;
}

/**
 * Shipping moved to `collected_information.shipping_details` in recent Stripe API
 * versions; older sessions still carry the top-level `shipping_details`. Read both.
 */
function readShipping(session) {
  const collected =
    (session.collected_information && session.collected_information.shipping_details) || null;
  const details = collected || session.shipping_details || null;
  const address = (details && details.address) || null;
  if (!address) return null;
  return {
    city: trimText(address.city, 80),
    state: trimText(address.state, 40),
    country: trimText(address.country, 2)
  };
}

/**
 * Parses comma-separated workshop IDs recorded on Stripe metadata
 * (`metadata.workshop_ids`), returning unique trimmed IDs.
 *
 * @param {object} metadata
 * @returns {string[]}
 */
export function parseWorkshopIds(metadata) {
  const raw = metadata && typeof metadata === "object" ? String(metadata.workshop_ids || "") : "";
  if (!raw.trim()) return [];
  const seen = new Set();
  const out = [];
  for (const part of raw.split(",")) {
    const clean = part.trim().slice(0, 120);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function sessionHasTicketLine(session) {
  const data = (session && session.line_items && session.line_items.data) || [];
  return data.some((item) => {
    const product = item && item.price && item.price.product;
    const meta = product && typeof product === "object" ? product.metadata || {} : {};
    return (
      meta.yl_kind === "ticket" ||
      String(meta.yl_product_id || "").startsWith("ticket-")
    );
  });
}

function paymentIntentHasTicketLine(metadata) {
  return decodeExpressItemsMetadata(metadata).some(
    (item) => item.kind === "ticket" || item.id.startsWith("ticket-")
  );
}

/**
 * How the order reaches its buyer, by the same four tests the confirmation
 * email applies (routes/stripe-webhook.js): a pick-up market recorded on the
 * session; otherwise a parcel if shipping was collected or charged; otherwise
 * an in-person workshop when workshop tickets are present; otherwise an
 * emailed digital order. Keep them in step, or the status page, the
 * confirmation page and the email will promise different things about one
 * order.
 *
 * Needs nothing expanded, so routes/order-summary.js calls it on a bare
 * session too.
 *
 * @param {object} session A Stripe Checkout Session.
 * @returns {"pickup"|"workshop"|"digital"|"ship"}
 */
export function deliveryKindOf(session) {
  const s = session || {};
  const metadata = s.metadata || {};
  if (String(metadata.pickup_market || "").trim()) return "pickup";
  const shippingCents = Number((s.total_details || {}).amount_shipping || 0);
  if (readShipping(s) || shippingCents > 0) return "ship";
  if (parseWorkshopIds(metadata).length > 0 || sessionHasTicketLine(s)) return "workshop";
  return "digital";
}

/**
 * "full", "partial" or "" from the PaymentIntent's latest charge. Without
 * this the status page told a customer whose order had been refunded that it
 * was "Paid, being packed".
 */
function readRefundFromCharge(charge) {
  if (!charge || typeof charge !== "object") return "";
  if (charge.refunded === true) return "full";
  return Number(charge.amount_refunded) > 0 ? "partial" : "";
}

function readRefund(session) {
  const intent = session.payment_intent;
  const charge = intent && typeof intent === "object" ? intent.latest_charge : null;
  return readRefundFromCharge(charge);
}

/**
 * True when the card issuer has opened a dispute on the latest charge. The
 * status page used to promise such an order "ships in 1-3 business days".
 */
function readDisputedFromCharge(charge) {
  return Boolean(charge && typeof charge === "object" && charge.disputed === true);
}

function readDisputed(session) {
  const intent = session.payment_intent;
  const charge = intent && typeof intent === "object" ? intent.latest_charge : null;
  return readDisputedFromCharge(charge);
}

function readFulfilmentFromMetadata(metadata) {
  const m = metadata && typeof metadata === "object" ? metadata : {};
  return {
    status: trimText(m.fulfillment_status, 40) || "processing",
    trackingUrl: safeUrl(m.tracking_url),
    shippedAt: trimText(m.shipped_at, 40)
  };
}

function readFulfilment(session) {
  const intent = session.payment_intent;
  const metadata = (intent && typeof intent === "object" && intent.metadata) || {};
  return readFulfilmentFromMetadata(metadata);
}

function readPaymentIntentShipping(pi) {
  const address = pi && pi.shipping && pi.shipping.address ? pi.shipping.address : null;
  if (!address) return null;
  return {
    city: trimText(address.city, 80),
    state: trimText(address.state, 40),
    country: trimText(address.country, 2)
  };
}

/**
 * Decodes chunked `yl_items`..`yl_items_4` JSON metadata stored on an express
 * PaymentIntent into normalized items with formatted variant display names.
 */
export function decodeExpressItemsMetadata(metadata) {
  const m = metadata || {};
  const raw = [m.yl_items, m.yl_items_1, m.yl_items_2, m.yl_items_3, m.yl_items_4]
    .filter((v) => typeof v === "string" && v.length > 0)
    .join("");
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry) => entry && typeof entry === "object")
      .map((entry) => {
        const baseName = String(entry.n || entry.id || "Item");
        const variant = typeof entry.v === "string" ? entry.v.trim() : "";
        const fullName =
          variant && !baseName.endsWith(` (${variant})`) ? `${baseName} (${variant})` : baseName;
        return {
          id: String(entry.id || ""),
          name: fullName,
          variant,
          kind: String(entry.k || "product"),
          quantity: Math.max(1, Number(entry.q) || 1),
          unitAmount: Math.max(0, Number(entry.a) || 0)
        };
      });
  } catch {
    return [];
  }
}

function readPaymentIntentItems(metadata) {
  return decodeExpressItemsMetadata(metadata)
    .slice(0, 50)
    .map((item) => ({
      name: trimText(item.name, 120),
      quantity: item.quantity
    }));
}

export function deliveryKindOfPaymentIntent(pi, shipTo) {
  const meta = (pi && pi.metadata && typeof pi.metadata === "object" && pi.metadata) || {};
  if (String(meta.pickup_market || "").trim()) return "pickup";
  const hasWorkshop = parseWorkshopIds(meta).length > 0 || paymentIntentHasTicketLine(meta);
  if (meta.yl_has_physical === "false") return hasWorkshop ? "workshop" : "digital";
  const resolvedShipTo =
    shipTo !== undefined && shipTo !== null ? shipTo : readPaymentIntentShipping(pi);
  const shippingCents = Number.parseInt(meta.yl_shipping_cents, 10) || 0;
  if (!resolvedShipTo && !(shippingCents > 0) && meta.yl_has_physical !== "true") {
    return hasWorkshop ? "workshop" : "digital";
  }
  return "ship";
}

function mapPaymentIntentStatus(pi) {
  const st = String((pi && pi.status) || "").toLowerCase();
  if (st === "succeeded") return { status: "complete", paymentStatus: "paid" };
  if (st === "canceled") return { status: "expired", paymentStatus: "unpaid" };
  return { status: "open", paymentStatus: "unpaid" };
}

function readItems(session) {
  const data = (session.line_items && session.line_items.data) || [];
  return data.slice(0, 50).map((item) => ({
    name: trimText(item.description || (item.price && item.price.nickname) || "Item", 120),
    quantity: Number(item.quantity) || 1
  }));
}

/**
 * Retrieves one Checkout Session and returns a display-safe view of it.
 *
 * Costs exactly one Stripe request. Rate-limit the caller by IP.
 *
 * @param {object} env  needs `env.STRIPE_SECRET_KEY`
 * @param {{sessionId: string, email: string, fetchImpl?: Function}} args
 * @returns {Promise<object>} `{found: false, error: "not_found"}` for an unknown
 *   session OR an email mismatch (deliberately indistinguishable), or
 *   `{found: true, sessionId, status, paymentStatus, amountTotalCents, currency,
 *     placedAt, items, shipTo, fulfilment, delivery, pickupMarket, refund,
 *     disputed}`.
 */
export async function lookupOrder(env, args) {
  const params = args || {};
  const rawId = typeof params.sessionId === "string" ? params.sessionId.trim() : "";
  const email = normalizeEmail(params.email);
  const doFetch = params.fetchImpl || (env && env.fetchImpl) || fetch;

  if (!email.includes("@")) return { ...NOT_FOUND };

  let sessionId = rawId;
  if (!isOrderId(sessionId)) {
    const shortRef = normalizeShortOrderRef(rawId);
    if (!shortRef || !env || !env.STATE_DB) return { ...NOT_FOUND };
    await ensureSchema(env.STATE_DB);
    const emailHash = await hashEmail(email);
    const resolved = await findSessionIdByShortRef(env.STATE_DB, emailHash, shortRef);
    if (!resolved || !isOrderId(resolved)) return { ...NOT_FOUND };
    sessionId = resolved;
  }

  const key = env && env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("stripe-orders: STRIPE_SECRET_KEY is not configured.");

  if (isPaymentIntentId(sessionId)) {
    const piUrl =
      `${STRIPE_API_BASE}/payment_intents/${encodeURIComponent(sessionId)}` +
      "?expand[]=latest_charge";
    const piRes = await doFetch(piUrl, {
      method: "GET",
      headers: { Authorization: `Bearer ${key}`, "Stripe-Version": STRIPE_API_VERSION }
    });

    if (!piRes || !piRes.ok) {
      if (piRes && (piRes.status === 404 || piRes.status === 400)) return { ...NOT_FOUND };
      throw new Error(`stripe-orders: Stripe returned ${piRes ? piRes.status : "no response"}.`);
    }

    const pi = await piRes.json();
    const meta = pi && pi.metadata && typeof pi.metadata === "object" ? pi.metadata : {};
    if (!pi || pi.error || pi.id !== sessionId || meta.yl_checkout_flow !== "express") {
      return { ...NOT_FOUND };
    }

    const latestCharge =
      pi.latest_charge && typeof pi.latest_charge === "object" ? pi.latest_charge : null;
    const emailCandidates = [
      normalizeEmail(pi.receipt_email),
      normalizeEmail(
        latestCharge && latestCharge.billing_details && latestCharge.billing_details.email
      )
    ].filter(Boolean);
    if (!emailCandidates.length || !emailCandidates.includes(email)) {
      return { ...NOT_FOUND };
    }

    const shipTo = readPaymentIntentShipping(pi);
    const delivery = deliveryKindOfPaymentIntent(pi, shipTo);
    const { status, paymentStatus } = mapPaymentIntentStatus(pi);
    const isGiftOrder = meta.is_gift_order === "true";
    const hidePrices =
      meta.hide_prices === "true" || (isGiftOrder && meta.hide_prices !== "false");

    return {
      found: true,
      sessionId: pi.id,
      status,
      paymentStatus,
      amountTotalCents: Number(pi.amount_received || pi.amount) || 0,
      currency: trimText(pi.currency, 8) || "usd",
      placedAt: Number(pi.created) || null,
      items: readPaymentIntentItems(meta),
      shipTo,
      fulfilment: readFulfilmentFromMetadata(meta),
      delivery,
      pickupMarket:
        delivery === "pickup" ? trimText(String(meta.pickup_market || "").trim(), 160) : null,
      workshopIds: parseWorkshopIds(meta),
      refund: readRefundFromCharge(latestCharge),
      disputed: readDisputedFromCharge(latestCharge),
      isGiftOrder,
      hidePrices
    };
  }

  const url =
    `${STRIPE_API_BASE}/checkout/sessions/${encodeURIComponent(sessionId)}` +
    // The charge rides along for its refund state; expanding it expands the
    // PaymentIntent it hangs off as well.
    "?expand[]=line_items&expand[]=payment_intent.latest_charge";
  const res = await doFetch(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${key}`, "Stripe-Version": STRIPE_API_VERSION }
  });

  if (!res || !res.ok) {
    if (res && (res.status === 404 || res.status === 400)) return { ...NOT_FOUND };
    throw new Error(`stripe-orders: Stripe returned ${res ? res.status : "no response"}.`);
  }

  const session = await res.json();
  if (!session || session.error || session.id !== sessionId) return { ...NOT_FOUND };

  const onFile = normalizeEmail(
    (session.customer_details && session.customer_details.email) || session.customer_email
  );
  if (!onFile || onFile !== email) return { ...NOT_FOUND };

  const sessionMeta = (session && session.metadata) || {};
  const isGiftOrder = sessionMeta.is_gift_order === "true";
  const hidePrices =
    sessionMeta.hide_prices === "true" || (isGiftOrder && sessionMeta.hide_prices !== "false");

  return {
    found: true,
    sessionId: session.id,
    status: trimText(session.status, 40),
    paymentStatus: trimText(session.payment_status, 40),
    amountTotalCents: Number(session.amount_total) || 0,
    currency: trimText(session.currency, 8) || "usd",
    placedAt: Number(session.created) || null,
    items: readItems(session),
    shipTo: readShipping(session),
    fulfilment: readFulfilment(session),
    delivery: deliveryKindOf(session),
    // The buyer's own choice, shown back to the buyer (the email check above
    // has passed by this point).
    pickupMarket:
      deliveryKindOf(session) === "pickup"
        ? trimText(String(sessionMeta.pickup_market).trim(), 160)
        : null,
    workshopIds: parseWorkshopIds(sessionMeta),
    refund: readRefund(session),
    disputed: readDisputed(session),
    isGiftOrder,
    hidePrices
  };
}
