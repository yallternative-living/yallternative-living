/**
 * @fileoverview D1 access for scheduled gift card deliveries and self-serve
 * resend state (`gift_card_deliveries`).
 *
 * SECURITY INVARIANT: Plaintext gift card codes are NEVER stored in this table
 * or returned by any function in this module. Codes are re-derived on demand
 * via `deriveGiftCardCode(sessionId, unitKey, env.STRIPE_WEBHOOK_SECRET)`.
 */

import { text } from "./orders.js";

/** Maximum buyer-initiated resends per purchased gift card unit. */
export const MAX_GIFT_CARD_RESENDS = 5;

/** Minimum cooldown between resends for the same gift card unit (5 minutes). */
export const GIFT_CARD_RESEND_COOLDOWN_MS = 5 * 60 * 1000;
export const GIFT_CARD_RESEND_COOLDOWN_SECONDS = Math.floor(GIFT_CARD_RESEND_COOLDOWN_MS / 1000);

/** Maximum failed cron delivery attempts before marking `failed` and alerting the owner. */
export const MAX_DELIVERY_ATTEMPTS = 5;

function isNoSuchTable(err) {
  return /no such table/i.test(String((err && err.message) || err));
}

function toEpochSeconds(ms) {
  const n = Number(ms);
  return Number.isFinite(n) && n > 0 ? Math.floor(n / 1000) : null;
}

/**
 * Formats a D1 row into the buyer-safe API shape (never includes any gift code).
 * Timestamps are epoch SECONDS to match `GET /api/orders`.
 *
 * @param {object} row
 * @returns {object}
 */
export function serializeGiftCardDelivery(row) {
  if (!row) return null;
  return {
    sessionId: row.session_id,
    unitKey: row.unit_key,
    amountCents: Number(row.amount_cents) || 0,
    recipientEmail: row.recipient_email || "",
    senderName: row.sender_name || "",
    deliverOn: row.deliver_on || null,
    deliverAt: toEpochSeconds(row.deliver_at),
    status: row.status || "scheduled",
    sentAt: toEpochSeconds(row.sent_at),
    resendCount: Number(row.resend_count) || 0,
    lastResentAt: toEpochSeconds(row.last_resent_at),
    maxResends: MAX_GIFT_CARD_RESENDS,
    cooldownSeconds: GIFT_CARD_RESEND_COOLDOWN_SECONDS
  };
}

/**
 * Inserts a purchased gift card delivery row idempotently (`INSERT OR IGNORE`).
 *
 * @param {object} db D1 binding
 * @param {object} entry
 * @param {number} [now]
 * @returns {Promise<{inserted: boolean}>}
 */
export async function recordGiftCardDelivery(db, entry, now = Date.now()) {
  if (!db) return { inserted: false };
  const e = entry || {};
  const sessionId = text(e.sessionId, 255).trim();
  const unitKey = text(e.unitKey, 64).trim();
  const buyerEmailHash = text(e.buyerEmailHash, 128).trim();
  const recipientEmail = text(e.recipientEmail, 320).trim();
  const amountCents = Math.round(Number(e.amountCents) || 0);
  if (!sessionId || !unitKey || !recipientEmail || amountCents <= 0) {
    return { inserted: false };
  }
  const status = e.status === "sent" || e.status === "failed" ? e.status : "scheduled";
  const deliverOn = e.deliverOn ? text(e.deliverOn, 16).trim() : null;
  const deliverAt = Number.isFinite(Number(e.deliverAt)) ? Math.floor(Number(e.deliverAt)) : now;
  const sentAt =
    status === "sent"
      ? Number.isFinite(Number(e.sentAt))
        ? Math.floor(Number(e.sentAt))
        : now
      : null;

  const res = await db
    .prepare(
      `INSERT OR IGNORE INTO gift_card_deliveries
         (session_id, unit_key, buyer_email_hash, amount_cents, recipient_email,
          sender_name, personal_message, deliver_on, deliver_at, status,
          attempts, sent_at, resend_count, last_resent_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, NULL, ?, ?)`
    )
    .bind(
      sessionId,
      unitKey,
      buyerEmailHash,
      amountCents,
      recipientEmail,
      text(e.senderName, 200).trim(),
      text(e.personalMessage, 1000).trim(),
      deliverOn,
      deliverAt,
      status,
      sentAt,
      now,
      now
    )
    .run();
  return { inserted: Boolean(res && res.meta && res.meta.changes > 0) };
}

