/**
 * @fileoverview Cloudflare Worker companion for Y'allternative Living static assets.
 *
 * Static asset requests (HTML, CSS, JS, images, fonts, /admin/*) are served
 * directly by Cloudflare Workers Static Assets (free and unlimited) without
 * invoking this script. This Worker runs only for:
 *   1. `/porch-light/script.js` and `/porch-light/api/send` (`run_worker_first`):
 *      first-party Umami fallback proxy (must match scripts/lib/analytics-proxy.js).
 *   2. `/404` and `/404.html` (`run_worker_first`): always returns HTTP 404
 *      instead of HTTP 200 (prevents soft-404 indexing).
 *   3. Missing `/products/*` routes (unmatched by static assets): returns HTTP
 *      302 to `/shop.html` so retired or bookmarked product URLs recover cleanly.
 *   4. Any other unmatched request: serves `/404.html` with HTTP 404 and
 *      baseline security headers.
 */

export const ANALYTICS_SCRIPT_PATH = "/porch-light/script.js";
export const ANALYTICS_SEND_PATH = "/porch-light/api/send";
export const UMAMI_SCRIPT_URL = "https://cloud.umami.is/script.js";
export const UMAMI_SEND_URL = "https://gateway.umami.is/api/send";

const SAFE_SEND_HEADERS = ["content-type", "user-agent", "accept-language", "x-umami-cache"];

const BASE_SECURITY_HEADERS = {
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload"
};

/**
 * Serves `/404.html` from the static assets binding with HTTP status 404 and
 * baseline security headers.
 *
 * @param {Request} request Incoming HTTP request.
 * @param {{ASSETS?: {fetch: function(Request): Promise<Response>}}} env Worker bindings.
 * @returns {Promise<Response>}
 */
async function serve404(request, env) {
  const url = new URL(request.url);
  const method = request.method === "HEAD" ? "HEAD" : "GET";
  if (env && env.ASSETS && typeof env.ASSETS.fetch === "function") {
    try {
      const assetReq = new Request(new URL("/404.html", url.origin), { method });
      const assetRes = await env.ASSETS.fetch(assetReq);
      const headers = new Headers(assetRes.headers);
      for (const [key, value] of Object.entries(BASE_SECURITY_HEADERS)) {
        headers.set(key, value);
      }
      headers.set("Cache-Control", "no-store");
      return new Response(method === "HEAD" ? null : assetRes.body, {
        status: 404,
        headers
      });
    } catch {
      // Fall through to plain 404 response below.
    }
  }
  const headers = new Headers(BASE_SECURITY_HEADERS);
  headers.set("Content-Type", "text/plain; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  return new Response(method === "HEAD" ? null : "Not Found", { status: 404, headers });
}

/**
 * Handles requests routed to the storefront Worker.
 *
 * @param {Request} request Incoming HTTP request.
 * @param {{ASSETS?: {fetch: function(Request): Promise<Response>}}} env Worker bindings.
 * @param {typeof fetch} [fetchImpl=fetch] Fetch implementation (injectable for tests).
 * @returns {Promise<Response>}
 */
export async function handleRequest(request, env, fetchImpl = fetch) {
  const url = new URL(request.url);

  if (url.pathname === ANALYTICS_SCRIPT_PATH) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: {
          Allow: "GET, HEAD",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff"
        }
      });
    }
    try {
      const upstream = await fetchImpl(UMAMI_SCRIPT_URL, {
        method: request.method,
        cf: { cacheTtl: 3600, cacheEverything: true }
      });
      const headers = new Headers();
      headers.set(
        "Content-Type",
        upstream.headers.get("content-type") || "application/javascript; charset=utf-8"
      );
      headers.set("Cache-Control", "public, max-age=3600");
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
      return new Response(request.method === "HEAD" ? null : upstream.body, {
        status: upstream.status,
        headers
      });
    } catch {
      return new Response("Bad Gateway", {
        status: 502,
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff"
        }
      });
    }
  }

  if (url.pathname === ANALYTICS_SEND_PATH) {
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: {
          Allow: "POST",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff"
        }
      });
    }
    const forwardedHeaders = new Headers();
    for (const name of SAFE_SEND_HEADERS) {
      const value = request.headers.get(name);
      if (value) forwardedHeaders.set(name, value);
    }
    try {
      const upstream = await fetchImpl(UMAMI_SEND_URL, {
        method: "POST",
        headers: forwardedHeaders,
        body: request.body
      });
      const headers = new Headers();
      const contentType = upstream.headers.get("content-type");
      if (contentType) headers.set("Content-Type", contentType);
      headers.set("Cache-Control", "no-store");
      headers.set("X-Content-Type-Options", "nosniff");
      return new Response(upstream.body, {
        status: upstream.status,
        headers
      });
    } catch {
      return new Response("Bad Gateway", {
        status: 502,
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff"
        }
      });
    }
  }

  if (url.pathname === "/404" || url.pathname === "/404.html") {
    return serve404(request, env);
  }

  if (url.pathname.startsWith("/products/")) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: "/shop.html",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
      }
    });
  }

  return serve404(request, env);
}

export default {
  fetch(request, env) {
    return handleRequest(request, env, fetch);
  }
};
