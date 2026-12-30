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

/**
 * Resolves the canonical storefront origin from `env.SITE_ORIGIN` (or a raw
 * origin string), trimming whitespace and stripping trailing slashes, falling
 * back to `ALLOWED_ORIGINS[0]` when empty or absent.
 *
 * @param {object|string|null|undefined} envOrOrigin
 * @returns {string}
 */
export function resolveSiteOrigin(envOrOrigin) {
  const raw =
    typeof envOrOrigin === "string"
      ? envOrOrigin
      : envOrOrigin && typeof envOrOrigin.SITE_ORIGIN === "string"
        ? envOrOrigin.SITE_ORIGIN
        : "";
  const cleaned = raw.trim().replace(/\/+$/, "");
  return cleaned || ALLOWED_ORIGINS[0];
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

import { MAX_TEXT_FORM_BYTES, readBoundedRequest } from "./photo-uploads.js";

/** Parse a JSON body with a stream byte cap, turning malformed JSON into 400 and oversized bodies into 413. */
export async function readJson(request, message = "Invalid request payload.", details) {
  const bounded =
    request instanceof Response
      ? request
      : await readBoundedRequest(request, MAX_TEXT_FORM_BYTES, "Request body is too large.");
  try {
    const body = await bounded.json();
    return body && typeof body === "object" ? body : {};
  } catch (e) {
    throw new ClientError(message, 400, details, { cause: e });
  }
}

/**
 * Returns true when a request's Content-Type header declares an HTML form
 * submission (`application/x-www-form-urlencoded` or `multipart/form-data`).
 */
export function isFormContentType(request) {
  const type = String(request.headers.get("Content-Type") || "").toLowerCase();
  return type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data");
}

/**
 * Shared bounded body reader for public POST routes accepting JSON and/or
 * HTML form submissions. Enforces byte limits via `readBoundedRequest`,
 * converts malformed JSON or form payloads into HTTP 400 `ClientError`s with
 * the underlying cause preserved, and optionally enforces strict content types,
 * first-value-wins deduplication, multi-value field extraction, and file
 * entry filtering.
 *
 * @param {Request} request
 * @param {object} [options]
 * @param {number} [options.maxBytes=MAX_TEXT_FORM_BYTES]
 * @param {string} [options.tooLargeMessage="Request body is too large."]
 * @param {string} [options.invalidJsonMessage="Invalid request payload."]
 * @param {string} [options.invalidFormMessage="Invalid request payload."]
 * @param {boolean} [options.strictContentType=false]
 * @param {boolean} [options.keepFirstDuplicate=false]
 * @param {string[]} [options.multiValueFields]
 * @param {((key: string, value: unknown) => boolean)|null} [options.fileFilter]
 * @returns {Promise<{data: object, isForm: boolean, files: Array<File>, multi: Record<string, string[]>}>}
 */
export async function readRequestBody(request, options = {}) {
  const {
    maxBytes = MAX_TEXT_FORM_BYTES,
    tooLargeMessage = "Request body is too large.",
    invalidJsonMessage = "Invalid request payload.",
    invalidFormMessage = "Invalid request payload.",
    strictContentType = false,
    keepFirstDuplicate = false,
    multiValueFields = null,
    fileFilter = null
  } = options;

  const isForm = isFormContentType(request);
  const ct = String(request.headers.get("Content-Type") || "").toLowerCase();
  if (strictContentType && !isForm && !ct.includes("application/json")) {
    throw new ClientError("Unsupported content type.", 415);
  }

  const bounded = await readBoundedRequest(request, maxBytes, tooLargeMessage);
  const multi = {};

  if (isForm) {
    let form;
    try {
      form = await bounded.formData();
    } catch (err) {
      throw new ClientError(invalidFormMessage, 400, undefined, { cause: err });
    }
    const data = {};
    const files = [];
    const hasFileFilter = typeof fileFilter === "function";
    for (const [key, value] of form.entries()) {
      if (typeof value === "string") {
        if (!keepFirstDuplicate || !(key in data)) {
          data[key] = value;
        }
      } else if (hasFileFilter) {
        if (fileFilter(key, value)) files.push(value);
      } else if (!keepFirstDuplicate) {
        data[key] = "";
      }
    }
    if (Array.isArray(multiValueFields)) {
      for (const field of multiValueFields) {
        multi[field] = form.getAll(field).filter((v) => typeof v === "string");
      }
    }
    return { data, isForm: true, files, multi };
  }

  const data = await readJson(bounded, invalidJsonMessage);
  if (Array.isArray(multiValueFields)) {
    for (const field of multiValueFields) {
      multi[field] = Array.isArray(data[field]) ? data[field] : [];
    }
  }
  return { data, isForm: false, files: [], multi };
}

const PROXY_SIGN_HEADER = "x-nf-sign";
const MAX_PROXY_JWT_LENGTH = 4096;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// Cache the imported HMAC key for the active secret so verification does not
// re-import on every request inside a warm Worker isolate.
let cachedProxyKeySecret = "";
let cachedProxyKeyPromise = null;

// Cache resolved IPs per Request object (keyed by active secret) so routes
// that call clientIp(request, env) more than once (e.g. rate limiting +
// ip_hash or Turnstile remoteip) verify the JWT only once per request.
const resolvedIpCache = new WeakMap();

function decodeBase64UrlBytes(segment) {
  if (typeof segment !== "string" || !segment || !BASE64URL_RE.test(segment)) return null;
  const padLen = (4 - (segment.length % 4)) % 4;
  const b64 = segment.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function decodeBase64UrlJson(segment) {
  const bytes = decodeBase64UrlBytes(segment);
  if (!bytes) return null;
  try {
    const parsed = JSON.parse(textDecoder.decode(bytes));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function getProxyVerifyKey(secret) {
  if (cachedProxyKeyPromise && cachedProxyKeySecret === secret) {
    return cachedProxyKeyPromise;
  }
  cachedProxyKeySecret = secret;
  cachedProxyKeyPromise = crypto.subtle
    .importKey("raw", textEncoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
      "verify"
    ])
    .catch((err) => {
      if (cachedProxyKeySecret === secret) {
        cachedProxyKeySecret = "";
        cachedProxyKeyPromise = null;
      }
      throw err;
    });
  return cachedProxyKeyPromise;
}

/**
 * Verify Netlify's `x-nf-sign` HS256 JWT (generated by `signed =
 * "API_PROXY_SIGNING_SECRET"` on the `/api/*` proxy rule in `netlify.toml`).
 *
 * Fails closed whenever `env.API_PROXY_SIGNING_SECRET` is unset, the header is
 * absent or malformed, the HMAC-SHA-256 signature does not match, or JWT
 * header/claim checks fail.
 *
 * @param {Request} request
 * @param {object} [env]
 * @returns {Promise<boolean>}
 */
export async function verifyNetlifyProxySignature(request, env) {
  const secret =
    env && typeof env.API_PROXY_SIGNING_SECRET === "string"
      ? env.API_PROXY_SIGNING_SECRET.trim()
      : "";
  if (!secret || !request || !request.headers) return false;

  const token = String(request.headers.get(PROXY_SIGN_HEADER) || "").trim();
  if (!token || token.length > MAX_PROXY_JWT_LENGTH) return false;

  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [headerSeg, payloadSeg, sigSeg] = parts;

  const header = decodeBase64UrlJson(headerSeg);
  if (!header || header.alg !== "HS256") return false;
  if (header.typ !== undefined && header.typ !== "JWT") return false;

  const payload = decodeBase64UrlJson(payloadSeg);
  if (!payload) return false;

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.exp !== undefined) {
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || nowSec >= payload.exp) {
      return false;
    }
  }
  if (payload.nbf !== undefined) {
    if (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf) || nowSec < payload.nbf) {
      return false;
    }
  }
  if (payload.iat !== undefined) {
    if (typeof payload.iat !== "number" || !Number.isFinite(payload.iat)) {
      return false;
    }
  }
  if (payload.iss !== undefined && payload.iss !== "netlify") {
    return false;
  }

  const sigBytes = decodeBase64UrlBytes(sigSeg);
  if (!sigBytes || sigBytes.length !== 32) return false;

  try {
    const key = await getProxyVerifyKey(secret);
    const signingInput = textEncoder.encode(`${headerSeg}.${payloadSeg}`);
    // Web Crypto's HMAC verify performs constant-time MAC comparison.
    return await crypto.subtle.verify("HMAC", key, sigBytes, signingInput);
  } catch {
    return false;
  }
}

