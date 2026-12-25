/**
 * @fileoverview Canonical Cloudflare Turnstile server-side verification helper
 * shared across all protected first-party form routes:
 *   - POST /api/contact              (action: "contact")
 *   - POST /api/review               (action: "review")
 *   - POST /api/restock              (action: "restock_alert")
 *   - POST /api/market-alerts        (action: "market_alert")
 *   - POST /api/orders/request-link  (action: "order_link")
 *
 * Contract:
 *   - When `TURNSTILE_SECRET_KEY` (or `TURNSTILE_SECRET`) is NOT bound in the
 *     Worker environment, verification returns `{ ok: true, skipped: true }` so
 *     local dev and unit tests run without external secrets.
 *   - When bound, every request MUST carry a non-empty `cf-turnstile-response`
 *     token (1..2048 chars) and Cloudflare's `/turnstile/v0/siteverify` MUST
 *     answer with `success === true`, matching `action`, and a `hostname` in
 *     `TURNSTILE_HOSTNAMES` (never including localhost/127.0.0.1 in production).
 */

import { clientIp } from "./http.js";

export const TURNSTILE_SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const TURNSTILE_TOKEN_MAX_LEN = 2048;
export const TURNSTILE_TIMEOUT_MS = 10_000;

export const TURNSTILE_ACTIONS = Object.freeze({
  CONTACT: "contact",
  REVIEW: "review",
  RESTOCK_ALERT: "restock_alert",
  MARKET_ALERT: "market_alert",
  ORDER_LINK: "order_link"
});

const ACTION_RE = /^[A-Za-z0-9_-]{1,32}$/;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * Resolves the deployment-specific set of approved Turnstile frontend
 * hostnames. Reads `env.TURNSTILE_HOSTNAMES` (comma-separated). If unset,
 * derives the apex and `www.` hostnames from `env.SITE_ORIGIN`, refusing
 * loopback hostnames unless explicitly listed in `TURNSTILE_HOSTNAMES`.
 *
 * @param {object} env
 * @returns {Set<string>}
 */
export function expectedTurnstileHostnames(env) {
  const raw = env && typeof env.TURNSTILE_HOSTNAMES === "string" ? env.TURNSTILE_HOSTNAMES : "";
  const explicit = raw
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (explicit.length > 0) {
    return new Set(explicit);
  }

  const derived = new Set();
  const siteOrigin =
    (env && typeof env.SITE_ORIGIN === "string" && env.SITE_ORIGIN.trim()) ||
    "https://yallternativeliving.com";
  try {
    const host = new URL(siteOrigin).hostname.toLowerCase();
    if (host && !LOOPBACK_HOSTS.has(host)) {
      derived.add(host);
      if (host.startsWith("www.")) {
        derived.add(host.slice(4));
      } else if (host.split(".").length === 2) {
        derived.add(`www.${host}`);
      }
    }
  } catch {
    // Malformed SITE_ORIGIN fails closed with an empty set.
  }
  return derived;
}

/**
 * Canonical Turnstile server-side token verification.
 *
 * @param {{
 *   request: Request,
 *   env: object,
 *   token: unknown,
 *   expectedAction: string
 * }} opts
 * @returns {Promise<{
 *   ok: boolean,
 *   skipped?: boolean,
 *   status?: number,
 *   reason?: string,
 *   hostname?: string,
 *   action?: string,
 *   errorCodes?: string[]
 * }>}
 */
export async function verifyTurnstileToken({ request, env, token, expectedAction }) {
  const secret = String((env && (env.TURNSTILE_SECRET_KEY || env.TURNSTILE_SECRET)) || "").trim();
  if (!secret) {
    return { ok: true, skipped: true };
  }

  const hostnames = expectedTurnstileHostnames(env);
  if (hostnames.size === 0) {
    return { ok: false, status: 403, reason: "misconfigured_hostnames" };
  }

  const action = typeof expectedAction === "string" ? expectedAction.trim() : "";
  if (!ACTION_RE.test(action)) {
    return { ok: false, status: 403, reason: "invalid_expected_action" };
  }

  const rawToken = typeof token === "string" ? token.trim() : "";
  if (!rawToken || rawToken.length > TURNSTILE_TOKEN_MAX_LEN) {
    return { ok: false, status: 403, reason: "missing_token" };
  }

  const params = new URLSearchParams({
    secret,
    response: rawToken
  });
  const ip = request ? await clientIp(request, env) : "";
  if (ip && ip !== "unknown") {
    params.set("remoteip", ip);
  }

  let result;
  try {
    const fetchOpts = {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params
    };
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      fetchOpts.signal = AbortSignal.timeout(TURNSTILE_TIMEOUT_MS);
    }
    const res = await fetch(TURNSTILE_SITEVERIFY_URL, fetchOpts);
    if (!res || !res.ok) {
      throw new Error(`siteverify ${res ? res.status : "no-response"}`);
    }
    result = await res.json();
  } catch (err) {
    console.error("turnstile: siteverify unavailable:", err && err.message);
    return { ok: false, status: 503, reason: "unavailable" };
  }

  const verifiedHost =
    result && typeof result.hostname === "string" ? result.hostname.trim().toLowerCase() : "";
  const verifiedAction =
    result && typeof result.action === "string" ? result.action.trim() : "";

  if (!result || result.success !== true) {
    return {
      ok: false,
      status: 403,
      reason: "failed",
      errorCodes: Array.isArray(result && result["error-codes"]) ? result["error-codes"] : []
    };
  }
  if (verifiedAction !== action) {
    return {
      ok: false,
      status: 403,
      reason: "action_mismatch",
      action: verifiedAction
    };
  }
  if (!hostnames.has(verifiedHost)) {
    return {
      ok: false,
      status: 403,
      reason: "hostname_mismatch",
      hostname: verifiedHost
    };
  }

  return {
    ok: true,
    skipped: false,
    hostname: verifiedHost,
    action: verifiedAction
  };
}
