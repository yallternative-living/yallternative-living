/**
 * @fileoverview POST /api/stripe-webhook -- the only place an order becomes
 * real.
 *
 * Replaces netlify/functions/fulfill-gift-card.js. Three findings shaped it:
 *
 * H-9 (a sub-step failure blocked everything). The old handler ran the
 * redemption rollover and the gift-card minting in ONE try: a rollover error
 * 500'd the whole webhook, Stripe retried forever, and codes the buyer had paid
 * for were never emailed. Each step now runs in its own try/catch and records
 * its failure; the handler still returns non-2xx at the end if anything failed,
 * so Stripe retries -- but the steps that DID work are not re-run for nothing,
 * because every one of them is idempotent.
 *
 * H-5 (refunds). The old code read `gift_card_*` metadata off the CHARGE, where
 * it has never existed, so no refund ever restored a balance; and it restored
 * the full applied amount on every delivery, so wiring it up would have minted
 * money. The session is found from the charge's payment_intent, restoration is
 * capped at what was actually refunded, and only the difference not already
 * restored for that charge is credited.
 *
 * Exactly-once (H-9 again). Stripe delivers at least once and retries for about
 * three days. `claimEvent` writes the event id to D1 with INSERT OR IGNORE
 * BEFORE any side effect: the first delivery gets the claim, every redelivery
 * gets an immediate 200 and does nothing. A handler that throws releases its
 * own claim so the retry can pick the work up again.
 *
 * PROMOTION CODES ARE NOT READ AT ALL. A gift card is a ledger row now, not a
 * Stripe coupon, so there is no rollover, no `session.discounts` inspection and
 * no `YALL-` promotion code to find. `allow_promotion_codes` on the hosted page
 * is for marketing codes only, and this file deliberately ignores them: a
 * marketing discount is Stripe's business, not the ledger's.
 */

import { ClientError, escapeHtml, json, oneLine, resolveSiteOrigin } from "./http.js";
import { readBoundedRequest } from "./photo-uploads.js";

const MAX_WEBHOOK_BYTES = 1024 * 1024;
import {
  buyerEmailOf,
  createTaxTransactionFromCalculation,
  deactivatePromotionCode,
  deleteCoupon,
  findSessionByPaymentIntent,
  resolveSessionPromoIds,
  stripeFetch,
  stripeGet
} from "./stripe.js";
import {
  balanceUpdateEmailBody,
  buyerEmailBody,
  deriveGiftCardCode,
  fromAddress,
  giftCardUnitsFrom,
  recipientEmailBody,
  refundEmailBody,
  sendEmail
} from "./gift-cards.js";
import {
  CANONICAL_ORDERS_EMAIL,
  emailLink,
  emailP,
  renderEmailButton,
  renderEmailList,
  renderEmailShell,
  renderQuoteWell
} from "./email-shell.js";
import { giftCardLedger, LedgerError } from "../state/gift-card-ledger.js";
import {
  commitPromoRedemption,
  countPromoRedemptions,
  extendPromoRedemption,
  releasePromoRedemption
} from "../state/promo-redemptions.js";
import { markRewardStatus } from "../state/loyalty.js";
import { markReferralRewardRedeemed } from "../state/referrals.js";
import {
  creditLoyaltyForOrder,
  retentionConfig,
  revokeLoyaltyForOrder,
  scheduleOrderSequence,
  scheduleRecoveryEmail
} from "./retention-emails.js";
import { attributeReferralForOrder, revokeReferralForOrder } from "./referrals.js";
import { hashEmail, recordOrder } from "../state/retention.js";
import {
  cancelScheduledGiftCardDeliveries,
  recordGiftCardDelivery
} from "../state/gift-card-deliveries.js";
import {
  cancelPendingOrderEmails,
  deriveOrderSubtotalCents,
  extractOrderTotals,
  findOrderByPaymentIntent,
  markOrderStatusByPaymentIntent,
  markRefunded,
  normalizeLineItems,
  recordOrderRow,
  shortOrderRef
} from "../state/orders.js";
import {
  decodeExpressItemsMetadata,
  deliveryKindOf,
  parseWorkshopIds
} from "../state/stripe-orders.js";
import { workshopIdOf } from "../state/tickets.js";
import {
  cancelAttendeesForSession,
  commitAttendeesForSession,
  extendPendingAttendees,
  getAttendeesForSession,
  releaseAttendeesForSession
} from "../state/workshop-attendees.js";
import { giftNoteLink, giftNotesOf } from "./gift-note.js";
import { loadOrderCatalog, productsNeedingChoice, sizeConfirmationEmail } from "./order-digest.js";
import { emailShipNotice } from "./ship-notice.js";
import {
  sendSubscriptionPaymentFailedEmail,
  sendSubscriptionRenewalNotice,
  sendSubscriptionWelcomeEmail
} from "./subscription-emails.js";
import {
  loadEvents,
  loadProductIndex,
  loadSiteSettings,
  normalizeLoyaltyConfig
} from "../state/site-data.js";
import { claimEvent, getEvent, markEventDone, releaseEvent } from "../state/webhook-events.js";
import { alertOwner, maskGiftCardCode } from "./alerts.js";
import { ensureSchema } from "../state/migrations.js";
import { ASYNC_PAYMENT_HOLD_MS, availableCounts } from "../state/inventory.js";
import { optionKey, unitFor, unitId } from "../state/stock-units.js";
import {
  getSubscriptionById,
  updateSubscriptionStatus,
  upsertSubscription
} from "../state/subscriptions.js";
import {
  commitInventoryForSession,
  holdForDelayedPayment,
  releaseInventoryForSession,
  restockInventoryForRefund,
  tellRegister
} from "./inventory.js";
import { buildOrderPaidPayload, sendToUmami } from "./analytics.js";
import { claimAnalyticsSend, ORDER_PAID, releaseAnalyticsSend } from "../state/analytics-sends.js";
import { hexToBytes, hmacVerify, importHmacKey } from "../state/crypto.js";

/** Stripe tolerates clock drift but nothing older than this, to block replay. */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

/** How long the owner's order copy waits on Stripe for the line items. */
export const OWNER_EMAIL_STRIPE_TIMEOUT_MS = 5000;
/** Pages of 100 line items read for it; the cart allows 50, so one suffices. */
const OWNER_EMAIL_LINE_ITEM_PAGES = 2;

const REPLY_TO = CANONICAL_ORDERS_EMAIL;

// Logged once per isolate when the optional D1 claim table is not bound.
let warnedNoStateDb = false;

/**
 * Verify the `Stripe-Signature` header and return the parsed event.
 *
 * Ported from the Netlify function, with Node's `crypto.timingSafeEqual`
 * replaced by WebCrypto's `subtle.verify` -- which compares the MAC internally
 * and in constant time, so there is no hand-rolled comparison to get wrong.
 *
 * Throws (never returns false) so the caller cannot accidentally treat a
 * refusal as a pass. The caller must NOT echo the reason: telling an
 * unauthenticated poster whether the header was missing, malformed, stale or
 * simply wrong is a free oracle for probing the verification.
 */
export async function verifyStripeSignature(rawBody, signatureHeader, secret, now = Date.now()) {
  if (!signatureHeader) throw new Error("Missing Stripe-Signature header");
  if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is not configured");

  let timestamp = null;
  const v1Signatures = [];
  for (const pair of String(signatureHeader).split(",")) {
    const idx = pair.indexOf("=");
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    if (key === "t") timestamp = value;
    if (key === "v1") v1Signatures.push(value);
  }
  if (!timestamp || !v1Signatures.length) throw new Error("Malformed Stripe-Signature header");

  const age = Math.abs(Math.floor(now / 1000) - Number(timestamp));
  if (!Number.isFinite(age) || age > WEBHOOK_TOLERANCE_SECONDS) {
    throw new Error("Webhook timestamp outside tolerance -- possible replay");
  }

  const key = await importHmacKey(String(secret), ["verify"]);
  const signed = new TextEncoder().encode(`${timestamp}.${rawBody}`);

  let ok = false;
  for (const candidate of v1Signatures.slice(0, 5)) {
    const bytes = hexToBytes(candidate);
    if (!bytes) continue;
    // No early break: every candidate costs the same work either way.
    if (await hmacVerify(key, bytes, signed)) ok = true;
  }
  if (!ok) throw new Error("Signature mismatch");

  return JSON.parse(rawBody);
}

/* ------------------------------------------------------------- handlers */

/**
 * A gift order gets the owner an email with the signed link to the printable
 * gift note (routes/gift-note.js). Nothing is sent when the order carries no
 * gift text, and nothing can be signed without MAGIC_LINK_SECRET -- in that
 * case the note is still readable on the order in Stripe.
 */
export async function emailGiftNoteLink(session, env) {
  const notes = giftNotesOf(session);
  if (!notes.length) return null;
  if (!env || !env.MAGIC_LINK_SECRET) {
    console.error("gift-note: MAGIC_LINK_SECRET is not set; no print link emailed for", session.id);
    return { skipped: "no-secret" };
  }
  const metadata = (session && session.metadata) || {};
  const hasGiftWrap = metadata.gift_wrap === "true";
  const hidePrices =
    metadata.hide_prices === "true" ||
    (metadata.is_gift_order === "true" && metadata.hide_prices !== "false");
  const hasNoteText = notes.some((n) => Boolean(n && n.message));
  const to = env.ORDER_NOTIFY_EMAIL || env.RESTOCK_NOTIFY_EMAIL || REPLY_TO;
  const siteOrigin = resolveSiteOrigin(env);
  const link = await giftNoteLink(env.MAGIC_LINK_SECRET, session.id, siteOrigin);
  const count = notes.length;
  const subject = `Gift note to print -- order ${session.id}`;
  const intro = hasNoteText
    ? `A gift order just came through with ${count} ${count === 1 ? "note" : "notes"} to print.`
    : `A gift order just came through with a price-free gift receipt to print (no custom note).`;
  const flagsText = [
    hasGiftWrap ? "Gift wrap: YES -- wrap this order before packing." : "",
    hidePrices ? "Packing slip: HIDE PRICES -- include the price-free gift slip." : ""
  ]
    .filter(Boolean)
    .join("\n");
  const text =
    `${intro}\n\n` +
    (flagsText ? `${flagsText}\n\n` : "") +
    `Open this link, press Print, and slip the card into the parcel:\n${link}\n\n` +
    `The link works for six months and can be printed more than once. The gift details are also on the order in Stripe.`;
  const flagBadgesHtml = renderGiftBadgesHtml(hasGiftWrap, hidePrices);
  const html = renderEmailShell({
    preheader: `Printable gift slip ready for order ${session.id}.`,
    heading: `Gift note to print`,
    bodyHtml:
      emailP(intro) +
      (flagBadgesHtml ? `<p style="margin:6px 0 12px;">${flagBadgesHtml}</p>` : "") +
      renderEmailButton(link, "Open the printable gift note") +
      emailP(
        "Press Print and slip the card into the parcel. The link works for six months and can be printed more than once. The gift details are also on the order in Stripe.",
        { muted: true, margin: "0" }
      ),
    footerHtml: `Order ${escapeHtml(session.id)} &middot; Y&#39;allternative Living`
  });
  await sendEmail(
    env,
    { from: fromAddress(env), to, reply_to: REPLY_TO, subject, text, html },
    `gift-note-email-${session.id}`
  );
  return { emailed: to, notes: count };
}

/**
 * A bundle or a build-your-own box can contain something that comes in more
 * than one size or scent. Plain products, gift sets, and build-your-own boxes
 * can all record variant choices in checkout.js (via findVariantOption,
 * resolveBundleVariantChoices, and resolveBoxVariantChoices), so this only
 * asks when a line still lacks a recorded choice. Left alone that becomes a
 * guess at the bench, or a DM days later. This asks, once, while the order is
 * fresh.
 *
 * Transactional -- a question about an order already paid for -- so there is
 * deliberately no unsubscribe link and no suppression check: it is not
 * marketing, and someone who unsubscribed from the newsletter still needs to
 * be asked what size they want.
 *
 * Sends NOTHING for a plain order, for an order whose bundle contents have no
 * variants at all, or when the catalogue is unreachable (an empty index yields
 * an empty list). `size-confirm-<session>` is the Resend idempotency key, so a
 * redelivered webhook asks once.
 */
export async function emailSizeConfirmation(session, env, ctx) {
  const catalog = await loadOrderCatalog(env, ctx);
  const pending = productsNeedingChoice(session, catalog);
  if (!pending.length) return null;
  const to = buyerEmailOf(session);
  if (!to) return { skipped: "no-buyer-email" };

  const site = await loadSiteSettings(env, ctx);
  const automations =
    (site.automations && typeof site.automations === "object" && site.automations) || {};
  const body = sizeConfirmationEmail(pending, automations.sizeConfirmationIntro);
  const delivery = await sendEmail(
    env,
    { from: fromAddress(env), to, reply_to: REPLY_TO, ...body },
    `size-confirm-${session.id}`
  );
  return { emailed: to, products: pending.map((p) => p.id), ok: delivery.ok };
}

/* ---------------------------------------------------- the owner's order copy */

/** Order money is paid or covered by a gift card; both need packing. */
function isFulfillable(session) {
  return session.payment_status === "paid" || session.payment_status === "no_payment_required";
}

/**
 * "$30" for whole dollars, "$12.34" when there are cents -- the same rule every
 * price on the site follows (main.js formatMoney, gift-card-balance.js).
 */
function dollars(cents) {
  const n = Math.round(Number(cents) || 0);
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  return abs % 100 === 0 ? `${sign}$${abs / 100}` : `${sign}$${(abs / 100).toFixed(2)}`;
}

/**
 * A free-text block, every line quoted. The message is printed verbatim, but a
 * line that reads "Ship to:" inside it is visibly the buyer's words, never the
 * real address block.
 */
function quoted(value) {
  return String(value === null || value === undefined ? "" : value)
    .split(/\r\n|\r|\n/)
    .map((line) => `  > ${line}`)
    .join("\n");
}

/**
 * The session's line items, and whether there are more than were read.
 *
 * Stripe hands the webhook a session WITHOUT them. `expand[]=line_items` on
 * the session returns ten and a `has_more`, and the cart allows fifty
 * (checkout.js MAX_LINE_ITEMS), so the list endpoint is read in pages of 100
 * instead. A session that arrives with them already expanded (the daily
 * digest's list call) is used as-is.
 *
 * One AbortSignal.timeout() deadline covers every page, as the analytics send has.
 * The webhook is not waiting on this -- it runs behind ctx.waitUntil -- but a
 * Stripe that never answers must not hold the isolate open either.
 *
 * @returns {Promise<{items: Array|null, truncated: boolean, transient?: boolean}>}
 *   null items when nothing could be read (`transient` when Stripe could not
 *   be reached rather than answered); the caller still sends, and says so.
 */
const lineItemsMemo = new WeakMap();

async function lineItemsFor(session, env) {
  const own = session.line_items;
  if (own && Array.isArray(own.data)) return { items: own.data, truncated: own.has_more === true };
  if (!env.STRIPE_SECRET_KEY || typeof session.id !== "string") {
    return { items: null, truncated: false };
  }
  // Three steps read the lines of one session (the order history, the owner's
  // copy, and the buyer confirmation); sharing the in-flight promise means one
  // Stripe call serves all of them even when the emails run concurrently.
  if (lineItemsMemo.has(session)) return lineItemsMemo.get(session);
  const pending = fetchLineItems(session, env).then((result) => {
    if (!result.items) lineItemsMemo.delete(session);
    return result;
  });
  lineItemsMemo.set(session, pending);
  return pending;
}

async function fetchLineItems(session, env) {
  const signal = AbortSignal.timeout(OWNER_EMAIL_STRIPE_TIMEOUT_MS);
  const items = [];
  // `transient`: Stripe could not be asked (network, timeout, 5xx, 429) as
  // opposed to Stripe answering that there is nothing to read (a 4xx). Only
  // the first is worth a redelivery (persistOrder).
  let transient = false;
  const partial = () => ({
    items: items.length ? items : null,
    truncated: items.length > 0,
    transient
  });
  try {
    let startingAfter = null;
    for (let page = 0; page < OWNER_EMAIL_LINE_ITEM_PAGES; page++) {
      // `data.price.product` carries the yl_* metadata checkout.js writes per
      // line, which is how the order history knows what to put back in the cart.
      const params = new URLSearchParams({ limit: "100", "expand[]": "data.price.product" });
      if (startingAfter) params.set("starting_after", startingAfter);
      const res = await stripeFetch(
        env,
        `/checkout/sessions/${encodeURIComponent(session.id)}/line_items?${params}`,
        { signal }
      );
      if (!res || !res.ok) {
        transient = !res || res.status === 429 || Number(res.status) >= 500;
        return partial();
      }
      const list = await res.json();
      const data = list && Array.isArray(list.data) ? list.data : [];
      items.push(...data);
      if (!list || list.has_more !== true || !data.length) return { items, truncated: false };
      startingAfter = data[data.length - 1].id;
    }
    return { items, truncated: true };
  } catch (err) {
    const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError");
    console.warn(
      "Non-fatal: could not read the line items for",
      session.id,
      timedOut ? "(timed out)" : err && err.message
    );
    transient = true;
    return partial();
  }
}

/**
 * One row per Stripe line: quantity, the label checkout.js wrote (which
 * already carries a chosen size or scent, "Tank Top (M)"), the unit price and
 * the line total BEFORE discounts -- discounts are shown once, on the order.
 */
function describeLineItems(items) {
  return items.map((item) => {
    const rawQty = Number(item && item.quantity);
    const qty = Number.isFinite(rawQty) && rawQty > 0 ? Math.round(rawQty) : 1;
    const label =
      oneLine((item && item.description) || (item && item.price && item.price.nickname)) ||
      "(unnamed line)";
    const subtotal = Number(item && item.amount_subtotal);
    const lineCents = Number.isFinite(subtotal) ? subtotal : Number(item && item.amount_total);
    const unit = Number(item && item.price && item.price.unit_amount);
    const unitCents = Number.isFinite(unit)
      ? unit
      : Number.isFinite(lineCents)
        ? Math.round(lineCents / qty)
        : NaN;
    return { qty, label, unitCents, lineCents };
  });
}

/**
 * What is inside a build-your-own box (`custom_box_N`) and what was chosen
 * inside a gift set (`gift_set_N`) -- both live only in session metadata,
 * because each is one Stripe line. In line order, so box 10 follows box 9.
 */
export function contentsOf(session) {
  const metadata = session.metadata || {};
  return Object.keys(metadata)
    .map((key) => /^(custom_box|gift_set)_(\d+)$/.exec(key))
    .filter(Boolean)
    .sort((a, b) => a[1].localeCompare(b[1]) || Number(a[2]) - Number(b[2]))
    .map((m) => ({ kind: m[1], n: m[2], value: oneLine(metadata[m[0]]) }))
    .filter((row) => row.value)
    .map((row) => {
      if (row.kind !== "custom_box") return `Set choices: ${row.value}`;
      // The scent/size picked for a box member (checkout.js, 2026-12).
      const picked = oneLine(metadata[`custom_box_${row.n}_choices`]);
      return `Box ${row.n} contents: ${row.value}` + (picked ? ` | choices: ${picked}` : "");
    });
}

