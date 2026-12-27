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

/** Atomic send lease duration so cron, send-now, and edits never race on Resend. */
export const GIFT_CARD_SEND_LEASE_MS = 5 * 60 * 1000;

function isCancelledOrderStatus(orderStatus) {
  return orderStatus === "cancelled" || orderStatus === "canceled";
}

function isNoSuchTable(err) {
  return /no such table/i.test(String((err && err.message) || err));
}

function toEpochSeconds(ms) {
  const n = Number(ms);
  return Number.isFinite(n) && n > 0 ? Math.floor(n / 1000) : null;
}

/**
 * Evaluates buyer actionability for a gift card delivery given its own state
 * and its parent order context (order status + pending `cancel_order` hold).
 *
 * Accepts either a raw D1 row (`resend_count`) or a camelCase/serialized
 * delivery object (`resendCount`).
 *
 * @param {object} delivery
 * @param {{ orderStatus?: string, hasPendingCancel?: boolean }} [context]
 * @returns {{ canAct: boolean, blockedReason: string|null, requiresConfirmation: boolean }}
 */
export function evaluateGiftCardDeliveryEligibility(delivery, context = {}) {
  const d = delivery || {};
  const ctx = context || {};
  const status = String(d.status || "scheduled").toLowerCase();
  const orderStatus = String(ctx.orderStatus || "").toLowerCase();
  const hasPendingCancel = Boolean(ctx.hasPendingCancel);
  const resendCount = Number(d.resendCount != null ? d.resendCount : d.resend_count) || 0;
  const maxResends = Number(d.maxResends) || MAX_GIFT_CARD_RESENDS;

  if (status === "cancelled" || isCancelledOrderStatus(orderStatus)) {
    return { canAct: false, blockedReason: "cancelled", requiresConfirmation: false };
  }
  if (orderStatus === "refunded") {
    return { canAct: false, blockedReason: "order_refunded", requiresConfirmation: false };
  }
  if (orderStatus === "disputed" || orderStatus === "disputed_lost") {
    return { canAct: false, blockedReason: "order_disputed", requiresConfirmation: false };
  }
  if (hasPendingCancel) {
    return { canAct: false, blockedReason: "pending_cancel", requiresConfirmation: false };
  }
  if (status === "sent" && resendCount >= maxResends) {
    return { canAct: false, blockedReason: "resend_limit_reached", requiresConfirmation: false };
  }
  if (status === "scheduled") {
    return { canAct: true, blockedReason: null, requiresConfirmation: true };
  }
  return { canAct: true, blockedReason: null, requiresConfirmation: false };
}

/**
 * Attaches/recomputes server eligibility fields on an already-serialized
 * buyer-safe gift card delivery object.
 *
 * @param {object} card
 * @param {{ orderStatus?: string, hasPendingCancel?: boolean }} [context]
 * @returns {object|null}
 */
export function withGiftCardDeliveryEligibility(card, context = {}) {
  if (!card) return null;
  const eligibility = evaluateGiftCardDeliveryEligibility(card, context);
  return {
    ...card,
    canAct: eligibility.canAct,
    blockedReason: eligibility.blockedReason,
    requiresConfirmation: eligibility.requiresConfirmation
  };
}

/**
 * Evaluates whether a buyer can edit recipient/schedule/message details for a
 * gift card delivery. Only `scheduled` and `failed` rows on active orders are
 * editable; `sent` cards already delivered a bearer code.
 *
 * @param {object} delivery
 * @param {{ orderStatus?: string, hasPendingCancel?: boolean }} [context]
 * @returns {{ canEdit: boolean, blockedReason: string|null }}
 */