/**
 * Resolve the client IP for rate-limiting, Turnstile `remoteip`, and audit
 * hashing.
 *
 * The site reaches this Worker through Netlify's `/api/*` proxy
 * (`netlify.toml`), so `CF-Connecting-IP` on proxied traffic is Netlify's edge
 * address rather than the shopper's. Netlify appends the real shopper IP to
 * `X-Forwarded-For` and signs the proxied request with an HS256 JWT in
 * `x-nf-sign` (`signed = "API_PROXY_SIGNING_SECRET"`). Cloudflare then appends
 * Netlify's address as the final `X-Forwarded-For` entry and sets
 * `CF-Connecting-IP` to that same address.
 *
 * `X-Forwarded-For` is ONLY trusted when `env.API_PROXY_SIGNING_SECRET` is
 * configured AND `x-nf-sign` verifies as valid. On direct `workers.dev`
 * requests (or whenever the secret is unset or the signature is missing /
 * invalid), `X-Forwarded-For` is ignored completely and `CF-Connecting-IP`
 * (or `"unknown"` when absent) is returned so callers cannot spoof buckets,
 * Turnstile `remoteip`, or MoCRA `ip_hash` values.
 *
 * @param {Request} request
 * @param {object} [env]
 * @returns {Promise<string>}
 */
