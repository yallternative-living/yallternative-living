/**
 * @fileoverview D1 access for the customer-facing order history (`orders`).
 *
 * WHY A COPY, WHEN STRIPE IS THE SYSTEM OF RECORD
 * /api/order-status answers one order at a time, from Stripe, and needs the
 * `cs_...` reference AND the address for every lookup -- a good privacy
 * posture for a single order, and useless for "what have I bought here?".
 * Stripe has no cheap "every session for this email" query either (it is a
 * paged list of Customers, then Sessions per Customer, and the Worker does
 * not create a Customer per order). So the webhook writes one row per paid
 * session here, in the shape the page needs, and the page reads only this.
 * `order_signals` already held a row per order for the email sequence but
 * carries no quantities, unit prices, total, status or tracking, which is
 * why this is a new table rather than three more columns on that one.
 *
 * WHAT IS STORED, AND WHAT IS NOT
 * `email_hash` (SHA-256 of the normalised address, retention.js hashEmail),
 * the session id, the PaymentIntent id, when it was placed, the settled total
 * and currency, a status word, a tracking link and a JSON list of lines:
 * `{name, quantity, unitCents, productId, variant, kind}`. Never the address
 * itself, never a name, never the street, never a gift message.
 *
 * NO SWEEPER, ON PURPOSE. Every other table in workers/state/ is swept
 * because it is operational state; this one is the customer's history, and a
 * history that forgets after 90 days is a bug report waiting to happen.
 *
 * Every write is INSERT OR IGNORE on the primary key (a redelivered webhook
 * writes nothing) or a conditional UPDATE that only spends a write when the
 * value actually changed (the hourly ship-notice sweep sees the same parcel
 * every pass for 45 days).
 */

import { hashEmail, normalizeEmail } from "./retention.js";

/** The page shows at most this many orders, newest first. */
export const MAX_ORDERS_LISTED = 25;
export const DEFAULT_ORDERS_PAGE_SIZE = 20;
export const ORDER_STATUS_FILTERS = Object.freeze({
  all: null,
  processing: ["processing", "disputed", "ready_for_pickup"],
  shipped: ["shipped", "fulfilled"],
  delivered: ["delivered"],
  cancelled: ["cancelled", "canceled", "refunded", "disputed_lost"]
});

/** Line items are capped per order so a row can never grow past D1's limits. */
const MAX_LINES = 50;

/** Line kinds the cart can put straight back in the drawer. */
export const REORDERABLE_KINDS = ["product", "bundle", "gift-set", "custom-box"];

const MAX_KIT_MEMBERS = 20;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function normalizeBundleVariants(raw) {
  let obj = raw;
  if (typeof obj === "string") {
    const trimmed = obj.trim();
    if (!trimmed) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const out = {};
  let count = 0;
  for (const key of Object.keys(obj).sort()) {
    if (count >= MAX_KIT_MEMBERS) break;
    const pid = text(key, 80).trim();
    const label = text(obj[key], 80).trim();
    if (!pid || !label || FORBIDDEN_KEYS.has(pid)) continue;
    out[pid] = label;
    count += 1;
  }
  return count > 0 ? out : null;
}

function normalizeBoxProductIds(raw) {
  let list = raw;
  if (typeof list === "string") {
    const trimmed = list.trim();
    if (!trimmed) return null;
    try {
      list = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const entry of list) {
    if (out.length >= MAX_KIT_MEMBERS) break;
    if (typeof entry !== "string") continue;
    const pid = text(entry, 80).trim();
    if (pid) out.push(pid);
  }
  return out.length > 0 ? out : null;
}

export function isLineReorderable(line) {
  if (!line || !REORDERABLE_KINDS.includes(line.kind) || !line.productId) return false;
  if (line.kind === "gift-set") {
    return Boolean(line.bundleVariants && Object.keys(line.bundleVariants).length > 0);
  }
  if (line.kind === "custom-box") {
    return Array.isArray(line.boxProductIds) && line.boxProductIds.length > 0;
  }
  return true;
}

export function text(value, max) {
  return typeof value === "string" ? value.slice(0, max) : "";
}

export function whole(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : fallback;
}

const VALID_DELIVERY_MODES = new Set(["ship", "pickup", "digital", "workshop"]);

/**
 * Normalises a delivery mode (`ship`, `pickup`, `digital`, or `workshop`),
 * returning null when absent or unrecognised so legacy rows degrade cleanly.
 *
 * @param {unknown} value
 * @returns {"ship"|"pickup"|"digital"|"workshop"|null}
 */
export function normalizeDelivery(value) {
  if (typeof value !== "string") return null;
  const clean = value.trim().toLowerCase();
  return VALID_DELIVERY_MODES.has(clean) ? clean : null;
}

function normalizeShippedAt(value) {
  const clean = text(value, 40).trim();
  return clean || null;
}

export function normalizePickupMarket(value) {
  if (typeof value !== "string") return null;
  let out = "";
  for (const ch of value.replace(/[\r\n\t]+/g, " ")) {
    const code = ch.charCodeAt(0);
    if (code >= 32 && code !== 127) out += ch;
  }
  const clean = out.trim().slice(0, 160);
  return clean || null;
}

function nullableWhole(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : null;
}

function sanitizeDiscountCode(value) {
  if (typeof value !== "string") return null;
  let out = "";
  for (const ch of value.replace(/[\r\n\t]+/g, " ")) {
    const code = ch.charCodeAt(0);
    if (code >= 32 && code !== 127) out += ch;
  }
  const clean = out.trim().slice(0, 180);
  return clean || null;
}

function normalizeOrderNote(raw) {
  if (typeof raw !== "string") return null;
  let out = "";
  for (const ch of raw.replace(/\r\n?/g, "\n")) {
    const code = ch.charCodeAt(0);
    if (code === 9 || code === 10 || (code >= 32 && code !== 127)) out += ch;
  }
  const clean = out.trim().slice(0, 500);
  return clean || null;
}

function parseDiscountCodeList(raw) {
  if (typeof raw !== "string" || !raw.trim()) return [];
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((c) => (typeof c === "string" ? c.trim() : "")).filter(Boolean);
      }
    } catch {
      // Fall through to comma splitting.
    }
  }
  return trimmed
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
}