export function evaluateGiftCardEditEligibility(delivery, context = {}) {
  const d = delivery || {};
  const ctx = context || {};
  const status = String(d.status || "scheduled").toLowerCase();
  const orderStatus = String(ctx.orderStatus || "").toLowerCase();
  const hasPendingCancel = Boolean(ctx.hasPendingCancel);

  if (status === "sent") {
    return { canEdit: false, blockedReason: "already_sent" };
  }
  if (status === "cancelled" || isCancelledOrderStatus(orderStatus)) {
    return { canEdit: false, blockedReason: "cancelled" };
  }
  if (orderStatus === "refunded") {
    return { canEdit: false, blockedReason: "order_refunded" };
  }
  if (orderStatus === "disputed" || orderStatus === "disputed_lost") {
    return { canEdit: false, blockedReason: "order_disputed" };
  }
  if (hasPendingCancel) {
    return { canEdit: false, blockedReason: "pending_cancel" };
  }
  if (status === "scheduled" || status === "failed") {
    return { canEdit: true, blockedReason: null };
  }
  return { canEdit: false, blockedReason: "not_editable" };
}

/**
 * Formats a D1 row (or camelCase delivery record with ms timestamps) into the
 * buyer-safe API shape (never includes any gift code).
 * Timestamps are epoch SECONDS to match `GET /api/orders`.
 *
 * @param {object} row
 * @param {{ orderStatus?: string, hasPendingCancel?: boolean }} [context]
 * @returns {object|null}
 */
