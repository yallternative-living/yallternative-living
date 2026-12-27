/**
 * @fileoverview POST /api/order-summary -- the settled totals of ONE paid
 * Checkout Session, for thank-you.html.
 *
 * Why it exists: the Worker builds success_url with `amount=` at the moment it
 * CREATES the session (checkout.js), i.e. before Stripe applies a promotion
 * code the shopper typed on the Stripe page. A shopper who used a promo code
 * therefore landed on a receipt showing the pre-discount figure. This route
 * lets the page replace that hint with what Stripe actually settled.
 *
 * Disclosure boundary -- read this before widening the payload. The router
 * lets requests with no Origin header through (Stripe's webhook needs that),
 * so anyone holding a `cs_...` id can call this. The id already sits in the
 * thank-you URL, browser history and proxy logs, so it is treated as a
 * low-value bearer token: this route answers with MONEY FIGURES ONLY --
 * subtotal, total, discount, gift-card portion, currency, status -- plus ONE
 * word about how the order reaches its buyer (`fulfillment`: "ship", "pickup"
 * or "digital"). Never the shopper's email, name, address, line items, card
 * details or gift-card code, and never WHICH market a pick-up is at: the
 * word tells the confirmation page what to say happens next ("ships in 1-3
 * business days" is wrong for a market pick-up and for an emailed gift
 * card), and the buyer's own email carries the specifics.
 * Anything richer needs the email check that /api/order-status does
 * (state/stripe-orders.js), which is why that route exists separately.
 *
 * Only a PAID, COMPLETE session is reported. A session the shopper abandoned
 * (`status: "open"`) or the Worker expired on ledger contention is `not_found`
 * -- indistinguishable from a bad id -- so the page can never paint a
 * "Verified Stripe Payment" total for money that was not taken.
 *
 * POST with `{sessionId}`: the id travels in the body rather than a query string, so it does not depend on
 * the Netlify proxy forwarding query strings and does not land in the
 * proxy's URL log field.
 *
 * Rate-limited per client IP (fail-open like /api/order-status, and for the
 * same reason -- see state/rate-limit.js). Each call costs one Stripe read.
 */

import { json, readJson, clientIp } from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { deliveryKindOf } from "../state/stripe-orders.js";
import { STRIPE_API_BASE, STRIPE_API_VERSION } from "./stripe.js";

export const ORDER_SUMMARY_RATE_LIMIT = { limit: 10, period: 60 };

const SESSION_ID_RE = /^cs_(live|test)_[A-Za-z0-9]{8,255}$/;
const PAYMENT_INTENT_ID_RE = /^pi_[A-Za-z0-9_]{8,255}$/;

const NOT_FOUND_BODY = { found: false, error: "not_found" };

function centsOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null;
}

function checkoutSourceOf(metadata) {
  return metadata && metadata.yl_checkout_source === "buy_now" ? "buy_now" : "cart";
}

