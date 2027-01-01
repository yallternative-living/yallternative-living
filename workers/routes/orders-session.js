/**
 * @fileoverview Shared `orders-session` authentication helpers for Worker routes.
 *
 * Centralizes the `orders-session` token purpose, sealed-email scope domain,
 * Bearer/magic-link token verification + subject unsealing, and email
 * resolution (D1 lookup with AES-GCM sealed-scope fallback) across
 * `workers/routes/orders.js`, `workers/routes/referrals.js`, and
 * `workers/routes/retention.js`.
 *
 * Kept strictly acyclic by importing only from `../state/*` modules.
 */

import { ensureSchema } from "../state/migrations.js";
import { openSubject, openText, verifyToken } from "../state/magic-link.js";
import { emailForHash } from "../state/orders.js";
import { hashEmail } from "../state/retention.js";

export const ORDERS_SESSION_PURPOSE = "orders-session";
export const ORDERS_SESSION_EMAIL_DOMAIN = "orders-session-email";

/**
 * Verifies a signed `orders-session` (or explicitly overridden `purpose`, such
 * as a one-time `orders` magic link) token and unseals its `emailHash` subject.
 *
 * @param {string} signingSecret
 * @param {string} token
 * @param {{purpose?: string, now?: number}} [options]
 * @returns {Promise<{emailHash: string, scope: string|null, tokenId: string, expiresAt: number, purpose: string}|null>}
 */
export async function verifyOrdersSession(signingSecret, token, options = {}) {
  if (!signingSecret || !token) return null;
  const purpose = options.purpose || ORDERS_SESSION_PURPOSE;
  const verifyOptions = options.now !== undefined ? { purpose, now: options.now } : { purpose };
  const check = await verifyToken(signingSecret, token, verifyOptions);
  if (!check.valid || !check.subject) return null;
  const emailHash = await openSubject(signingSecret, check.subject);
  if (!emailHash) return null;
  return {
    emailHash,
    scope: check.scope || null,
    tokenId: check.tokenId,
    expiresAt: check.expiresAt,
    purpose: check.purpose
  };
}

/**
 * Resolves the buyer's email address for a verified `emailHash`, checking D1
 * first (`emailForHash`) and falling back to an AES-GCM sealed `scope`
 * verified against `hashEmail`.
 *
 * @param {object} db D1 binding
 * @param {string} signingSecret
 * @param {string} emailHash
 * @param {string|null|undefined} scope
 * @returns {Promise<string|null>}
 */
export async function resolveEmailForOrdersSession(db, signingSecret, emailHash, scope) {
  if (!emailHash) return null;
  if (db) {
    const found = await emailForHash(db, emailHash);
    if (found) return found;
  }
  if (scope) {
    const unsealed = await openText(signingSecret, scope, ORDERS_SESSION_EMAIL_DOMAIN);
    if (unsealed && (await hashEmail(unsealed)) === emailHash) {
      return unsealed;
    }
  }
  return null;
}

/**
 * Convenience helper that verifies an `orders-session` Bearer token, ensures
 * the D1 schema only after token verification succeeds, and resolves the
 * buyer's email address.
 *
 * @param {object} env
 * @param {{signingSecret?: string}} config
 * @param {string} token
 * @returns {Promise<string|null>}
 */
export async function resolveOrdersSessionEmail(env, config, token) {
  if (!token || !config || !config.signingSecret) return null;
  const session = await verifyOrdersSession(config.signingSecret, token);
  if (!session) return null;
  if (env && env.STATE_DB) {
    await ensureSchema(env.STATE_DB);
  }
  return resolveEmailForOrdersSession(
    env && env.STATE_DB,
    config.signingSecret,
    session.emailHash,
    session.scope
  );
}