export async function clientIp(request, env) {
  if (!request || !request.headers) return "unknown";

  const secret =
    env && typeof env.API_PROXY_SIGNING_SECRET === "string"
      ? env.API_PROXY_SIGNING_SECRET.trim()
      : "";

  let bySecret = resolvedIpCache.get(request);
  if (bySecret && bySecret.has(secret)) {
    return bySecret.get(secret);
  }

  const direct = String(request.headers.get("CF-Connecting-IP") || "")
    .trim()
    .slice(0, 45);

  let resolved = direct || "unknown";
  if (secret && (await verifyNetlifyProxySignature(request, env))) {
    const hops = String(request.headers.get("X-Forwarded-For") || "")
      .split(",")
      .map((h) => h.trim())
      .filter((h) => h && h.length <= 45);
    // Drop Cloudflare's own append (it repeats CF-Connecting-IP) from the tail,
    // so the last entry left is the one the authenticated Netlify hop added.
    while (hops.length && direct && hops[hops.length - 1] === direct) hops.pop();
    if (hops.length) resolved = hops[hops.length - 1];
  }

  if (!bySecret) {
    bySecret = new Map();
    resolvedIpCache.set(request, bySecret);
  }
  bySecret.set(secret, resolved);
  return resolved;
}

export const resolveClientIp = clientIp;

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

/**
 * Replaces ASCII control characters with spaces, trims, and truncates to `max`
 * so user-supplied values never break email headers or logs.
 */
export function cleanText(value, max) {
  return (
    String(value === null || value === undefined ? "" : value)
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, " ")
      .trim()
      .slice(0, max)
  );
}

/**
 * Replaces all ASCII control characters (including CR, LF, and tab) with
 * spaces, trims, and optionally truncates to `max` so single-line email
 * headers, subjects, and fields cannot be split or injected.
 */