function mergeDiscountCodes(primaryCode, loyaltyRaw) {
  const seen = new Set();
  const codes = [];
  for (const raw of [...parseDiscountCodeList(primaryCode), ...parseDiscountCodeList(loyaltyRaw)]) {
    const clean = sanitizeDiscountCode(raw);
    if (!clean) continue;
    const key = clean.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    codes.push(clean);
  }
  return codes.length ? sanitizeDiscountCode(codes.join(", ")) : null;
}

function sumGiftCardRedemptions(raw) {
  if (typeof raw !== "string" || !raw.trim()) return 0;
  try {
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return 0;
    return list.reduce((sum, entry) => {
      const amt = Math.round(Number(entry && entry.a) || 0);
      return sum + (amt > 0 ? amt : 0);
    }, 0);
  } catch {
    return 0;
  }
}

function sumGiftCardShippingRedemptions(raw) {
  if (typeof raw !== "string" || !raw.trim()) return 0;
  try {
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return 0;
    return list.reduce((sum, entry) => {
      const amt = Math.round(Number(entry && entry.s) || 0);
      return sum + (amt > 0 ? amt : 0);
    }, 0);
  } catch {
    return 0;
  }
}

function readGiftCardShipCents(meta) {
  const explicit = Math.max(0, whole(meta.gift_card_shipping_applied_cents, 0));
  if (explicit > 0) return explicit;
  return sumGiftCardShippingRedemptions(meta.gift_card_redemptions);
}

/**
 * Shared financial totals normaliser across webhook confirmation emails
 * (`workers/routes/stripe-webhook.js`), D1 persistence (`recordOrderRow`),
 * live Stripe lookups (`workers/state/stripe-orders.js`), and lazy legacy
 * receipt backfills (`POST /api/orders/receipt-totals`).
 *
 * Accepts either a Stripe Checkout Session (`cs_*` / `expressPaymentIntentToSession`
 * adapter) or a raw Express Checkout PaymentIntent (`pi_*`). Returns gross
 * shipping (`amountShippingCents` includes any shipping covered by gift cards)
 * so `subtotal - discount - giftCard + shipping + tax === total` holds even
 * when a gift card pays shipping. Never returns plaintext gift card redemption
 * codes or buyer PII.
 *
 * @param {object} source Stripe Checkout Session or PaymentIntent
 * @returns {{
 *   amountSubtotalCents: number | null,
 *   amountDiscountCents: number,
 *   discountCode: string | null,
 *   giftCardAppliedCents: number,
 *   amountShippingCents: number,
 *   amountTaxCents: number,
 *   amountTotalCents: number
 * }}
 */
export function extractOrderTotals(source) {
  const s = source && typeof source === "object" ? source : {};
  const isRecovered = Boolean(s.recovered_from);
  const meta = s.metadata && typeof s.metadata === "object" ? s.metadata : {};
  const discountCode = isRecovered
    ? null
    : mergeDiscountCodes(meta.discount_code, meta.loyalty_reward_codes);
  const giftCardShipCents = isRecovered ? 0 : readGiftCardShipCents(meta);
  const isRawPaymentIntent =
    s.amount_total === undefined &&
    (s.amount_received !== undefined ||
      s.amount !== undefined ||
      (typeof s.id === "string" && s.id.startsWith("pi_")));

  if (isRawPaymentIntent) {
    const amountTotalCents = Math.max(0, whole(s.amount_received || s.amount || 0));
    let giftCardAppliedCents = isRecovered ? 0 : sumGiftCardRedemptions(meta.gift_card_redemptions);
    if (!isRecovered && !(giftCardAppliedCents > 0)) {
      const legacyGc = Number.parseInt(meta.gift_card_amount_applied_cents, 10);
      giftCardAppliedCents = Number.isFinite(legacyGc) && legacyGc > 0 ? legacyGc : 0;
    }
    const promoRaw = isRecovered
      ? 0
      : Number.parseInt(meta.promo_discount_cents || meta.yl_discount_cents, 10);
    const amountDiscountCents = Number.isFinite(promoRaw) && promoRaw > 0 ? promoRaw : 0;
    const shipRaw = Number.parseInt(meta.yl_shipping_cents, 10);
    const netShippingCents = Number.isFinite(shipRaw) && shipRaw > 0 ? shipRaw : 0;
    const amountShippingCents = netShippingCents + giftCardShipCents;
    const taxRaw = Number.parseInt(meta.yl_tax_cents, 10);
    const amountTaxCents = Number.isFinite(taxRaw) && taxRaw > 0 ? taxRaw : 0;
    const subtotalMeta = Number.parseInt(meta.yl_subtotal_cents, 10);
    const amountSubtotalCents = Number.isFinite(subtotalMeta)
      ? Math.max(0, subtotalMeta)
      : deriveOrderSubtotalCents(
          s,
          {
            amountSubtotalCents: null,
            amountDiscountCents,
            giftCardAppliedCents,
            amountShippingCents,
            amountTaxCents,
            amountTotalCents
          },
          amountTotalCents
        );
    return {
      amountSubtotalCents,
      amountDiscountCents,
      discountCode,
      giftCardAppliedCents,
      amountShippingCents,
      amountTaxCents,
      amountTotalCents
    };
  }

  const totals = s.total_details && typeof s.total_details === "object" ? s.total_details : {};
  const amountTotalCents = Math.max(0, whole(s.amount_total, 0));
  const stripeDiscountCents = Math.max(0, whole(totals.amount_discount, 0));
  const amountSubtotalCents =
    s.amount_subtotal !== null &&
    s.amount_subtotal !== undefined &&
    Number.isFinite(Number(s.amount_subtotal))
      ? Math.max(0, Math.round(Number(s.amount_subtotal)))
      : null;
  let giftCardAppliedCents = isRecovered
    ? 0
    : Math.max(0, whole(meta.gift_card_amount_applied_cents, 0));
  if (!isRecovered && !(giftCardAppliedCents > 0)) {
    giftCardAppliedCents = sumGiftCardRedemptions(meta.gift_card_redemptions);
  }
  if (!isRecovered && giftCardAppliedCents > 0) {
    const gcGoodsCents = Math.max(0, giftCardAppliedCents - giftCardShipCents);
    const cappedGcGoods = Math.min(gcGoodsCents, stripeDiscountCents);
    giftCardAppliedCents = cappedGcGoods + giftCardShipCents;
  }
  const explicitPromoCents = isRecovered ? NaN : Number(meta.promo_discount_cents);
  const amountDiscountCents = isRecovered
    ? stripeDiscountCents
    : Number.isFinite(explicitPromoCents) && explicitPromoCents > 0
      ? Math.min(Math.round(explicitPromoCents), stripeDiscountCents)
      : Math.max(0, stripeDiscountCents - Math.max(0, giftCardAppliedCents - giftCardShipCents));
  const netShippingCents = Math.max(0, whole(totals.amount_shipping, 0));
  const amountShippingCents = netShippingCents + giftCardShipCents;
  const amountTaxCents = Math.max(0, whole(totals.amount_tax, 0));

  return {
    amountSubtotalCents,
    amountDiscountCents,
    discountCode,
    giftCardAppliedCents,
    amountShippingCents,
    amountTaxCents,
    amountTotalCents
  };
}