/**
 * Every gift note on the order, for the owner's copy.
 *
 * Wider than gift-note.js's `giftNotesOf`, on purpose: that one feeds a
 * printed card, so it trims a recipient to the part before the "@" and skips
 * a card with no message. This is the fulfilment email, so it carries the
 * recipient address in full and lists a card that has a recipient or sender
 * but no message text -- a gift field is a gift field.
 */
function giftNoteRowsOf(session) {
  const metadata = session.metadata || {};
  const rows = [];
  const orderMessage = String(metadata.gift_message || "").trim();
  if (metadata.is_gift_order === "true" && orderMessage) {
    rows.push({ recipient: "", sender: "", message: orderMessage });
  }
  const prefixes = new Set();
  for (const key of Object.keys(metadata)) {
    const m = /^(gift_card_\d+)_(recipient|sender|message)$/.exec(key);
    if (m) prefixes.add(m[1]);
  }
  for (const prefix of Array.from(prefixes).sort()) {
    const row = {
      recipient: oneLine(metadata[`${prefix}_recipient`]),
      sender: oneLine(metadata[`${prefix}_sender`]),
      message: String(metadata[`${prefix}_message`] || "").trim()
    };
    if (row.recipient || row.sender || row.message) rows.push(row);
  }
  return rows;
}

/**
 * The address Checkout COLLECTED FOR SHIPPING, as lines, or none. Stripe moved
 * it to `collected_information.shipping_details`; older sessions carry the
 * top-level `shipping_details`. Both are read. The billing address under
 * `customer_details` is deliberately NOT a fallback: checkout.js only asks
 * for a shipping address when there is something to ship, so a digital
 * (all-gift-card) order has none, and printing the card's billing address
 * under "Ship to" would send the owner to the post office with nothing.
 */
function shipToLinesOf(session) {
  const collected =
    (session.collected_information && session.collected_information.shipping_details) || null;
  const details = collected || session.shipping_details || null;
  const address = details && details.address;
  if (!address) return [];
  const cityLine =
    [address.city, address.state].filter(Boolean).join(", ") +
    (address.postal_code ? ` ${address.postal_code}` : "");
  return [details.name, address.line1, address.line2, cityLine, address.country]
    .map(oneLine)
    .filter(Boolean);
}

function paymentIntentIdOf(session) {
  const intent = session.payment_intent;
  return typeof intent === "string"
    ? intent
    : intent && typeof intent === "object"
      ? intent.id
      : "";
}

/** "Sep 3, 2026, 2:15 PM ET" -- the shop's own clock. */
function placedAtOf(session) {
  const created = Number(session.created);
  if (!Number.isFinite(created) || created <= 0) return "";
  const date = new Date(created * 1000);
  try {
    return `${date.toLocaleString("en-US", {
      timeZone: "America/New_York",
      dateStyle: "medium",
      timeStyle: "short"
    })} ET`;
  } catch {
    return date.toISOString();
  }
}

/**
 * The owner's copy of one order: plain text is the real one, the HTML mirrors
 * it. Exported so the suites can look at the body without a fetch stub.
 *
 * @param {object} session      the Checkout Session off the event
 * @param {Array|null} items    line items, or null when Stripe could not be read
 * @param {{truncated?: boolean, giftNoteEmailed?: boolean}} [opts]
 *   `truncated`: Stripe had more lines than were read; `giftNoteEmailed`: the
 *   "Gift note to print" email went out for this order, so it can be pointed at
 */
function renderGiftBadgesHtml(hasGiftWrap, hidePrices) {
  const pillStyle =
    "display:inline-block;margin:0 6px 8px 0;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:700;letter-spacing:0.04em;";
  return [
    hasGiftWrap
      ? `<span style="${pillStyle}background:#7f4a13;color:#ffffff;">GIFT WRAP</span>`
      : "",
    hidePrices
      ? `<span style="${pillStyle}background:#f1e9d8;border:1px solid #b58c55;color:#4a2b09;">HIDE PRICES</span>`
      : ""
  ]
    .filter(Boolean)
    .join("");
}

function extractOrderEmailSummary(session, isBuyer, hasWorkshop) {
  const s = session || {};
  const metadata = s.metadata || {};
  const extracted = extractOrderTotals(s);
  const totalCents = Number(s.amount_total);
  const giftCardCents = extracted.giftCardAppliedCents;
  const discountCents = extracted.amountDiscountCents;
  const shippingCents = extracted.amountShippingCents;
  const taxCents = extracted.amountTaxCents;
  const discountCode = extracted.discountCode || "";
  const pickupMarket = oneLine(metadata.pickup_market);
  const shipTo = pickupMarket ? [] : shipToLinesOf(s);
  const noShip = !pickupMarket && !shipTo.length && !(shippingCents > 0);
  const isWorkshopOnly = isBuyer ? noShip && hasWorkshop : deliveryKindOf(s) === "workshop";
  const isDigital = isBuyer ? noShip && !hasWorkshop : noShip && !isWorkshopOnly;
  const notes = giftNoteRowsOf(s);
  const buyerName = oneLine(s.customer_details && s.customer_details.name);
  const total = Number.isFinite(totalCents) ? dollars(totalCents) : "";

  const moneyRows = [];
  if (extracted.amountSubtotalCents !== null) {
    moneyRows.push(["Subtotal", dollars(extracted.amountSubtotalCents)]);
  }
  if (discountCents > 0) {
    moneyRows.push([
      "Discount",
      `-${dollars(discountCents)}${discountCode ? ` (${discountCode})` : ""}`
    ]);
  }
  if (giftCardCents > 0) {
    moneyRows.push(["Gift card", `-${dollars(giftCardCents)}${isBuyer ? "" : " applied"}`]);
  }
  if (!pickupMarket && !isDigital && (!isBuyer || !isWorkshopOnly)) {
    moneyRows.push(["Shipping", shippingCents > 0 ? dollars(shippingCents) : "Free"]);
  }
  if (taxCents > 0) moneyRows.push(["Tax", dollars(taxCents)]);
  if (total) {
    moneyRows.push([
      isBuyer ? "Total paid" : "Total",
      isBuyer && totalCents === 0 && giftCardCents > 0 ? "$0 (covered by gift card)" : total
    ]);
  }

  return {
    metadata,
    totalCents,
    pickupMarket,
    shipTo,
    isWorkshopOnly,
    isDigital,
    notes,
    buyerName,
    total,
    moneyRows
  };
}

function renderMoneyTableHtml(moneyRows, isBuyer) {
  const padY = isBuyer ? 3 : 2;
  const totalLabel = isBuyer ? "Total paid" : "Total";
  return (
    `<table role="presentation" class="yl-body" style="margin:${isBuyer ? "0 0 18px" : "14px 0"};border-collapse:collapse;font-size:14px;color:#221a14;">` +
    moneyRows
      .map(
        ([label, value]) =>
          `<tr><td class="yl-muted" style="padding:${padY}px ${isBuyer ? 16 : 12}px ${padY}px 0;color:#5b4d3d;">${escapeHtml(label)}</td>` +
          `<td style="padding:${padY}px 0;${label === totalLabel ? `font-weight:${isBuyer ? 700 : "bold"};` : ""}">${escapeHtml(value)}</td></tr>`
      )
      .join("") +
    "</table>"
  );
}

function renderWorkshopRosterBlock(attendees, buyerName, buyerEmail, isOwner) {
  if (!Array.isArray(attendees) || !attendees.length) return { textLines: [], html: "" };
  const multipleWorkshops =
    new Set(attendees.map((a) => a && a.workshop_id).filter(Boolean)).size > 1;
  const textLines = [];
  const htmlItems = [];
  for (const row of attendees) {
    if (!row || typeof row !== "object") continue;
    const seatNum = (Number(row.seat_index) || 0) + 1;
    const isBuyer = Number(row.use_buyer) === 1 || row.use_buyer === true;
    const rawName = oneLine(row.attendee_name || (isBuyer ? buyerName : ""));
    const displayName = rawName || (isBuyer ? "Buyer" : `Guest ${seatNum}`);
    const rawEmail = oneLine(row.attendee_email || (isBuyer ? buyerEmail : ""));
    const allergy = oneLine(row.allergy_notes || "");
    const wsPrefix = multipleWorkshops && row.workshop_id ? `[${oneLine(row.workshop_id)}] ` : "";

    const emailNoteText = rawEmail
      ? ` <${rawEmail}>`
      : isOwner && !isBuyer
        ? " (no guest email)"
        : "";
    const buyerTagText = isOwner && isBuyer ? " (buyer)" : "";
    const allergyText = allergy
      ? isOwner
        ? ` | Allergies: ${allergy}`
        : " | Allergy/dietary notes recorded for workshop host"
      : "";
    textLines.push(
      `  ${wsPrefix}Seat ${seatNum}: ${displayName}${buyerTagText}${emailNoteText}${allergyText}`
    );

    const emailHtml = rawEmail
      ? ` <span class="yl-muted" style="color:#5b4d3d;">&lt;${escapeHtml(rawEmail)}&gt;</span>`
      : isOwner && !isBuyer
        ? ' <span class="yl-muted" style="color:#5b4d3d;">(no guest email)</span>'
        : "";
    const buyerTagHtml =
      isOwner && isBuyer ? ' <span class="yl-muted" style="color:#5b4d3d;">(buyer)</span>' : "";
    const allergyHtml = allergy
      ? isOwner
        ? `<br><span style="color:#8a2f1c;font-weight:600;">Allergies:</span> ${escapeHtml(allergy)}`
        : `<br><span class="yl-muted" style="color:#5b4d3d;">Allergy/dietary notes recorded for workshop host</span>`
      : "";
    htmlItems.push(
      `<li style="margin:0 0 6px;"><strong>${escapeHtml(wsPrefix)}Seat ${seatNum}:</strong> ${escapeHtml(displayName)}${buyerTagHtml}${emailHtml}${allergyHtml}</li>`
    );
  }
  const heading = isOwner ? "Workshop attendee roster" : "Registered attendees";
  const html = isOwner
    ? `<h2 class="yl-heading" style="font-family:Georgia,&#39;Times New Roman&#39;,serif;font-size:16px;font-weight:400;margin:18px 0 6px;color:#221a14;">${heading}</h2>` +
      renderEmailList(htmlItems.join(""), "0 0 12px", 14)
    : emailP(`<strong>${heading}:</strong>`, { margin: "0 0 6px" }) +
      renderEmailList(htmlItems.join(""), "0 0 14px", 14);
  return { textLines, html };
}

export function ownerOrderEmail(session, items, opts = {}) {
  const {
    metadata,
    totalCents,
    pickupMarket,
    shipTo,
    isWorkshopOnly,
    isDigital,
    notes,
    buyerName,
    total,
    moneyRows
  } = extractOrderEmailSummary(session, false);
  const lines = Array.isArray(items) ? describeLineItems(items) : null;
  const truncated = opts.truncated === true;
  const pickupRejected = metadata.pickup_market_rejected === "true";
  const contents = contentsOf(session);
  const hasGiftWrap = metadata.gift_wrap === "true";
  const hidePrices =
    metadata.hide_prices === "true" ||
    (metadata.is_gift_order === "true" && metadata.hide_prices !== "false");
  const isGift = metadata.is_gift_order === "true" || hasGiftWrap || notes.length > 0;
  const orderNote = String(metadata.order_note || "").trim();
  const buyerEmail = oneLine(buyerEmailOf(session));
  const paymentIntentId = paymentIntentIdOf(session);
  const dashboardLink = paymentIntentId
    ? `https://dashboard.stripe.com/payments/${encodeURIComponent(paymentIntentId)}`
    : "";
  const placedAt = placedAtOf(session);

  const lead = lines && lines.length ? `${lines[0].qty}× ${lines[0].label}` : `order ${session.id}`;
  // "+N more" only when N is known: a truncated read says "more" and no number.
  const more = truncated ? " +more" : lines && lines.length > 1 ? ` +${lines.length - 1} more` : "";
  const headline =
    Number.isFinite(totalCents) && totalCents === 0
      ? "New order (paid by gift card)"
      : `New order${total ? ` ${total}` : ""}`;
  const subject = `${headline} -- ${lead}${more}`;

  const lineText = (line) =>
    `  ${line.qty}× ${line.label}` +
    (Number.isFinite(line.lineCents)
      ? ` -- ${dollars(line.unitCents)} each, ${dollars(line.lineCents)}`
      : "");
  const pad = (label) => `${label}:`.padEnd(11);
  const MORE_LINES = "... and more lines -- see the Stripe Dashboard";
  const NO_LINES = "(Line items could not be read from Stripe -- open the order for them.)";
  const PICKUP_REJECTED =
    "Buyer asked for a market pick-up that did not match the calendar -- this order ships.";
  const DIGITAL = "Digital delivery -- no shipping";
  const WORKSHOP = "In-person workshop -- seat reserved, no shipping";
  const NO_ADDRESS = "(no address on the session -- see Stripe)";
  const PRINT_POINTER = 'A printable copy is in the "Gift note to print" email.';

  const attendees = Array.isArray(opts.attendees) ? opts.attendees : [];
  const roster = renderWorkshopRosterBlock(attendees, buyerName, buyerEmail, true);

  const textParts = [`New order${placedAt ? ` -- ${placedAt}` : ""}`, ""];
  if (lines) textParts.push(...lines.map(lineText));
  else textParts.push(`  ${NO_LINES}`);
  if (truncated) textParts.push(`  ${MORE_LINES}`);
  textParts.push(...contents.map((row) => `  ${row}`));
  if (roster.textLines.length) {
    textParts.push("", "Workshop attendee roster:", ...roster.textLines);
  }
  textParts.push("", ...moneyRows.map(([label, value]) => `${pad(label)} ${value}`), "");
  textParts.push(
    `Buyer: ${[buyerName, buyerEmail ? `<${buyerEmail}>` : ""].filter(Boolean).join(" ") || "(no details)"}`
  );
  if (isGift) {
    textParts.push("", "Gift note");
    if (hasGiftWrap) textParts.push("  [GIFT WRAP] Gift wrapping purchased");
    if (hidePrices) textParts.push("  [HIDE PRICES] Omit prices from packing slip");
    if (!notes.length) textParts.push("  Marked as a gift -- no note text.");
    notes.forEach((note, i) => {
      if (i) textParts.push("");
      if (note.recipient) textParts.push(`  To: ${note.recipient}`);
      if (note.sender) textParts.push(`  From: ${note.sender}`);
      if (note.message) textParts.push(quoted(note.message));
    });
    if (opts.giftNoteEmailed) textParts.push(`  (${PRINT_POINTER})`);
  }
  if (orderNote) {
    textParts.push("", "Order note", quoted(orderNote));
  }
  textParts.push("");
  if (pickupRejected) textParts.push(PICKUP_REJECTED);
  if (pickupMarket) textParts.push(`Local pick-up at ${pickupMarket}`);
  else if (shipTo.length) textParts.push("Ship to:", ...shipTo.map((part) => `  ${part}`));
  else if (isWorkshopOnly) textParts.push(WORKSHOP);
  else if (isDigital) textParts.push(DIGITAL);
  else textParts.push(`Ship to: ${NO_ADDRESS}`);
  textParts.push("");
  if (dashboardLink) textParts.push(`Stripe: ${dashboardLink}`);
  textParts.push(`Session: ${session.id}`);
  const text = textParts.join("\n") + "\n";

  const p = (body, style) =>
    `<p class="yl-body" style="margin:6px 0;font-size:14px;line-height:1.55;color:#221a14;${style || ""}">${body}</p>`;
  const h2 = (label) =>
    `<h2 class="yl-heading" style="font-family:Georgia,&#39;Times New Roman&#39;,serif;font-size:16px;font-weight:400;margin:18px 0 6px;color:#221a14;">${label}</h2>`;
  const htmlLines = lines
    ? lines
        .map(
          (line) =>
            `<li style="margin:0 0 4px;">${escapeHtml(`${line.qty}× ${line.label}`)}` +
            (Number.isFinite(line.lineCents)
              ? ` <span class="yl-muted" style="color:#5b4d3d;">-- ${escapeHtml(dollars(line.unitCents))} each, ${escapeHtml(dollars(line.lineCents))}</span>`
              : "") +
            "</li>"
        )
        .join("")
    : `<li>${escapeHtml(NO_LINES)}</li>`;
  const htmlMore = truncated ? `<li>${escapeHtml(MORE_LINES)}</li>` : "";
  const htmlContents = contents.map((row) => `<li>${escapeHtml(row)}</li>`).join("");
  const htmlMoneyTable = renderMoneyTableHtml(moneyRows, false);
  const htmlGiftBadges = renderGiftBadgesHtml(hasGiftWrap, hidePrices);
  const htmlGift = isGift
    ? h2("Gift note") +
      (htmlGiftBadges ? `<p style="margin:4px 0 8px;">${htmlGiftBadges}</p>` : "") +
      (notes.length
        ? notes
            .map(
              (note) =>
                '<div class="yl-well" style="margin:0 0 10px;padding:12px 16px;background-color:#f1e9d8;border:1px solid #d8cbb4;border-radius:6px;">' +
                (note.recipient ? p(`<strong>To:</strong> ${escapeHtml(note.recipient)}`) : "") +
                (note.sender ? p(`<strong>From:</strong> ${escapeHtml(note.sender)}`) : "") +
                (note.message ? p(escapeHtml(note.message), "white-space:pre-wrap;") : "") +
                "</div>"
            )
            .join("")
        : p("Marked as a gift -- no note text.")) +
      (opts.giftNoteEmailed
        ? emailP(escapeHtml(PRINT_POINTER), { muted: true, margin: "6px 0" })
        : "")
    : "";
  const htmlOrderNote = orderNote
    ? h2("Order note") +
      '<div class="yl-well" style="margin:0 0 10px;padding:12px 16px;background-color:#f1e9d8;border:1px solid #d8cbb4;border-radius:6px;">' +
      p(escapeHtml(orderNote), "white-space:pre-wrap;") +
      "</div>"
    : "";
  const htmlShip =
    (pickupRejected
      ? `<p class="yl-alert" style="margin:8px 0;font-size:14px;color:#8a2f1c;">${escapeHtml(PICKUP_REJECTED)}</p>`
      : "") +
    (pickupMarket
      ? p(`<strong>Local pick-up at</strong> ${escapeHtml(pickupMarket)}`)
      : shipTo.length
        ? h2("Ship to") + p(shipTo.map((part) => escapeHtml(part)).join("<br>"))
        : isWorkshopOnly
          ? p(`<strong>${escapeHtml(WORKSHOP)}</strong>`)
          : isDigital
            ? p(`<strong>${escapeHtml(DIGITAL)}</strong>`)
            : p(`<strong>Ship to:</strong> ${escapeHtml(NO_ADDRESS)}`));

  const bodyHtml =
    (placedAt ? emailP(escapeHtml(placedAt), { muted: true, margin: "0 0 14px" }) : "") +
    renderEmailList(`${htmlLines}${htmlMore}${htmlContents}`) +
    roster.html +
    htmlMoneyTable +
    p(
      `<strong>Buyer:</strong> ${escapeHtml(buyerName || "(no name)")}` +
        (buyerEmail
          ? ` &lt;${emailLink(`mailto:${encodeURIComponent(buyerEmail)}`, buyerEmail)}&gt;`
          : "")
    ) +
    htmlGift +
    htmlOrderNote +
    htmlShip +
    (dashboardLink ? renderEmailButton(dashboardLink, "Open the payment in Stripe") : "") +
    emailP(`Session: ${escapeHtml(session.id)}`, { muted: true, margin: "12px 0 0" });

  const html = renderEmailShell({
    preheader: subject,
    heading: subject,
    bodyHtml,
    footerHtml: "Fulfilment copy &middot; Y&#39;allternative Living, Landrum, SC"
  });

  return { subject, text, html };
}

