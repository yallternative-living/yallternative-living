/**
 * @fileoverview Shared HTTP plumbing for every route the checkout Worker owns.
 *
 * One Worker now answers the whole money path (`/api/checkout`,
 * `/api/gift-card-balance`, `/api/stripe-webhook`, `/api/order-status`,
 * `/api/restock`), so the CORS allowlist, the JSON envelope and the
 * "which error is the shopper allowed to read" rule live here rather than being
 * re-implemented per route the way the retired Netlify functions did -- three
 * copies of an allowlist is three chances for one of them to drift open.
 *
 * EVERY JSON RESPONSE IS `Cache-Control: no-store`.
 * Audit C-3: the service worker cached a gift-card balance under a code-less
 * key and then served shopper A's card to shopper B. `no-store` on the response
 * is the half of that fix this side of the wire owns; the other half is sw.js
 * refusing to touch `/api/` at all.
 */

/**
 * Origins allowed to call this Worker from a browser. `env.SITE_ORIGIN` is
 * honoured as well so a preview origin can be added without a code change --
 * it is a [vars] entry in wrangler.toml, not client input.
 */
export const ALLOWED_ORIGINS = [
  "https://yallternativeliving.com",
  "https://www.yallternativeliving.com"
];

/**
 * Errors whose message is safe to show the shopper: cart and validation
 * problems they can act on. Anything that is NOT a ClientError is treated as
 * internal -- logged server-side, replaced by a generic message on the way out
 * -- so raw Stripe strings and unexpected failures never reach a browser.
 *
 * `status` exists because not every shopper-visible refusal is a 400: a gift
 * card whose balance moved between "apply" and "pay" is a 409, and the cart
 * distinguishes the two.
 */
export class ClientError extends Error {
  /**
   * @param {string} message  shopper-safe text; becomes the JSON `error`
   * @param {number} [status]
   * @param {object} [details] extra top-level JSON fields for the client to
   *   act on -- e.g. `{ unavailable: [{ id, reason }] }` so the cart drawer
   *   can drop a sold-out line instead of just quoting the refusal. Never
   *   allowed to override `error` (see clientErrorBody).
   * @param {ErrorOptions} [options] standard Error options (e.g. `{ cause }`)
   */
  constructor(message, status = 400, details, options) {
    super(message, options);
    this.name = "ClientError";
    this.status = status;
    this.details = details && typeof details === "object" ? details : null;
  }
}

/** The JSON body a ClientError answers with: its details, then its message. */
export function clientErrorBody(err) {
  return { ...(err && err.details ? err.details : {}), error: err.message };
}

export function isAllowedOrigin(origin, env) {
  return Boolean(
    ALLOWED_ORIGINS.includes(origin) || (env && env.SITE_ORIGIN && origin === env.SITE_ORIGIN)
  );
}

export function corsHeaders(origin, env) {
  const allow = isAllowedOrigin(origin, env) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    // Without this a shared cache can hand the www response to an apex caller
    // (and vice versa) with the wrong Allow-Origin baked in.
    Vary: "Origin"
  };
}

export function json(body, status, origin, env) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...corsHeaders(origin, env)
    }
  });
}

/** 204 preflight. Same allowlist, same Vary, no body. */
export function preflight(origin, env) {
  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "no-store", ...corsHeaders(origin, env) }
  });
}

/** Parse a JSON body, turning a malformed one into a shopper-safe 400. */
export async function readJson(request, message = "Invalid request payload.", details) {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? body : {};
  } catch (e) {
    throw new ClientError(message, 400, details, { cause: e });
  }
}

/**
 * Authoritative client IP from Cloudflare's edge.
 *
 * Traffic reaches this Worker directly through Cloudflare Worker routes (with
 * `workers_dev = false` and no Netlify proxy hop), so `CF-Connecting-IP` is set
 * by Cloudflare to the true client address and cannot be forged by callers.
 * `X-Forwarded-For` is ignored unconditionally so callers cannot rotate
 * rate-limit buckets, spoof Turnstile `remoteip`, or forge MoCRA `ip_hash`
 * audit values.
 */
export function clientIp(request) {
  const direct = String(request.headers.get("CF-Connecting-IP") || "")
    .trim()
    .slice(0, 45);
  return direct || "unknown";
}

/** Escape user-supplied text before it is interpolated into email HTML. */
export function escapeHtml(str) {
  return String(str === null || str === undefined ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Strip unprintable control characters (NULL, BEL, BS, VT, FF, SO-US, DEL)
 * from text. CR (\x0D), LF (\x0A), and Tab (\x09) are preserved on purpose so
 * multi-line text blocks (such as gift notes) maintain their formatting.
 *
 * NOTE: Because CR and LF are kept, callers writing single-line email headers
 * (Subject, From) must strip CR/LF themselves (e.g. local oneLine()/clean()
 * helpers) to protect against header injection.
 */
export function stripControlChars(s) {
  return (
    String(s === null || s === undefined ? "" : s)
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
      .trim()
  );
}