/**
 * Safely derives `amountSubtotalCents` when Stripe omits `amount_subtotal`.
 * Never blindly substitutes `amountTotalCents` when discounts, gift cards,
 * shipping, or tax are non-zero; returns `null` if the derived value would be
 * negative so legacy receipts never fabricate an incorrect subtotal.
 *
 * @param {object} source Raw Stripe Checkout Session or PaymentIntent
 * @param {object} extracted Output of `extractOrderTotals(source)`
 * @param {number} [fallbackTotalCents]
 * @returns {number | null}
 */
export function deriveOrderSubtotalCents(source, extracted, fallbackTotalCents) {
  if (!extracted || typeof extracted !== "object") return null;
  if (
    extracted.amountSubtotalCents !== null &&
    extracted.amountSubtotalCents !== undefined &&
    Number.isFinite(Number(extracted.amountSubtotalCents))
  ) {
    return Math.max(0, Math.round(Number(extracted.amountSubtotalCents)));
  }
  const totalCents = Number.isFinite(Number(fallbackTotalCents))
    ? Math.max(0, Math.round(Number(fallbackTotalCents)))
    : Math.max(0, whole(extracted.amountTotalCents, 0));
  const discountCents = Math.max(0, whole(extracted.amountDiscountCents, 0));
  const giftCardAppliedCents = Math.max(0, whole(extracted.giftCardAppliedCents, 0));
  const shippingCents = Math.max(0, whole(extracted.amountShippingCents, 0));
  const taxCents = Math.max(0, whole(extracted.amountTaxCents, 0));
  if (discountCents === 0 && giftCardAppliedCents === 0 && shippingCents === 0 && taxCents === 0) {
    return totalCents;
  }
  const meta =
    source && source.metadata && typeof source.metadata === "object" ? source.metadata : {};
  const gcShipCents = readGiftCardShipCents(meta);
  const gcGoodsCents = Math.max(0, giftCardAppliedCents - gcShipCents);
  const netShipCents = Math.max(0, shippingCents - gcShipCents);
  const derived = totalCents + discountCents + gcGoodsCents - netShipCents - taxCents;
  return Number.isFinite(derived) && derived >= 0 ? Math.round(derived) : null;
}

/**
 * Normalises a line for storage. Accepts either the Worker's own shape
 * (`{name, quantity, unitCents, productId, variant, kind}`) or a raw Stripe
 * line item (`description`, `quantity`, `price.unit_amount`, and the
 * `price.product.metadata` the checkout wrote -- `yl_product_id`,
 * `yl_variant`, `yl_kind`).
 *
 * @returns {Array<{name: string, quantity: number, unitCents: number,
 *   productId: string, variant: string, kind: string}>}
 */
export function normalizeLineItems(items) {
  return (Array.isArray(items) ? items : []).slice(0, MAX_LINES).map((item) => {
    const raw = item || {};
    const price = raw.price && typeof raw.price === "object" ? raw.price : {};
    const product = price.product && typeof price.product === "object" ? price.product : {};
    const meta =
      (product.metadata && typeof product.metadata === "object" && product.metadata) || {};
    const qty = whole(raw.quantity, 1);
    const unit = Number.isFinite(Number(raw.unitCents))
      ? whole(raw.unitCents)
      : Number.isFinite(Number(price.unit_amount))
        ? whole(price.unit_amount)
        : Number.isFinite(Number(raw.amount_subtotal)) && qty > 0
          ? Math.round(Number(raw.amount_subtotal) / qty)
          : 0;
    const bundleVariants = normalizeBundleVariants(
      raw.bundleVariants !== undefined ? raw.bundleVariants : meta.yl_bundle_variants
    );
    const boxProductIds = normalizeBoxProductIds(
      raw.boxProductIds !== undefined ? raw.boxProductIds : meta.yl_box_product_ids
    );
    const line = {
      name: text(raw.name || raw.description || (price.nickname ?? ""), 160) || "Item",
      quantity: qty > 0 ? qty : 1,
      unitCents: unit,
      productId: text(raw.productId || meta.yl_product_id, 80),
      variant: text(raw.variant || meta.yl_variant, 80),
      kind: text(raw.kind || meta.yl_kind, 24) || "product"
    };
    if (bundleVariants) line.bundleVariants = bundleVariants;
    if (boxProductIds) line.boxProductIds = boxProductIds;
    return line;
  });
}

/**
 * One row per paid Checkout Session. Idempotent on the session id.
 *
 * @param {object} db D1 binding
 * @param {{sessionId: string, email: string, paymentIntent?: string,
 *   created?: number, amountTotal: number, currency?: string, status?: string,
 *   items: Array, trackingUrl?: string}} args `created` in epoch MILLISECONDS
 * @returns {Promise<{recorded: boolean, emailHash: string, repaired?: boolean}>}
 */