/**
 * The deferred half of emailOwnerOrderNotice: the switch, the line items, the
 * send. NEVER REJECTS -- every failure is logged and becomes an outcome,
 * because this runs behind ctx.waitUntil where nothing would catch it.
 */
async function sendOwnerOrderNotice(session, env, ctx, to) {
  try {
    const site = await loadSiteSettings(env, ctx);
    if (site.enableOrderEmails === false) return { skipped: "disabled" };
    const { items, truncated } = await lineItemsFor(session, env);
    const attendees =
      env.STATE_DB && workshopIdsFromOrder(session, items).length > 0
        ? await getAttendeesForSession(env.STATE_DB, session.id).catch(() => [])
        : [];
    const body = ownerOrderEmail(session, items, {
      truncated,
      attendees,
      // The same condition emailGiftNoteLink sends on: note TEXT, and a secret
      // to sign the link with. A recipient or sender alone gets no print email.
      giftNoteEmailed: giftNotesOf(session).length > 0 && Boolean(env.MAGIC_LINK_SECRET)
    });
    const delivery = await sendEmail(
      env,
      { from: fromAddress(env), to, reply_to: REPLY_TO, ...body },
      `owner-order-email-${session.id}`
    );
    if (!delivery.ok) {
      console.warn(
        `Non-fatal: Resend refused the owner copy of ${session.id} (${delivery.status})`
      );
    }
    return { emailed: to, ok: delivery.ok, lines: items ? items.length : null };
  } catch (err) {
    console.warn("Non-fatal: owner order email failed:", err && err.message);
    return { emailed: to, ok: false };
  }
}

/**
 * Every paid order gets the owner one email with what the bench needs: each
 * line with its quantity, size or scent and price, what was discounted, what
 * shipping cost, the total, the buyer, the gift note itself, the FULL shipping
 * address (or the pick-up market, or "digital delivery"), and the payment in
 * the Stripe Dashboard. The public order-status route and the daily digest
 * stop at city and state on purpose; this is the fulfilment copy, and it goes
 * to the shop inbox only.
 *
 * OFF THE MONEY PATH, like reportRevenue: the checks that need nothing from
 * the network run here, and everything else -- the CMS switch, the line-item
 * read, the send -- is handed to ctx.waitUntil, so Stripe gets its 200 as fast
 * as it did before this email existed and a slow Stripe or Resend can neither
 * delay nor fail the webhook. sendOwnerOrderNotice never rejects; a refusal is
 * logged and swallowed, like the buyer's backup copy of a gift card. The owner
 * also has Stripe's own merchant notice, so a lost courtesy email is not worth
 * replaying the money path for. `owner-order-email-<session>` is the Resend
 * idempotency key, so a redelivered event sends one copy.
 *
 * Without a ctx there is nothing to hand the work to, so it is awaited -- that
 * is the test harness, never production.
 *
 * Gated by `site.enableOrderEmails` (default on) and by the recipient, which
 * walks the same ladder as the gift-note email and ends at the contact address.
 */
export async function emailOwnerOrderNotice(session, env, ctx) {
  if (!isFulfillable(session)) {
    return { skipped: `payment-status-${session.payment_status || "unknown"}` };
  }
  const to = env.ORDER_NOTIFY_EMAIL || env.RESTOCK_NOTIFY_EMAIL || REPLY_TO;
  if (!to) return { skipped: "no-recipient" };
  if (!env.RESEND_API_KEY) {
    console.error(
      "stripe-webhook: RESEND_API_KEY is not configured; no owner copy for",
      session.id
    );
    return { skipped: "no-resend-key" };
  }
  const attempt = sendOwnerOrderNotice(session, env, ctx, to);
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(attempt);
    return { queued: true, emailed: to };
  }
  return attempt;
}

/* ------------------------------------------- first-party buyer confirmation */

/** Short human-friendly order reference derived from the Stripe session id. */
function formatOrderRef(sessionId) {
  const ref = shortOrderRef(sessionId);
  return ref ? `#${ref}` : "ORDER";
}

/**
 * Fallback itemized rows derived from session metadata when Stripe line items
 * could not be read, so the buyer still gets a clear summary of their order.
 */
function metadataFallbackLines(session) {
  const metadata = (session && session.metadata) || {};
  const fallback = [];
  for (const row of contentsOf(session)) {
    fallback.push({ qty: 1, label: row, unitCents: NaN, lineCents: NaN });
  }
  const gcUnits = giftCardUnitsFrom(metadata);
  if (gcUnits.length) {
    const byAmount = new Map();
    for (const u of gcUnits) {
      const cents = Number.isFinite(u.amountCents) ? u.amountCents : 0;
      byAmount.set(cents, (byAmount.get(cents) || 0) + 1);
    }
    for (const [cents, qty] of byAmount) {
      fallback.push({
        qty,
        label:
          cents > 0 ? `Y'allternative Gift Card (${dollars(cents)})` : "Y'allternative Gift Card",
        unitCents: cents > 0 ? cents : NaN,
        lineCents: cents > 0 ? cents * qty : NaN
      });
    }
  }
  if (!fallback.length && metadata.retention_product_ids) {
    const ids = String(metadata.retention_product_ids)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const id of ids) {
      const pretty = id
        .split("-")
        .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ""))
        .join(" ");
      fallback.push({ qty: 1, label: pretty || id, unitCents: NaN, lineCents: NaN });
    }
  }
  return fallback;
}

export function pickupLabelFor(evt) {
  if (!evt) return "";
  return `${evt.name || "Pop-up Market"} — ${evt.dateLabel || ""} (${evt.location || "Landrum, SC"})`;
}

function matchPickupEvent(events, pickupMarket) {
  if (!events || !pickupMarket || typeof pickupMarket !== "string") return null;
  const list = (Array.isArray(events.upcoming) ? events.upcoming : []).concat(
    Array.isArray(events.workshops) ? events.workshops : []
  );
  return list.find((ev) => ev && pickupLabelFor(ev) === pickupMarket) || null;
}

export function pickupEventLocation(evt) {
  if (!evt) return "";
  const venue = oneLine(evt.venue);
  const address = oneLine(evt.address);
  const city = oneLine(evt.location);
  const zip = oneLine(evt.zip);
  if (!venue && !address) {
    if (!city) return "";
    return zip && !city.includes(zip) ? `${city} ${zip}` : city;
  }
  const where = [venue, address, city].filter(Boolean).join(", ");
  return zip && !where.includes(zip) ? `${where} ${zip}` : where;
}

export function pickupGoogleMapsUrl(evt) {
  const dest = pickupEventLocation(evt) || oneLine(evt && evt.name);
  if (!dest) return "";
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}`;
}

function nextDayStamp(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || "").trim());
  if (!m) return "";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1));
  const y = String(d.getUTCFullYear()).padStart(4, "0");
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}${mo}${day}`;
}

function buildGoogleCalendarUrl(evt, { datePattern, defaultName, formatTitle, defaultNote }) {
  if (!evt) return "";
  const startMatch = datePattern.exec(String(evt.date || "").trim());
  if (!startMatch) return "";
  const startRaw = startMatch[1];
  const endMatch = datePattern.exec(String(evt.endDate || "").trim());
  const endRaw = endMatch ? endMatch[1] : startRaw;
  const startStamp = startRaw.replace(/-/g, "");
  const endStamp = nextDayStamp(endRaw);
  if (!endStamp) return "";
  const name = oneLine(evt.name) || defaultName;
  const title = name.includes("Y'allternative") ? name : formatTitle(name);
  const dateLabel = oneLine(evt.dateLabel);
  const note = oneLine(evt.note) || defaultNote;
  const details = (dateLabel ? `When: ${dateLabel}\n\n` : "") + note;
  const location = pickupEventLocation(evt) || "Landrum, SC";
  return (
    "https://calendar.google.com/calendar/render?action=TEMPLATE" +
    `&text=${encodeURIComponent(title)}` +
    `&dates=${encodeURIComponent(`${startStamp}/${endStamp}`)}` +
    `&details=${encodeURIComponent(details)}` +
    `&location=${encodeURIComponent(location)}`
  );
}

function workshopIdsFromOrder(session, items) {
  const ids = new Set(parseWorkshopIds(session && session.metadata));
  const list = Array.isArray(items) ? items : [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const product = item.price && typeof item.price === "object" ? item.price.product : null;
    const meta = product && typeof product === "object" ? product.metadata || {} : {};
    const rawId = String(item.productId || meta.yl_product_id || "").trim();
    if (rawId.startsWith("ticket-")) {
      const wid = rawId.slice("ticket-".length).trim();
      if (wid) ids.add(wid);
    }
  }
  return Array.from(ids);
}

function matchWorkshopEvents(events, workshopIds) {
  if (!events || !Array.isArray(workshopIds) || !workshopIds.length) return [];
  const pool = (Array.isArray(events.workshops) ? events.workshops : []).concat(
    Array.isArray(events.past) ? events.past : []
  );
  const matched = [];
  const seen = new Set();
  for (const rawId of workshopIds) {
    const wanted = String(rawId || "").trim();
    if (!wanted || seen.has(wanted)) continue;
    const ev = pool.find((entry) => entry && workshopIdOf(entry) === wanted);
    if (ev) {
      seen.add(wanted);
      matched.push(ev);
    }
  }
  return matched;
}

export function workshopGoogleCalendarUrl(evt) {
  return buildGoogleCalendarUrl(evt, {
    datePattern: /^(\d{4}-\d{2}-\d{2})/,
    defaultName: "Y'allternative Living Workshop",
    formatTitle: (name) => `${name} — Y'allternative Living`,
    defaultNote: "Your reserved workshop seat with Y'allternative Living."
  });
}

function formatWorkshopConfirmationBlocks(workshopEvents, eventsUrl) {
  const validEvents = Array.isArray(workshopEvents)
    ? workshopEvents.filter((ev) => ev && typeof ev === "object")
    : [];
  if (!validEvents.length) {
    return {
      text: `Workshop seat reserved! Check our events page for venue details and directions: ${eventsUrl}`,
      html: emailP(
        `<strong>Workshop seat reserved:</strong> your spot is confirmed. Full venue details and directions are on our ${emailLink(eventsUrl, "events page")}.`
      )
    };
  }
  const textBlocks = [];
  const htmlBlocks = [];
  for (const ev of validEvents) {
    const evName = oneLine(ev.name) || "Y'allternative Living Workshop";
    const evDateLabel = oneLine(ev.dateLabel);
    const evLocation = pickupEventLocation(ev);
    const mapsUrl = pickupGoogleMapsUrl(ev);
    const calUrl = workshopGoogleCalendarUrl(ev);

    const tLines = [`Workshop seat reserved: ${evName}`];
    if (evDateLabel) tLines.push(`When: ${evDateLabel}`);
    if (evLocation) tLines.push(`Where: ${evLocation}`);
    if (mapsUrl) tLines.push(`Directions: ${mapsUrl}`);
    if (calUrl) tLines.push(`Add to Google Calendar: ${calUrl}`);
    tLines.push(`We'll have your supplies ready—see you there! Workshop details: ${eventsUrl}`);
    textBlocks.push(tLines.join("\n"));

    const hLines = [`<strong>Workshop seat reserved:</strong> ${escapeHtml(evName)}`];
    if (evDateLabel) hLines.push(`<strong>When:</strong> ${escapeHtml(evDateLabel)}`);
    if (evLocation) hLines.push(`<strong>Where:</strong> ${escapeHtml(evLocation)}`);
    const links = [];
    if (mapsUrl) links.push(emailLink(mapsUrl, "Get directions"));
    if (calUrl) links.push(emailLink(calUrl, "Add to Google Calendar"));
    if (links.length) hLines.push(links.join(" &middot; "));
    hLines.push(
      `We&#39;ll have your supplies ready—see you at the workshop! Full details on our ${emailLink(eventsUrl, "events page")}.`
    );
    htmlBlocks.push(emailP(hLines.join("<br>")));
  }
  return {
    text: textBlocks.join("\n\n"),
    html: htmlBlocks.join("")
  };
}

/**
 * First-party branded confirmation email for the buyer. Uses `renderEmailShell`
 * (the shared dual light/dark stationery shell) and escapes every user-supplied
 * string with `escapeHtml`. Pure builder so tests can assert copy, escaping,
 * links, and branches without network mocks.
 *
 * @param {object} session
 * @param {Array|null} items
 * @param {{truncated?: boolean, siteOrigin?: string, loyaltyPoints?: number, intro?: string, pickupEvent?: object|null, workshopEvents?: Array<object>}} [opts]
 * @returns {{subject: string, text: string, html: string}}
 */
export function buyerOrderConfirmationEmail(session, items, opts = {}) {
  const siteOrigin = resolveSiteOrigin(opts.siteOrigin);
  const ref = formatOrderRef(session && session.id);
  const parsedLines = Array.isArray(items) && items.length ? describeLineItems(items) : null;
  const fallbackLines = parsedLines ? [] : metadataFallbackLines(session);
  const displayLines = parsedLines || fallbackLines;
  const truncated = opts.truncated === true;

  const workshopEvents = Array.isArray(opts.workshopEvents)
    ? opts.workshopEvents.filter((ev) => ev && typeof ev === "object")
    : [];
  const hasWorkshop = workshopEvents.length > 0 || workshopIdsFromOrder(session, items).length > 0;
  const {
    metadata,
    pickupMarket,
    isWorkshopOnly,
    isDigital,
    notes,
    buyerName,
    total: totalDisplay,
    moneyRows
  } = extractOrderEmailSummary(session, true, hasWorkshop);
  const isGift = metadata.is_gift_order === "true" || notes.length > 0;
  const loyaltyPoints = Math.max(0, Math.floor(Number(opts.loyaltyPoints) || 0));
  const loyalty = normalizeLoyaltyConfig(opts.loyalty || opts.site);
  const showLoyalty = loyalty.enabled && loyaltyPoints > 0;
  const loyaltyUnit = loyaltyPoints === 1 ? loyalty.singular : loyalty.name;

  const sessionId = String((session && session.id) || "");
  const orderStatusUrl = `${siteOrigin}/order-status.html?session_id=${encodeURIComponent(sessionId)}`;
  const ordersHistoryUrl = `${siteOrigin}/orders.html`;
  const eventsUrl = `${siteOrigin}/events.html`;

  const subject = oneLine(`Order confirmed (${ref}) — Y'allternative Living`);
  const greeting = buyerName ? `Hey ${buyerName},` : "Hey y'all,";
  const customIntro = typeof opts.intro === "string" ? opts.intro.trim() : "";

  const pickupEvent =
    pickupMarket && opts.pickupEvent && typeof opts.pickupEvent === "object"
      ? opts.pickupEvent
      : null;

  let fulfillmentText;
  let fulfillmentHtml;
  if (pickupMarket && pickupEvent) {
    const evName = oneLine(pickupEvent.name) || pickupMarket;
    const evDateLabel = oneLine(pickupEvent.dateLabel);
    const evLocation = pickupEventLocation(pickupEvent);
    const mapsUrl = pickupGoogleMapsUrl(pickupEvent);
    const calUrl = buildGoogleCalendarUrl(pickupEvent, {
      datePattern: /^(\d{4}-\d{2}-\d{2})$/,
      defaultName: "Pop-Up Market",
      formatTitle: (name) => `Y'allternative Living at ${name}`,
      defaultNote: "Local market pick-up for your Y'allternative Living order."
    });

    const pTextLines = [`Local market pick-up: ${evName}`];
    if (evDateLabel) pTextLines.push(`When: ${evDateLabel}`);
    if (evLocation) pTextLines.push(`Where: ${evLocation}`);
    if (mapsUrl) pTextLines.push(`Directions: ${mapsUrl}`);
    if (calUrl) pTextLines.push(`Add to Google Calendar: ${calUrl}`);
    pTextLines.push(
      `We'll have your order packed and waiting at our table—look for the rainbow-stag banner! Full schedule: ${eventsUrl}`
    );
    fulfillmentText = pTextLines.join("\n");

    const pHtmlLines = [`<strong>Local market pick-up:</strong> ${escapeHtml(evName)}`];
    if (evDateLabel) pHtmlLines.push(`<strong>When:</strong> ${escapeHtml(evDateLabel)}`);
    if (evLocation) pHtmlLines.push(`<strong>Where:</strong> ${escapeHtml(evLocation)}`);
    const linkParts = [];
    if (mapsUrl) linkParts.push(emailLink(mapsUrl, "Get directions"));
    if (calUrl) linkParts.push(emailLink(calUrl, "Add to Google Calendar"));
    if (linkParts.length) pHtmlLines.push(linkParts.join(" &middot; "));
    pHtmlLines.push(
      `We&#39;ll have your goods packed and waiting at our booth—look for the rainbow-stag banner. Full schedule on our ${emailLink(eventsUrl, "events page")}.`
    );
    fulfillmentHtml = emailP(pHtmlLines.join("<br>"));
  } else if (pickupMarket) {
    fulfillmentText = `Local market pick-up: ${pickupMarket}\nWe'll have your order packed and waiting at our table—look for the rainbow-stag banner! Check ${eventsUrl} for market hours and directions.`;
    fulfillmentHtml = emailP(
      `<strong>Local market pick-up:</strong> ${escapeHtml(pickupMarket)}<br>` +
        `We&#39;ll have your goods packed and waiting at our booth—look for the rainbow-stag banner. Directions and hours are always up on our ${emailLink(eventsUrl, "events page")}.`
    );
  } else if (isWorkshopOnly) {
    const workshopBlock = formatWorkshopConfirmationBlocks(workshopEvents, eventsUrl);
    fulfillmentText = workshopBlock.text;
    fulfillmentHtml = workshopBlock.html;
  } else if (isDigital) {
    fulfillmentText =
      "Digital delivery: nothing physical to ship. Your digital items are delivered straight to email.";
    fulfillmentHtml = emailP(
      "<strong>Digital delivery:</strong> nothing physical to ship—your digital goods land straight in the inbox."
    );
  } else {
    fulfillmentText =
      "Small-batch dispatch from Landrum, SC: we mix, pour, and pack every order by hand. Most orders head out in 1–3 business days, and we'll email you a tracking link the moment your box hits the post office.";
    fulfillmentHtml = emailP(
      "<strong>Hand-packed in Landrum, SC:</strong> every salve, soak, and parcel gets put together in small batches right here in the foothills. Most orders ship within 1–3 business days, and we&#39;ll send your tracking link as soon as it&#39;s on the move."
    );
  }
  if (!isWorkshopOnly && hasWorkshop) {
    const workshopBlock = formatWorkshopConfirmationBlocks(workshopEvents, eventsUrl);
    fulfillmentText = `${fulfillmentText}\n\n${workshopBlock.text}`;
    fulfillmentHtml = `${fulfillmentHtml}${workshopBlock.html}`;
  }

  // Plain-text body
  const textParts = [
    greeting,
    "",
    customIntro ||
      `Your order (${ref}) is officially on the bench! Thanks for backing queer-owned, small-batch self-care brewed by hand in Landrum, SC.`,
    ""
  ];
  if (displayLines.length) {
    textParts.push("What you ordered:");
    for (const line of displayLines) {
      const priceBit = Number.isFinite(line.lineCents) ? ` — ${dollars(line.lineCents)}` : "";
      textParts.push(`  ${line.qty}× ${line.label}${priceBit}`);
    }
    if (truncated) textParts.push("  ...plus additional items (view full order online).");
    textParts.push("");
  }
  if (moneyRows.length) {
    for (const [label, value] of moneyRows) {
      textParts.push(`${`${label}:`.padEnd(13)} ${value}`);
    }
    textParts.push("");
  }
  const attendees = Array.isArray(opts.attendees) ? opts.attendees : [];
  const buyerEmail = oneLine(buyerEmailOf(session));
  const buyerRoster = renderWorkshopRosterBlock(attendees, buyerName, buyerEmail, false);

  textParts.push(fulfillmentText, "");
  if (buyerRoster.textLines.length) {
    textParts.push("Registered attendees:", ...buyerRoster.textLines, "");
  }

  if (showLoyalty) {
    textParts.push(
      `${loyalty.name} earned: +${loyaltyPoints} ${loyaltyUnit} credited to your email.`,
      ""
    );
  }
  if (isGift) {
    textParts.push("Gift note confirmed: we'll tuck your note right into the parcel.");
    for (const note of notes) {
      if (note.message) textParts.push(quoted(note.message));
    }
    textParts.push("");
  }
  textParts.push(
    `Track this order: ${orderStatusUrl}`,
    `See all your orders: ${ordersHistoryUrl}`,
    "",
    `Order reference: ${ref} (${sessionId})`,
    "Questions? Just reply to this email—a real human reads it."
  );
  const text = textParts.join("\n") + "\n";

  // HTML body
  const htmlItems = displayLines.length
    ? renderEmailList(
        displayLines
          .map(
            (line) =>
              `<li style="margin:0 0 6px;">${escapeHtml(`${line.qty}× ${line.label}`)}` +
              (Number.isFinite(line.lineCents)
                ? ` <span class="yl-muted" style="color:#5b4d3d;">— ${escapeHtml(dollars(line.lineCents))}</span>`
                : "") +
              "</li>"
          )
          .join("") +
          (truncated ? "<li>&hellip;plus additional items (view full order online)</li>" : ""),
        "0 0 16px",
        15
      )
    : "";

  const htmlMoney = moneyRows.length ? renderMoneyTableHtml(moneyRows, true) : "";

  const htmlLoyalty = showLoyalty
    ? emailP(
        `<strong>${escapeHtml(loyalty.name)} earned:</strong> You picked up <strong>+${escapeHtml(String(loyaltyPoints))} ${escapeHtml(loyaltyUnit)}</strong> on this order.`
      )
    : "";

  const htmlGift = isGift
    ? emailP(
        "<strong>Gift note confirmed:</strong> we&#39;ll tuck your personal note into the parcel."
      ) +
      notes
        .filter((n) => n.message)
        .map((n) => renderQuoteWell(n.message))
        .join("")
    : "";

  const bodyHtml =
    emailP(escapeHtml(greeting)) +
    (customIntro
      ? emailP(escapeHtml(customIntro))
      : emailP(
          `Your order (<strong>${escapeHtml(ref)}</strong>) is officially on the bench! Thank you for supporting queer-owned, small-batch self-care brewed by hand in Landrum, SC.`
        )) +
    htmlItems +
    htmlMoney +
    fulfillmentHtml +
    buyerRoster.html +
    htmlLoyalty +
    htmlGift +
    renderEmailButton(orderStatusUrl, "Check your order status") +
    emailP(
      `Want to look up past orders anytime? Visit ${emailLink(ordersHistoryUrl, "Your Orders")}—no account or password required.`,
      { muted: true, margin: "0 0 8px" }
    ) +
    emailP("Questions about your order? Just hit reply—a real person reads every email.", {
      muted: true,
      margin: "0"
    });

  const html = renderEmailShell({
    preheader: `Order ${ref} confirmed${totalDisplay ? ` (${totalDisplay})` : ""} — Y'allternative Living`,
    heading: `We've got your order, y'all (${ref})`,
    bodyHtml,
    footerHtml: `Order ${escapeHtml(ref)} &middot; Ref ${escapeHtml(sessionId)} &middot; Y&#39;allternative Living, Landrum, SC`
  });

  return { subject, text, html };
}

