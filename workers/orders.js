/**
 * @fileoverview Cloudflare Worker: customer orders portal and post-purchase
 * self-service API (`yallternative-orders`, `workers/wrangler.orders.toml`).
 *
 * Isolates all post-purchase customer portal, order lookup, gift receipt,
 * claims, change requests, gift-card self-service, and subscription management
 * endpoints from `workers/checkout.js` (`yallternative-checkout`):
 *
 *   POST /api/order-status                        look up a real order           (routes/order-status.js)
 *   POST /api/order-summary                       thank-you page summary         (routes/order-summary.js)
 *   GET  /api/gift-receipt                        price-free gift receipt        (routes/gift-receipt.js)
 *   POST /api/orders/request-link                 email a one-time portal link   (routes/orders.js)
 *   POST /api/orders/request-code                 email a 6-digit sign-in code   (routes/orders.js)
 *   POST /api/orders/verify-code                  verify 6-digit code -> session (routes/orders.js)
 *   GET  /api/orders                              order history + portal data    (routes/orders.js)
 *   POST /api/orders/receipt-totals               itemized receipt totals        (routes/orders.js)
 *   POST /api/orders/email-preferences            4-topic email preferences      (routes/orders.js)
 *   POST /api/orders/restock-cancel               cancel pending restock alert   (routes/orders.js)
 *   POST /api/orders/claims                       self-serve order claim         (routes/claims.js)
 *   POST /api/orders/change-request               cancel / address-edit request  (routes/change-requests.js)
 *   POST /api/orders/gift-card-resend             resend / send-now gift card    (routes/gift-card-deliveries.js)
 *   POST /api/orders/gift-card-update             update scheduled gift card     (routes/gift-card-deliveries.js)
 *   POST /api/subscribe-checkout                  Subscribe-and-Save checkout    (routes/subscriptions.js)
 *   GET  /api/orders/subscriptions                list buyer subscriptions       (routes/subscriptions.js)
 *   POST /api/orders/subscriptions/:id/skip       skip next subscription cycle   (routes/subscriptions.js)
 *   POST /api/orders/subscriptions/:id/cadence    update subscription cadence    (routes/subscriptions.js)
 *   POST /api/orders/billing-portal               Stripe Customer Portal link    (routes/subscriptions.js)
 *
 * Durable Objects (`GIFT_CARD_LEDGER` and `RATE_LIMIT_COUNTER`) remain owned
 * and exported by `yallternative-checkout` and are bound here via cross-Worker
 * `script_name` references in `workers/wrangler.orders.toml`.
 */

import { ClientError, clientErrorBody, isAllowedOrigin, json, preflight } from "./routes/http.js";
import { routeOf } from "./checkout-internals.js";
import { handleOrderStatus } from "./routes/order-status.js";
import { handleOrderSummary } from "./routes/order-summary.js";
import { handleGiftReceipt } from "./routes/gift-receipt.js";
import {
  handleOrderReceiptTotals,
  handleOrdersEmailPreferences,
  handleOrdersRestockCancel,
  handleOrdersList,
  handleOrdersRequestCode,
  handleOrdersRequestLink,
  handleOrdersVerifyCode
} from "./routes/orders.js";
import { handleOrderClaim } from "./routes/claims.js";
import { handleOrderChangeRequest } from "./routes/change-requests.js";
import { handleGiftCardResend, handleGiftCardUpdate } from "./routes/gift-card-deliveries.js";
import {
  handleOrdersBillingPortal,
  handleOrdersSubscriptionCadence,
  handleOrdersSubscriptionSkip,
  handleOrdersSubscriptionsGet,
  handleSubscribeCheckout
} from "./routes/subscriptions.js";