export async function recordOrderRow(db, args, now = Date.now()) {
  const params = args || {};
  const sessionId = String(params.sessionId || "").trim();
  if (!/^(?:cs|pi|in)_[A-Za-z0-9_]{1,255}$/.test(sessionId)) {
    throw new TypeError(
      "orders: sessionId must be a Stripe Checkout Session, PaymentIntent, or Invoice id."
    );
  }
  const emailHash = await hashEmail(normalizeEmail(params.email));
  const lines = normalizeLineItems(params.items);
  const shippedAt = normalizeShippedAt(params.shippedAt);
  const delivery = normalizeDelivery(params.delivery);
  const pickupMarket = normalizePickupMarket(
    params.pickupMarket !== undefined ? params.pickupMarket : params.pickup_market
  );
  const isGiftOrder =
    params.isGiftOrder === true ||
    params.is_gift_order === true ||
    Number(params.isGiftOrder) === 1 ||
    Number(params.is_gift_order) === 1
      ? 1
      : 0;
  const hidePrices =
    params.hidePrices === true ||
    params.hide_prices === true ||
    Number(params.hidePrices) === 1 ||
    Number(params.hide_prices) === 1
      ? 1
      : 0;
  const amountSubtotal = nullableWhole(
    params.amountSubtotal !== undefined ? params.amountSubtotal : params.amountSubtotalCents
  );
  const amountDiscount = nullableWhole(
    params.amountDiscount !== undefined ? params.amountDiscount : params.amountDiscountCents
  );
  const discountCode = sanitizeDiscountCode(params.discountCode);
  const giftCardApplied = nullableWhole(
    params.giftCardApplied !== undefined ? params.giftCardApplied : params.giftCardAppliedCents
  );
  const amountShipping = nullableWhole(
    params.amountShipping !== undefined ? params.amountShipping : params.amountShippingCents
  );
  const amountTax = nullableWhole(
    params.amountTax !== undefined ? params.amountTax : params.amountTaxCents
  );
  const orderNote = normalizeOrderNote(
    params.orderNote !== undefined ? params.orderNote : params.order_note
  );
  const res = await db
    .prepare(
      "INSERT OR IGNORE INTO orders (session_id, email_hash, payment_intent, created, " +
        "amount_total, amount_subtotal, amount_discount, discount_code, gift_card_applied, " +
        "amount_shipping, amount_tax, currency, status, line_items_json, tracking_url, " +
        "shipped_at, delivery, pickup_market, is_gift_order, hide_prices, order_note, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(
      sessionId,
      emailHash,
      text(params.paymentIntent, 255) || null,
      whole(params.created, now) || now,
      whole(params.amountTotal),
      amountSubtotal,
      amountDiscount,
      discountCode,
      giftCardApplied,
      amountShipping,
      amountTax,
      (text(params.currency, 8) || "usd").toLowerCase(),
      text(params.status, 40) || "processing",
      JSON.stringify(lines),
      text(params.trackingUrl, 500) || null,
      shippedAt,
      delivery,
      pickupMarket,
      isGiftOrder,
      hidePrices,
      orderNote,
      now
    )
    .run();
  const recorded = (res && res.meta && res.meta.changes) === 1;
  // A row written while Stripe could not be read carries "[]" for its lines
  // (routes/stripe-webhook.js persistOrder). The redelivery that follows
  // brings the real list: fill it in, and only then -- a row that already
  // has lines is never rewritten from a later, possibly different, read.
  let repaired = false;
  if (!recorded && lines.length > 0) {
    const fix = await db
      .prepare(
        "UPDATE orders SET line_items_json = ?, updated_at = ? WHERE session_id = ? AND " +
          "line_items_json = '[]'"
      )
      .bind(JSON.stringify(lines), now, sessionId)
      .run();
    repaired = (fix && fix.meta && fix.meta.changes) === 1;
  }
  if (!recorded && amountSubtotal !== null) {
    const fixTotals = await db
      .prepare(
        "UPDATE orders SET amount_subtotal = ?, amount_discount = ?, discount_code = ?, " +
          "gift_card_applied = ?, amount_shipping = ?, amount_tax = ?, updated_at = ? " +
          "WHERE session_id = ? AND amount_subtotal IS NULL"
      )
      .bind(
        amountSubtotal,
        amountDiscount,
        discountCode,
        giftCardApplied,
        amountShipping,
        amountTax,
        now,
        sessionId
      )
      .run();
    if ((fixTotals && fixTotals.meta && fixTotals.meta.changes) === 1) {
      repaired = true;
    }
  }
  if (!recorded && orderNote) {
    const fixNote = await db
      .prepare(
        "UPDATE orders SET order_note = ?, updated_at = ? WHERE session_id = ? AND order_note IS NULL"
      )
      .bind(orderNote, now, sessionId)
      .run();
    if ((fixNote && fixNote.meta && fixNote.meta.changes) === 1) {
      repaired = true;
    }
  }
  if (!recorded && pickupMarket) {
    const fixPickup = await db
      .prepare(
        "UPDATE orders SET pickup_market = ?, updated_at = ? WHERE session_id = ? AND pickup_market IS NULL"
      )
      .bind(pickupMarket, now, sessionId)
      .run();
    if ((fixPickup && fixPickup.meta && fixPickup.meta.changes) === 1) {
      repaired = true;
    }
  }
  return { recorded, repaired, emailHash };
}

/**
 * Lazily caches itemized financial totals on a legacy `orders` row whose
 * `amount_subtotal` is still NULL. Scoped to `session_id` + `email_hash` and
 * strictly conditional on `amount_subtotal IS NULL` so concurrent requests are
 * idempotent and already-populated rows are never overwritten.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @param {string} emailHash
 * @param {object} totals Output of `extractOrderTotals`
 * @param {number} [now]
 * @returns {Promise<{updated: boolean}>}
 */
export async function backfillOrderTotals(db, sessionId, emailHash, totals, now = Date.now()) {
  const sid = text(sessionId, 255).trim();
  const hash = text(emailHash, 128).trim();
  if (!db || !sid || !hash || !totals || typeof totals !== "object") {
    return { updated: false };
  }
  const amountSubtotal = nullableWhole(
    totals.amountSubtotalCents !== undefined ? totals.amountSubtotalCents : totals.amountSubtotal
  );
  if (amountSubtotal === null) return { updated: false };
  const amountDiscount = nullableWhole(
    totals.amountDiscountCents !== undefined ? totals.amountDiscountCents : totals.amountDiscount
  );
  const discountCode = sanitizeDiscountCode(totals.discountCode);
  const giftCardApplied = nullableWhole(
    totals.giftCardAppliedCents !== undefined ? totals.giftCardAppliedCents : totals.giftCardApplied
  );
  const amountShipping = nullableWhole(
    totals.amountShippingCents !== undefined ? totals.amountShippingCents : totals.amountShipping
  );
  const amountTax = nullableWhole(
    totals.amountTaxCents !== undefined ? totals.amountTaxCents : totals.amountTax
  );
  const res = await db
    .prepare(
      "UPDATE orders SET amount_subtotal = ?, amount_discount = ?, discount_code = ?, " +
        "gift_card_applied = ?, amount_shipping = ?, amount_tax = ?, updated_at = ? " +
        "WHERE session_id = ? AND email_hash = ? AND amount_subtotal IS NULL"
    )
    .bind(
      amountSubtotal,
      amountDiscount ?? 0,
      discountCode,
      giftCardApplied ?? 0,
      amountShipping ?? 0,
      amountTax ?? 0,
      now,
      sid,
      hash
    )
    .run();
  return { updated: (res && res.meta && res.meta.changes) === 1 };
}