/**
 * Lists scheduled gift cards whose `deliver_at` has arrived (`deliver_at <= now`).
 *
 * @param {object} db D1 binding
 * @param {number} [now]
 * @param {number} [limit]
 * @returns {Promise<Array<object>>}
 */
export async function listDueGiftCardDeliveries(db, now = Date.now(), limit = 50) {
  if (!db) return [];
  const cap = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));
  let res;
  try {
    res = await db
      .prepare(
        `SELECT d.session_id, d.unit_key, d.buyer_email_hash, d.amount_cents, d.recipient_email,
                d.sender_name, d.personal_message, d.deliver_on, d.deliver_at, d.status,
                d.attempts, d.sent_at, d.resend_count, d.last_resent_at, d.created_at, d.updated_at
           FROM gift_card_deliveries d
          WHERE d.status = 'scheduled' AND d.deliver_at <= ?
            AND NOT EXISTS (
              SELECT 1 FROM orders o
               WHERE o.session_id = d.session_id
                 AND o.status IN ('refunded', 'disputed', 'disputed_lost')
            )
            AND NOT EXISTS (
              SELECT 1 FROM order_change_requests r
               WHERE r.session_id = d.session_id
                 AND r.request_type = 'cancel_order'
                 AND r.status = 'pending'
            )
          ORDER BY d.deliver_at ASC, d.session_id ASC, d.unit_key ASC
          LIMIT ?`
      )
      .bind(now, cap)
      .all();
  } catch (err) {
    if (isNoSuchTable(err)) return [];
    throw err;
  }
  return ((res && res.results) || []).map((row) => ({
    sessionId: row.session_id,
    unitKey: row.unit_key,
    buyerEmailHash: row.buyer_email_hash,
    amountCents: Number(row.amount_cents) || 0,
    recipientEmail: row.recipient_email,
    senderName: row.sender_name || "",
    personalMessage: row.personal_message || "",
    deliverOn: row.deliver_on || null,
    deliverAt: Number(row.deliver_at) || 0,
    status: row.status,
    attempts: Number(row.attempts) || 0,
    sentAt: row.sent_at == null ? null : Number(row.sent_at),
    resendCount: Number(row.resend_count) || 0,
    lastResentAt: row.last_resent_at == null ? null : Number(row.last_resent_at)
  }));
}

/**
 * Marks a scheduled or failed delivery row as `sent`.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @param {string} unitKey
 * @param {number} [now]
 * @returns {Promise<{updated: boolean}>}
 */
export async function markGiftCardDeliverySent(db, sessionId, unitKey, now = Date.now()) {
  if (!db) return { updated: false };
  const res = await db
    .prepare(
      `UPDATE gift_card_deliveries
          SET status = 'sent',
              sent_at = COALESCE(sent_at, ?),
              updated_at = ?
        WHERE session_id = ? AND unit_key = ? AND status != 'sent'`
    )
    .bind(now, now, text(sessionId, 255).trim(), text(unitKey, 64).trim())
    .run();
  return { updated: Boolean(res && res.meta && res.meta.changes > 0) };
}

/**
 * Records a failed cron delivery attempt; flips status to `'failed'` once
 * `attempts >= maxAttempts`.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @param {string} unitKey
 * @param {number} [now]
 * @param {number} [maxAttempts]
 * @returns {Promise<{attempts: number, failed: boolean}>}
 */
