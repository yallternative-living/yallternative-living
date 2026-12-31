/**
 * @fileoverview POST /api/order-status -- the real lookup behind
 * order-status.html.
 *
 * Audit H-6: that page made no request at all. Any email, any `cs_…` string,
 * any `YL-…` string rendered "Order Confirmed, payment processed via Stripe"
 * over a hardcoded two-item order, complete with a printable packing slip and a
 * reorder button that put the fabricated items in the real cart.
 *
 * AUTHORISATION. Knowing a session id is not authorisation -- ids sit in
 * browser history, shared links and Referer headers -- so the caller must also
 * supply the email on the order. A wrong email and a session that does not
 * exist return the SAME `404 {found:false}`, so this cannot be used to test
 * whether a `cs_…` is real. Rate-limited at 5/minute per IP on top, because a
 * shared-secret check still allows guessing at speed.
 *
 * WHAT IT RETURNS / WILL NOT SAY. Returns status, payment status, total, line
 * names and quantities, the shipping CITY and STATE, and the three fulfilment
 * keys the merchant writes on the PaymentIntent. Never the street address,
 * never the phone, never the email back, never customer or payment-method ids,
 * never gift-card codes, never raw metadata -- everything here is something the
 * person who placed the order already knows.
 */

import { json, readJson, clientIp } from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { lookupOrder } from "../state/stripe-orders.js";
import { ensureSchema } from "../state/migrations.js";
import { listClaimsForOrders } from "../state/claims.js";
import {
  findOrderForChangeRequest,
  getAllowedChangeActions,
  hasSentGiftCardDelivery,
  listChangeRequestsForOrders
} from "../state/change-requests.js";
import { backfillOrderTotals, isLineReorderable } from "../state/orders.js";
import { hashEmail, normalizeEmail } from "../state/retention.js";
import { sealSubject, signToken } from "../state/magic-link.js";
import { ORDER_CLAIM_TOKEN_PURPOSE, ORDER_CLAIM_TOKEN_TTL_SECONDS } from "./claims.js";
import { giftReceiptLink } from "./gift-receipt.js";
import { retentionConfig } from "./retention-emails.js";

export const ORDER_STATUS_RATE_LIMIT = { limit: 5, period: 60 };
export const ORDER_STATUS_TARGET_RATE_LIMIT = { limit: 10, period: 60 };

const NOT_FOUND_BODY = {
  found: false,
  error: "not_found"
};

function mergeOrderItems(stripeItems, d1Items) {
  const sItems = Array.isArray(stripeItems) ? stripeItems : [];
  const dItems = Array.isArray(d1Items) ? d1Items : [];
  if (!dItems.length) return sItems;
  if (!sItems.length) {
    return dItems.map((match) => ({
      name: match.name,
      quantity: match.quantity,
      productId: match.productId,
      variant: match.variant,
      kind: match.kind,
      unitCents: match.unitCents,
      ...(match.bundleVariants ? { bundleVariants: match.bundleVariants } : {}),
      ...(match.boxProductIds ? { boxProductIds: match.boxProductIds } : {}),
      reorderable: isLineReorderable(match)
    }));
  }
  const used = new Set();
  return sItems.map((item, idx) => {
    let match = null;
    const byIdx = dItems[idx];
    if (byIdx && !used.has(idx) && byIdx.name === item.name) {
      match = byIdx;
      used.add(idx);
    } else {
      const foundIdx = dItems.findIndex((d, i) => !used.has(i) && d && d.name === item.name);
      if (foundIdx !== -1) {
        match = dItems[foundIdx];
        used.add(foundIdx);
      } else if (byIdx && !used.has(idx) && sItems.length === dItems.length) {
        match = byIdx;
        used.add(idx);
      }
    }
    if (!match) return item;
    return {
      ...item,
      productId: match.productId,
      variant: match.variant,
      kind: match.kind,
      unitCents: match.unitCents,
      ...(match.bundleVariants ? { bundleVariants: match.bundleVariants } : {}),
      ...(match.boxProductIds ? { boxProductIds: match.boxProductIds } : {}),
      reorderable: isLineReorderable(match)
    };
  });
}