/**
 * Looks up a stored order row by Stripe PaymentIntent id (used by dispute
 * webhooks to include the session id and tracking link in owner alerts and to
 * restore the prior fulfillment status when a dispute is won).
 *
 * @param {object} db D1 binding
 * @param {string} paymentIntent Stripe PaymentIntent id (`pi_...`)
 * @returns {Promise<object|null>}
 */
export async function findOrderByPaymentIntent(db, paymentIntent) {
  const intent = text(paymentIntent, 255).trim();
  if (!db || !intent) return null;
  return db
    .prepare(
      "SELECT session_id, payment_intent, email_hash, created, amount_total, currency, status, " +
        "tracking_url, delivery, updated_at FROM orders WHERE payment_intent = ? LIMIT 1"
    )
    .bind(intent)
    .first();
}

/**
 * Updates an order's status by Stripe PaymentIntent id (e.g. `disputed`,
 * `disputed_lost`, or restoring `shipped`/`paid` when a dispute is won).
 * Conditional on the status actually changing so redelivered webhooks spend no
 * redundant write.
 *
 * @param {object} db D1 binding
 * @param {string} paymentIntent Stripe PaymentIntent id (`pi_...`)
 * @param {string} status new status word (lowercased, max 40 chars)
 * @param {number} [now]
 * @returns {Promise<boolean>} true when a row changed
 */
export async function markOrderStatusByPaymentIntent(db, paymentIntent, status, now = Date.now()) {
  const intent = text(paymentIntent, 255).trim();
  const nextStatus = text(status, 40).trim().toLowerCase();
  if (!db || !intent || !nextStatus) return false;
  const res = await db
    .prepare(
      "UPDATE orders SET status = ?, updated_at = ? WHERE payment_intent = ? AND status IS NOT ?"
    )
    .bind(nextStatus, now, intent, nextStatus)
    .run();
  return (res && res.meta && res.meta.changes) >= 1;
}

/** Retention email kinds cancelled automatically when an order is disputed. */
const DISPUTE_CANCEL_EMAIL_KINDS = [
  "usage-guide",
  "review-request",
  "usage_guide",
  "review_ask",
  "replenishment",
  "loyalty-reward"
];

/**
 * Marks any pending, unsent post-purchase retention emails for a disputed order
 * as `skipped` so we never email a "how are you loving it?" review ask or
 * usage/replenishment note to a customer with an open chargeback.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId Stripe Checkout Session id (`cs_...`)
 * @param {number} [now]
 * @returns {Promise<number>} count of pending queue rows cancelled
 */
export async function cancelPendingOrderEmails(db, sessionId, now = Date.now()) {
  const sid = text(sessionId, 255).trim();
  if (!db || !sid) return 0;
  const exactIds = DISPUTE_CANCEL_EMAIL_KINDS.map((kind) => `${kind}:${sid}`);
  const kindMarks = DISPUTE_CANCEL_EMAIL_KINDS.map(() => "?").join(", ");
  const idMarks = exactIds.map(() => "?").join(", ");
  const res = await db
    .prepare(
      "UPDATE email_queue SET status = 'skipped', sent_at = ? WHERE status = 'pending' AND kind " +
        "IN (" +
        kindMarks +
        ") AND (id IN (" +
        idMarks +
        ") OR (json_valid(payload) AND json_extract(payload, '$.orderId') = ?))"
    )
    .bind(now, ...DISPUTE_CANCEL_EMAIL_KINDS, ...exactIds, sid)
    .run();
  return Number((res && res.meta && res.meta.changes) || 0);
}

/**
 * A full refund, as the customer's page should show it. Keyed on the
 * PaymentIntent the charge carries, like the ship-notice merge; a partial
 * refund changes nothing here (the amount on the row is what was paid).
 *
 * @returns {Promise<boolean>} true when a row changed
 */
export async function markRefunded(db, paymentIntent, now = Date.now()) {
  const intent = text(paymentIntent, 255);
  if (!intent) return false;
  const res = await db
    .prepare(
      "UPDATE orders SET status = 'refunded', updated_at = ? WHERE payment_intent = ? AND status " +
        "IS NOT 'refunded'"
    )
    .bind(now, intent)
    .run();
  return (res && res.meta && res.meta.changes) >= 1;
}

/**
 * Folds the owner's fulfilment edit into the row, keyed on the PaymentIntent
 * the edit was made on. Costs a write only when something changed, so the
 * hourly sweep's repeat visits to the same parcel are free. A refunded or
 * disputed order stays untouched: the sweep revisits every shipped intent for
 * 45 days and would otherwise flip it back to "shipped" within the hour.
 *
 * @returns {Promise<boolean>} true when a row was updated
 */
export async function mergeShipment(db, args, now = Date.now()) {
  const params = args || {};
  const intent = text(params.paymentIntent, 255);
  if (!intent) return false;
  const status = text(params.status, 40).trim().toLowerCase() || "shipped";
  const trackingUrl = text(params.trackingUrl, 500) || null;
  const shippedAt = normalizeShippedAt(params.shippedAt);
  const res = await db
    .prepare(
      "UPDATE orders SET status = ?, tracking_url = ?, shipped_at = COALESCE(?, shipped_at), " +
        "updated_at = ? WHERE payment_intent = ? AND status NOT IN ('refunded', 'disputed', " +
        "'disputed_lost') AND (status IS NOT ? OR tracking_url IS NOT ? OR (? IS NOT NULL AND " +
        "shipped_at IS NOT ?))"
    )
    .bind(status, trackingUrl, shippedAt, now, intent, status, trackingUrl, shippedAt, shippedAt)
    .run();
  return (res && res.meta && res.meta.changes) >= 1;
}

