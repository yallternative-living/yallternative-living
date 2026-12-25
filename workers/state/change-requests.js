/**
 * @fileoverview D1 access for pre-fulfillment order change requests (`order_change_requests`).
 *
 * Stores ONLY non-PII structured metadata keyed by a generated `YL-CR-XXXX-XXXX`
 * reference, linked to `orders.session_id` and `orders.email_hash`.
 * Raw customer street addresses, recipient names, raw email addresses, and
 * free-text notes are NEVER written here.
 */

import { normalizeLineItems } from "./orders.js";

export const CHANGE_REQUEST_TYPES = ["cancel_order", "edit_address"];
export const CLOSED_CHANGE_REQUEST_STATUSES = ["resolved", "closed", "rejected", "completed"];

function text(value, max) {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function whole(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : fallback;
}

function isNoSuchTable(err) {
  return /no such table/i.test(String((err && err.message) || err));
}

/**
 * Looks up an order row verifying that it belongs to `emailHash`, including
 * `status` and `tracking_url` so the caller can enforce pre-fulfillment rules.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId Stripe Checkout Session id (`cs_...`)
 * @param {string} emailHash SHA-256 hex digest of normalized buyer email
 * @returns {Promise<object|null>}
 */
export async function findOrderForChangeRequest(db, sessionId, emailHash) {
  const sid = text(sessionId, 255).trim();
  const hash = text(emailHash, 128).trim();
  if (!db || !sid || !hash) return null;
  const row = await db
    .prepare(
      `SELECT session_id, email_hash, created, amount_total, currency, status, line_items_json, tracking_url
         FROM orders
        WHERE session_id = ? AND email_hash = ?
        LIMIT 1`
    )
    .bind(sid, hash)
    .first();
  if (!row) return null;
  let items;
  try {
    items = normalizeLineItems(JSON.parse(row.line_items_json || "[]"));
  } catch {
    items = [];
  }
  return {
    sessionId: row.session_id,
    emailHash: row.email_hash,
    created: whole(row.created),
    placedAt: Math.floor(Number(row.created) / 1000) || null,
    amountTotalCents: whole(row.amount_total),
    currency: row.currency || "usd",
    status: String(row.status || "processing")
      .trim()
      .toLowerCase(),
    trackingUrl: text(row.tracking_url, 500).trim() || null,
    items
  };
}

/**
 * Checks whether any open change request already exists for `sessionId`.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @returns {Promise<{id: string, requestType: string, status: string, createdAt: number|null}|null>}
 */
export async function findActiveChangeRequest(db, sessionId) {
  const sid = text(sessionId, 255).trim();
  if (!db || !sid) return null;
  const closedMarks = CLOSED_CHANGE_REQUEST_STATUSES.map(() => "?").join(", ");
  const row = await db
    .prepare(
      `SELECT id, request_type, status, created_at
         FROM order_change_requests
        WHERE session_id = ?
          AND status NOT IN (${closedMarks})
        ORDER BY created_at DESC, id DESC
        LIMIT 1`
    )
    .bind(sid, ...CLOSED_CHANGE_REQUEST_STATUSES)
    .first();
  if (!row) return null;
  return {
    id: row.id,
    requestType: row.request_type,
    status: row.status,
    createdAt: Math.floor(Number(row.created_at) / 1000) || null
  };
}

/**
 * Inserts a new non-PII change request row into `order_change_requests`.
 *
 * @param {object} db D1 binding
 * @param {{id: string, sessionId: string, emailHash: string, requestType: string, status?: string}} req
 * @param {number} [now]
 * @returns {Promise<object>}
 */
export async function recordChangeRequest(db, req, now = Date.now()) {
  const r = req || {};
  const status = text(r.status, 32).trim() || "pending";
  await db
    .prepare(
      `INSERT INTO order_change_requests
         (id, session_id, email_hash, request_type, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      text(r.id, 32),
      text(r.sessionId, 255),
      text(r.emailHash, 128),
      text(r.requestType, 32),
      status,
      now,
      now
    )
    .run();
  return {
    id: r.id,
    sessionId: r.sessionId,
    requestType: r.requestType,
    status,
    createdAt: Math.floor(now / 1000)
  };
}

/**
 * Lists active change requests for a buyer's orders, newest first.
 *
 * @param {object} db D1 binding
 * @param {string} emailHash
 * @param {string[]} [sessionIds]
 * @returns {Promise<Array<object>>}
 */
export async function listChangeRequestsForOrders(db, emailHash, sessionIds = []) {
  const hash = text(emailHash, 128).trim();
  if (!db || !hash) return [];
  const ids = Array.from(
    new Set(
      (Array.isArray(sessionIds) ? sessionIds : []).map((s) => text(s, 255).trim()).filter(Boolean)
    )
  );
  const closedMarks = CLOSED_CHANGE_REQUEST_STATUSES.map(() => "?").join(", ");
  let res;
  try {
    if (ids.length > 0) {
      const placeholders = ids.map(() => "?").join(", ");
      res = await db
        .prepare(
          `SELECT id, session_id, request_type, status, created_at
             FROM order_change_requests
            WHERE email_hash = ?
              AND session_id IN (${placeholders})
              AND status NOT IN (${closedMarks})
            ORDER BY created_at DESC, id DESC`
        )
        .bind(hash, ...ids, ...CLOSED_CHANGE_REQUEST_STATUSES)
        .all();
    } else {
      res = await db
        .prepare(
          `SELECT id, session_id, request_type, status, created_at
             FROM order_change_requests
            WHERE email_hash = ?
              AND status NOT IN (${closedMarks})
            ORDER BY created_at DESC, id DESC
            LIMIT 100`
        )
        .bind(hash, ...CLOSED_CHANGE_REQUEST_STATUSES)
        .all();
    }
  } catch (err) {
    if (isNoSuchTable(err)) return [];
    throw err;
  }
  return ((res && res.results) || []).map((row) => ({
    id: row.id,
    sessionId: row.session_id,
    requestType: row.request_type,
    status: row.status || "pending",
    createdAt: Math.floor(Number(row.created_at) / 1000) || null
  }));
}

/**
 * Batch lookup of open change requests keyed by `session_id`, used by
 * GET /api/fulfillment/orders so the owner sees a hold flag before packing.
 *
 * @param {object} db D1 binding
 * @param {string[]} sessionIds
 * @returns {Promise<Map<string, {id: string, sessionId: string, requestType: string, status: string, createdAt: number|null}>>}
 */
export async function listOpenChangeRequestsBySessions(db, sessionIds) {
  const map = new Map();
  const unique = Array.from(
    new Set(
      (Array.isArray(sessionIds) ? sessionIds : []).map((s) => text(s, 255).trim()).filter(Boolean)
    )
  );
  if (!db || unique.length === 0) return map;
  const closedMarks = CLOSED_CHANGE_REQUEST_STATUSES.map(() => "?").join(", ");
  const CHUNK = 80;
  try {
    for (let i = 0; i < unique.length; i += CHUNK) {
      const slice = unique.slice(i, i + CHUNK);
      const placeholders = slice.map(() => "?").join(", ");
      const res = await db
        .prepare(
          `SELECT id, session_id, request_type, status, created_at
             FROM order_change_requests
            WHERE session_id IN (${placeholders})
              AND status NOT IN (${closedMarks})
            ORDER BY created_at DESC, id DESC`
        )
        .bind(...slice, ...CLOSED_CHANGE_REQUEST_STATUSES)
        .all();
      for (const row of (res && res.results) || []) {
        if (row && row.session_id && !map.has(row.session_id)) {
          map.set(row.session_id, {
            id: row.id,
            sessionId: row.session_id,
            requestType: row.request_type,
            status: row.status || "pending",
            createdAt: Math.floor(Number(row.created_at) / 1000) || null
          });
        }
      }
    }
  } catch (err) {
    if (isNoSuchTable(err)) return map;
    throw err;
  }
  return map;
}
