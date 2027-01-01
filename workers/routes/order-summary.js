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
import { extractOrderTotals } from "../state/orders.js";
import { deliveryKindOf, deliveryKindOfPaymentIntent } from "../state/stripe-orders.js";
import { extractSubscriptionSummary } from "../checkout-internals.js";
import { fetchStripeOrder, isOrderId } from "./stripe.js";

export const ORDER_SUMMARY_RATE_LIMIT = { limit: 10, period: 60 };

const NOT_FOUND_BODY = { found: false, error: "not_found" };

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
  if (!isOrderId(rawId, { strict: true })) {
    return json({ found: false, error: "invalid_session_id" }, 400, origin, env);
  }

  // Unknown id is a 404 from Stripe; a malformed one a 400. Anything else
  // (rotated key, Stripe outage, rate limit) is an internal failure -- throw
  // so the router logs it and answers a generic 500, instead of telling the
  // shopper their order does not exist.
  const lookup = await fetchStripeOrder(env, rawId, {
    strictSessionId: true,
    requirePaidComplete: true
  });
  if (!lookup.ok) {
    if (lookup.reason === "missing_key") {
      throw new Error("order-summary: STRIPE_SECRET_KEY is not configured.");
    }
    if (lookup.reason === "not_found") {
      return json(NOT_FOUND_BODY, 404, origin, env);
    }
    throw new Error(`order-summary: Stripe returned ${lookup.status || "no response"}.`);
  }

  if (lookup.kind === "payment_intent") {
    const pi = lookup.order;
    const meta = (pi && pi.metadata) || {};
    const totals = extractOrderTotals(pi);
    const fulfillment = deliveryKindOfPaymentIntent(pi, null);

    return json(
      {
        found: true,
        sessionId: pi.id,
        paymentIntentId: pi.id,
        status: "complete",
        paymentStatus: "paid",
        amountTotalCents: totals.amountTotalCents,
        amountSubtotalCents: totals.amountSubtotalCents,
        amountDiscountCents: totals.amountDiscountCents + totals.giftCardAppliedCents,
        giftCardAppliedCents: totals.giftCardAppliedCents,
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

  const session = lookup.order;
  const metadata = session.metadata || {};
  const totals = extractOrderTotals(session);
  const isSubscription = session.mode === "subscription" || Boolean(session.subscription);
  const subSummary = isSubscription ? extractSubscriptionSummary(session) : null;

  return json(
    {
      found: true,
      sessionId: session.id,
      status: session.status,
      paymentStatus: session.payment_status,
      amountTotalCents: totals.amountTotalCents,
      amountSubtotalCents: totals.amountSubtotalCents,
      amountDiscountCents: totals.amountDiscountCents + totals.giftCardAppliedCents,
      giftCardAppliedCents: totals.giftCardAppliedCents,
      createdAt: Number.isFinite(session.created) ? session.created : null,
      currency: typeof session.currency === "string" ? session.currency.slice(0, 8) : "usd",
      fulfillment: deliveryKindOf(session),
      checkoutSource: checkoutSourceOf(metadata),
      ...(subSummary
        ? {
            isSubscription: true,
            intervalKey: subSummary.intervalKey,
            cadenceLabel: subSummary.cadenceLabel,
            discountPercent: subSummary.discountPercent,
            nextRenewalAt: subSummary.nextRenewalAt,
            managePath: "/orders.html"
          }
        : { isSubscription: false })
    },
    200,
    origin,
    env
  );
}