/** Stripe Checkout Session (`cs_...`) or Invoice (`in_...`) ids for no-PaymentIntent fulfillment fallback. */
export const SESSION_FALLBACK_ID_RE = /^(?:cs|in)_[A-Za-z0-9_]{1,255}$/;

/**
 * Marks a $0 / gift-card-covered or no-PaymentIntent invoice renewal order
 * (which has no Stripe PaymentIntent) fulfilled directly by `session_id`.
 * Keeps refunded and disputed rows untouched and only writes when the status,
 * tracking link, or shipped date actually changed.
 *
 * @returns {Promise<boolean>} true when a row was updated
 */
export async function mergeShipmentBySession(db, args, now = Date.now()) {
  const params = args || {};
  const sessionId = text(params.sessionId, 255).trim();
  if (!SESSION_FALLBACK_ID_RE.test(sessionId)) return false;
  const status = text(params.status, 40).trim().toLowerCase() || "shipped";
  const trackingUrl = text(params.trackingUrl, 500) || null;
  const shippedAt = normalizeShippedAt(params.shippedAt);
  const res = await db
    .prepare(
      "UPDATE orders SET status = ?, tracking_url = ?, shipped_at = COALESCE(?, shipped_at), " +
        "updated_at = ? WHERE session_id = ? AND payment_intent IS NULL AND status NOT IN " +
        "('refunded', 'disputed', 'disputed_lost') AND (status IS NOT ? OR tracking_url IS " +
        "NOT ? OR (? IS NOT NULL AND shipped_at IS NOT ?))"
    )
    .bind(status, trackingUrl, shippedAt, now, sessionId, status, trackingUrl, shippedAt, shippedAt)
    .run();
  return (res && res.meta && res.meta.changes) >= 1;
}

/** @returns {Promise<boolean>} does at least one order exist for this hash? */
export async function hasOrders(db, emailHash) {
  const row = await db
    .prepare("SELECT 1 AS hit FROM orders WHERE email_hash = ? LIMIT 1")
    .bind(String(emailHash || ""))
    .first();
  return Boolean(row);
}

/**
 * Stored line items for one order session, or an empty array when the order
 * row is absent (or carries no line items). Used by replenishment emails to
 * preserve the customer's exact quantities and variants in the reorder link.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId Stripe Checkout Session or PaymentIntent id
 * @returns {Promise<Array<{name: string, quantity: number, unitCents: number, productId: string, variant: string, kind: string}>>}
 */
export async function getOrderLineItems(db, sessionId) {
  const sid = text(sessionId, 255).trim();
  if (!db || !sid) return [];
  try {
    const row = await db
      .prepare("SELECT line_items_json FROM orders WHERE session_id = ? LIMIT 1")
      .bind(sid)
      .first();
    if (!row || !row.line_items_json) return [];
    return normalizeLineItems(JSON.parse(row.line_items_json));
  } catch {
    return [];
  }
}

/**
 * Normalises a shopper-entered 8-character short order number (`#A1B2C3D4` or
 * `a1b2c3d4`) to its uppercase alphanumeric form, or returns null.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
export function normalizeShortOrderRef(value) {
  if (typeof value !== "string") return null;
  const match = /^#?([A-Za-z0-9]{8})$/.exec(value.trim());
  return match ? match[1].toUpperCase() : null;
}

/**
 * Derives the 8-character short order number from a Stripe Checkout Session id,
 * matching `assets/js/orders.js` and wrapped by `workers/routes/stripe-webhook.js`.
 */
export function shortOrderRef(sessionId) {
  const clean = String(sessionId || "").replace(/[^A-Za-z0-9]/g, "");
  return clean ? clean.slice(-8).toUpperCase() : "";
}

const ORDER_COLUMNS =
  "session_id, email_hash, created, amount_total, amount_subtotal, amount_discount, " +
  "discount_code, gift_card_applied, amount_shipping, amount_tax, currency, status, " +
  "line_items_json, tracking_url, shipped_at, delivery, pickup_market, is_gift_order, hide_prices, order_note";

function mapOrderRow(row) {
  if (!row) return null;
  let items;
  try {
    items = normalizeLineItems(JSON.parse(row.line_items_json || "[]"));
  } catch {
    items = [];
  }
  const hasBreakdown = row.amount_subtotal !== null && row.amount_subtotal !== undefined;
  return {
    sessionId: row.session_id,
    emailHash: row.email_hash,
    created: whole(row.created),
    placedAt: Math.floor(Number(row.created) / 1000) || null,
    amountTotalCents: whole(row.amount_total),
    amountSubtotalCents: hasBreakdown ? nullableWhole(row.amount_subtotal) : null,
    amountDiscountCents: hasBreakdown ? (nullableWhole(row.amount_discount) ?? 0) : null,
    discountCode: hasBreakdown ? sanitizeDiscountCode(row.discount_code) : null,
    giftCardAppliedCents: hasBreakdown ? (nullableWhole(row.gift_card_applied) ?? 0) : null,
    amountShippingCents: hasBreakdown ? (nullableWhole(row.amount_shipping) ?? 0) : null,
    amountTaxCents: hasBreakdown ? (nullableWhole(row.amount_tax) ?? 0) : null,
    currency: row.currency || "usd",
    status: row.status || "processing",
    trackingUrl: text(row.tracking_url, 500).trim() || null,
    shippedAt: row.shipped_at || null,
    delivery: normalizeDelivery(row.delivery),
    pickupMarket: normalizePickupMarket(row.pickup_market),
    isGiftOrder: Boolean(row.is_gift_order),
    hidePrices: Boolean(row.hide_prices),
    orderNote: normalizeOrderNote(row.order_note),
    items
  };
}

/**
 * Looks up a stored order row verifying that it belongs to `emailHash`,
 * hydrating normalized line items and returning both `status` and `trackingUrl`.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId Stripe Checkout Session id (`cs_...`)
 * @param {string} emailHash SHA-256 hex digest of normalized buyer email
 * @returns {Promise<object|null>}
 */
