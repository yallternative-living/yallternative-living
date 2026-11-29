/**
 * @fileoverview GET /api/health (and /health) -- lightweight readiness probe
 * for the Y'allternative Living checkout Worker.
 *
 * Runs a single `SELECT 1` probe against `STATE_DB` when bound, checks that
 * the Durable Object namespaces are attached, and always answers with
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
  const ok = d1 !== "error";

  return json(
    {
      ok,
      service: SERVICE_NAME,
      checks: {
        d1,
        durableObjects
      },
      timestamp: new Date().toISOString()
    },
    ok ? 200 : 503,
    origin,
    env
  );
}