/**
 * Deferred half of `emailBuyerOrderConfirmation`. Never rejects — failures are
 * logged and swallowed so a Resend blip can never trigger Stripe webhook
 * retries over the money path.
 */
async function sendBuyerOrderConfirmation(session, env, ctx, to, opts) {
  try {
    const site = await loadSiteSettings(env, ctx);
    if (site.enableOrderEmails === false) return { skipped: "disabled" };
    const automations =
      (site.automations && typeof site.automations === "object" && site.automations) || {};
    const { items, truncated } = await lineItemsFor(session, env);
    let pickupEvent = opts && opts.pickupEvent ? opts.pickupEvent : null;
    let workshopEvents = Array.isArray(opts && opts.workshopEvents) ? opts.workshopEvents : null;
    const rawPickupMarket = oneLine(session && session.metadata && session.metadata.pickup_market);
    const workshopIds = workshopIdsFromOrder(session, items);
    const needEvents =
      (rawPickupMarket && !pickupEvent) || (workshopIds.length > 0 && !workshopEvents);
    if (needEvents) {
      try {
        const events = await loadEvents(env, ctx);
        if (rawPickupMarket && !pickupEvent) {
          pickupEvent = matchPickupEvent(events, rawPickupMarket);
        }
        if (workshopIds.length > 0 && !workshopEvents) {
          workshopEvents = matchWorkshopEvents(events, workshopIds);
        }
      } catch (err) {
        console.warn(
          "Non-fatal: failed to load events for confirmation email:",
          err && err.message
        );
      }
    }
    const loyalty = normalizeLoyaltyConfig(site);
    const attendees =
      env.STATE_DB && workshopIds.length > 0
        ? await getAttendeesForSession(env.STATE_DB, session.id).catch(() => [])
        : [];
    const body = buyerOrderConfirmationEmail(session, items, {
      ...(opts || {}),
      attendees,
      loyalty,
      loyaltyPoints: loyalty.enabled ? opts && opts.loyaltyPoints : 0,
      pickupEvent,
      workshopEvents: workshopEvents || [],
      intro: automations.orderConfirmationIntro,
      truncated,
      siteOrigin: resolveSiteOrigin(env)
    });
    const delivery = await sendEmail(
      env,
      { from: fromAddress(env), to, reply_to: REPLY_TO, ...body },
      `buyer-order-confirm-${session.id}`
    );
    if (!delivery.ok) {
      console.warn(
        `Non-fatal: Resend refused buyer order confirmation for ${session.id} (${delivery.status})`
      );
    }
    return { emailed: to, ok: delivery.ok, lines: items ? items.length : null };
  } catch (err) {
    console.warn("Non-fatal: buyer order confirmation email failed:", err && err.message);
    return { emailed: to, ok: false };
  }
}

/**
 * Sends a first-party branded confirmation email to the buyer when an order is
 * paid. Respects `site.enableOrderEmails !== false`, skips cleanly without
 * `RESEND_API_KEY` or a buyer address, runs behind `ctx.waitUntil` off the
 * money path, and uses idempotency key `buyer-order-confirm-${session.id}`.
 */
export async function emailBuyerOrderConfirmation(session, env, ctx, opts = {}) {
  if (!isFulfillable(session)) {
    return { skipped: `payment-status-${session.payment_status || "unknown"}` };
  }
  const to = buyerEmailOf(session);
  if (!to) return { skipped: "no-buyer-email" };
  if (!env || !env.RESEND_API_KEY) {
    console.error(
      "stripe-webhook: RESEND_API_KEY is not configured; no buyer confirmation for",
      session.id
    );
    return { skipped: "no-resend-key" };
  }
  const attempt = sendBuyerOrderConfirmation(session, env, ctx, to, opts);
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(attempt);
    return { queued: true, emailed: to };
  }
  return attempt;
}

/**
 * Extracts the ordered list of gift card redemptions from Stripe session
 * metadata. Reads the compact JSON array `gift_card_redemptions` when present,
 * falling back to legacy single-card `gift_card_redeemed_code` metadata.
 *
 * @param {object} metadata
 * @returns {Array<{code: string, appliedCents: number, goodsCents: number, shippingCents: number}>}
 */
export function parseGiftCardRedemptions(metadata) {
  const md = metadata || {};
  if (typeof md.gift_card_redemptions === "string" && md.gift_card_redemptions.trim()) {
    try {
      const parsed = JSON.parse(md.gift_card_redemptions);
      if (Array.isArray(parsed)) {
        const list = parsed
          .map((item) => {
            const code = typeof (item && item.c) === "string" ? item.c.trim() : "";
            const appliedCents = Math.round(Number(item && item.a) || 0);
            const goodsCents = Math.round(Number(item && item.g) || 0);
            const shippingCents = Math.round(Number(item && item.s) || 0);
            if (!code || !(appliedCents > 0)) return null;
            return {
              code,
              appliedCents,
              goodsCents: goodsCents >= 0 ? goodsCents : appliedCents,
              shippingCents: shippingCents >= 0 ? shippingCents : 0
            };
          })
          .filter(Boolean);
        if (list.length) return list;
      }
    } catch {
      /* fall through to legacy single-card keys */
    }
  }
  const code =
    typeof md.gift_card_redeemed_code === "string" ? md.gift_card_redeemed_code.trim() : "";
  const appliedCents = Math.round(Number(md.gift_card_amount_applied_cents || 0));
  if (!code || !(appliedCents > 0)) return [];
  const shippingCents = Math.max(0, Math.round(Number(md.gift_card_shipping_applied_cents || 0)));
  const goodsCents = Math.max(0, appliedCents - shippingCents);
  return [{ code, appliedCents, goodsCents, shippingCents }];
}

/**
 * The card(s) the shopper spent, settled.
 *
 * Reservations were taken when the session was created (workers/checkout.js);
 * paying turns each one into a permanent debit. `commit` is idempotent, so a
 * redelivery moves no money. Also commits D1 promo redemption tracking when a
 * promo code was folded into a combined ephemeral coupon.
 */
async function settleRedemption(session, env) {
  // The router already defers an unpaid session; this is belt to that brace.
  if (!isFulfillable(session)) return null;
  // Stripe's hosted recovery clones the expired session's metadata even when
  // the ephemeral coupon/promo was deleted on expiry, so ignore cloned
  // promo/gift-card metadata on recovered sessions (H3).
  if (session && session.recovered_from) {
    return null;
  }
  const metadata = session.metadata || {};

  // D1 promo redemption tracking:
  // - Native Stripe Checkout (`promo_via === "promotion_code"`) already bumps
  //   Stripe's own `times_redeemed`, so release the temporary D1 hold to avoid
  //   double-counting.
  // - Stacked ephemeral coupons and Express PaymentIntents do NOT bump Stripe's
  //   `times_redeemed`, so commit every promo ID in D1 independently and
  //   deactivate exhausted Stripe promotion codes. Commit/fetch failures are
  //   collected so every promoId AND gift card settles before throwing for
  //   Stripe retry.
  const promoIds = (
    metadata.promo_redemption_ids
      ? String(metadata.promo_redemption_ids)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : metadata.promo_id
        ? [String(metadata.promo_id).trim()]
        : []
  ).filter((id, i, arr) => id && arr.indexOf(id) === i);
  const promoSettlementErrors = [];

  if (promoIds.length > 0 && env && env.STATE_DB) {
    if (metadata.promo_via === "promotion_code") {
      try {
        await releasePromoRedemption(env.STATE_DB, session.id);
      } catch (err) {
        console.error("stripe-webhook: D1 promo_redemptions release failed:", err && err.message);
        promoSettlementErrors.push(`release(${session.id}): ${err && err.message}`);
      }
    } else {
      for (const promoId of promoIds) {
        let promo = null;
        let fetchFailedErr = null;
        try {
          promo = await stripeGet(
            env,
            `/promotion_codes/${encodeURIComponent(promoId)}?expand[]=coupon`
          );
        } catch (fetchErr) {
          fetchFailedErr = fetchErr;
          console.warn(
            "stripe-webhook: promo fetch failed:",
            promoId,
            fetchErr && fetchErr.message
          );
        }
        const coupon =
          promo && promo.coupon && typeof promo.coupon === "object" ? promo.coupon : null;
        const fallbackCouponId =
          promoId === metadata.promo_id ? metadata.promo_coupon_id || null : null;
        const fallbackCode = promoId === metadata.promo_id ? metadata.discount_code || "" : "";
        let committedOk = false;
        try {
          await commitPromoRedemption(env.STATE_DB, session.id, {
            promoId,
            couponId: (coupon && coupon.id) || fallbackCouponId,
            code: (promo && promo.code) || fallbackCode
          });
          committedOk = true;
        } catch (commitErr) {
          console.error(
            "stripe-webhook: D1 promo_redemptions commit failed:",
            promoId,
            commitErr && commitErr.message
          );
          promoSettlementErrors.push(`commit(${promoId}): ${commitErr && commitErr.message}`);
        }
        if (fetchFailedErr && committedOk) {
          promoSettlementErrors.push(`fetch(${promoId}): ${fetchFailedErr.message}`);
          continue;
        }
        if (!promo || promo.active === false) continue;
        try {
          const maxPromo = Number(promo.max_redemptions);
          const maxCoupon = coupon ? Number(coupon.max_redemptions) : 0;
          const hasPromoCap = Number.isFinite(maxPromo) && maxPromo > 0;
          const hasCouponCap = Number.isFinite(maxCoupon) && maxCoupon > 0;
          if (hasPromoCap || hasCouponCap) {
            const counts = await countPromoRedemptions(
              env.STATE_DB,
              promoId,
              hasCouponCap && coupon && coupon.id ? coupon.id : null
            );
            const promoExhausted =
              hasPromoCap && Number(promo.times_redeemed || 0) + counts.promoCount >= maxPromo;
            const couponExhausted =
              hasCouponCap && Number(coupon.times_redeemed || 0) + counts.couponCount >= maxCoupon;
            if (promoExhausted || couponExhausted) {
              const deactivated = await deactivatePromotionCode(env, promoId);
              if (!deactivated) {
                console.error(
                  "stripe-webhook: deactivatePromotionCode returned false for exhausted promo:",
                  promoId
                );
                promoSettlementErrors.push(`deactivate(${promoId}): returned false`);
              }
            }
          }
        } catch (deactErr) {
          console.warn(
            "stripe-webhook: promo deactivation check failed:",
            promoId,
            deactErr && deactErr.message
          );
        }
      }
    }
    for (const promoId of promoIds) {
      try {
        await markRewardStatus(env.STATE_DB, { promoId }, "redeemed");
      } catch (err) {
        console.warn("stripe-webhook: loyalty_rewards mark redeemed failed:", err && err.message);
      }
      try {
        await markReferralRewardRedeemed(env.STATE_DB, promoId);
      } catch (err) {
        console.warn(
          "stripe-webhook: referral_attributions mark redeemed failed:",
          err && err.message
        );
      }
    }
  } else if (
    env &&
    env.STATE_DB &&
    Number(session && session.total_details && session.total_details.amount_discount) > 0
  ) {
    // Handle promotion codes entered manually inside Stripe's hosted Checkout
    // (`allow_promotion_codes=true`), where metadata.promo_id is absent.
    const manualPromoIds = await resolveSessionPromoIds(env, session);
    for (const promoId of manualPromoIds) {
      try {
        await markRewardStatus(env.STATE_DB, { promoId }, "redeemed");
      } catch (err) {
        console.warn("stripe-webhook: loyalty_rewards mark redeemed failed:", err && err.message);
      }
      try {
        await markReferralRewardRedeemed(env.STATE_DB, promoId);
      } catch (err) {
        console.warn(
          "stripe-webhook: referral_attributions mark redeemed failed:",
          err && err.message
        );
      }
    }
  }

  const redemptions = parseGiftCardRedemptions(metadata);
  if (!redemptions.length) {
    if (promoSettlementErrors.length > 0) {
      throw new Error(`promo redemption settle failed: ${promoSettlementErrors.join("; ")}`);
    }
    return null;
  }

  const totals = session.total_details || {};
  const discounted = Number(totals.amount_discount);
  const promoDiscountCents = Math.max(0, Math.round(Number(metadata.promo_discount_cents || 0)));
  const totalGcGoodsCents = redemptions.reduce((sum, r) => sum + r.goodsCents, 0);
  const expectedGoodsCouponCents = promoDiscountCents + totalGcGoodsCents;

  // Determine per-card settle amounts. If Stripe applied less goods discount
  // than expected, trim the shortfall from the last card's goods share back
  // (shipping shares were applied directly on shipping_options[0]).
  let goodsShortfall =
    Number.isFinite(discounted) && discounted >= 0 && discounted < expectedGoodsCouponCents
      ? Math.min(totalGcGoodsCents, Math.round(expectedGoodsCouponCents - discounted))
      : 0;
  const settleAmounts = redemptions.map((r) => r.appliedCents);
  for (let i = redemptions.length - 1; i >= 0 && goodsShortfall > 0; i--) {
    const trim = Math.min(redemptions[i].goodsCents, goodsShortfall);
    settleAmounts[i] = Math.max(0, settleAmounts[i] - trim);
    goodsShortfall -= trim;
  }

  const results = [];
  for (let i = 0; i < redemptions.length; i++) {
    const entry = redemptions[i];
    const targetCents = settleAmounts[i];
    const hasTrim = targetCents < entry.appliedCents;
    const ledger = giftCardLedger(env, entry.code);
    let committed;
    try {
      committed = hasTrim
        ? await ledger.commit({ sessionId: session.id, cents: targetCents })
        : await ledger.commit({ sessionId: session.id });
    } catch (err) {
      if (err instanceof LedgerError && err.code === "reservation_not_found") {
        console.error(
          `Gift card ${maskGiftCardCode(entry.code)} was applied to ${session.id} with no reservation on the ledger`
        );
        continue;
      }
      throw err;
    }
    results.push({ code: ledger.code, ...committed });
    if (committed.alreadyCommitted) continue;
    if (hasTrim && committed.releasedCents > 0) {
      console.warn(
        `Gift card ${maskGiftCardCode(ledger.code)}: held ${entry.appliedCents}c for ${session.id}, Stripe applied ` +
          `${committed.cents}c; ${committed.releasedCents}c returned to the card`
      );
    }
    if (!(committed.cents > 0)) continue;

    const snapshot = await ledger.getBalance();
    const to = snapshot.recipientEmail || buyerEmailOf(session);
    if (to) {
      const body = balanceUpdateEmailBody(ledger.code, committed.cents, snapshot.balanceCents);
      await sendEmail(
        env,
        { from: fromAddress(env), to, reply_to: REPLY_TO, ...body },
        `gift-balance-email-${session.id}-${ledger.code}`
      );
    }
  }

  if (promoSettlementErrors.length > 0) {
    throw new Error(`promo redemption settle failed: ${promoSettlementErrors.join("; ")}`);
  }

  if (!results.length) return null;
  if (redemptions.length === 1) return results[0];
  return {
    cards: results,
    cents: results.reduce((sum, r) => sum + Number(r.cents || 0), 0),
    alreadyCommitted: results.every((r) => r.alreadyCommitted)
  };
}