export async function handleOrderStatus(request, env, origin) {
  const limit = await checkRateLimit(env, `order-status:${clientIp(request)}`, {
    ...ORDER_STATUS_RATE_LIMIT,
    failOpen: true
  });
  if (!limit.success) {
    return json(
      {
        found: false,
        error: "rate_limited",
        message: "Too many lookups. Please try again in a minute."
      },
      429,
      origin,
      env
    );
  }

  const body = await readJson(request, "Please enter your order number and email.");
  const rawOrderRef = String(body.sessionId || body.session_id || "")
    .trim()
    .toLowerCase()
    .slice(0, 255);
  let emailHash = "";
  try {
    emailHash = await hashEmail(normalizeEmail(body.email));
  } catch {
    // Invalid email cannot match a D1 order row; leave emailHash empty.
  }
  if (emailHash) {
    const emailLimit = await checkRateLimit(env, `order-status:e:${emailHash}`, {
      ...ORDER_STATUS_TARGET_RATE_LIMIT,
      failOpen: true
    });
    if (!emailLimit.success) {
      return json(
        {
          found: false,
          error: "rate_limited",
          message: "Too many lookups. Please try again in a minute."
        },
        429,
        origin,
        env
      );
    }
  }
  if (rawOrderRef) {
    const refLimit = await checkRateLimit(env, `order-status:o:${rawOrderRef}`, {
      ...ORDER_STATUS_TARGET_RATE_LIMIT,
      failOpen: true
    });
    if (!refLimit.success) {
      return json(
        {
          found: false,
          error: "rate_limited",
          message: "Too many lookups. Please try again in a minute."
        },
        429,
        origin,
        env
      );
    }
  }
  const order = await lookupOrder(env, {
    sessionId: body.sessionId || body.session_id,
    email: body.email
  });

  if (!order || !order.found) {
    return json({ ...NOT_FOUND_BODY }, 404, origin, env);
  }

  const config = retentionConfig(env);
  let claimToken = null;
  let claimTokenExpiresAt = null;
  let claims = [];
  let changeRequests = [];
  let allowedChangeActions = [];
  let changeRequestEligible = false;
  let items = order.items;
  let isGiftOrder = Boolean(order.isGiftOrder);
  let hidePrices = Boolean(order.hidePrices);
  let giftReceiptToken = null;
  let giftReceiptUrl = null;

  if (emailHash && env && env.STATE_DB && config.signingSecret) {
    try {
      await ensureSchema(env.STATE_DB);
      const d1Order = await findOrderForChangeRequest(env.STATE_DB, order.sessionId, emailHash);
      if (d1Order) {
        if (d1Order.isGiftOrder) isGiftOrder = true;
        if (d1Order.hidePrices) hidePrices = true;
        const claimSession = await signToken(config.signingSecret, {
          subject: await sealSubject(config.signingSecret, emailHash),
          purpose: ORDER_CLAIM_TOKEN_PURPOSE,
          scope: order.sessionId,
          ttlSeconds: ORDER_CLAIM_TOKEN_TTL_SECONDS
        });
        claimToken = claimSession.token;
        claimTokenExpiresAt = claimSession.expiresAt;
        const effectiveDelivery = order.delivery || d1Order.delivery || null;
        const [foundClaims, foundChangeRequests, hasSentGiftCard] = await Promise.all([
          listClaimsForOrders(env.STATE_DB, emailHash, [order.sessionId]),
          listChangeRequestsForOrders(env.STATE_DB, emailHash, [order.sessionId]),
          hasSentGiftCardDelivery(env.STATE_DB, order.sessionId)
        ]);
        claims = foundClaims;
        changeRequests = foundChangeRequests;
        items = mergeOrderItems(order.items, d1Order.items);
        const hasTracking = Boolean(
          d1Order.trackingUrl || (order.fulfilment && order.fulfilment.trackingUrl)
        );
        const isShipped = Boolean(
          order.fulfilment &&
          /shipped|delivered|fulfilled|complete/i.test(String(order.fulfilment.status || ""))
        );
        allowedChangeActions = getAllowedChangeActions(
          { ...d1Order, delivery: effectiveDelivery },
          {
            hasTracking,
            isShipped,
            refund: order.refund,
            disputed: order.disputed === true,
            changeRequests,
            hasSentGiftCard
          }
        );
        changeRequestEligible = allowedChangeActions.length > 0;
        if (
          d1Order &&
          d1Order.amountSubtotalCents === null &&
          order.amountSubtotalCents !== null &&
          order.amountSubtotalCents !== undefined
        ) {
          await backfillOrderTotals(env.STATE_DB, order.sessionId, emailHash, order).catch(
            () => {}
          );
        }
      }
    } catch (err) {
      console.error("order-status: D1 enrichment failed:", (err && err.message) || "unknown error");
      claimToken = null;
      claimTokenExpiresAt = null;
      claims = [];
      changeRequests = [];
      allowedChangeActions = [];
      changeRequestEligible = false;
      items = order.items;
      isGiftOrder = Boolean(order.isGiftOrder);
      hidePrices = Boolean(order.hidePrices);
    }
  }

  if ((isGiftOrder || hidePrices) && config.signingSecret) {
    try {
      const giftLink = await giftReceiptLink(
        config.signingSecret,
        order.sessionId,
        config.siteOrigin
      );
      giftReceiptToken = giftLink.token;
      giftReceiptUrl = giftLink.url;
    } catch {
      // Non-fatal if session id cannot be signed.
    }
  }

  const shipTo = order.shipTo || null;
  return json(
    {
      found: true,
      sessionId: order.sessionId,
      status: order.status,
      paymentStatus: order.paymentStatus,
      // Cents, as Stripe reports it. `amountTotalCents` is the same number
      // under the name the state layer documents; both are sent so neither the
      // page nor a future caller has to guess at the unit.
      amountTotal: order.amountTotalCents,
      amountTotalCents: order.amountTotalCents,
      amountSubtotalCents:
        order.amountSubtotalCents !== undefined ? order.amountSubtotalCents : null,
      amountDiscountCents:
        order.amountDiscountCents !== undefined ? order.amountDiscountCents : null,
      discountCode: order.discountCode || null,
      giftCardAppliedCents:
        order.giftCardAppliedCents !== undefined ? order.giftCardAppliedCents : null,
      amountShippingCents:
        order.amountShippingCents !== undefined ? order.amountShippingCents : null,
      amountTaxCents: order.amountTaxCents !== undefined ? order.amountTaxCents : null,
      currency: order.currency,
      placedAt: order.placedAt,
      items,
      shipping: shipTo ? { city: shipTo.city, state: shipTo.state } : null,
      fulfillment: {
        status: order.fulfilment.status,
        trackingUrl: order.fulfilment.trackingUrl,
        shippedAt: order.fulfilment.shippedAt
      },
      // "ship" | "pickup" | "digital" | "workshop", the market for a pick-up,
      // and "full" | "partial" | "" for a refund: the page's words for an order
      // depend on all three (see orderStatusPlainWords in order-status.js).
      delivery: order.delivery,
      pickupMarket: order.pickupMarket,
      workshopIds: Array.isArray(order.workshopIds) ? order.workshopIds : [],
      refund: order.refund,
      // true while the card issuer has a dispute open on the charge
      disputed: order.disputed === true,
      isGiftOrder,
      hidePrices,
      giftReceiptToken,
      giftReceiptUrl,
      claimToken,
      claimTokenExpiresAt,
      claims,
      changeRequests,
      allowedChangeActions,
      changeRequestEligible
    },
    200,
    origin,
    env
  );
}