export function cleanSingleLine(value, max) {
  const cleaned = String(value === null || value === undefined ? "" : value)
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1F\x7F]/g, " ")
    .trim();
  return max === undefined || max === null ? cleaned : cleaned.slice(0, max);
}

/**
 * Locked-down HTML response for Worker-rendered pages (gift note slips,
 * unsubscribe and retention preference screens). Always sets `no-store`,
 * `noindex`, `no-referrer`, `nosniff`, `DENY` framing, and an optional
 * route-specific `Content-Security-Policy`.
 */
export function htmlResponse(html, status, csp) {
  const headers = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY"
  };
  if (csp) headers["Content-Security-Policy"] = csp;
  return new Response(html, { status: status || 200, headers });
}

/**
 * Extracts the buyer's first name from a Stripe session. Pass
 * `{ includeFallbacks: true }` to also check `shipping.name` and
 * `latest_charge.billing_details.name` when `customer_details.name` is absent.
 */
export function firstNameOf(session, options) {
  const details = (session && session.customer_details) || {};
  let raw = details.name;
  if (!raw && options && options.includeFallbacks) {
    const shipping = (session && session.shipping) || {};
    const latestCharge =
      session && session.latest_charge && typeof session.latest_charge === "object"
        ? session.latest_charge
        : null;
    const billing = (latestCharge && latestCharge.billing_details) || {};
    raw = shipping.name || billing.name;
  }
  const name = String(raw || "").trim();
  return name ? name.split(/\s+/)[0] : "";
}

/**
 * Parses a non-negative integer from a number or non-blank numeric string, or
 * returns `fallback`. Nullish, blank/whitespace, boolean, array, and object
 * inputs are rejected by default. Pass `{ max }` to enforce an upper bound.
 */
export function intOr(value, fallback, options) {
  let parsed;
  if (typeof value === "number") {
    parsed = value;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return fallback;
    parsed = Number(trimmed);
  } else {
    return fallback;
  }
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  if (options && options.max !== undefined && parsed > options.max) return fallback;
  return Math.round(parsed) || 0;
}

/**
 * Normalizes a value onto a single line. Without options, coerces nullish to
 * `""`, collapses whitespace runs (`\s+`) to a single space, and trims.
 *
 * Options:
 * - `maxLen` (`number`): truncate output to `maxLen` characters.
 * - `stripControl` (`boolean`): strip unprintable ASCII control characters first.
 * - `stringOnly` (`boolean`): return `""` for non-string inputs.
 * - `preserveSpaces` (`boolean`): normalize CRLF/CR, trim outer whitespace, and
 *   replace `[\r\n\t]+` with `" "` before slicing to `maxLen` (preserving runs
 *   of ordinary spaces).
 */
export function oneLine(value, options) {
  if (!options || typeof options !== "object") {
    return String(value === null || value === undefined ? "" : value)
      .replace(/\s+/g, " ")
      .trim();
  }
  if (options.stringOnly && typeof value !== "string") return "";
  let s = String(value === null || value === undefined ? "" : value);
  if (options.preserveSpaces) {
    s = s.replace(/\r\n?/g, "\n");
    if (options.stripControl) s = stripControlChars(s);
    s = s.trim().replace(/[\r\n\t]+/g, " ");
    return options.maxLen !== undefined ? s.slice(0, options.maxLen) : s;
  }
  if (options.stripControl) s = stripControlChars(s);
  s = s.replace(/\s+/g, " ").trim();
  return options.maxLen !== undefined ? s.slice(0, options.maxLen) : s;
}

/**
 * Extracts a strict Bearer token from the `Authorization` header (rejecting
 * internal whitespace and non-Bearer schemes).
 */
export function bearerToken(request) {
  const auth = String(request.headers.get("Authorization") || "").trim();
  const match = /^Bearer\s+(\S+)$/i.exec(auth);
  return match ? match[1] : "";
}