/**
 * Cards bought in this order: minted on the ledger and emailed.
 *
 * The code is DERIVED, not drawn (see deriveGiftCardCode), so a redelivery
 * re-derives the same string, `issue` no-ops on it, and Resend's idempotency
 * key suppresses the duplicate email. One retry therefore cannot turn one
 * purchased card into two.
 */
async function issuePurchasedCards(session, env, ctx) {
  if (!isFulfillable(session)) return [];
  const units = giftCardUnitsFrom(session.metadata);
  if (!units.length) return [];

  const buyer = buyerEmailOf(session);
  const buyerEmailHash = buyer ? await hashEmail(buyer) : "";
  const site = await loadSiteSettings(env, ctx).catch(() => ({}));
  const automations =
    (site && site.automations && typeof site.automations === "object" && site.automations) || {};
  const shopGiftNote = automations.giftCardRecipientNote || "";
  const now = Date.now();
  const issued = [];
  for (const unit of units) {
    const recipientEmail = unit.recipientEmail || buyer || "";
    if (!recipientEmail || !Number.isFinite(unit.amountCents) || unit.amountCents <= 0) {
      console.error(`Gift card metadata incomplete for ${session.id}, unit ${unit.unitKey}`);
      alertOwner(env, ctx, {
        key: `gift-card-missing-recipient:${session.id}:${unit.unitKey}`,
        subject: "Paid gift card could not be issued — missing recipient email",
        details: {
          "checkout session": session.id,
          unit: unit.unitKey,
          amount: Number.isFinite(unit.amountCents)
            ? `$${(unit.amountCents / 100).toFixed(2)}`
            : "unknown",
          "what to do":
            "Look up the buyer in Stripe Dashboard and issue/send their gift card manually."
        }
      });
      continue;
    }
    if (!unit.recipientEmail && buyer) {
      console.warn(
        `Gift card ${session.id}/${unit.unitKey} lacked recipientEmail; issuing to buyer`
      );
      alertOwner(env, ctx, {
        key: `gift-card-fallback-buyer:${session.id}:${unit.unitKey}`,
        subject: "Paid gift card lacked recipient email — issued to buyer instead",
        details: {
          "checkout session": session.id,
          unit: unit.unitKey,
          amount: `$${(unit.amountCents / 100).toFixed(2)}`
        }
      });
    }
    const code = await deriveGiftCardCode(session.id, unit.unitKey, env.STRIPE_WEBHOOK_SECRET);
    await giftCardLedger(env, code).issue({
      initialCents: unit.amountCents,
      recipientEmail,
      source: "checkout"
    });

    const isScheduled = Number.isFinite(unit.deliverAtMs) && unit.deliverAtMs > now;
    const deliveryPayload = (extra) => ({
      sessionId: session.id,
      unitKey: unit.unitKey,
      buyerEmailHash,
      amountCents: unit.amountCents,
      recipientEmail,
      senderName: unit.senderName || "",
      personalMessage: unit.personalMessage || "",
      theme: unit.theme || "classic",
      ...extra
    });

    if (isScheduled) {
      if (!env.STATE_DB) {
        throw new Error(
          `STATE_DB is required to schedule gift card delivery for ${session.id}/${unit.unitKey}`
        );
      }
      await ensureSchema(env.STATE_DB);
      await recordGiftCardDelivery(
        env.STATE_DB,
        deliveryPayload({
          deliverOn: unit.deliverOn,
          deliverAt: unit.deliverAtMs,
          status: "scheduled",
          sentAt: null
        }),
        now
      );
    } else {
      const recipientBody = recipientEmailBody(
        code,
        unit.amountCents,
        unit.senderName,
        unit.personalMessage,
        shopGiftNote,
        unit.theme
      );
      const delivery = await sendEmail(
        env,
        {
          from: fromAddress(env),
          to: recipientEmail,
          reply_to: REPLY_TO,
          ...recipientBody
        },
        `gift-email-${session.id}-${unit.unitKey}`
      );
      if (!delivery.ok) {
        // The card exists on the ledger and nobody has been told its code. That
        // is worth a retry, so it throws.
        throw new Error(`Resend refused the gift-card email for ${session.id}/${unit.unitKey}`);
      }
      if (env.STATE_DB) {
        try {
          await ensureSchema(env.STATE_DB);
          await recordGiftCardDelivery(
            env.STATE_DB,
            deliveryPayload({
              deliverOn: null,
              deliverAt: now,
              status: "sent",
              sentAt: now
            }),
            now
          );
        } catch (err) {
          console.warn(
            "Non-fatal: failed to record immediate gift card delivery row:",
            err && err.message
          );
        }
      }
    }

    if (buyer) {
      const isSelfGift = buyer.toLowerCase() === String(recipientEmail).trim().toLowerCase();
      const backup = buyerEmailBody(
        code,
        unit.amountCents,
        recipientEmail,
        unit.personalMessage,
        isSelfGift,
        isScheduled ? { deliverOn: unit.deliverOn } : undefined
      );
      try {
        // Non-fatal: the card is already issued and queued/sent. A failed
        // backup copy must not put the whole webhook into Stripe's retry loop.
        await sendEmail(
          env,
          { from: fromAddress(env), to: buyer, reply_to: REPLY_TO, ...backup },
          `gift-buyer-email-${session.id}-${unit.unitKey}`
        );
      } catch (err) {
        console.warn("Non-fatal: buyer confirmation email failed:", err && err.message);
      }
    }
    issued.push({
      code,
      unitKey: unit.unitKey,
      amountCents: unit.amountCents,
      ...(isScheduled ? { scheduled: true, deliverOn: unit.deliverOn } : {})
    });
  }
  return issued;
}

/**
 * An abandoned checkout. The hold goes back on the card and the ephemeral
 * coupon is deleted -- left alone it is a live `amount_off` coupon in the
 * Stripe account, usable by anyone who learns its id, for money the shopper
 * still has.
 */
async function handleSessionExpired(session, env) {
  const metadata = session.metadata || {};
  const results = {};
  const redemptions = parseGiftCardRedemptions(metadata);
  const codesToRelease = redemptions.length
    ? redemptions.map((r) => r.code)
    : metadata.gift_card_redeemed_code
      ? [metadata.gift_card_redeemed_code]
      : [];
  if (codesToRelease.length === 1) {
    results.release = await giftCardLedger(env, codesToRelease[0]).release({
      sessionId: session.id,
      reason: "session_expired"
    });
  } else if (codesToRelease.length > 1) {
    results.releases = [];
    for (const code of codesToRelease) {
      const rel = await giftCardLedger(env, code).release({
        sessionId: session.id,
        reason: "session_expired"
      });
      results.releases.push({ code, ...rel });
    }
    results.release = results.releases[0];
  }
  if ((metadata.promo_redemption_ids || metadata.promo_id) && env && env.STATE_DB) {
    try {
      results.promoReleased = await releasePromoRedemption(env.STATE_DB, session.id);
    } catch (err) {
      console.error("stripe-webhook: D1 promo_redemptions release failed:", err && err.message);
    }
  }
  if (metadata.gift_card_ephemeral_coupon_id) {
    results.couponDeleted = await deleteCoupon(env, metadata.gift_card_ephemeral_coupon_id);
    if (!results.couponDeleted) {
      throw new Error(
        `Could not delete ephemeral coupon ${metadata.gift_card_ephemeral_coupon_id}`
      );
    }
  }
  return results;
}

/**
 * A FULLY refunded order puts its gift-card share back on the card.
 *
 * The charge is the cash half of the order; the card half never touched
 * Stripe. A partial refund is therefore an instruction about the cash --
 * "give $10 of the $30 back" -- and restoring $10 to the card as well handed
 * the shopper $20 for a $10 refund (readiness audit 2026-09-08). Only a full
 * refund of the charge reads as "undo the order", and only then does the
 * whole card share go back. To return card money on a partial refund the
 * owner issues a replacement card; nothing here guesses.
 *
 * Never more than the card paid, and never twice for the same money: Stripe
 * re-sends `charge.refunded` on retry, so the amount already restored for THIS
 * charge is read back off the ledger and only the difference is credited.
 */
async function revokePurchasedGiftCards(session, env, ctx, reason, externalId) {
  if (!session || !session.id) return { cancelledDeliveries: 0, voided: [] };
  let cancelledDeliveries = 0;
  if (env && env.STATE_DB) {
    try {
      const out = await cancelScheduledGiftCardDeliveries(env.STATE_DB, session.id);
      cancelledDeliveries = out.cancelled || 0;
    } catch (err) {
      console.warn("stripe-webhook: cancelScheduledGiftCardDeliveries failed:", err && err.message);
    }
  }
  const units = giftCardUnitsFrom(session.metadata);
  const voided = [];
  if (units.length && env && env.STRIPE_WEBHOOK_SECRET && env.GIFT_CARD_LEDGER) {
    for (const unit of units) {
      const code = await deriveGiftCardCode(session.id, unit.unitKey, env.STRIPE_WEBHOOK_SECRET);
      const res = await giftCardLedger(env, code).void({
        reason: reason || "order_refunded",
        externalId: externalId ? `${externalId}:${unit.unitKey}` : undefined
      });
      voided.push({ unitKey: unit.unitKey, ...res });
      if (res && res.spentOrPendingCents > 0) {
        alertOwner(env, ctx, {
          key: `gift-card-revoke-spent:${session.id}:${unit.unitKey}`,
          subject: "Refunded/disputed gift card already had balance spent or held",
          details: {
            "checkout session": session.id,
            unit: unit.unitKey,
            "gift card": maskGiftCardCode(code),
            reason: reason || "order_refunded",
            "voided balance": `$${((Number(res.voidedCents) || 0) / 100).toFixed(2)}`,
            "already spent or held": `$${((Number(res.spentOrPendingCents) || 0) / 100).toFixed(2)}`
          }
        });
      }
    }
  }
  return { cancelledDeliveries, voided };
}

async function handleChargeRefunded(charge, env, ctx) {
  const paymentIntentId =
    charge.payment_intent && typeof charge.payment_intent === "object"
      ? charge.payment_intent.id
      : charge.payment_intent;
  if (!paymentIntentId) return null;

  let session = await findSessionByPaymentIntent(env, paymentIntentId);
  if (!session) {
    // Express Checkout charges directly against a PaymentIntent with no
    // Checkout Session behind it. Fetch the PaymentIntent directly; throw on
    // non-404 / network failure so Stripe retries instead of losing a refund.
    const piRes = await stripeFetch(env, `/payment_intents/${encodeURIComponent(paymentIntentId)}`);
    if (!piRes || (!piRes.ok && piRes.status !== 404)) {
      throw new Error(`Could not look up the payment intent ${paymentIntentId} for refund`);
    }
    if (piRes.status === 404) return null;
    const pi = await piRes.json();
    if (!isExpressPaymentIntent(pi)) return null;
    session = pi;
  }

  const refundedCents = Number(charge.amount_refunded || 0);
  if (!(refundedCents > 0)) return null;
  const chargedCents = Number(charge.amount);
  const fullyRefunded =
    charge.refunded === true || (Number.isFinite(chargedCents) && refundedCents >= chargedCents);
  const metadata = session.metadata || {};
  const redemptions = parseGiftCardRedemptions(metadata);
  if (!fullyRefunded) {
    if (!redemptions.length) return null;
    return { code: redemptions[0].code, restoredCents: 0, partialRefund: true, refundedCents };
  }

  const revoked = await revokePurchasedGiftCards(session, env, ctx, "order_refunded", charge.id);
  try {
    await revokeLoyaltyForOrder(env, session.id, "order_refunded", Date.now(), ctx);
  } catch (err) {
    console.warn("stripe-webhook: refund loyalty revoke failed:", err && err.message);
  }
  await revokeReferralForOrder(env, session.id, "order_refunded", Date.now(), ctx);
  if (!redemptions.length) {
    return revoked.cancelledDeliveries > 0 || revoked.voided.length > 0 ? { revoked } : null;
  }
  // Stripe recovered sessions copy the original session's metadata even though
  // the ephemeral gift-card coupon was deleted on expiry, so the buyer paid
  // full price by card — never "restore" a gift card that was not redeemed.
  if (session.recovered_from) {
    return { code: redemptions[0].code, restoredCents: 0, recoveredSession: true, revoked };
  }

  const restoredResults = [];
  for (const entry of redemptions) {
    const restorableCents = entry.appliedCents;
    const ledger = giftCardLedger(env, entry.code);
    const history = await ledger.history();
    const alreadyRestored = (history.ledger || [])
      .filter(
        (row) =>
          row.kind === "restore" &&
          typeof row.external_id === "string" &&
          (row.external_id === charge.id || row.external_id.startsWith(`${charge.id}-`))
      )
      .reduce((sum, row) => sum + Number(row.delta_cents || 0), 0);

    const deltaCents = restorableCents - alreadyRestored;
    if (deltaCents <= 0) {
      restoredResults.push({ code: ledger.code, restoredCents: 0, alreadyRestored: true });
      continue;
    }

    const result = await ledger.restore({
      chargeId: `${charge.id}-${restorableCents}`,
      cents: deltaCents,
      sessionId: session.id
    });
    const actualRestoredCents =
      result && typeof result.restoredCents === "number" ? result.restoredCents : deltaCents;

    const to =
      result.recipientEmail || (charge.billing_details && charge.billing_details.email) || null;
    if (result.restored && actualRestoredCents > 0 && to) {
      const body = refundEmailBody(ledger.code, actualRestoredCents, result.balanceCents);
      try {
        await sendEmail(
          env,
          { from: fromAddress(env), to, reply_to: REPLY_TO, ...body },
          redemptions.length === 1
            ? `gift-refund-email-${charge.id}-${restorableCents}`
            : `gift-refund-email-${charge.id}-${ledger.code}-${restorableCents}`
        );
      } catch (err) {
        console.warn("Non-fatal: refund notification email failed:", err && err.message);
      }
    }
    restoredResults.push({
      code: ledger.code,
      restoredCents: deltaCents,
      balanceCents: result.balanceCents
    });
  }

  if (redemptions.length === 1) return restoredResults[0];
  return {
    cards: restoredResults,
    restoredCents: restoredResults.reduce((sum, r) => sum + Number(r.restoredCents || 0), 0)
  };
}

/**
 * The order signal the whole retention sequence hangs off.
 *
 * ONE LIGHTWEIGHT ROW, not a copy of the order -- Stripe stays the system of
 * record (docs/STATE-LAYER.md). What is stored is the address, its hash, the
 * product ids and categories, and the timestamp: exactly what a delayed email
 * needs to be written days later without calling Stripe back.
 *
 * The product ids come from session metadata written at checkout
 * (`retention_product_ids` / `retention_categories` in workers/checkout.js), so
 * this costs no extra Stripe request. Both writes are INSERT OR IGNORE, so a
 * redelivered event records nothing and queues nothing.
 */
