/**
 * @fileoverview POST /api/client-report (and /client-report) -- unified edge
 * intake for browser observability:
 *   1. W3C Reporting API v1 (`application/reports+json`) arrays of
 *      `csp-violation`, `deprecation`, `intervention`, etc.
 *   2. First-party JSON telemetry `{ kind: "error" | "vital", ... }` sent by
 *      the storefront for uncaught JS errors and Core Web Vitals.
 *
 * Privacy & abuse posture:
 *   - Strict 8192-byte body ceiling (413 Payload Too Large above that).
 *   - Origin allowlist enforced whenever an `Origin` header is present.
 *   - Rate-limited per client IP (30 reports/minute, failing open so a limiter
 *     blip never generates secondary client errors).
 *   - All URLs have query strings and fragments stripped; all free-text fields
 *     are scrubbed for emails, tokens, Stripe IDs, and gift-card codes before
 *     logging or alerting.
 *   - Critical checkout/cart client errors trigger a deduped `alertOwner()`
 *     notification using fixed coarse keys (`client-error:checkout` /
 *     `client-error:cart`) so untrusted input cannot bypass deduplication or
 *     grow D1 `job_state`; every report logs structured JSON (with a
 *     correlation `fingerprint` on errors) for Cloudflare Workers Observability.
 */

import {
  ClientError,
  clientIp,
  corsHeaders,
  isAllowedOrigin,
  json,
  stripControlChars
} from "./http.js";
import { readBoundedRequest } from "./photo-uploads.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { alertOwner, maskGiftCardCode } from "./alerts.js";

/** Hard ceiling on incoming report bodies (bytes). */
export const MAX_REPORT_BYTES = 8192;

/** Maximum W3C report items logged per batch request. */
export const MAX_W3C_REPORTS_PER_BATCH = 20;

/** Rate limit per client IP per minute. */
export const CLIENT_REPORT_RATE_LIMIT = { limit: 30, period: 60 };

const ALLOWED_TELEMETRY_KINDS = new Set(["error", "vital"]);
const CHECKOUT_ERROR_RE = /\bcheckout\b/i;
const CART_ERROR_RE = /\bcart(?:-[a-z0-9-]+)?\.js\b/i;

function clientErrorAlertKey(record) {
  const haystack = `${record.source || ""} ${record.message || ""}`;
  if (CHECKOUT_ERROR_RE.test(haystack)) return "client-error:checkout";
  if (CART_ERROR_RE.test(haystack)) return "client-error:cart";
  return null;
}

const encoder = new TextEncoder();

/**
 * Strips query strings and hash fragments from URLs so magic-link tokens,
 * checkout session IDs, or email params never enter logs.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function scrubUrl(raw) {
  if (typeof raw !== "string") return "";
  const cleaned = stripControlChars(raw)
    .replace(/[\r\n\t]+/g, " ")
    .trim();
  if (!cleaned) return "";
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return `${parsed.origin}${parsed.pathname}`.slice(0, 240);
    }
    return `${parsed.protocol}//[redacted]`.slice(0, 120);
  } catch {
    // Relative path or non-URL string (e.g. "inline" or "/assets/js/cart.js?v=1").
    const withoutHash = cleaned.split("#")[0];
    const withoutQuery = withoutHash.split("?")[0];
    return scrubPii(withoutQuery, 240);
  }
}

/**
 * Scrubs emails, query strings, bearer/API tokens, Stripe session/key prefixes,
 * GitHub tokens, JWTs, and gift-card codes out of free-text telemetry strings.
 *
 * @param {unknown} raw
 * @param {number} [maxLen]
 * @returns {string}
 */
export function scrubPii(raw, maxLen = 240) {
  if (raw === null || raw === undefined) return "";
  let out = stripControlChars(String(raw))
    .replace(/[\r\n\t]+/g, " ")
    .trim();
  if (!out) return "";

  // Strip query strings and fragments attached to embedded URLs.
  out = out.replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
    try {
      const u = new URL(match);
      return `${u.origin}${u.pathname}`;
    } catch {
      return match.split(/[?#]/)[0];
    }
  });
  // Strip bare query/fragment token parameters in relative paths or messages.
  out = out.replace(
    /([?&#](?:token|session_id|points|email|code|key|auth|secret|signature|access_token)=)[^\s&#"']+/gi,
    "$1[redacted]"
  );
  // Mask emails.
  out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[redacted-email]");
  // Mask JWTs.
  out = out.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    "[redacted-jwt]"
  );
  // Mask Stripe keys, Checkout Session IDs, and GitHub tokens.
  out = out.replace(
    /\b(?:sk|pk|rk|whsec)_(?:live|test)_[A-Za-z0-9]{8,}\b/g,
    "[redacted-stripe-key]"
  );
  out = out.replace(/\bcs_(?:live|test)_[A-Za-z0-9_]{8,}\b/g, "[redacted-session]");
  out = out.replace(/\b(?:gho|ghp|ghu|ghs|github_pat)_[A-Za-z0-9_]{12,}\b/g, "[redacted-token]");
  // Mask Bearer credentials.
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*\b/gi, "Bearer [redacted]");
  // Mask gift-card / points codes.
  out = maskGiftCardCode(out);

  return out.slice(0, maxLen);
}

/**
 * Stable, short correlation fingerprint for client errors so operators can
 * group and search related failures in structured Worker logs and alert
 * details without using untrusted input as a deduplication key.
 *
 * @param {string} source
 * @param {string} message
 * @returns {string}
 */
