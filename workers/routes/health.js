/**
 * @fileoverview GET /api/health (and /health) -- lightweight readiness probe
 * for the Y'allternative Living checkout Worker.
 *
 * Runs a single `SELECT 1` probe against `STATE_DB` when bound, checks that
 * the Durable Object namespaces are attached, says whether the Turnstile
 * secret is present (`botCheck`), and always answers with
 * `Cache-Control: no-store` (via `json()` in routes/http.js). Never exposes
 * secrets, account IDs, or internal stack traces.
 */

import { json } from "./http.js";

const SERVICE_NAME = "yallternative-checkout";

/**
 * @param {Request} request
 * @param {object} env
 * @param {string} origin
 * @returns {Promise<Response>}
 */
export async function handleHealth(request, env, origin) {
  let d1 = "unbound";
  if (env && env.STATE_DB) {
    try {
      await env.STATE_DB.prepare("SELECT 1").first();
      d1 = "ok";
    } catch (err) {
      console.error("health: D1 probe failed:", err && err.message);
      d1 = "error";
    }
  }

  const durableObjects = Boolean(env && env.GIFT_CARD_LEDGER && env.RATE_LIMIT_COUNTER);
  // routes/turnstile.js lets every form through when its secret is unset
  // (so a fresh environment works before Turnstile is wired). A secret lost
  // in a redeploy or a rotated account therefore took the bot check off the
  // contact, review, restock, market-alert and order-link forms with nothing
  // anywhere saying so. Presence only: the value never leaves the Worker.
  const botCheck = String((env && (env.TURNSTILE_SECRET_KEY || env.TURNSTILE_SECRET)) || "").trim()
    ? "on"
    : "off";
  const ok = d1 !== "error";

  return json(
    {
      ok,
      service: SERVICE_NAME,
      checks: {
        d1,
        durableObjects,
        botCheck
      },
      timestamp: new Date().toISOString()
    },
    ok ? 200 : 503,
    origin,
    env
  );
}
