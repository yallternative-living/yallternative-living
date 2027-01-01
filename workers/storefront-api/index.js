/**
 * @fileoverview Cloudflare Worker: public storefront forms, community actions,
 * live inventory reads, telemetry, and edge feeds (`yallternative-storefront-api`).
 *
 * Isolates unauthenticated public `/api/*` endpoints from `yallternative-checkout`
 * so public forms and read-only feeds run in a dedicated Worker with zero
 * payment or gift-card bindings.
 *
 *   POST /api/contact                contact page inquiry          (routes/contact.js)
 *   POST /api/review                 customer review submission    (routes/contact.js)
 *   GET/POST /api/reviews/helpfulness review helpfulness votes     (routes/review-helpfulness.js)
 *   POST /api/safety-report          report a reaction (MoCRA)     (routes/safety-report.js)
 *   GET/POST /api/product-questions  public product Q&A            (routes/product-questions.js)
 *   POST /api/restock                "tell me when it's back"      (routes/restock.js)
 *   POST /api/market-alerts          "email me the next market"    (routes/market-alerts.js)
 *   POST /api/quiz-routine-email     Apothecary Quiz routine email (routes/quiz-routine.js)
 *   POST /api/client-report          client error reports          (routes/client-report.js)
 *   GET  /api/inventory              live stock counts             (routes/inventory.js)
 *   GET  /api/catalog.json           live catalog JSON feed        (routes/live-feeds.js)
 *   GET  /api/merchant-feed.xml      live Merchant Center feed     (routes/live-feeds.js)
 *   GET/HEAD /api/health             service health check          (routes/health.js)
 */

import {
  ClientError,
  clientErrorBody,
  isAllowedOrigin,
  json,
  preflight,
  routeOf
} from "../routes/http.js";
import { loadCatalog } from "../catalog.js";
import { handleRestock } from "../routes/restock.js";
import { handleContact, handleReview } from "../routes/contact.js";
import {
  handleReviewHelpfulnessGet,
  handleReviewHelpfulnessPost
} from "../routes/review-helpfulness.js";
import { handleSafetyReport } from "../routes/safety-report.js";
import { handleInventory } from "../routes/inventory.js";
import { handleMarketAlerts } from "../routes/market-alerts.js";
import { handleQuizRoutineEmail } from "../routes/quiz-routine.js";
import {
  handleProductQuestionPost,
  handleProductQuestionsGet
} from "../routes/product-questions.js";
import { handleHealth } from "../routes/health.js";
import { handleClientReport } from "../routes/client-report.js";
import { handleCatalogJson, handleMerchantFeed } from "../routes/live-feeds.js";

const ROUTES = {
  "/restock": handleRestock,
  "/contact": handleContact,
  "/review": handleReview,
  "/reviews/helpfulness": handleReviewHelpfulnessPost,
  "/safety-report": handleSafetyReport,
  "/inventory": handleInventory,
  "/market-alerts": handleMarketAlerts,
  "/quiz-routine-email": handleQuizRoutineEmail,
  "/product-questions": handleProductQuestionPost,
  "/health": handleHealth,
  "/client-report": handleClientReport,
  "/catalog.json": (request, env, origin, ctx) =>
    handleCatalogJson(request, env, origin, ctx, { loadCatalog }),
  "/merchant-feed.xml": (request, env, origin, ctx) =>
    handleMerchantFeed(request, env, origin, ctx, { loadCatalog })
};

const GET_ONLY_ROUTES = new Set(["/health", "/catalog.json", "/merchant-feed.xml"]);

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    const route = routeOf(new URL(request.url).pathname);
    const known = Object.hasOwn(ROUTES, route);

    if (request.method === "OPTIONS") {
      return preflight(origin, env);
    }
    if (!known) {
      return json({ error: "Not Found" }, 404, origin, env);
    }

    // GET /inventory: live stock counts (routes/inventory.js). Public and
    // read-only, so the origin check below is not needed for it either.
    if (route === "/inventory" && request.method === "GET") {
      try {
        return await handleInventory(request, env, origin, ctx);
      } catch (err) {
        console.error("inventory failed:", err && err.stack ? err.stack : err);
        return json({ error: "Live stock is unavailable." }, 503, origin, env);
      }
    }

    // Product Q&A (routes/product-questions.js): public GET; POST submits a question via ROUTES.
    if (route === "/product-questions" && request.method === "GET") {
      try {
        return await handleProductQuestionsGet(request, env, origin);
      } catch (err) {
        if (err instanceof ClientError) {
          return json(clientErrorBody(err), err.status || 400, origin, env);
        }
        console.error("product questions GET failed:", err && err.stack ? err.stack : err);
        return json({ error: "Product Q&A is temporarily unavailable." }, 500, origin, env);
      }
    }

    // Review helpfulness counts & voter state (routes/review-helpfulness.js):
    // public GET, no-store; POST toggles a vote via ROUTES below.
    if (route === "/reviews/helpfulness" && request.method === "GET") {
      try {
        return await handleReviewHelpfulnessGet(request, env, origin);
      } catch (err) {
        if (err instanceof ClientError) {
          return json(clientErrorBody(err), err.status || 400, origin, env);
        }
        console.error("reviews helpfulness GET failed:", err && err.stack ? err.stack : err);
        return json({ error: "Review helpfulness is temporarily unavailable." }, 500, origin, env);
      }
    }

    // Lightweight readiness check (routes/health.js): public GET/HEAD, no-store.
    if (route === "/health" && (request.method === "GET" || request.method === "HEAD")) {
      try {
        const res = await handleHealth(request, env, origin);
        return request.method === "HEAD"
          ? new Response(null, { status: res.status, headers: res.headers })
          : res;
      } catch (err) {
        console.error("health failed:", err && err.stack ? err.stack : err);
        const failRes = json({ ok: false, service: "yallternative-checkout" }, 503, origin, env);
        return request.method === "HEAD"
          ? new Response(null, { status: failRes.status, headers: failRes.headers })
          : failRes;
      }
    }

    // Live edge catalog JSON & Google Merchant Center RSS feed (routes/live-feeds.js).
    if (route === "/catalog.json" && request.method === "GET") {
      try {
        return await handleCatalogJson(request, env, origin, ctx, { loadCatalog });
      } catch (err) {
        console.error("catalog.json failed:", err && err.stack ? err.stack : err);
        return json({ error: "Catalog is temporarily unavailable." }, 503, origin, env);
      }
    }
    if (route === "/merchant-feed.xml" && request.method === "GET") {
      try {
        return await handleMerchantFeed(request, env, origin, ctx, { loadCatalog });
      } catch (err) {
        console.error("merchant-feed.xml failed:", err && err.stack ? err.stack : err);
        return new Response("Merchant feed is temporarily unavailable.", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
        });
      }
    }

    if (request.method !== "POST" || GET_ONLY_ROUTES.has(route)) {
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