export async function handleOrderSummary(request, env, origin) {
  const limit = await checkRateLimit(env, `order-summary:${clientIp(request)}`, {
    ...ORDER_SUMMARY_RATE_LIMIT,
    failOpen: true
  });
  if (!limit.success) {
    return json({ found: false, error: "rate_limited" }, 429, origin, env);
  }

  const body = await readJson(request, "Please provide a session ID.");
  const rawId = String(
    body.sessionId || body.session_id || body.paymentIntentId || body.payment_intent || ""
  ).trim();
  const isSession = SESSION_ID_RE.test(rawId);
  const isPaymentIntent = !isSession && PAYMENT_INTENT_ID_RE.test(rawId);
  if (!isSession && !isPaymentIntent) {
    return json({ found: false, error: "invalid_session_id" }, 400, origin, env);
  }

  const key = env && env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("order-summary: STRIPE_SECRET_KEY is not configured.");

  const doFetch = (env && env.fetchImpl) || fetch;
  if (isPaymentIntent) {
    const res = await doFetch(`${STRIPE_API_BASE}/payment_intents/${encodeURIComponent(rawId)}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${key}`, "Stripe-Version": STRIPE_API_VERSION }
    });
    if (!res || !res.ok) {
      if (res && (res.status === 404 || res.status === 400)) {
        return json(NOT_FOUND_BODY, 404, origin, env);
      }
      throw new Error(`order-summary: Stripe returned ${res ? res.status : "no response"}.`);
    }
    const pi = await res.json();
    const meta = (pi && pi.metadata) || {};
    if (
      !pi ||
      pi.error ||
      pi.id !== rawId ||
      pi.status !== "succeeded" ||
      meta.yl_checkout_flow !== "express"
    ) {
      return json(NOT_FOUND_BODY, 404, origin, env);
    }
    let giftCardApplied = 0;
    if (typeof meta.gift_card_redemptions === "string" && meta.gift_card_redemptions.trim()) {
      try {
        const list = JSON.parse(meta.gift_card_redemptions);
        if (Array.isArray(list)) {
          giftCardApplied = list.reduce((sum, entry) => {
            const amt = Math.round(Number(entry && entry.a) || 0);
            return sum + (amt > 0 ? amt : 0);
          }, 0);
        }
      } catch {
        giftCardApplied = 0;
      }
    }
    if (!(giftCardApplied > 0)) {
      const legacyGc = Number.parseInt(meta.gift_card_amount_applied_cents, 10);
      giftCardApplied = Number.isFinite(legacyGc) && legacyGc > 0 ? legacyGc : 0;
    }
    const promoDiscount = Number.parseInt(meta.promo_discount_cents || meta.yl_discount_cents, 10);
    const subtotalMeta = Number.parseInt(meta.yl_subtotal_cents, 10);
    const hasPhysical = meta.yl_has_physical !== "false";
    const fulfillment = meta.pickup_market ? "pickup" : hasPhysical ? "ship" : "digital";
    const totalDiscount =
      (Number.isFinite(promoDiscount) && promoDiscount > 0 ? promoDiscount : 0) + giftCardApplied;

    return json(
      {
        found: true,
        sessionId: pi.id,
        paymentIntentId: pi.id,
        status: "complete",
        paymentStatus: "paid",
        amountTotalCents: centsOrNull(pi.amount_received || pi.amount),
        amountSubtotalCents: Number.isFinite(subtotalMeta)
          ? subtotalMeta
          : centsOrNull(pi.amount_received || pi.amount),
        amountDiscountCents: totalDiscount,
        giftCardAppliedCents: giftCardApplied,
        createdAt: Number.isFinite(pi.created) ? pi.created : null,
        currency: typeof pi.currency === "string" ? pi.currency.slice(0, 8) : "usd",
        fulfillment,
        checkoutSource: checkoutSourceOf(meta)
      },
      200,
      origin,
      env
    );
  }

  const sessionId = rawId;
  const res = await doFetch(
    `${STRIPE_API_BASE}/checkout/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${key}`, "Stripe-Version": STRIPE_API_VERSION }
    }
  );

  if (!res || !res.ok) {
    // Unknown id is a 404 from Stripe; a malformed one a 400. Anything else
    // (rotated key, Stripe outage, rate limit) is an internal failure -- throw
    // so the router logs it and answers a generic 500, instead of telling the
    // shopper their order does not exist.
    if (res && (res.status === 404 || res.status === 400)) {
      return json(NOT_FOUND_BODY, 404, origin, env);
    }
    throw new Error(`order-summary: Stripe returned ${res ? res.status : "no response"}.`);
  }

  const session = await res.json();
  if (!session || session.error || session.id !== sessionId) {
    return json(NOT_FOUND_BODY, 404, origin, env);
  }

  const paid =
    session.payment_status === "paid" || session.payment_status === "no_payment_required";
  if (!paid || session.status !== "complete") {
    return json(NOT_FOUND_BODY, 404, origin, env);
  }

  const totalDetails = session.total_details || {};
  const metadata = session.metadata || {};
  // The Worker records the gift-card portion of the discount on the session
  // (checkout.js, `gift_card_amount_applied_cents`) because Stripe folds the
  // gift-card coupon into `amount_discount` alongside any promo code. Exposing
  // the AMOUNT lets the page label it honestly; the code itself stays private.
  const giftCardApplied = Number.parseInt(metadata.gift_card_amount_applied_cents, 10);

  return json(
    {
      found: true,
      sessionId: session.id,
      status: session.status,
      paymentStatus: session.payment_status,
      amountTotalCents: centsOrNull(session.amount_total),
      amountSubtotalCents: centsOrNull(session.amount_subtotal),
      amountDiscountCents: centsOrNull(totalDetails.amount_discount) || 0,
      giftCardAppliedCents:
        Number.isFinite(giftCardApplied) && giftCardApplied > 0 ? giftCardApplied : 0,
      createdAt: Number.isFinite(session.created) ? session.created : null,
      currency: typeof session.currency === "string" ? session.currency.slice(0, 8) : "usd",
      fulfillment: deliveryKindOf(session),
      checkoutSource: checkoutSourceOf(metadata)
    },
    200,
    origin,
    env
  );
}