export async function findOrderForEmailHash(db, sessionId, emailHash) {
  const sid = text(sessionId, 255).trim();
  const hash = text(emailHash, 128).trim();
  if (!db || !sid || !hash) return null;
  const row = await db
    .prepare(
      "SELECT " + ORDER_COLUMNS + " FROM orders WHERE session_id = ? AND email_hash = ? LIMIT 1"
    )
    .bind(sid, hash)
    .first();
  return mapOrderRow(row);
}

/**
 * Looks up a stored order row by `session_id` alone. Used strictly after
 * verifying a scoped `gift_receipt` HMAC token bound to `session_id`.
 * Callers MUST strip prices and buyer hashes before returning any data to a
 * gift recipient.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId Stripe Checkout Session or PaymentIntent id
 * @returns {Promise<object|null>}
 */
export async function findOrderBySessionId(db, sessionId) {
  const sid = text(sessionId, 255).trim();
  if (!db || !sid) return null;
  const row = await db
    .prepare("SELECT " + ORDER_COLUMNS + " FROM orders WHERE session_id = ? LIMIT 1")
    .bind(sid)
    .first();
  return mapOrderRow(row);
}

/**
 * Resolves a shopper's 8-character short order number to a full Stripe Checkout
 * Session id using the `orders` table (`orders_email_hash` index). Orders by
 * `created DESC, session_id DESC` so if two orders for the same address ever
 * share an 8-character suffix, the newest match wins.
 *
 * @param {object} db D1 binding
 * @param {string} emailHash SHA-256 of the normalised buyer email
 * @param {string} shortRef 8-character order number (with or without `#`)
 * @returns {Promise<string|null>}
 */
export async function findSessionIdByShortRef(db, emailHash, shortRef) {
  const normalized = normalizeShortOrderRef(shortRef);
  const hash = String(emailHash || "");
  if (!db || !hash || !normalized) return null;
  const res = await db
    .prepare(
      "SELECT session_id FROM orders WHERE email_hash = ? ORDER BY created DESC, session_id DESC"
    )
    .bind(hash)
    .all();
  for (const row of (res && res.results) || []) {
    if (row && row.session_id && shortOrderRef(row.session_id) === normalized) {
      return row.session_id;
    }
  }
  return null;
}

/**
 * The customer's orders, newest first, in the shape /orders.html renders.
 *
 * @param {object} db D1 binding
 * @param {string} emailHash
 * @param {number} [limit] 1..MAX_ORDERS_LISTED
 * @returns {Promise<object[]>}
 */
export async function listOrders(db, emailHash, limit = MAX_ORDERS_LISTED) {
  const cap = Math.min(Math.max(Number(limit) || MAX_ORDERS_LISTED, 1), MAX_ORDERS_LISTED);
  const res = await db
    .prepare(
      "SELECT session_id, created, amount_total, amount_subtotal, amount_discount, discount_code, " +
        "gift_card_applied, amount_shipping, amount_tax, currency, status, line_items_json, " +
        "tracking_url, shipped_at, delivery, pickup_market, is_gift_order, hide_prices, order_note FROM orders " +
        "WHERE email_hash = ? ORDER BY created DESC, session_id DESC LIMIT ?"
    )
    .bind(String(emailHash || ""), cap)
    .all();
  return ((res && res.results) || []).map(mapListedOrder);
}

function escapeLike(s) {
  return s.replace(/[\\%_]/g, "\\$&");
}

function mapListedOrder(row) {
  let items;
  try {
    items = normalizeLineItems(JSON.parse(row.line_items_json || "[]"));
  } catch {
    items = [];
  }
  const hasBreakdown = row.amount_subtotal !== null && row.amount_subtotal !== undefined;
  return {
    sessionId: row.session_id,
    placedAt: Math.floor(Number(row.created) / 1000) || null,
    amountTotalCents: whole(row.amount_total),
    amountSubtotalCents: hasBreakdown ? nullableWhole(row.amount_subtotal) : null,
    amountDiscountCents: hasBreakdown ? (nullableWhole(row.amount_discount) ?? 0) : null,
    discountCode: hasBreakdown ? sanitizeDiscountCode(row.discount_code) : null,
    giftCardAppliedCents: hasBreakdown ? (nullableWhole(row.gift_card_applied) ?? 0) : null,
    amountShippingCents: hasBreakdown ? (nullableWhole(row.amount_shipping) ?? 0) : null,
    amountTaxCents: hasBreakdown ? (nullableWhole(row.amount_tax) ?? 0) : null,
    currency: row.currency || "usd",
    status: row.status || "processing",
    trackingUrl: row.tracking_url || null,
    shippedAt: row.shipped_at || null,
    delivery: normalizeDelivery(row.delivery),
    pickupMarket: normalizePickupMarket(row.pickup_market),
    isGiftOrder: Boolean(row.is_gift_order),
    hidePrices: Boolean(row.hide_prices),
    orderNote: normalizeOrderNote(row.order_note),
    items: items.map((line) => ({ ...line, reorderable: isLineReorderable(line) }))
  };
}

/**
 * Paginated, filtered order history reusing `orders_email_hash (email_hash, created)`.
 */