const ROUTES = {
  "/order-status": handleOrderStatus,
  "/order-summary": handleOrderSummary,
  "/gift-receipt": handleGiftReceipt,
  "/orders/request-link": handleOrdersRequestLink,
  "/orders/request-code": handleOrdersRequestCode,
  "/orders/verify-code": handleOrdersVerifyCode,
  "/orders": handleOrdersList,
  "/orders/receipt-totals": handleOrderReceiptTotals,
  "/orders/email-preferences": handleOrdersEmailPreferences,
  "/orders/restock-cancel": handleOrdersRestockCancel,
  "/orders/claims": handleOrderClaim,
  "/orders/change-request": handleOrderChangeRequest,
  "/orders/gift-card-resend": handleGiftCardResend,
  "/orders/gift-card-update": handleGiftCardUpdate,
  "/subscribe-checkout": handleSubscribeCheckout,
  "/orders/subscriptions": handleOrdersSubscriptionsGet,
  "/orders/billing-portal": handleOrdersBillingPortal
};

const GET_ONLY_ROUTES = new Set(["/orders", "/orders/subscriptions", "/gift-receipt"]);

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    const route = routeOf(new URL(request.url).pathname);
    const subActionMatch = /^\/orders\/subscriptions\/([^/]+)\/(skip|cadence)$/.exec(route);
    const known = Object.hasOwn(ROUTES, route) || Boolean(subActionMatch);

    if (request.method === "OPTIONS") {
      return preflight(origin, env);
    }
    if (!known) {
      return json({ error: "Not Found" }, 404, origin, env);
    }
    // GET /gift-receipt: price-free gift receipt summary for a recipient
    // holding a signed gift_receipt HMAC token (routes/gift-receipt.js).
    if (route === "/gift-receipt" && request.method === "GET") {
      try {
        return await handleGiftReceipt(request, env, origin, ctx);
      } catch (err) {
        console.error("gift-receipt failed:", err && err.stack ? err.stack : err);
        return json({ error: "Something went wrong. Please try again." }, 500, origin, env);
      }
    }
    // GET /orders: the order history behind a one-time link
    // (routes/orders.js). The token is the credential; the origin check
    // below is for POSTs from a browser, which this is not.
    if (route === "/orders" && request.method === "GET") {
      try {
        return await handleOrdersList(request, env, origin, ctx);
      } catch (err) {
        console.error("orders failed:", err && err.stack ? err.stack : err);
        return json({ error: "Something went wrong. Please try again." }, 500, origin, env);
      }
    }
    if (route === "/orders/subscriptions" && request.method === "GET") {
      try {
        return await handleOrdersSubscriptionsGet(request, env, origin);
      } catch (err) {
        console.error("orders subscriptions GET failed:", err && err.stack ? err.stack : err);
        return json({ error: "Failed to load subscriptions." }, 500, origin, env);
      }
    }
    // GET-only routes must reject POST with 405 rather than falling through.
    if (request.method !== "POST" || GET_ONLY_ROUTES.has(route)) {
      return json({ error: "Method Not Allowed" }, 405, origin, env);
    }
    // Reject cross-site callers outright. A request with NO Origin header is
    // allowed through (matching workers/checkout.js).
    if (origin && !isAllowedOrigin(origin, env)) {
      return json({ error: "Forbidden origin" }, 403, origin, env);
    }

    try {
      if (subActionMatch) {
        let subId = "";
        try {
          subId = decodeURIComponent(subActionMatch[1]);
        } catch {
          return json({ error: "Subscription not found." }, 404, origin, env);
        }
        return subActionMatch[2] === "skip"
          ? await handleOrdersSubscriptionSkip(request, env, origin, subId)
          : await handleOrdersSubscriptionCadence(request, env, origin, subId);
      }
      return await ROUTES[route](request, env, origin, ctx);
    } catch (err) {
      if (err instanceof ClientError) {
        return json(clientErrorBody(err), err.status || 400, origin, env);
      }
      console.error(`Route ${route} failed:`, err && err.stack ? err.stack : err);
      return json({ error: "Something went wrong. Please try again." }, 500, origin, env);
    }
  }
};