export function serializeGiftCardDelivery(row, context = {}) {
  if (!row) return null;
  const base = {
    sessionId: row.session_id != null ? row.session_id : row.sessionId,
    unitKey: row.unit_key != null ? row.unit_key : row.unitKey,
    amountCents: Number(row.amount_cents != null ? row.amount_cents : row.amountCents) || 0,
    recipientEmail:
      (row.recipient_email != null ? row.recipient_email : row.recipientEmail) || "",
    senderName: (row.sender_name != null ? row.sender_name : row.senderName) || "",
    personalMessage:
      (row.personal_message != null ? row.personal_message : row.personalMessage) || "",
    deliverOn: (row.deliver_on != null ? row.deliver_on : row.deliverOn) || null,
    deliverAt: toEpochSeconds(row.deliver_at != null ? row.deliver_at : row.deliverAt),
    status: row.status || "scheduled",
    sentAt: toEpochSeconds(row.sent_at != null ? row.sent_at : row.sentAt),
    resendCount: Number(row.resend_count != null ? row.resend_count : row.resendCount) || 0,
    lastResentAt: toEpochSeconds(
      row.last_resent_at != null ? row.last_resent_at : row.lastResentAt
    ),
    maxResends: MAX_GIFT_CARD_RESENDS,
    cooldownSeconds: GIFT_CARD_RESEND_COOLDOWN_SECONDS
  };
  return withGiftCardDeliveryEligibility(base, context);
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
  const leaseCutoff = now - GIFT_CARD_SEND_LEASE_MS;
  let res;
  try {
    res = await db
      .prepare(
        `SELECT d.session_id, d.unit_key, d.buyer_email_hash, d.amount_cents, d.recipient_email,
                d.sender_name, d.personal_message, d.deliver_on, d.deliver_at, d.status,
                d.attempts, d.sent_at, d.sending_at, d.edit_version, d.resend_count,
                d.last_resent_at, d.created_at, d.updated_at
           FROM gift_card_deliveries d
          WHERE d.status = 'scheduled' AND d.deliver_at <= ?
            AND d.sent_at IS NULL
            AND (d.sending_at IS NULL OR d.sending_at < ?)
            AND NOT EXISTS (
              SELECT 1 FROM orders o
               WHERE o.session_id = d.session_id
                 AND LOWER(o.status) IN ('refunded', 'disputed', 'disputed_lost', 'cancelled', 'canceled')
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
      .bind(now, leaseCutoff, cap)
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
    sendingAt: row.sending_at == null ? null : Number(row.sending_at),
    editVersion: Number(row.edit_version) || 0,
    resendCount: Number(row.resend_count) || 0,
    lastResentAt: row.last_resent_at == null ? null : Number(row.last_resent_at),
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0
  }));
}

/**
 * Atomically claims an in-flight send lease on a `scheduled` or `failed` gift
 * card row before calling Resend, preventing concurrent cron ticks, "Send now"
 * clicks, and recipient edits from racing and duplicating bearer codes.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @param {string} unitKey
 * @param {number} [now]
 * @param {{ expectedUpdatedAt?: number }} [options]
 * @returns {Promise<{claimed: boolean, leaseAt: number}>}
 */
export async function claimGiftCardDeliveryForSend(
  db,
  sessionId,
  unitKey,
  now = Date.now(),
  options = {}
) {
  if (!db) return { claimed: false, leaseAt: 0 };
  const sid = text(sessionId, 255).trim();
  const ukey = text(unitKey, 64).trim();
  const leaseCutoff = now - GIFT_CARD_SEND_LEASE_MS;
  const expectedUpdatedAt =
    options && Number.isFinite(Number(options.expectedUpdatedAt))
      ? Math.floor(Number(options.expectedUpdatedAt))
      : null;
  const res = await db
    .prepare(
      `UPDATE gift_card_deliveries
          SET sending_at = ?
        WHERE session_id = ?
          AND unit_key = ?
          AND status IN ('scheduled', 'failed')
          AND sent_at IS NULL
          AND (sending_at IS NULL OR sending_at < ?)
          AND (? IS NULL OR updated_at = ?)
          AND NOT EXISTS (
            SELECT 1 FROM orders o
             WHERE o.session_id = gift_card_deliveries.session_id
               AND LOWER(o.status) IN ('refunded', 'disputed', 'disputed_lost', 'cancelled', 'canceled')
          )
          AND NOT EXISTS (
            SELECT 1 FROM order_change_requests r
             WHERE r.session_id = gift_card_deliveries.session_id
               AND r.request_type = 'cancel_order'
               AND r.status = 'pending'
          )`
    )
    .bind(now, sid, ukey, leaseCutoff, expectedUpdatedAt, expectedUpdatedAt)
    .run();
  return { claimed: Number((res && res.meta && res.meta.changes) || 0) === 1, leaseAt: now };
}

/**
 * Releases a claimed send lease after an immediate Resend error so the buyer
 * or next tick does not have to wait out the full lease window.
 */
export async function releaseGiftCardDeliveryLease(db, sessionId, unitKey, leaseAt) {
  if (!db || !leaseAt) return;
  await db
    .prepare(
      `UPDATE gift_card_deliveries
          SET sending_at = NULL
        WHERE session_id = ? AND unit_key = ? AND sending_at = ?`
    )
    .bind(text(sessionId, 255).trim(), text(unitKey, 64).trim(), leaseAt)
    .run();
}

/**
 * Marks a scheduled or failed delivery row as `sent`.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @param {string} unitKey
 * @param {number} [now]
 * @param {number|null} [leaseAt]
 * @returns {Promise<{updated: boolean}>}
 */
export async function markGiftCardDeliverySent(
  db,
  sessionId,
  unitKey,
  now = Date.now(),
  leaseAt = null
) {
  if (!db) return { updated: false };
  const res = await db
    .prepare(
      `UPDATE gift_card_deliveries
          SET status = 'sent',
              sent_at = COALESCE(sent_at, ?),
              sending_at = NULL,
              updated_at = ?
        WHERE session_id = ?
          AND unit_key = ?
          AND status IN ('scheduled', 'failed')
          AND (? IS NULL OR sending_at = ?)`
    )
    .bind(now, now, text(sessionId, 255).trim(), text(unitKey, 64).trim(), leaseAt, leaseAt)
    .run();
  return { updated: Boolean(res && res.meta && res.meta.changes > 0) };
}

/**
 * Records a failed cron delivery attempt; flips status to `'failed'` once
 * `attempts >= maxAttempts`. Does NOT increment `edit_version`, so retries
 * reuse the same Resend idempotency key.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @param {string} unitKey
 * @param {number} [now]
 * @param {number} [maxAttempts]
 * @param {number|null} [leaseAt]
 * @returns {Promise<{attempts: number, failed: boolean}>}
 */
export async function recordGiftCardDeliveryAttemptFailure(
  db,
  sessionId,
  unitKey,
  now = Date.now(),
  maxAttempts = MAX_DELIVERY_ATTEMPTS,
  leaseAt = null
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
              sending_at = NULL,
              updated_at = ?
        WHERE session_id = ?
          AND unit_key = ?
          AND status = 'scheduled'
          AND (? IS NULL OR sending_at = ?)`
    )
    .bind(cap, now, sid, ukey, leaseAt, leaseAt)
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
                  personal_message, deliver_on, deliver_at, status, sent_at, resend_count,
                  last_resent_at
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
                  personal_message, deliver_on, deliver_at, status, sent_at, resend_count,
                  last_resent_at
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
                attempts, sent_at, sending_at, edit_version, resend_count,
                last_resent_at, created_at, updated_at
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
    sendingAt: row.sending_at == null ? null : Number(row.sending_at),
    editVersion: Number(row.edit_version) || 0,
    resendCount: Number(row.resend_count) || 0,
    lastResentAt: row.last_resent_at == null ? null : Number(row.last_resent_at),
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0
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
/**
 * Transitions a digital-only order from `processing` to `fulfilled` once every
 * scheduled gift card on that order has been marked `sent`.
 */
export async function fulfillDigitalOrderIfAllGiftCardsSent(db, sessionId, now = Date.now()) {
  if (!db) return { fulfilled: false };
  const sid = text(sessionId, 255).trim();
  if (!sid) return { fulfilled: false };
  const res = await db
    .prepare(
      `UPDATE orders
          SET status = 'fulfilled', updated_at = ?
        WHERE session_id = ?
          AND delivery = 'digital'
          AND status = 'processing'
          AND NOT EXISTS (
            SELECT 1 FROM gift_card_deliveries
             WHERE session_id = orders.session_id
               AND status IN ('scheduled', 'failed')
          )`
    )
    .bind(now, sid)
    .run();
  return { fulfilled: Boolean(res && res.meta && res.meta.changes > 0) };
}

export async function recordGiftCardResend(
  db,
  sessionId,
  unitKey,
  now = Date.now(),
  context = {},
  options = {}
) {
  if (!db) return null;
  const sid = text(sessionId, 255).trim();
  const ukey = text(unitKey, 64).trim();
  const expectedCount =
    options && Number.isInteger(options.expectedCount) ? options.expectedCount : null;
  const cooldownCutoff =
    options && Number.isFinite(options.cooldownCutoff)
      ? options.cooldownCutoff
      : now - GIFT_CARD_RESEND_COOLDOWN_MS;
  const res = await db
    .prepare(
      `UPDATE gift_card_deliveries
          SET resend_count = resend_count + 1,
              last_resent_at = ?,
              updated_at = ?
        WHERE session_id = ?
          AND unit_key = ?
          AND status = 'sent'
          AND resend_count < ?
          AND (? IS NULL OR resend_count = ?)
          AND (last_resent_at IS NULL OR last_resent_at <= ?)`
    )
    .bind(now, now, sid, ukey, MAX_GIFT_CARD_RESENDS, expectedCount, expectedCount, cooldownCutoff)
    .run();
  if (Number((res && res.meta && res.meta.changes) || 0) !== 1) return null;
  const row = await db
    .prepare(
      `SELECT session_id, unit_key, amount_cents, recipient_email, sender_name,
              personal_message, deliver_on, deliver_at, status, sent_at, resend_count,
              last_resent_at
         FROM gift_card_deliveries
        WHERE session_id = ? AND unit_key = ?`
    )
    .bind(sid, ukey)
    .first();
  return serializeGiftCardDelivery(row, context);
}

/**
 * Updates recipient email, personal message, and schedule on a `scheduled` or
 * `failed` gift card delivery row owned by `buyerEmailHash`. Resets `status`
 * to `'scheduled'` and `attempts` to `0`, and strictly advances `updated_at`
 * so subsequent sends carry a fresh Resend idempotency token.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @param {string} unitKey
 * @param {string} buyerEmailHash
 * @param {{ recipientEmail: string, personalMessage: string, deliverOn: string|null, deliverAt: number }} patch
 * @param {number} [now]
 * @param {{ orderStatus?: string, hasPendingCancel?: boolean }} [context]
 * @returns {Promise<object|null>}
 */
export async function updateGiftCardDelivery(
  db,
  sessionId,
  unitKey,
  buyerEmailHash,
  patch,
  now = Date.now(),
  context = {},
  options = {}
) {
  if (!db) return null;
  const sid = text(sessionId, 255).trim();
  const ukey = text(unitKey, 64).trim();
  const hash = text(buyerEmailHash, 128).trim();
  const p = patch || {};
  const recipientEmail = text(p.recipientEmail, 320).trim();
  if (!sid || !ukey || !hash || !recipientEmail) return null;
  const personalMessage = text(p.personalMessage, 1000).trim();
  const deliverOn = p.deliverOn ? text(p.deliverOn, 16).trim() : null;
  const deliverAt = Number.isFinite(Number(p.deliverAt)) ? Math.floor(Number(p.deliverAt)) : now;
  const leaseCutoff = now - GIFT_CARD_SEND_LEASE_MS;
  const expectedUpdatedAt =
    options && Number.isFinite(Number(options.expectedUpdatedAt))
      ? Math.floor(Number(options.expectedUpdatedAt))
      : null;

  const res = await db
    .prepare(
      `UPDATE gift_card_deliveries
          SET recipient_email = ?,
              personal_message = ?,
              deliver_on = ?,
              deliver_at = ?,
              status = 'scheduled',
              attempts = 0,
              edit_version = edit_version + 1,
              updated_at = CASE WHEN ? > updated_at THEN ? ELSE updated_at + 1 END
        WHERE session_id = ?
          AND unit_key = ?
          AND buyer_email_hash = ?
          AND status IN ('scheduled', 'failed')
          AND sent_at IS NULL
          AND (sending_at IS NULL OR sending_at < ?)
          AND (? IS NULL OR updated_at = ?)
          AND NOT EXISTS (
            SELECT 1 FROM orders o
             WHERE o.session_id = gift_card_deliveries.session_id
               AND LOWER(o.status) IN ('refunded', 'disputed', 'disputed_lost', 'cancelled', 'canceled')
          )
          AND NOT EXISTS (
            SELECT 1 FROM order_change_requests r
             WHERE r.session_id = gift_card_deliveries.session_id
               AND r.request_type = 'cancel_order'
               AND r.status = 'pending'
          )`
    )
    .bind(
      recipientEmail,
      personalMessage,
      deliverOn,
      deliverAt,
      now,
      now,
      sid,
      ukey,
      hash,
      leaseCutoff,
      expectedUpdatedAt,
      expectedUpdatedAt
    )
    .run();
  if (Number((res && res.meta && res.meta.changes) || 0) !== 1) return null;
  return getSerializedGiftCardDelivery(db, sid, ukey, context);
}

/**
 * Reads back a serialized buyer-safe delivery row by primary key.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @param {string} unitKey
 * @param {{ orderStatus?: string, hasPendingCancel?: boolean }} [context]
 * @returns {Promise<object|null>}
 */
export async function getSerializedGiftCardDelivery(db, sessionId, unitKey, context = {}) {
  if (!db) return null;
  const row = await db
    .prepare(
      `SELECT session_id, unit_key, amount_cents, recipient_email, sender_name,
              personal_message, deliver_on, deliver_at, status, sent_at, resend_count,
              last_resent_at
         FROM gift_card_deliveries
        WHERE session_id = ? AND unit_key = ?`
    )
    .bind(text(sessionId, 255).trim(), text(unitKey, 64).trim())
    .first();
  return serializeGiftCardDelivery(row, context);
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