async function recordAndSchedule(session, env, ctx, now = Date.now()) {
  if (!env.STATE_DB) return null;
  const email = buyerEmailOf(session);
  if (!email) return null;
  const metadata = session.metadata || {};
  const splitList = (value) =>
    String(value || "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);

  const signal = await recordOrder(
    env.STATE_DB,
    {
      orderId: session.id,
      email,
      productIds: splitList(metadata.retention_product_ids),
      categories: splitList(metadata.retention_categories)
    },
    now
  );
  const queued = await scheduleOrderSequence(
    env.STATE_DB,
    {
      order_id: session.id,
      email,
      placed_at: now,
      product_ids: splitList(metadata.retention_product_ids).join(","),
      categories: splitList(metadata.retention_categories).join(",")
    },
    now,
    // `usageGuideDelayDays` at /admin. The switch beside it is read at send
    // time by the drain, not here -- turning it off has to stop what is
    // already queued.
    await loadSiteSettings(env, ctx)
  );
  return { recorded: signal.recorded, queued };
}

/**
 * The customer's copy of the order, for /orders.html (state/orders.js).
 *
 * Keyed by a hash of the address, never the address. INSERT OR IGNORE on the
 * session id, so a redelivery writes nothing. The line items come from the
 * same read the owner's email uses (lineItemsFor memoises per session); when
 * Stripe cannot be read the row is still written with an empty list rather
 * than not at all, because a total and a date are worth more to the customer
 * than nothing -- and then this step THROWS, so the event lands in
 * `failures` and Stripe redelivers it: the redelivery reads the lines again
 * and recordOrderRow fills in a row whose list is still "[]". Without the
 * throw a five-second Stripe blip would freeze that customer's order with
 * no lines for good. (A list cut short between pages -- an order of more than
 * a hundred lines whose second page failed -- is stored as read; the repair
 * only fills an EMPTY list.) A missing order is the failure the page exists
 * to stop.
 */
async function persistOrder(session, env) {
  if (!env.STATE_DB) return null;
  // A session id (cs_*) or express PaymentIntent id (pi_*) is valid; anything
  // else is nothing a Stripe retry can fix.
  if (typeof session.id !== "string" || !/^(cs|pi)_[A-Za-z0-9_]+$/.test(session.id)) {
    console.warn("order-history: no usable session id; nothing recorded");
    return { recorded: false, reason: "no-session-id" };
  }
  const email = buyerEmailOf(session);
  if (!email) return null;
  let paymentIntent = paymentIntentIdOf(session);
  if (!paymentIntent && session.mode === "subscription" && session.invoice) {
    if (typeof session.invoice === "object" && session.invoice.payment_intent) {
      const invPi = session.invoice.payment_intent;
      paymentIntent =
        typeof invPi === "string"
          ? invPi
          : invPi && typeof invPi === "object"
            ? invPi.id || ""
            : "";
    } else if (typeof session.invoice === "string" && env && env.STRIPE_SECRET_KEY) {
      const inv = await stripeGet(env, `/invoices/${encodeURIComponent(session.invoice)}`).catch(
        () => null
      );
      const invPi = inv && inv.payment_intent;
      paymentIntent =
        typeof invPi === "string"
          ? invPi
          : invPi && typeof invPi === "object"
            ? invPi.id || ""
            : "";
    }
  }
  const { items, transient } = await lineItemsFor(session, env);
  const normalized = normalizeLineItems(items || []);
  // Purely digital gift-card orders are already issued and emailed above, so
  // recording them as "fulfilled" keeps them out of the physical shipping queue
  // and shows the customer an accurate status on /orders.html.
  const isGiftCardOnly =
    normalized.length > 0 && normalized.every((line) => line.kind === "gift-card");
  const hasTicketLines = normalized.some(
    (line) => line.kind === "ticket" || String(line.productId || "").startsWith("ticket-")
  );
  const now = Date.now();
  const hasFutureScheduledGiftCard = giftCardUnitsFrom(session.metadata).some(
    (unit) => Number.isFinite(unit.deliverAtMs) && unit.deliverAtMs > now
  );
  const created = Number(session.created);
  const rawDelivery = isGiftCardOnly ? "digital" : deliveryKindOf(session);
  const delivery = rawDelivery === "digital" && hasTicketLines ? "workshop" : rawDelivery;
  const metadata = (session && session.metadata) || {};
  const isGiftOrder = metadata.is_gift_order === "true";
  const hidePrices =
    metadata.hide_prices === "true" || (isGiftOrder && metadata.hide_prices !== "false");
  const pickupMarket = delivery === "pickup" ? oneLine(metadata.pickup_market) || null : null;
  const totals = extractOrderTotals(session);
  const row = await recordOrderRow(env.STATE_DB, {
    sessionId: session.id,
    email,
    paymentIntent,
    created: Number.isFinite(created) && created > 0 ? created * 1000 : now,
    amountTotal: totals.amountTotalCents,
    amountSubtotal: deriveOrderSubtotalCents(session, totals, totals.amountTotalCents),
    amountDiscount: totals.amountDiscountCents,
    discountCode: totals.discountCode,
    giftCardApplied: totals.giftCardAppliedCents,
    amountShipping: totals.amountShippingCents,
    amountTax: totals.amountTaxCents,
    currency: typeof session.currency === "string" ? session.currency : "usd",
    status: isGiftCardOnly && !hasFutureScheduledGiftCard ? "fulfilled" : "processing",
    delivery,
    pickupMarket,
    isGiftOrder,
    hidePrices,
    orderNote: metadata.order_note || null,
    items: items || []
  });
  // Only a TRANSIENT failure is worth a redelivery: Stripe answering 4xx
  // (nothing to read) would fail the same way for three days of retries.
  if (items === null && transient) {
    throw new Error(
      `line items for ${session.id} could not be read; row written without them, redelivery fills them in`
    );
  }
  return row;
}

/**
 * A full refund reaches the customer's page as "Refunded". Runs off the
 * charge.refunded event whether or not a gift card was involved -- the
 * gift-card restore above has its own, earlier return for orders without
 * one. A partial refund leaves the status alone.
 */
async function markOrderRefunded(charge, env) {
  if (!env.STATE_DB) return null;
  const intent =
    charge.payment_intent && typeof charge.payment_intent === "object"
      ? charge.payment_intent.id
      : charge.payment_intent;
  if (!intent) return null;
  const refundedCents = Number(charge.amount_refunded || 0);
  const chargedCents = Number(charge.amount);
  const fullyRefunded =
    charge.refunded === true || (Number.isFinite(chargedCents) && refundedCents >= chargedCents);
  if (!fullyRefunded) return { marked: false, partialRefund: true };
  const marked = await markRefunded(env.STATE_DB, intent);
  let cancelledEmails = 0;
  let cancelledDeliveries = 0;
  let order = null;
  try {
    order = await findOrderByPaymentIntent(env.STATE_DB, intent);
    if (order && order.session_id) {
      cancelledEmails = await cancelPendingOrderEmails(env.STATE_DB, order.session_id);
      const out = await cancelScheduledGiftCardDeliveries(env.STATE_DB, order.session_id);
      cancelledDeliveries = out.cancelled || 0;
    }
  } catch (err) {
    console.warn("stripe-webhook: refund cancellation cleanup failed:", err && err.message);
  }
  if (order && order.session_id) {
    try {
      await cancelAttendeesForSession(env.STATE_DB, order.session_id);
    } catch (err) {
      console.warn("stripe-webhook: refund attendee scrub failed:", err && err.message);
    }
  }
  return { marked, cancelledEmails, cancelledDeliveries };
}

/**
 * Points for this order, and a payout if the balance has reached the threshold.
 *
 * Runs off the webhook and nowhere else: a credit on the strength of a request
 * body is exactly the hole audit finding C-1 closed. `credit` is idempotent on
 * the order id, so a redelivery pays nothing twice.
 */
async function creditPoints(session, env, ctx, now = Date.now()) {
  if (!env.STATE_DB) return null;
  const email = buyerEmailOf(session);
  if (!email) return null;
  // `amount_subtotal` is the goods before shipping and tax -- points are earned
  // on what was bought, not on the postage. Minus `total_details.amount_discount`,
  // which is where Stripe reports both a promo code and a gift card applied at
  // checkout (the card is an amount_off coupon): points are earned on the money
  // actually paid for goods, never on a discount, and a card paid for by points
  // must not earn points back. Shipping and tax stay excluded either way.
  const hasSubtotal = session.amount_subtotal !== undefined && session.amount_subtotal !== null;
  let cents = Number(hasSubtotal ? session.amount_subtotal : session.amount_total);
  if (hasSubtotal) {
    const discount = Number(session.total_details && session.total_details.amount_discount);
    if (Number.isFinite(discount) && discount > 0) cents = Math.max(0, cents - discount);
  }
  if (!Number.isFinite(cents) || cents <= 0) return null;
  return creditLoyaltyForOrder(env, ctx, { orderId: session.id, email, amountCents: cents }, now);
}

/**
 * Books this order's revenue in Umami, once, from the server.
 *
 * THIS FUNCTION MUST NEVER THROW AND MUST NEVER BE AWAITED IN A WAY THAT CAN
 * FAIL THE WEBHOOK. It is the only step here that talks to a third party that
 * has nothing to do with the order being fulfilled. Everything it can go wrong
 * about -- no binding, no website id, an unusable amount, a timeout, a rejected
 * User-Agent -- returns a reason and logs it. A thrown error here would make
 * the webhook answer non-2xx, which makes Stripe redeliver, which re-runs the
 * money path. Analytics is not allowed to cost that.
 *
 * `payment_status` is checked explicitly rather than trusted from the event
 * type: `checkout.session.completed` fires for a session that COMPLETED, which
 * for an asynchronous payment method can mean "unpaid, we will tell you later".
 * Only "paid" is money. ("no_payment_required" -- a 100%-gift-card order -- is
 * deliberately NOT reported: Stripe captured nothing, so booking it as revenue
 * would inflate the takings by the value of a card the shop had already been
 * paid for once.)
 *
 * @returns {Promise<object|null>} an outcome for the webhook's own log/response.
 */
async function reportRevenue(session, env, ctx) {
  if (!env.STATE_DB) return { sent: false, reason: "no-state-db" };
  if (session.payment_status !== "paid") {
    return { sent: false, reason: `payment-status-${session.payment_status || "unknown"}` };
  }
  const websiteId = String(env.UMAMI_WEBSITE_ID || "").trim();
  /* Read from the Worker's own env, never from the site build: the Worker has
     no filesystem and no access to assets/data/content.json, and a Worker that
     silently stopped reporting revenue because a static build changed would be
     the worst kind of failure. Unset is a defined state -- log once and do
     nothing, exactly like the unset coupon ids. */
  if (!websiteId) {
    console.warn("stripe-webhook: UMAMI_WEBSITE_ID is not set -- revenue is not being reported");
    return { sent: false, reason: "not-configured" };
  }

  const body = buildOrderPaidPayload(session, websiteId);
  if (!body) return { sent: false, reason: "unusable-amount" };

  /* Claimed BEFORE the send and never released afterwards. A redelivered
     Stripe event (or a retry after some later step threw) must not book the
     same money twice -- an analytics send is not idempotent at the far end,
     and an overstated Revenue report is worse than a missing row because it
     looks right. */
  let claimed;
  try {
    claimed = await claimAnalyticsSend(env.STATE_DB, ORDER_PAID, session.id);
  } catch (err) {
    console.error("analytics: could not claim the revenue send:", err && err.message);
    return { sent: false, reason: "claim-failed" };
  }
  if (!claimed) return { sent: false, reason: "already-sent" };

  /* Fire and forget. waitUntil keeps the isolate alive until the POST settles
     without holding the webhook's response, so Stripe gets its 200 at the same
     speed it did before analytics existed. */
  const attempt = sendToUmami(body).then(async (outcome) => {
    if (!outcome.sent) {
      console.error(`analytics: "Order Paid" was not recorded (${outcome.reason})`);
      /* Only give the claim back when the request provably never left. A send
         that timed out or returned a bad status may well have been recorded at
         the other end, and re-sending it would double-count. */
      if (outcome.reason === "no-fetch") {
        try {
          await releaseAnalyticsSend(env.STATE_DB, ORDER_PAID, session.id);
        } catch {
          /* best-effort */
        }
      }
    }
    return outcome;
  });
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(attempt);
  return { sent: true, queued: true, revenue: body.payload.data.revenue };
}

/* ------------------------------------------- disputes & payment failures */

/** Error types/codes indicating a systemic or integration failure worth alerting. */
const SYSTEMIC_PAYMENT_ERROR_TYPES = new Set([
  "invalid_request_error",
  "api_error",
  "api_connection_error",
  "rate_limit_error",
  "idempotency_error"
]);

const SYSTEMIC_PAYMENT_ERROR_CODES = new Set([
  "invalid_request_error",
  "api_error",
  "processing_error",
  "authentication_required"
]);

function stripeObjectId(value) {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object" && typeof value.id === "string") return value.id.trim();
  return "";
}

function formatIsoTimestamp(epochSeconds) {
  const sec = Number(epochSeconds);
  if (!Number.isFinite(sec) || sec <= 0) return "";
  return new Date(sec * 1000).toISOString();
}

/**
 * Handles `charge.dispute.created`:
 *   - Looks up the matching order in D1 (by PaymentIntent) to attach the
 *     session id and tracking URL to the owner alert.
 *   - Marks the order status `"disputed"` in D1 and cancels any pending unsent
 *     retention emails for that session so we never send a cheerful review ask
 *     during an open chargeback.
 *   - Immediately calls `alertOwner` keyed on `dispute:created:${dispute.id}`.
 */
export async function handleDisputeCreated(dispute, env, ctx) {
  const obj = dispute || {};
  const disputeId = stripeObjectId(obj.id) || "unknown";
  const reason = oneLine(obj.reason) || "unknown";
  const amountCents = Number(obj.amount);
  const currency = String(obj.currency || "usd").toUpperCase();
  const dueByIso = formatIsoTimestamp(obj.evidence_details && obj.evidence_details.due_by);
  const chargeId = stripeObjectId(obj.charge);
  const paymentIntent = stripeObjectId(obj.payment_intent);

  let order = null;
  let orderMarked = false;
  let cancelledEmails = 0;

  if (env && env.STATE_DB && paymentIntent) {
    await ensureSchema(env.STATE_DB);
    order = await findOrderByPaymentIntent(env.STATE_DB, paymentIntent);
    orderMarked = await markOrderStatusByPaymentIntent(env.STATE_DB, paymentIntent, "disputed");
    if (order && order.session_id) {
      cancelledEmails = await cancelPendingOrderEmails(env.STATE_DB, order.session_id);
      await cancelScheduledGiftCardDeliveries(env.STATE_DB, order.session_id).catch(() => {});
    }
  }
  if (paymentIntent && env && env.STRIPE_SECRET_KEY) {
    let disputedSession = null;
    try {
      disputedSession = await findSessionByPaymentIntent(env, paymentIntent);
      if (!disputedSession) {
        const pi = await stripeGet(env, `/payment_intents/${encodeURIComponent(paymentIntent)}`);
        if (isExpressPaymentIntent(pi)) disputedSession = pi;
      }
      if (disputedSession) {
        await revokePurchasedGiftCards(disputedSession, env, ctx, "order_disputed", disputeId);
      }
    } catch (err) {
      console.warn("stripe-webhook: dispute gift-card revoke failed:", err && err.message);
    }
    const loyaltyOrderId =
      (disputedSession && disputedSession.id) || (order && order.session_id) || "";
    if (loyaltyOrderId) {
      try {
        await revokeLoyaltyForOrder(env, loyaltyOrderId, "order_disputed", Date.now(), ctx);
      } catch (err) {
        console.warn("stripe-webhook: dispute loyalty revoke failed:", err && err.message);
      }
      await revokeReferralForOrder(env, loyaltyOrderId, "order_disputed", Date.now(), ctx);
    }
  }

  const amountDisplay = Number.isFinite(amountCents) ? `${dollars(amountCents)} ${currency}` : "";
  await alertOwner(env, ctx, {
    key: `dispute:created:${disputeId}`,
    subject: `Chargeback opened (${reason}): ${amountDisplay || disputeId}`,
    details: {
      dispute: disputeId,
      reason,
      amount: amountDisplay || "unknown",
      "evidence due by": dueByIso || "check Stripe Dashboard",
      charge: chargeId,
      "payment intent": paymentIntent,
      "checkout session": (order && order.session_id) || "(not in local orders table)",
      "tracking url": (order && order.tracking_url) || "(none on file)",
      "retention emails cancelled": String(cancelledEmails),
      dashboard: `https://dashboard.stripe.com/disputes/${encodeURIComponent(disputeId)}`
    }
  });

  return {
    disputeId,
    reason,
    amountCents: Number.isFinite(amountCents) ? amountCents : null,
    currency,
    evidenceDueBy: dueByIso || null,
    chargeId: chargeId || null,
    paymentIntent: paymentIntent || null,
    sessionId: (order && order.session_id) || null,
    trackingUrl: (order && order.tracking_url) || null,
    orderMarked,
    cancelledEmails
  };
}

/**
 * Handles `charge.dispute.closed`:
 *   - Updates order status in D1 (`"disputed_lost"` when `dispute.status === "lost"`,
 *     or restores `"shipped"` when tracking is on file else `"paid"` when `"won"`).
 *   - Immediately calls `alertOwner` with the final dispute outcome.
 */
export async function handleDisputeClosed(dispute, env, ctx) {
  const obj = dispute || {};
  const disputeId = stripeObjectId(obj.id) || "unknown";
  const finalStatus =
    String(obj.status || "")
      .trim()
      .toLowerCase() || "unknown";
  const reason = oneLine(obj.reason) || "unknown";
  const amountCents = Number(obj.amount);
  const currency = String(obj.currency || "usd").toUpperCase();
  const chargeId = stripeObjectId(obj.charge);
  const paymentIntent = stripeObjectId(obj.payment_intent);

  let order = null;
  let nextOrderStatus = null;
  let orderMarked = false;

  if (env && env.STATE_DB && paymentIntent) {
    await ensureSchema(env.STATE_DB);
    order = await findOrderByPaymentIntent(env.STATE_DB, paymentIntent);
    if (finalStatus === "lost") {
      nextOrderStatus = "disputed_lost";
    } else if (finalStatus === "won") {
      nextOrderStatus = order && order.tracking_url ? "shipped" : "paid";
    }
    if (nextOrderStatus) {
      orderMarked = await markOrderStatusByPaymentIntent(
        env.STATE_DB,
        paymentIntent,
        nextOrderStatus
      );
    }
  }

  const amountDisplay = Number.isFinite(amountCents) ? `${dollars(amountCents)} ${currency}` : "";
  await alertOwner(env, ctx, {
    key: `dispute:closed:${disputeId}`,
    subject: `Dispute closed (${finalStatus}): ${amountDisplay || disputeId}`,
    details: {
      dispute: disputeId,
      outcome: finalStatus,
      reason,
      amount: amountDisplay || "unknown",
      charge: chargeId,
      "payment intent": paymentIntent,
      "checkout session": (order && order.session_id) || "(not in local orders table)",
      "order status": nextOrderStatus || (order && order.status) || "unchanged",
      dashboard: `https://dashboard.stripe.com/disputes/${encodeURIComponent(disputeId)}`
    }
  });

  return {
    disputeId,
    status: finalStatus,
    paymentIntent: paymentIntent || null,
    nextOrderStatus,
    orderMarked
  };
}

/**
 * Handles `payment_intent.payment_failed`:
 *   - Emits a PII-free structured JSON log (payment_intent id, failure code,
 *     decline code, amount).
 *   - Calls `alertOwner` ONLY for non-routine/systemic failures (e.g.
 *     `invalid_request_error`, `api_error`, `api_connection_error`,
 *     `rate_limit_error`, `idempotency_error`, `processing_error`, or
 *     `authentication_required`), never for ordinary `card_declined` or
 *     `insufficient_funds` to avoid alert fatigue.
 */
export async function handlePaymentIntentFailed(paymentIntent, env, ctx) {
  const pi = paymentIntent || {};
  const piId = stripeObjectId(pi.id) || "unknown";
  const lastErr =
    pi.last_payment_error && typeof pi.last_payment_error === "object" ? pi.last_payment_error : {};
  const errorType = oneLine(lastErr.type).toLowerCase();
  const code = oneLine(lastErr.code).toLowerCase();
  const declineCode = oneLine(lastErr.decline_code).toLowerCase();
  const amount = Number.isFinite(Number(pi.amount)) ? Number(pi.amount) : null;

  // Strictly no PII: only Stripe intent id, error codes, and numeric amount.
  console.log(
    JSON.stringify({
      event: "payment_intent_failed",
      payment_intent: piId,
      error_type: errorType || null,
      code: code || null,
      decline_code: declineCode || null,
      amount
    })
  );

  const systemic =
    SYSTEMIC_PAYMENT_ERROR_TYPES.has(errorType) ||
    SYSTEMIC_PAYMENT_ERROR_CODES.has(code) ||
    SYSTEMIC_PAYMENT_ERROR_CODES.has(declineCode);

  if (systemic) {
    const failureTag = code || declineCode || errorType || "systemic";
    await alertOwner(env, ctx, {
      key: `payment-failed:${failureTag}`,
      subject: `Systemic Stripe payment failure (${failureTag})`,
      details: {
        "payment intent": piId,
        "error type": errorType || "unknown",
        code: code || "none",
        "decline code": declineCode || "none",
        amount: amount !== null ? dollars(amount) : "unknown"
      }
    });
  }

  return {
    paymentIntent: piId,
    errorType: errorType || null,
    code: code || null,
    declineCode: declineCode || null,
    amount,
    alerted: systemic
  };
}

/**
 * Identifies PaymentIntents created by POST /api/express-checkout (as opposed
 * to Checkout Sessions, which are already fulfilled on checkout.session.completed).
 */
function isExpressPaymentIntent(pi) {
  return Boolean(
    pi &&
    typeof pi.id === "string" &&
    pi.id.startsWith("pi_") &&
    pi.metadata &&
    pi.metadata.yl_checkout_flow === "express"
  );
}

/**
 * Reconstructs Stripe-like line items from compact `metadata.yl_items` stored
 * on an express PaymentIntent so order persistence and confirmation emails work
 * identically to Checkout Sessions.
 */
function parseExpressLineItems(metadata) {
  return decodeExpressItemsMetadata(metadata).map((item) => ({
    description: item.name,
    quantity: item.quantity,
    amount_subtotal: item.unitAmount * item.quantity,
    amount_total: item.unitAmount * item.quantity,
    price: {
      unit_amount: item.unitAmount,
      product: {
        name: item.name,
        metadata: {
          yl_product_id: item.id,
          yl_variant: item.variant,
          yl_kind: item.kind
        }
      }
    }
  }));
}

/**
 * Reconstructs a Stripe-like line item from single-item PDP subscription
 * metadata when `session.line_items` and `metadata.yl_items` are absent.
 */
function parseSubscriptionLineItems(metadata) {
  const md = metadata || {};
  const productId = String(md.yl_product_id || "").trim();
  const baseName = String(md.yl_product_name || productId || "").trim();
  if (!baseName) return [];
  const variant = String(md.yl_variant_label || "").trim();
  const quantity = Math.max(1, Number.parseInt(md.yl_quantity, 10) || 1);
  const unitAmount = Math.max(0, Number.parseInt(md.yl_unit_amount_cents, 10) || 0);
  const lineTotal = unitAmount * quantity;
  const description =
    variant && !baseName.toLowerCase().includes(variant.toLowerCase())
      ? `${baseName} (${variant})`
      : baseName;
  return [
    {
      description,
      quantity,
      amount_subtotal: lineTotal,
      amount_total: lineTotal,
      price: {
        unit_amount: unitAmount,
        product: {
          name: baseName,
          metadata: {
            yl_product_id: productId,
            yl_variant: variant,
            yl_kind: "product"
          }
        }
      }
    }
  ];
}

/**
 * Adapts a succeeded express PaymentIntent into the Checkout Session shape
 * consumed by the idempotent fulfillment steps below.
 */
function expressPaymentIntentToSession(pi) {
  const meta = (pi && pi.metadata) || {};
  const latestCharge =
    pi && pi.latest_charge && typeof pi.latest_charge === "object" ? pi.latest_charge : null;
  const billingDetails = (latestCharge && latestCharge.billing_details) || {};
  const shipping = (pi && pi.shipping) || null;
  const email =
    (typeof pi.receipt_email === "string" && pi.receipt_email.trim()) ||
    (typeof billingDetails.email === "string" && billingDetails.email.trim()) ||
    "";
  const name =
    (shipping && typeof shipping.name === "string" && shipping.name.trim()) ||
    (typeof billingDetails.name === "string" && billingDetails.name.trim()) ||
    "";
  const amountTotal = Number(pi.amount_received || pi.amount || 0);
  const subtotalMeta = Number.parseInt(meta.yl_subtotal_cents, 10);
  const promoDiscount =
    Number.parseInt(meta.promo_discount_cents || meta.yl_discount_cents, 10) || 0;
  const redemptions = parseGiftCardRedemptions(meta);
  const totalGcGoodsCents = redemptions.reduce((sum, r) => sum + r.goodsCents, 0);
  const shippingCents = Number.parseInt(meta.yl_shipping_cents, 10) || 0;
  const taxCents = Number.parseInt(meta.yl_tax_cents, 10) || 0;

  return {
    id: pi.id,
    payment_intent: pi.id,
    payment_status: "paid",
    status: "complete",
    created: pi.created,
    currency: pi.currency || "usd",
    amount_total: amountTotal,
    amount_subtotal: Number.isFinite(subtotalMeta) ? subtotalMeta : amountTotal,
    metadata: meta,
    customer_email: email || null,
    customer_details: {
      email: email || null,
      name: name || null,
      address: billingDetails.address || (shipping && shipping.address) || null
    },
    shipping_details: shipping,
    total_details: {
      amount_discount: promoDiscount + totalGcGoodsCents,
      amount_shipping: shippingCents,
      amount_tax: taxCents
    },
    line_items: {
      data: parseExpressLineItems(meta),
      has_more: false
    }
  };
}

/**
 * Shared idempotent fulfillment pipeline for both paid Checkout Sessions and
 * succeeded Express Checkout PaymentIntents.
 */
async function fulfillPaidSession(session, env, ctx, outcome, failures) {
  const runStep = async (key, label, fn) => {
    try {
      outcome[key] = await fn();
    } catch (err) {
      failures.push(`${label}: ${err && err.message}`);
    }
  };

  const meta = (session && session.metadata) || {};
  if (
    meta.yl_checkout_flow === "express" &&
    meta.yl_has_physical === "true" &&
    meta.yl_ship_country
  ) {
    const addr = (session.shipping_details && session.shipping_details.address) || {};
    const actualCountry = String(addr.country || "")
      .trim()
      .toUpperCase();
    const actualState = String(addr.state || "")
      .trim()
      .toUpperCase();
    const actualZip5 = String(addr.postal_code || "")
      .trim()
      .slice(0, 5);
    const mismatch =
      actualCountry !== String(meta.yl_ship_country).toUpperCase() ||
      (meta.yl_ship_state && actualState !== String(meta.yl_ship_state).toUpperCase()) ||
      (meta.yl_ship_zip5 && actualZip5 !== String(meta.yl_ship_zip5));
    if (mismatch) {
      outcome.shippingTampered = true;
      // Payment is already captured: settle gift-card holds, inventory holds,
      // and the orders row before halting fulfillment/emails so a 24h DO alarm
      // cannot refund an already-spent gift card and a 35m TTL cannot reopen a
      // single-use promo code.
      try {
        outcome.redemption = await settleRedemption(session, env);
      } catch (err) {
        if (err instanceof LedgerError && err.code === "reservation_not_active") {
          outcome.redemption = { failed: err.code, halted: true };
        } else {
          failures.push(`redemption: ${err && err.message}`);
        }
      }
      await runStep("inventory", "inventory", () => commitInventoryForSession(session, env, ctx));
      await runStep("orderHistory", "order-history", () => persistOrder(session, env));
      alertOwner(env, ctx, {
        key: `express-shipping-tampered:${session.id}`,
        subject: "Express order held — shipping address changed during payment confirmation",
        details: {
          "payment intent": session.id,
          expected: `${meta.yl_ship_state || ""} ${meta.yl_ship_zip5 || ""} ${meta.yl_ship_country}`,
          received: `${actualState} ${actualZip5} ${actualCountry}`,
          "what to do":
            "Review the PaymentIntent in Stripe Dashboard before packing; refund if shipping region or sales tax changed."
        }
      });
      return { halted: true };
    }
  }
  try {
    outcome.redemption = await settleRedemption(session, env);
  } catch (err) {
    if (err instanceof LedgerError && err.code === "reservation_not_active") {
      const heldRedemptions = parseGiftCardRedemptions(session.metadata);
      const maskedCards = heldRedemptions.length
        ? heldRedemptions.map((r) => maskGiftCardCode(r.code)).join(", ")
        : maskGiftCardCode((session.metadata && session.metadata.gift_card_redeemed_code) || "");
      outcome.redemption = { failed: err.code, halted: true };
      alertOwner(env, ctx, {
        key: `gift-card-commit-conflict:${session.id}`,
        subject: "Order held — gift card reservation was no longer active when payment cleared",
        details: {
          "checkout session": session.id,
          "gift card": maskedCards,
          error: err.message,
          "what to do":
            "Verify the gift-card balance and payment in Stripe before packing or refunding."
        }
      });
      return { halted: true };
    }
    failures.push(`redemption: ${err && err.message}`);
  }
  for (const [key, label, fn] of [
    ["inventory", "inventory", () => commitInventoryForSession(session, env, ctx)],
    [
      "workshopAttendees",
      "workshop-attendees",
      () =>
        env.STATE_DB
          ? commitAttendeesForSession(env.STATE_DB, session.id, {
              name:
                (session.customer_details && session.customer_details.name) ||
                (session.shipping_details && session.shipping_details.name) ||
                "",
              email: buyerEmailOf(session)
            })
          : null
    ],
    ["issued", "gift-card issue", () => issuePurchasedCards(session, env, ctx)],
    ["retention", "retention", () => recordAndSchedule(session, env, ctx)],
    ["loyalty", "loyalty", () => creditPoints(session, env, ctx)],
    ["referral", "referral", () => attributeReferralForOrder(env, ctx, session)],
    ["orderHistory", "order-history", () => persistOrder(session, env)],
    ["giftNote", "gift-note", () => emailGiftNoteLink(session, env)],
    ["sizeConfirmation", "size-confirmation", () => emailSizeConfirmation(session, env, ctx)]
  ]) {
    await runStep(key, label, fn);
  }
  for (const [key, fallback, logFn, msg, fn] of [
    [
      "ownerNotice",
      { ok: false, reason: "threw" },
      console.warn,
      "Non-fatal: owner order email threw (ignored):",
      () => emailOwnerOrderNotice(session, env, ctx)
    ],
    [
      "buyerConfirmation",
      { ok: false, reason: "threw" },
      console.warn,
      "Non-fatal: buyer order confirmation threw (ignored):",
      () =>
        emailBuyerOrderConfirmation(session, env, ctx, {
          loyaltyPoints:
            outcome.loyalty && Number(outcome.loyalty.points) > 0
              ? Number(outcome.loyalty.points)
              : 0
        })
    ],
    [
      "revenue",
      { sent: false, reason: "threw" },
      console.error,
      "analytics: revenue reporting threw (ignored):",
      () => reportRevenue(session, env, ctx)
    ],
    ...(session && session.mode === "subscription"
      ? [
          [
            "subscriptionWelcome",
            { sent: false, reason: "threw" },
            console.warn,
            "Non-fatal: subscription welcome email threw (ignored):",
            () => sendSubscriptionWelcomeEmail(session, env)
          ]
        ]
      : [])
  ]) {
    try {
      outcome[key] = await fn();
    } catch (err) {
      logFn(msg, err && err.message);
      outcome[key] = fallback;
    }
  }
  return { halted: false };
}

/**
 * Runs the sub-handlers for one verified event. Each is isolated: a failure is
 * collected, not propagated immediately, so one broken step cannot stop the
 * others from running. Anything collected is re-thrown at the end so Stripe
 * retries the event as a whole -- which is safe because every step is
 * idempotent.
 */
export async function processStripeEvent(event, env, ctx) {
  const failures = [];
  const outcome = { type: event.type };

  if (
    event.type === "checkout.session.completed" ||
    event.type === "checkout.session.async_payment_succeeded"
  ) {
    const session = event.data.object || {};
    if (!isFulfillable(session)) {
      outcome.deferred = `payment-status-${session.payment_status || "unknown"}`;
      console.warn(`Session ${session.id} completed ${outcome.deferred}; fulfilment deferred`);
      outcome.redemption = null;
      outcome.issued = [];
      outcome.ownerNotice = { skipped: outcome.deferred };
      outcome.buyerConfirmation = { skipped: outcome.deferred };
      outcome.revenue = { sent: false, reason: outcome.deferred };
      try {
        outcome.inventory = await holdForDelayedPayment(session, env);
      } catch (err) {
        const error = new Error(`inventory: ${err && err.message}`);
        error.partial = outcome;
        throw error;
      }
      if (env.STATE_DB) {
        await extendPromoRedemption(env.STATE_DB, session.id, ASYNC_PAYMENT_HOLD_MS).catch(
          (err) => {
            console.warn("stripe-webhook: extendPromoRedemption failed:", err && err.message);
          }
        );
        await extendPendingAttendees(env.STATE_DB, session.id, ASYNC_PAYMENT_HOLD_MS).catch(
          (err) => {
            console.error("stripe-webhook: extendPendingAttendees failed:", err && err.message);
            throw err;
          }
        );
      }
      // Match the 14-day inventory hold on the gift-card ledger too: otherwise
      // the 24h DO alarm credits the card back while ACH/SEPA is still clearing,
      // letting the buyer double-spend the gift card before payment settles.
      const deferredRedemptions = parseGiftCardRedemptions(session.metadata);
      const deferredCodes = deferredRedemptions.length
        ? deferredRedemptions.map((r) => r.code)
        : session.metadata && session.metadata.gift_card_redeemed_code
          ? [session.metadata.gift_card_redeemed_code]
          : [];
      if (deferredCodes.length && env.GIFT_CARD_LEDGER) {
        try {
          if (deferredCodes.length === 1) {
            outcome.giftCardHold = await giftCardLedger(env, deferredCodes[0]).extend({
              sessionId: session.id,
              ttlMs: ASYNC_PAYMENT_HOLD_MS
            });
          } else {
            outcome.giftCardHolds = [];
            for (const c of deferredCodes) {
              outcome.giftCardHolds.push(
                await giftCardLedger(env, c).extend({
                  sessionId: session.id,
                  ttlMs: ASYNC_PAYMENT_HOLD_MS
                })
              );
            }
            outcome.giftCardHold = outcome.giftCardHolds[0];
          }
        } catch (err) {
          const error = new Error(`gift-card-hold: ${err && err.message}`);
          error.partial = outcome;
          throw error;
        }
      }
      return outcome;
    }
    if (session.mode === "subscription" && session.subscription) {
      const md = session.metadata || {};
      if (env.STATE_DB) {
        try {
          await ensureSchema(env.STATE_DB);
          const email = buyerEmailOf(session);
          const emailHash = email ? await hashEmail(email) : "";
          await upsertSubscription(env.STATE_DB, {
            subscriptionId:
              typeof session.subscription === "string"
                ? session.subscription
                : session.subscription.id,
            customerId:
              typeof session.customer === "string"
                ? session.customer
                : (session.customer && session.customer.id) || "",
            emailHash,
            status: "active",
            productId: md.yl_product_id || "",
            productName: md.yl_product_name || "",
            variantLabel: md.yl_variant_label || "",
            quantity: Number(md.yl_quantity) || 1,
            intervalKey: md.yl_interval_key || "every-30-days",
            unitAmountCents: Number(md.yl_unit_amount_cents) || 0
          });
          outcome.subscription = { recorded: true };
        } catch (err) {
          failures.push(`subscription: ${err && err.message}`);
        }
      }
      let hydrated = session;
      if (!session.line_items) {
        const synthesized = md.yl_items
          ? parseExpressLineItems(md)
          : md.yl_mixed_cart === "1"
            ? []
            : parseSubscriptionLineItems(md);
        if (synthesized.length) {
          hydrated = { ...session, line_items: { data: synthesized, has_more: false } };
        }
      }
      const subFulfillRes = await fulfillPaidSession(hydrated, env, ctx, outcome, failures);
      if (subFulfillRes && subFulfillRes.halted) return outcome;
    } else {
      const res = await fulfillPaidSession(session, env, ctx, outcome, failures);
      if (res && res.halted) return outcome;
    }
  } else if (event.type === "payment_intent.succeeded") {
    const pi = event.data.object || {};
    if (!isExpressPaymentIntent(pi)) {
      outcome.ignored = true;
    } else {
      let hydratedPi = pi;
      if (
        !pi.receipt_email &&
        typeof pi.latest_charge === "string" &&
        pi.latest_charge.trim() &&
        env &&
        env.STRIPE_SECRET_KEY
      ) {
        try {
          const ch = await stripeGet(
            env,
            `/charges/${encodeURIComponent(pi.latest_charge.trim())}`
          );
          if (ch && typeof ch === "object") hydratedPi = { ...pi, latest_charge: ch };
        } catch (err) {
          console.warn(
            `stripe-webhook: could not expand latest_charge ${pi.latest_charge}:`,
            err && err.message
          );
        }
      }
      const expressSession = expressPaymentIntentToSession(hydratedPi);
      const res = await fulfillPaidSession(expressSession, env, ctx, outcome, failures);
      if (res && res.halted) return outcome;
      const calcId = pi.metadata && pi.metadata.yl_tax_calculation_id;
      if (calcId) {
        const txRes = await createTaxTransactionFromCalculation(
          env,
          calcId,
          pi.id,
          `tax-tx:${pi.id}`
        );
        outcome.taxTransaction = txRes;
        if (!txRes.ok && txRes.retryable) {
          failures.push(`tax-transaction: ${txRes.error || txRes.status || "retryable"}`);
        }
      }
    }
  } else if (event.type === "payment_intent.canceled") {
    const pi = event.data.object || {};
    if (!isExpressPaymentIntent(pi)) {
      outcome.ignored = true;
    } else {
      try {
        outcome.expired = await handleSessionExpired(pi, env);
      } catch (err) {
        failures.push(`canceled: ${err && err.message}`);
      }
      try {
        outcome.inventory = await releaseInventoryForSession(
          pi,
          env,
          "payment_intent_canceled",
          ctx
        );
      } catch (err) {
        failures.push(`inventory: ${err && err.message}`);
      }
      if (env.STATE_DB && pi.id) {
        await releaseAttendeesForSession(env.STATE_DB, pi.id).catch((err) => {
          console.warn("stripe-webhook: releaseAttendeesForSession failed:", err && err.message);
        });
      }
    }
  } else if (event.type === "payment_intent.updated") {
    /* NOTE: Stripe does not send this event -- a metadata edit on a
       PaymentIntent fires nothing (verified against the event list,
       2026-09-04). The ship notice is really sent by the hourly cron sweep in
       routes/ship-notice.js. This branch stays so that, should Stripe ever
       add the event, the notice arrives within seconds instead of within the
       hour; it costs nothing while it never fires.

       PUSHED TO `failures` ON PURPOSE, unlike the owner's copy and the revenue
       ping in the branch above. This one is the customer's only push
       notification that their parcel exists, and a Resend outage must make
       Stripe redeliver rather than leave them watching a mailbox. */
    try {
      outcome.shipNotice = await emailShipNotice(event.data.object || {}, env, ctx);
    } catch (err) {
      failures.push(`ship-notice: ${err && err.message}`);
    }
  } else if (event.type === "checkout.session.async_payment_failed") {
    /* The delayed payment never cleared. The session is dead the same way an
       abandoned one is: the hold goes back on the card and the coupon goes. */
    try {
      outcome.expired = await handleSessionExpired(event.data.object || {}, env);
    } catch (err) {
      failures.push(`async-payment-failed: ${err && err.message}`);
    }
    try {
      outcome.inventory = await releaseInventoryForSession(
        event.data.object || {},
        env,
        "async_payment_failed",
        ctx
      );
    } catch (err) {
      failures.push(`inventory: ${err && err.message}`);
    }
    if (env.STATE_DB && event.data.object && event.data.object.id) {
      await releaseAttendeesForSession(env.STATE_DB, event.data.object.id).catch((err) => {
        console.warn("stripe-webhook: releaseAttendeesForSession failed:", err && err.message);
      });
    }
  } else if (event.type === "checkout.session.expired") {
    const session = event.data.object || {};
    try {
      outcome.expired = await handleSessionExpired(session, env);
    } catch (err) {
      failures.push(`expiry: ${err && err.message}`);
    }
    /* The units the session held go back on sale (routes/inventory.js). */
    try {
      outcome.inventory = await releaseInventoryForSession(session, env, "session_expired", ctx);
    } catch (err) {
      failures.push(`inventory: ${err && err.message}`);
    }
    if (env.STATE_DB && session.id) {
      await releaseAttendeesForSession(env.STATE_DB, session.id).catch((err) => {
        console.warn("stripe-webhook: releaseAttendeesForSession failed:", err && err.message);
      });
    }
    try {
      // Only when Stripe issued a recovery URL (or checkout.js recorded a
      // storefront recovery_cart fallback for tracked-stock carts), the
      // shopper left an address, AND they opted in to promotional email in
      // Checkout's own consent box.
      outcome.recovery = env.STATE_DB
        ? await scheduleRecoveryEmail(
            env.STATE_DB,
            session,
            Date.now(),
            retentionConfig(env).siteOrigin
          )
        : null;
    } catch (err) {
      failures.push(`recovery: ${err && err.message}`);
    }
  } else if (event.type === "charge.refunded") {
    try {
      outcome.refund = await handleChargeRefunded(event.data.object || {}, env, ctx);
    } catch (err) {
      failures.push(`refund: ${err && err.message}`);
    }
    /* A FULL refund puts the order's units back on the shelf; a partial one
       moves nothing (routes/inventory.js, same reading as the card share). */
    try {
      outcome.inventory = await restockInventoryForRefund(event.data.object || {}, env, ctx);
    } catch (err) {
      failures.push(`inventory: ${err && err.message}`);
    }
    /* ...and reaches the customer's order history as "Refunded". */
    try {
      outcome.orderHistory = await markOrderRefunded(event.data.object || {}, env);
    } catch (err) {
      failures.push(`order-history: ${err && err.message}`);
    }
  } else if (event.type === "charge.dispute.created") {
    try {
      outcome.dispute = await handleDisputeCreated(event.data.object || {}, env, ctx);
    } catch (err) {
      failures.push(`dispute-created: ${err && err.message}`);
    }
  } else if (event.type === "charge.dispute.closed") {
    try {
      outcome.dispute = await handleDisputeClosed(event.data.object || {}, env, ctx);
    } catch (err) {
      failures.push(`dispute-closed: ${err && err.message}`);
    }
  } else if (event.type === "payment_intent.payment_failed") {
    try {
      outcome.paymentFailed = await handlePaymentIntentFailed(event.data.object || {}, env, ctx);
    } catch (err) {
      failures.push(`payment-failed: ${err && err.message}`);
    }
  } else if (
    event.type === "customer.subscription.created" ||
    event.type === "customer.subscription.updated" ||
    event.type === "customer.subscription.deleted"
  ) {
    const sub = event.data.object || {};
    if (env.STATE_DB && sub.id) {
      try {
        await ensureSchema(env.STATE_DB);
        const custId =
          typeof sub.customer === "string" ? sub.customer : (sub.customer && sub.customer.id) || "";
        let email = (sub.customer && typeof sub.customer === "object" && sub.customer.email) || "";
        if (!email && custId && env.STRIPE_SECRET_KEY) {
          const cust = await stripeGet(env, `/customers/${encodeURIComponent(custId)}`).catch(
            () => null
          );
          if (cust && cust.email) email = cust.email;
        }
        const md = sub.metadata || {};
        const item = sub.items && Array.isArray(sub.items.data) ? sub.items.data[0] : null;
        const recurringCount =
          item && item.price && item.price.recurring && item.price.recurring.interval === "month"
            ? Number(item.price.recurring.interval_count)
            : 0;
        const derivedIntervalKey =
          recurringCount === 3
            ? "every-90-days"
            : recurringCount === 2
              ? "every-60-days"
              : recurringCount === 1
                ? "every-30-days"
                : "";
        const resumesAtMs =
          sub.pause_collection && Number(sub.pause_collection.resumes_at) > 0
            ? Number(sub.pause_collection.resumes_at) * 1000
            : null;
        const periodEndMs = sub.current_period_end ? Number(sub.current_period_end) * 1000 : null;
        const nextRenewalMs =
          resumesAtMs && (!periodEndMs || resumesAtMs > periodEndMs) ? resumesAtMs : periodEndMs;
        const rawStatus =
          event.type === "customer.subscription.deleted" ? "canceled" : sub.status || "active";
        const effectiveStatus =
          rawStatus === "active" && sub.pause_collection && String(md.yl_paused || "") === "1"
            ? "paused"
            : rawStatus;
        const subItemList = sub.items && Array.isArray(sub.items.data) ? sub.items.data : [];
        const summedQty =
          subItemList.length > 1
            ? subItemList.reduce((acc, it) => acc + Math.max(1, Number(it && it.quantity) || 1), 0)
            : Number((item && item.quantity) || md.yl_quantity) || 1;
        await upsertSubscription(env.STATE_DB, {
          subscriptionId: sub.id,
          customerId: custId,
          emailHash: email ? await hashEmail(email) : "",
          status: effectiveStatus,
          productId: md.yl_product_id || "",
          productName: md.yl_product_name || "",
          variantLabel: md.yl_variant_label || "",
          quantity: summedQty,
          intervalKey: md.yl_interval_key || derivedIntervalKey || "every-30-days",
          unitAmountCents:
            Number(md.yl_unit_amount_cents || (item && item.price && item.price.unit_amount)) || 0,
          currentPeriodEnd: nextRenewalMs,
          cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end)
        });
        outcome.subscription = { id: sub.id, status: effectiveStatus };
      } catch (err) {
        failures.push(`subscription-sync: ${err && err.message}`);
      }
    }
  } else if (event.type === "invoice.paid") {
    const inv = event.data.object || {};
    const subId =
      typeof inv.subscription === "string"
        ? inv.subscription
        : (inv.subscription && inv.subscription.id) || "";
    const isRenewal = inv.billing_reason === "subscription_cycle";
    const isImmediateShipment =
      inv.billing_reason === "subscription_update" && Number(inv.amount_paid) > 0;
    if (subId && (isRenewal || isImmediateShipment)) {
      try {
        const invLines = inv.lines && Array.isArray(inv.lines.data) ? inv.lines.data : [];
        const line = invLines[0] || null;
        const periodEnd =
          line && line.period && line.period.end ? Number(line.period.end) * 1000 : undefined;
        const md =
          (inv.subscription_details && inv.subscription_details.metadata) ||
          (line && line.metadata) ||
          {};
        const renewalItems = [];
        if (typeof md.yl_subscribe_items === "string" && md.yl_subscribe_items.trim()) {
          try {
            const parsed = JSON.parse(md.yl_subscribe_items);
            if (Array.isArray(parsed)) {
              for (const entry of parsed) {
                const pid = String((entry && (entry.id || entry.productId)) || "").trim();
                const qty = Math.max(1, Number((entry && (entry.q || entry.qty)) || 1) || 1);
                const variant = String(
                  (entry && (entry.v || entry.variant || entry.variantLabel)) || ""
                ).trim();
                if (pid) renewalItems.push({ id: pid, qty, variant });
              }
            }
          } catch {
            /* fall back to yl_product_id below */
          }
        }
        if (!renewalItems.length && md.yl_product_id) {
          renewalItems.push({
            id: String(md.yl_product_id).trim(),
            qty: Number(md.yl_quantity) || 1,
            variant: String(md.yl_variant_label || "").trim()
          });
        }
        const invoiceKey = inv.id || subId;
        if (env.STATE_DB) {
          await ensureSchema(env.STATE_DB);
          await updateSubscriptionStatus(env.STATE_DB, subId, {
            status: "active",
            ...(periodEnd !== undefined ? { currentPeriodEnd: periodEnd } : {})
          });
          const productIndex = await loadProductIndex(env, ctx).catch(() => new Map());
          const resolveStockUnit = (item) => {
            const entry = productIndex.get(item.id);
            if (entry) {
              const u = unitFor(entry, item.variant);
              if (u && u.id) return u.id;
            }
            if (item.variant && optionKey(item.variant)) {
              return unitId(item.id, item.variant);
            }
            return item.id;
          };
          const resolvedItems = renewalItems.map((item) => {
            const entry = productIndex.get(item.id);
            const stockUnit = resolveStockUnit(item);
            const candidates = stockUnit !== item.id ? [stockUnit, item.id] : [item.id];
            return {
              ...item,
              name: (entry && entry.name) || md.yl_product_name || item.id,
              stockUnit,
              candidates
            };
          });
          let invEmail =
            typeof inv.customer_email === "string" && inv.customer_email.trim()
              ? inv.customer_email.trim()
              : "";
          if (!invEmail && inv.customer && env.STRIPE_SECRET_KEY) {
            const cid =
              typeof inv.customer === "string"
                ? inv.customer
                : (inv.customer && inv.customer.id) || "";
            if (cid) {
              const cust = await stripeGet(env, `/customers/${encodeURIComponent(cid)}`).catch(
                () => null
              );
              if (cust && typeof cust.email === "string") invEmail = cust.email.trim();
            }
          }
          const invPi =
            typeof inv.payment_intent === "string"
              ? inv.payment_intent
              : inv.payment_intent && typeof inv.payment_intent === "object"
                ? inv.payment_intent.id || ""
                : "";
          const orderRowKey =
            typeof inv.id === "string" && /^in_[A-Za-z0-9_]{1,255}$/.test(inv.id)
              ? inv.id
              : /^pi_[A-Za-z0-9_]{1,255}$/.test(invPi)
                ? invPi
                : "";
          let orderRecorded = false;
          if (orderRowKey) {
            const orderItems = resolvedItems.length
              ? resolvedItems.map((it) => ({
                  name: it.name,
                  quantity: it.qty,
                  unitCents:
                    resolvedItems.length === 1 && Number(inv.amount_paid) > 0
                      ? Math.round(Number(inv.amount_paid) / it.qty)
                      : Number(md.yl_unit_amount_cents) || 0,
                  productId: it.id,
                  variant: it.variant,
                  kind: "subscription"
                }))
              : invLines.map((ln) => ({
                  name: String((ln && ln.description) || md.yl_product_name || "Subscription"),
                  quantity: Math.max(1, Number(ln && ln.quantity) || 1),
                  unitCents: Number((ln && ln.amount) || 0),
                  productId: String(md.yl_product_id || ""),
                  variant: String(md.yl_variant_label || ""),
                  kind: "subscription"
                }));
            let emailForOrder = invEmail;
            if (!emailForOrder) {
              const subRow = await getSubscriptionById(env.STATE_DB, subId).catch(() => null);
              if (subRow && subRow.emailHash) {
                const known = await env.STATE_DB.prepare(
                  "SELECT email FROM order_signals WHERE email_hash = ? ORDER BY placed_at DESC LIMIT 1"
                )
                  .bind(subRow.emailHash)
                  .first()
                  .catch(() => null);
                if (known && known.email) emailForOrder = String(known.email);
              }
            }
            if (emailForOrder) {
              const rec = await recordOrderRow(env.STATE_DB, {
                sessionId: orderRowKey,
                email: emailForOrder,
                paymentIntent: invPi || undefined,
                created: Number(inv.created) > 0 ? Number(inv.created) * 1000 : Date.now(),
                amountTotal: Number(inv.amount_paid) || 0,
                amountSubtotal: Number(inv.subtotal) || Number(inv.amount_paid) || 0,
                currency: typeof inv.currency === "string" ? inv.currency : "usd",
                status: "processing",
                delivery: "ship",
                items: orderItems
              });
              orderRecorded = Boolean(rec && rec.recorded);
            }
          }
          if (resolvedItems.length) {
            const uniqueIds = [...new Set(resolvedItems.flatMap((r) => r.candidates))];
            const counts = await availableCounts(env.STATE_DB, uniqueIds).catch(() => null);
            const lowItems = [];
            const deductedUnits = [];
            const nowMs = Date.now();
            for (const item of resolvedItems) {
              const matchedUnit = item.candidates.find(
                (cid) => counts && counts.get && typeof counts.get(cid) === "number"
              );
              const left = matchedUnit ? counts.get(matchedUnit) : null;
              if (typeof left === "number" && left < item.qty) {
                lowItems.push({ productId: matchedUnit || item.id, qty: item.qty, left });
              }
              if (orderRecorded && matchedUnit) {
                await env.STATE_DB.prepare(
                  "UPDATE inventory SET on_hand = MAX(0, on_hand - ?), updated_at = ? WHERE product_id = ?"
                )
                  .bind(item.qty, nowMs, matchedUnit)
                  .run()
                  .catch(() => {});
                deductedUnits.push(matchedUnit);
              }
            }
            if (deductedUnits.length) {
              tellRegister(env, ctx, deductedUnits);
            }
            if (lowItems.length) {
              const idList = lowItems.map((x) => x.productId).join(", ");
              const first = lowItems[0];
              alertOwner(env, ctx, {
                key: `subscription:low-stock:${invoiceKey}`,
                subject: `Low stock for subscription renewal (${idList})`,
                details:
                  lowItems.length === 1
                    ? {
                        subscriptionId: subId,
                        productId: first.productId,
                        qty: first.qty,
                        left: first.left
                      }
                    : {
                        subscriptionId: subId,
                        items: lowItems
                          .map((x) => `${x.productId} (qty ${x.qty}, left ${x.left})`)
                          .join("; ")
                      }
              });
            }
          }
        }
        alertOwner(env, ctx, {
          key: `subscription:renewal:${invoiceKey}`,
          subject: `${isImmediateShipment ? "Subscription sent now" : "Subscription renewed"}: ${md.yl_product_name || md.yl_product_id || subId}`,
          details: {
            subscriptionId: subId,
            productId: md.yl_product_id || "",
            invoiceId: inv.id || "",
            billingReason: inv.billing_reason || ""
          }
        });
        outcome.subscriptionRenewal = { subscriptionId: subId };
      } catch (err) {
        failures.push(`invoice-paid: ${err && err.message}`);
      }
    } else {
      outcome.ignored = true;
    }
  } else if (event.type === "invoice.upcoming") {
    const inv = event.data.object || {};
    const subId =
      typeof inv.subscription === "string"
        ? inv.subscription
        : (inv.subscription && inv.subscription.id) || "";
    if (subId) {
      try {
        if (env.STATE_DB) await ensureSchema(env.STATE_DB);
        const emailOutcome = await sendSubscriptionRenewalNotice(inv, subId, env);
        outcome.subscriptionRenewalNotice = { subscriptionId: subId, ...emailOutcome };
      } catch (err) {
        failures.push(`invoice-upcoming: ${err && err.message}`);
      }
    } else {
      outcome.ignored = true;
    }
  } else if (event.type === "invoice.payment_failed") {
    const inv = event.data.object || {};
    const subId =
      typeof inv.subscription === "string"
        ? inv.subscription
        : (inv.subscription && inv.subscription.id) || "";
    if (subId) {
      try {
        if (env.STATE_DB) {
          await ensureSchema(env.STATE_DB);
          await updateSubscriptionStatus(env.STATE_DB, subId, { status: "past_due" });
        }
        alertOwner(env, ctx, {
          key: `subscription:payment-failed:${inv.id || subId}`,
          subject: `Subscription renewal payment failed (${subId})`,
          details: { subscriptionId: subId, invoiceId: inv.id || "" }
        });
        const emailOutcome = await sendSubscriptionPaymentFailedEmail(inv, subId, env);
        outcome.subscriptionPaymentFailed = { subscriptionId: subId, email: emailOutcome };
      } catch (err) {
        failures.push(`invoice-payment-failed: ${err && err.message}`);
      }
    } else {
      outcome.ignored = true;
    }
  } else {
    outcome.ignored = true;
  }

  if (failures.length) {
    const error = new Error(failures.join("; "));
    error.partial = outcome;
    throw error;
  }
  return outcome;
}