export async function queryOrders(
  db,
  emailHash,
  { limit = DEFAULT_ORDERS_PAGE_SIZE, offset = 0, status = "all", q = "" } = {}
) {
  const hash = String(emailHash || "");
  const cap = Math.min(
    Math.max(Math.floor(Number(limit) || DEFAULT_ORDERS_PAGE_SIZE), 1),
    MAX_ORDERS_LISTED
  );
  const off = Math.min(Math.max(Math.floor(Number(offset) || 0), 0), 10000);
  const statusKey = String(status || "all").toLowerCase();
  const statuses = Object.hasOwn(ORDER_STATUS_FILTERS, statusKey)
    ? ORDER_STATUS_FILTERS[statusKey]
    : null;
  const where = ["email_hash = ?"];
  const binds = [hash];
  if (statuses) {
    where.push(`status IN (${statuses.map(() => "?").join(", ")})`);
    binds.push(...statuses);
  }
  const cleanQ = String(q || "")
    .trim()
    .slice(0, 80)
    .toLowerCase();
  if (cleanQ) {
    const like = `%${escapeLike(cleanQ)}%`;
    const refQ = cleanQ.replace(/^#/, "");
    const refLike = `%${escapeLike(refQ)}%`;
    where.push(
      "(LOWER(line_items_json) LIKE ? ESCAPE '\\' OR LOWER(session_id) LIKE ? ESCAPE '\\' OR LOWER(REPLACE(session_id, '_', '')) LIKE ? ESCAPE '\\')"
    );
    binds.push(like, refLike, refLike);
  }
  const whereSql = where.join(" AND ");
  const [pageRes, countRes, statusRes] = await Promise.all([
    db
      .prepare(
        "SELECT session_id, created, amount_total, amount_subtotal, amount_discount, discount_code, " +
          "gift_card_applied, amount_shipping, amount_tax, currency, status, line_items_json, " +
          "tracking_url, shipped_at, delivery, pickup_market, is_gift_order, hide_prices, order_note FROM orders " +
          `WHERE ${whereSql} ORDER BY created DESC, session_id DESC LIMIT ? OFFSET ?`
      )
      .bind(...binds, cap, off)
      .all(),
    db
      .prepare(`SELECT COUNT(*) AS n FROM orders WHERE ${whereSql}`)
      .bind(...binds)
      .first(),
    db
      .prepare("SELECT status, COUNT(*) AS n FROM orders WHERE email_hash = ? GROUP BY status")
      .bind(hash)
      .all()
  ]);
  const orders = ((pageRes && pageRes.results) || []).map(mapListedOrder);
  const totalCount = Math.max(0, Number(countRes && countRes.n) || 0);
  const statusCounts = { all: 0, processing: 0, shipped: 0, delivered: 0, cancelled: 0 };
  for (const r of (statusRes && statusRes.results) || []) {
    const st = String((r && r.status) || "processing").toLowerCase();
    const n = Math.max(0, Number(r && r.n) || 0);
    statusCounts.all += n;
    for (const [bucket, list] of Object.entries(ORDER_STATUS_FILTERS)) {
      if (list && list.includes(st)) statusCounts[bucket] += n;
    }
  }
  const hasMore = off + orders.length < totalCount;
  return {
    orders,
    totalCount,
    totalAllCount: statusCounts.all,
    hasMore,
    nextOffset: hasMore ? off + orders.length : null,
    statusCounts
  };
}

/**
 * The address behind a hash, for the one thing that needs it (the points
 * balance, whose ledger is keyed by email). Read from `order_signals`, which
 * the retention layer already keeps for the email sequence -- so this module
 * never has to store the address itself.
 *
 * @returns {Promise<string|null>}
 */
export async function emailForHash(db, emailHash) {
  const hash = String(emailHash || "");
  if (!db || !hash) return null;
  const row = await db
    .prepare("SELECT email FROM order_signals WHERE email_hash = ? ORDER BY placed_at DESC LIMIT 1")
    .bind(hash)
    .first();
  if (row && row.email) return row.email;
  const refRow = await db
    .prepare("SELECT email FROM referral_codes WHERE email_hash = ? LIMIT 1")
    .bind(hash)
    .first();
  return (refRow && refRow.email) || null;
}

/**
 * Cron housekeeping: deletes expired 6-digit sign-in challenges from
 * `order_auth_codes` so unverified codes do not accumulate indefinitely.
 *
 * @param {object} db D1 binding
 * @param {number} [now] epoch ms
 * @returns {Promise<number>} rows deleted
 */
export async function sweepExpiredOrderAuthCodes(db, now = Date.now()) {
  const res = await db
    .prepare("DELETE FROM order_auth_codes WHERE expires_at <= ?")
    .bind(Math.floor(now / 1000))
    .run();
  return (res && res.meta && res.meta.changes) || 0;
}

/**
 * Batch version of emailForHash() for the admin fulfillment list: resolves all
 * distinct hashes in one D1 query instead of an N+1 loop.
 *
 * @param {object} db D1 binding
 * @param {string[]} hashes
 * @returns {Promise<Map<string, string>>} email_hash -> most recent email
 */
export async function emailsForHashes(db, hashes) {
  const map = new Map();
  const unique = Array.from(
    new Set((Array.isArray(hashes) ? hashes : []).map((h) => String(h || "")).filter(Boolean))
  );
  if (!db || unique.length === 0) return map;
  // SQLite allows up to 999 bind params; chunk conservatively at 80.
  const CHUNK = 80;
  for (let i = 0; i < unique.length; i += CHUNK) {
    const slice = unique.slice(i, i + CHUNK);
    const placeholders = slice.map(() => "?").join(", ");
    const res = await db
      .prepare(
        "SELECT email_hash, email, placed_at FROM order_signals WHERE email_hash IN (" +
          placeholders +
          ") ORDER BY placed_at DESC"
      )
      .bind(...slice)
      .all();
    for (const row of (res && res.results) || []) {
      if (row && row.email_hash && row.email && !map.has(row.email_hash)) {
        map.set(row.email_hash, row.email);
      }
    }
  }
  return map;
}

/**
 * Batched lookup of current shipment fields in `orders` keyed by
 * `payment_intent`, chunked at 80 parameters.
 *
 * @param {object} db
 * @param {string[]} paymentIntents
 * @returns {Promise<Map<string, {status: string, trackingUrl: string|null, shippedAt: string|null}>>}
 */
export async function findShipmentsByPaymentIntents(db, paymentIntents) {
  const map = new Map();
  const unique = Array.from(
    new Set(
      (Array.isArray(paymentIntents) ? paymentIntents : [])
        .map((id) => text(id, 255))
        .filter(Boolean)
    )
  );
  if (!db || unique.length === 0) return map;
  const CHUNK = 80;
  for (let i = 0; i < unique.length; i += CHUNK) {
    const slice = unique.slice(i, i + CHUNK);
    const placeholders = slice.map(() => "?").join(", ");
    const res = await db
      .prepare(
        "SELECT payment_intent, status, tracking_url, shipped_at FROM orders WHERE payment_intent IN (" +
          placeholders +
          ")"
      )
      .bind(...slice)
      .all();
    for (const row of (res && res.results) || []) {
      if (row && row.payment_intent && !map.has(row.payment_intent)) {
        map.set(row.payment_intent, {
          status: row.status ? String(row.status).trim().toLowerCase() : "",
          trackingUrl: row.tracking_url ? String(row.tracking_url) : null,
          shippedAt: row.shipped_at ? String(row.shipped_at) : null
        });
      }
    }
  }
  return map;
}