export async function recordGiftCardDeliveryAttemptFailure(
  db,
  sessionId,
  unitKey,
  now = Date.now(),
  maxAttempts = MAX_DELIVERY_ATTEMPTS
) {
  if (!db) return { attempts: 0, failed: false };
  const sid = text(sessionId, 255).trim();
  const ukey = text(unitKey, 64).trim();
  const cap = Math.max(1, Math.floor(Number(maxAttempts) || MAX_DELIVERY_ATTEMPTS));
  await db
    .prepare(
      `UPDATE gift_card_deliveries
          SET attempts = attempts + 1,
              status = CASE WHEN attempts + 1 >= ? THEN 'failed' ELSE status END,
              updated_at = ?
        WHERE session_id = ? AND unit_key = ? AND status = 'scheduled'`
    )
    .bind(cap, now, sid, ukey)
    .run();
  const row = await db
    .prepare(
      `SELECT attempts, status FROM gift_card_deliveries WHERE session_id = ? AND unit_key = ?`
    )
    .bind(sid, ukey)
    .first();
  const attempts = row ? Number(row.attempts) || 0 : 0;
  return { attempts, failed: Boolean(row && row.status === "failed") };
}

/**
 * Lists buyer-safe gift card delivery metadata for a buyer's orders.
 *
 * @param {object} db D1 binding
 * @param {string} buyerEmailHash
 * @param {string[]} [sessionIds]
 * @returns {Promise<Array<object>>}
 */
export async function listGiftCardDeliveriesForOrders(db, buyerEmailHash, sessionIds = []) {
  const hash = text(buyerEmailHash, 128).trim();
  if (!db || !hash) return [];
  const ids = Array.from(
    new Set(
      (Array.isArray(sessionIds) ? sessionIds : []).map((s) => text(s, 255).trim()).filter(Boolean)
    )
  );
  let res;
  try {
    if (ids.length > 0) {
      const placeholders = ids.map(() => "?").join(", ");
      res = await db
        .prepare(
          `SELECT session_id, unit_key, amount_cents, recipient_email, sender_name,
                  deliver_on, deliver_at, status, sent_at, resend_count, last_resent_at
             FROM gift_card_deliveries
            WHERE buyer_email_hash = ?
              AND session_id IN (${placeholders})
            ORDER BY session_id ASC, unit_key ASC`
        )
        .bind(hash, ...ids)
        .all();
    } else {
      res = await db
        .prepare(
          `SELECT session_id, unit_key, amount_cents, recipient_email, sender_name,
                  deliver_on, deliver_at, status, sent_at, resend_count, last_resent_at
             FROM gift_card_deliveries
            WHERE buyer_email_hash = ?
            ORDER BY created_at DESC, unit_key ASC
            LIMIT 100`
        )
        .bind(hash)
        .all();
    }
  } catch (err) {
    if (isNoSuchTable(err)) return [];
    throw err;
  }
  return ((res && res.results) || []).map(serializeGiftCardDelivery);
}

/**
 * Finds one gift card delivery row belonging to `buyerEmailHash`.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @param {string} unitKey
 * @param {string} buyerEmailHash
 * @returns {Promise<object|null>}
 */
export async function findGiftCardDelivery(db, sessionId, unitKey, buyerEmailHash) {
  const sid = text(sessionId, 255).trim();
  const ukey = text(unitKey, 64).trim();
  const hash = text(buyerEmailHash, 128).trim();
  if (!db || !sid || !ukey || !hash) return null;
  let row;
  try {
    row = await db
      .prepare(
        `SELECT session_id, unit_key, buyer_email_hash, amount_cents, recipient_email,
                sender_name, personal_message, deliver_on, deliver_at, status,
                attempts, sent_at, resend_count, last_resent_at, created_at, updated_at
           FROM gift_card_deliveries
          WHERE session_id = ? AND unit_key = ? AND buyer_email_hash = ?`
      )
      .bind(sid, ukey, hash)
      .first();
  } catch (err) {
    if (isNoSuchTable(err)) return null;
    throw err;
  }
  if (!row) return null;
  return {
    sessionId: row.session_id,
    unitKey: row.unit_key,
    buyerEmailHash: row.buyer_email_hash,
    amountCents: Number(row.amount_cents) || 0,
    recipientEmail: row.recipient_email,
    senderName: row.sender_name || "",
    personalMessage: row.personal_message || "",
    deliverOn: row.deliver_on || null,
    deliverAt: Number(row.deliver_at) || 0,
    status: row.status,
    attempts: Number(row.attempts) || 0,
    sentAt: row.sent_at == null ? null : Number(row.sent_at),
    resendCount: Number(row.resend_count) || 0,
    lastResentAt: row.last_resent_at == null ? null : Number(row.last_resent_at)
  };
}