export async function handleStripeWebhook(request, env, origin, ctx) {
  // Startup guard. Without the ledger there is nowhere to record a gift card,
  // and processing an order without it is worse than not processing it: 503
  // is a retryable status, so Stripe holds the event for us.
  //
  // STATE_DB (D1) is different: it only backs the exactly-once claim. Every
  // effect below is idempotent on its own (the ledger keys issue/commit/
  // release/restore on session or charge ids; Resend sends carry idempotency
  // keys), so a redelivery without the claim table is harmless. The binding
  // is optional until the owner has run `wrangler d1 create` (see
  // workers/README.md); the Worker logs once per isolate and carries on.
  if (!env.GIFT_CARD_LEDGER) {
    console.error("stripe-webhook: GIFT_CARD_LEDGER binding is missing");
    return json({ received: false, error: "state_unavailable" }, 503, origin, env);
  }
  const hasClaimTable = Boolean(env.STATE_DB);
  if (!hasClaimTable && !warnedNoStateDb) {
    warnedNoStateDb = true;
    console.warn(
      "stripe-webhook: STATE_DB binding is missing -- processing without the exactly-once claim table"
    );
  }

  const sigHeader = request.headers.get("Stripe-Signature");
  if (!sigHeader) {
    return json({ error: "Invalid signature" }, 400, origin, env);
  }
  let rawBody;
  try {
    const bounded = await readBoundedRequest(
      request,
      MAX_WEBHOOK_BYTES,
      "Webhook payload too large."
    );
    rawBody = await bounded.text();
  } catch (err) {
    if (err instanceof ClientError) {
      return json({ error: err.message }, err.status || 413, origin, env);
    }
    return json({ error: "Invalid signature" }, 400, origin, env);
  }
  let event;
  try {
    event = await verifyStripeSignature(rawBody, sigHeader, env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    // Real reason to the log, fixed string to the caller.
    console.error("Webhook signature verification failed:", err && err.message);
    return json({ error: "Invalid signature" }, 400, origin, env);
  }

  if (!event || typeof event.id !== "string") {
    return json({ error: "Invalid signature" }, 400, origin, env);
  }

  let claimed = false;
  try {
    if (hasClaimTable) {
      // Once per isolate: verify D1 schema_version >= SCHEMA_VERSION (zero DDL
      // at runtime; workers/schema.sql is applied at deploy time).
      await ensureSchema(env.STATE_DB);

      claimed = await claimEvent(env.STATE_DB, event.id, event.type);
      if (!claimed) {
        // A redelivery. If the event FINISHED, everything it was going to do
        // is done and Stripe can stop: 200. If the claim is still open,
        // another delivery is running it right now -- or died holding it
        // (webhook-events.js, STALE CLAIMS). Answering 200 there told Stripe
        // the event was delivered when nothing had been fulfilled, and it
        // never came back. A 503 keeps the retries coming until the event is
        // either finished (200 above) or its abandoned claim is taken over.
        const existing = await getEvent(env.STATE_DB, event.id);
        if (existing && existing.status === "done") {
          return json({ received: true, duplicate: true }, 200, origin, env);
        }
        return json({ received: false, error: "in_progress" }, 503, origin, env);
      }
    }

    await processStripeEvent(event, env, ctx);
    if (hasClaimTable) await markEventDone(env.STATE_DB, event.id);
    return json({ received: true }, 200, origin, env);
  } catch (err) {
    console.error("Webhook processing error:", err && (err.stack || err.message));
    // Stripe will retry, but a handler that throws on every retry -- Resend
    // down, a ledger that will not settle -- is exactly the failure nobody
    // sees. Keyed on the event type so a storm is one email, not hundreds.
    const object = (event.data && event.data.object) || {};
    alertOwner(env, ctx, {
      key: `webhook:${event.type}`,
      subject: `Stripe webhook "${event.type}" failed`,
      details: {
        "event id": event.id,
        "checkout session":
          typeof object.id === "string" && object.id.startsWith("cs_") ? object.id : "",
        "payment intent":
          typeof object.payment_intent === "string"
            ? object.payment_intent
            : typeof object.id === "string" && object.id.startsWith("pi_")
              ? object.id
              : "",
        error: err && err.message,
        "what happens":
          "Stripe retries this event for up to three days; if the cause is fixed nothing more is needed"
      }
    });
    if (claimed) {
      // Give the claim back, or Stripe's retries all no-op against a row that
      // says "someone is already handling this".
      try {
        await releaseEvent(env.STATE_DB, event.id);
      } catch (releaseErr) {
        console.error("Could not release the webhook claim:", releaseErr && releaseErr.message);
      }
    }
    return json({ received: false, error: "processing_failed" }, 500, origin, env);
  }
}