export function errorFingerprint(source, message) {
  const seed = `${source || "unknown"}|${message || "error"}`
    .toLowerCase()
    .replace(/\d+/g, "#")
    .replace(/[^a-z0-9/_.:#-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  // FNV-1a 32-bit hash keeps the key short and collision-resistant even when
  // two messages share a long common prefix.
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, "0");
  const slug = seed.slice(0, 32).replace(/[^a-z0-9_-]/g, "-") || "error";
  return `${slug}-${hex}`;
}

function finiteNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function sanitizeW3cReport(entry) {
  if (!entry || typeof entry !== "object") return null;
  const body = entry.body && typeof entry.body === "object" ? entry.body : {};
  const type = scrubPii(entry.type || "unknown", 64);
  return {
    event: "client_report",
    format: "w3c",
    type,
    url: scrubUrl(entry.url || body.documentURL || ""),
    age: finiteNumber(entry.age),
    effectiveDirective: scrubPii(body.effectiveDirective || body.violatedDirective || "", 80),
    blockedURL: scrubUrl(body.blockedURL || ""),
    disposition: scrubPii(body.disposition || "", 32),
    statusCode: finiteNumber(body.statusCode),
    sourceFile: scrubUrl(body.sourceFile || ""),
    lineNumber: finiteNumber(body.lineNumber),
    columnNumber: finiteNumber(body.columnNumber),
    id: scrubPii(body.id || "", 80),
    message: scrubPii(body.message || "", 200)
  };
}

function sanitizeTelemetry(payload) {
  const kind = typeof payload.kind === "string" ? payload.kind.trim().toLowerCase() : "";
  if (!ALLOWED_TELEMETRY_KINDS.has(kind)) return null;

  if (kind === "vital") {
    return {
      event: "client_report",
      format: "telemetry",
      kind: "vital",
      name: scrubPii(payload.name || "", 32),
      value: finiteNumber(payload.value),
      rating: scrubPii(payload.rating || "", 32),
      page: scrubUrl(payload.page || payload.url || ""),
      navigationType: scrubPii(payload.navigationType || "", 32)
    };
  }

  const message = scrubPii(payload.message || "", 240);
  const source = scrubUrl(payload.source || payload.filename || "");
  return {
    event: "client_report",
    format: "telemetry",
    kind: "error",
    message,
    source,
    page: scrubUrl(payload.page || payload.url || ""),
    line: finiteNumber(payload.line ?? payload.lineno),
    col: finiteNumber(payload.col ?? payload.colno),
    fingerprint: errorFingerprint(source, message)
  };
}

/**
 * POST /api/client-report
 *
 * @param {Request} request
 * @param {object} env
 * @param {string} origin
 * @param {object|null} ctx
 * @returns {Promise<Response>}
 */
export async function handleClientReport(request, env, origin, ctx) {
  // Defense-in-depth origin check (router enforces this on POST too).
  // Browsers sending W3C `application/reports+json` may include the page's
  // Origin or omit Origin; any present Origin must match the site allowlist.
  if (origin && !isAllowedOrigin(origin, env)) {
    return json({ error: "Forbidden origin" }, 403, origin, env);
  }

  const declaredLen = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declaredLen) && declaredLen > MAX_REPORT_BYTES) {
    return json({ error: "Payload too large" }, 413, origin, env);
  }

  let limit = { success: true };
  try {
    limit = await checkRateLimit(env, `client-report:${await clientIp(request, env)}`, {
      ...CLIENT_REPORT_RATE_LIMIT,
      failOpen: true
    });
  } catch (err) {
    console.warn("client-report: rate limiter unavailable, failing open:", err && err.message);
  }
  if (!limit.success) {
    return json({ error: "Too many reports" }, 429, origin, env);
  }

  let raw;
  try {
    const bounded = await readBoundedRequest(request, MAX_REPORT_BYTES, "Payload too large");
    raw = await bounded.text();
  } catch (err) {
    if (err instanceof ClientError && err.status === 413) {
      return json({ error: "Payload too large" }, 413, origin, env);
    }
    return json({ error: "Could not read request body" }, 400, origin, env);
  }
  if (!raw || !raw.trim()) {
    return json({ error: "Empty report payload" }, 400, origin, env);
  }
  if (encoder.encode(raw).byteLength > MAX_REPORT_BYTES) {
    return json({ error: "Payload too large" }, 413, origin, env);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid JSON payload" }, 400, origin, env);
  }

  if (Array.isArray(parsed)) {
    const batch = parsed.slice(0, MAX_W3C_REPORTS_PER_BATCH);
    for (const item of batch) {
      const record = sanitizeW3cReport(item);
      if (record) console.log(JSON.stringify(record));
    }
    return new Response(null, {
      status: 204,
      headers: {
        "Cache-Control": "no-store",
        ...corsHeaders(origin, env)
      }
    });
  }

  if (parsed && typeof parsed === "object") {
    const record = sanitizeTelemetry(parsed);
    if (!record) {
      return json({ error: "Unsupported report shape" }, 400, origin, env);
    }
    console.log(JSON.stringify(record));

    const alertKey = record.kind === "error" ? clientErrorAlertKey(record) : null;
    if (alertKey) {
      alertOwner(env, ctx || null, {
        key: alertKey,
        subject: `Client cart/checkout error reported on ${record.page || "storefront"}`,
        details: {
          fingerprint: record.fingerprint,
          source: record.source || "(unknown)",
          message: record.message || "(no message)",
          page: record.page || "(unknown)",
          line: record.line !== null ? String(record.line) : "",
          col: record.col !== null ? String(record.col) : "",
          note: "Additional client errors during the 6-hour alert window are logged in Cloudflare Workers Observability (event: client_report)."
        }
      });
    }

    return new Response(null, {
      status: 204,
      headers: {
        "Cache-Control": "no-store",
        ...corsHeaders(origin, env)
      }
    });
  }

  return json({ error: "Unsupported report shape" }, 400, origin, env);
}