/**
 * Increments `resend_count` and sets `last_resent_at` on a `sent` delivery row,
 * then returns the updated serialized buyer-safe object.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @param {string} unitKey
 * @param {number} [now]
 * @returns {Promise<object|null>}
 */
export async function recordGiftCardResend(db, sessionId, unitKey, now = Date.now()) {
  if (!db) return null;
  const sid = text(sessionId, 255).trim();
  const ukey = text(unitKey, 64).trim();
  await db
    .prepare(
      `UPDATE gift_card_deliveries
          SET resend_count = resend_count + 1,
              last_resent_at = ?,
              updated_at = ?
        WHERE session_id = ? AND unit_key = ? AND resend_count < ?`
    )
    .bind(now, now, sid, ukey, MAX_GIFT_CARD_RESENDS)
    .run();
  const row = await db
    .prepare(
      `SELECT session_id, unit_key, amount_cents, recipient_email, sender_name,
              deliver_on, deliver_at, status, sent_at, resend_count, last_resent_at
         FROM gift_card_deliveries
        WHERE session_id = ? AND unit_key = ?`
    )
    .bind(sid, ukey)
    .first();
  return serializeGiftCardDelivery(row);
}

/**
 * Reads back a serialized buyer-safe delivery row by primary key.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @param {string} unitKey
 * @returns {Promise<object|null>}
 */
export async function getSerializedGiftCardDelivery(db, sessionId, unitKey) {
  if (!db) return null;
  const row = await db
    .prepare(
      `SELECT session_id, unit_key, amount_cents, recipient_email, sender_name,
              deliver_on, deliver_at, status, sent_at, resend_count, last_resent_at
         FROM gift_card_deliveries
        WHERE session_id = ? AND unit_key = ?`
    )
    .bind(text(sessionId, 255).trim(), text(unitKey, 64).trim())
    .first();
  return serializeGiftCardDelivery(row);
}

/**
 * Cancels scheduled or failed gift card deliveries for a refunded/disputed order.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @param {number} [now]
 * @returns {Promise<{cancelled: number}>}
 */
export async function cancelScheduledGiftCardDeliveries(db, sessionId, now = Date.now()) {
  if (!db || !sessionId) return { cancelled: 0 };
  try {
    const res = await db
      .prepare(
        `UPDATE gift_card_deliveries
            SET status = 'cancelled', updated_at = ?
          WHERE session_id = ? AND status IN ('scheduled', 'failed')`
      )
      .bind(now, text(sessionId, 255).trim())
      .run();
    return { cancelled: Number(res && res.meta && res.meta.changes) || 0 };
  } catch (err) {
    if (isNoSuchTable(err)) return { cancelled: 0 };
    throw err;
  }
}

/**
 * Returns true if the order has an open pending `cancel_order` change request.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @returns {Promise<boolean>}
 */
export async function hasPendingCancelRequest(db, sessionId) {
  if (!db || !sessionId) return false;
  try {
    const row = await db
      .prepare(
        `SELECT 1 AS found FROM order_change_requests
          WHERE session_id = ? AND request_type = 'cancel_order' AND status = 'pending'
          LIMIT 1`
      )
      .bind(text(sessionId, 255).trim())
      .first();
    return Boolean(row);
  } catch (err) {
    if (isNoSuchTable(err)) return false;
    throw err;
  }
}
