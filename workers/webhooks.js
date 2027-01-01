/**
 * @fileoverview Dedicated Cloudflare Worker entrypoint (`yallternative-webhooks`)
 * for server-to-server provider webhooks:
 *
 *   - POST /api/stripe-webhook  (workers/routes/stripe-webhook.js)
 *   - POST /api/square-webhook  (workers/routes/square-webhook.js)
 *   - POST /api/kit-webhook     (workers/routes/retention.js)
 *
 * Mounted on exact zone routes in `workers/wrangler.webhooks.toml` (which
 * Cloudflare matches before the `yallternativeliving.com/api/*` catch-all on
 * `yallternative-checkout`). Shares `STATE_DB` (D1) directly and accesses
 * `GIFT_CARD_LEDGER` and `RATE_LIMIT_COUNTER` via cross-Worker Durable Object
 * bindings referencing `script_name = "yallternative-checkout"`.
 */

import { ClientError, clientErrorBody, isAllowedOrigin, json, preflight } from "./routes/http.js";
import { handleStripeWebhook } from "./routes/stripe-webhook.js";
import { handleSquareWebhook } from "./routes/square-webhook.js";
import { handleKitWebhook } from "./routes/retention.js";

const ROUTES = {
  "/stripe-webhook": handleStripeWebhook,
  "/square-webhook": handleSquareWebhook,
  "/kit-webhook": handleKitWebhook
};

function webhookRouteOf(pathname) {
  let path = String(pathname || "").replace(/\/+$/, "");
  if (path === "/api" || path.startsWith("/api/")) path = path.slice(4);
  return path;
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    const route = webhookRouteOf(new URL(request.url).pathname);
    const known = Object.hasOwn(ROUTES, route);

    if (request.method === "OPTIONS") {
      return preflight(origin, env);
    }
    if (!known) {
      return json({ error: "Not Found" }, 404, origin, env);
    }
    if (request.method !== "POST") {
      return json({ error: "Method Not Allowed" }, 405, origin, env);
    }
    if (origin && !isAllowedOrigin(origin, env)) {
      return json({ error: "Forbidden origin" }, 403, origin, env);
    }

    try {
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
