/**
 * @fileoverview D1 access for self-serve order claims (`order_claims`).
 *
 * Stores structured claim records keyed by a generated `YL-RC-XXXX-XXXX`
 * reference, linked to an existing `orders.session_id` and `orders.email_hash`.
 * Raw photo bytes and raw customer email addresses are NEVER written here.
 */

import { findOrderForEmailHash, text, whole } from "./orders.js";

export const CLAIM_TYPES = ["damaged", "wrong_item", "exchange"];
export const CLAIM_RESOLUTIONS = ["replacement", "refund", "exchange"];
export const CLOSED_CLAIM_STATUSES = ["resolved", "closed", "rejected"];

/**
 * Looks up an order row verifying that it belongs to `emailHash`.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId Stripe Checkout Session id (`cs_...`)
 * @param {string} emailHash SHA-256 hex digest of normalized buyer email
 * @returns {Promise<object|null>}
 */
export async function findOrderForClaim(db, sessionId, emailHash) {
  const order = await findOrderForEmailHash(db, sessionId, emailHash);
  if (!order) return null;
  return {
    sessionId: order.sessionId,
    emailHash: order.emailHash,
    created: order.created,
    placedAt: order.placedAt,
    amountTotalCents: order.amountTotalCents,
    currency: order.currency,
    status: order.status,
    items: order.items
  };
}

/**
 * Checks whether an active claim of the same type already exists for an order.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @param {string} claimType
 * @returns {Promise<{id: string, status: string, createdAt: number}|null>}
 */
export async function findActiveClaim(db, sessionId, claimType) {
  const sid = text(sessionId, 255).trim();
  const type = text(claimType, 32).trim();
  if (!db || !sid || !type) return null;
  const closedMarks = CLOSED_CLAIM_STATUSES.map(() => "?").join(", ");
  const row = await db
    .prepare(
      `SELECT id, status, created_at
         FROM order_claims
        WHERE session_id = ?
          AND claim_type = ?
          AND status NOT IN (${closedMarks})
        ORDER BY created_at DESC
        LIMIT 1`
    )
    .bind(sid, type, ...CLOSED_CLAIM_STATUSES)
    .first();
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    createdAt: Math.floor(Number(row.created_at) / 1000) || null
  };
}

/**
 * Inserts a new claim row into `order_claims`.
 *
 * @param {object} db D1 binding
 * @param {{id: string, sessionId: string, emailHash: string, claimType: string,
 *   resolution: string, items: Array, notes?: string, photoCount?: number,
 *   status?: string}} claim
 * @param {number} [now]
 * @returns {Promise<object>}
 */
export async function recordClaim(db, claim, now = Date.now()) {
  const c = claim || {};
  const status = text(c.status, 32).trim() || "submitted";
  const photoCount = Math.max(0, whole(c.photoCount, 0));
  await db
    .prepare(
      `INSERT INTO order_claims
         (id, session_id, email_hash, claim_type, resolution, items_json, notes,
          photo_count, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      text(c.id, 32),
      text(c.sessionId, 255),
      text(c.emailHash, 128),
      text(c.claimType, 32),
      text(c.resolution, 32),
      JSON.stringify(Array.isArray(c.items) ? c.items : []),
      text(c.notes || "", 2000),
      photoCount,
      status,
      now,
      now
    )
    .run();
  return {
    id: c.id,
    sessionId: c.sessionId,
    claimType: c.claimType,
    resolution: c.resolution,
    items: Array.isArray(c.items) ? c.items : [],
    photoCount,
    status,
    createdAt: Math.floor(now / 1000)
  };
}

/**
 * Lists submitted claims for a customer's orders, newest first.
 *
 * @param {object} db D1 binding
 * @param {string} emailHash
 * @param {string[]} [sessionIds] optional filter to match listed orders
 * @returns {Promise<Array<object>>}
 */
export async function listClaimsForOrders(db, emailHash, sessionIds = []) {
  const hash = text(emailHash, 128).trim();
  if (!db || !hash) return [];
  const ids = Array.from(
    new Set((Array.isArray(sessionIds) ? sessionIds : []).map((s) => text(s, 255).trim()).filter(Boolean))
  );
  let res;
  if (ids.length > 0) {
    const placeholders = ids.map(() => "?").join(", ");
    res = await db
      .prepare(
        `SELECT id, session_id, claim_type, resolution, items_json, photo_count, status, created_at
           FROM order_claims
          WHERE email_hash = ? AND session_id IN (${placeholders})
          ORDER BY created_at DESC, id DESC`
      )
      .bind(hash, ...ids)
      .all();
  } else {
    res = await db
      .prepare(
        `SELECT id, session_id, claim_type, resolution, items_json, photo_count, status, created_at
           FROM order_claims
          WHERE email_hash = ?
          ORDER BY created_at DESC, id DESC
          LIMIT 100`
      )
      .bind(hash)
      .all();
  }
  return ((res && res.results) || []).map((row) => {
    let items = [];
    try {
      const parsed = JSON.parse(row.items_json || "[]");
      if (Array.isArray(parsed)) items = parsed;
    } catch {
      items = [];
    }
    return {
      id: row.id,
      sessionId: row.session_id,
      claimType: row.claim_type,
      resolution: row.resolution,
      items,
      photoCount: whole(row.photo_count, 0),
      status: row.status || "submitted",
      createdAt: Math.floor(Number(row.created_at) / 1000) || null
    };
  });
}

/**
 * Strips unit pricing from claim line items so recipient-facing responses
 * never expose item prices.
 *
 * @param {Array<object>} items
 * @returns {Array<{name: string, quantity: number, productId: string, variant: string}>}
 */
export function stripClaimItemPrices(items) {
  return (Array.isArray(items) ? items : []).map((item) => ({
    name: text(item && item.name, 160) || "Item",
    quantity: Math.max(1, whole(item && item.quantity, 1)),
    productId: text(item && item.productId, 80),
    variant: text(item && item.variant, 80)
  }));
}

/**
 * Lists submitted claims for a single `session_id` without exposing any item
 * prices or buyer email hashes. Used by GET /api/gift-receipt.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @returns {Promise<Array<object>>}
 */
export async function listClaimsForSession(db, sessionId) {
  const sid = text(sessionId, 255).trim();
  if (!db || !sid) return [];
  const res = await db
    .prepare(
      `SELECT id, session_id, claim_type, resolution, items_json, photo_count, status, created_at
         FROM order_claims
        WHERE session_id = ?
        ORDER BY created_at DESC, id DESC
        LIMIT 20`
    )
    .bind(sid)
    .all();
  return ((res && res.results) || []).map((row) => {
    let items = [];
    try {
      const parsed = JSON.parse(row.items_json || "[]");
      if (Array.isArray(parsed)) items = stripClaimItemPrices(parsed);
    } catch {
      items = [];
    }
    return {
      id: row.id,
      sessionId: row.session_id,
      claimType: row.claim_type,
      resolution: row.resolution,
      items,
      photoCount: whole(row.photo_count, 0),
      status: row.status || "submitted",
      createdAt: Math.floor(Number(row.created_at) / 1000) || null
    };
  });
}
