/**
 * @fileoverview D1 access for self-serve order claims (`order_claims`).
 *
 * Stores structured claim records keyed by a generated `YL-RC-XXXX-XXXX`
 * reference, linked to an existing `orders.session_id` and `orders.email_hash`.
 * Raw photo bytes and raw customer email addresses are NEVER written here.
 */

import { isNoSuchTable } from "./migrations.js";
import { findOrderForEmailHash, text, whole } from "./orders.js";

export const CLAIM_TYPES = ["damaged", "wrong_item", "missing_item", "lost_in_transit", "exchange"];
export const CLAIM_RESOLUTIONS = ["replacement", "refund", "exchange", "store_credit"];
export const CLOSED_CLAIM_STATUSES = ["resolved", "closed", "rejected"];
export const UPDATABLE_CLAIM_STATUSES = [
  "under_review",
  "approved",
  "resolved",
  "closed",
  "rejected"
];
export const MAX_RESOLUTION_NOTE_LENGTH = 500;

const CLAIM_STATUS_TRANSITIONS = {
  submitted: ["under_review", "approved", "resolved", "closed", "rejected"],
  under_review: ["approved", "resolved", "closed", "rejected"],
  approved: ["under_review", "resolved", "closed", "rejected"]
};

function parseClaimItems(itemsJson) {
  try {
    const parsed = JSON.parse(itemsJson || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const CLAIM_FULL_COLUMNS =
  "id, session_id, email_hash, claim_type, resolution, items_json, notes, " +
  "photo_count, status, resolution_note, is_gift_recipient, credit_cents, credit_issued_at, " +
  "created_at, updated_at";

function formatClaimRow(row) {
  const creditCents =
    row.credit_cents == null || row.credit_cents === ""
      ? null
      : Math.max(0, whole(row.credit_cents, 0)) || null;
  const creditIssuedAt =
    row.credit_issued_at == null || row.credit_issued_at === ""
      ? null
      : Math.floor(Number(row.credit_issued_at) / 1000) || null;
  return {
    id: row.id,
    sessionId: row.session_id,
    emailHash: row.email_hash || "",
    claimType: row.claim_type,
    resolution: row.resolution,
    items: parseClaimItems(row.items_json),
    notes: text(row.notes || "", 2000),
    photoCount: whole(row.photo_count, 0),
    status: String(row.status || "submitted")
      .trim()
      .toLowerCase(),
    resolutionNote: text(row.resolution_note || "", MAX_RESOLUTION_NOTE_LENGTH).trim(),
    isGiftRecipient: Boolean(row.is_gift_recipient),
    creditCents,
    creditIssuedAt,
    createdAt: Math.floor(Number(row.created_at) / 1000) || null,
    updatedAt: Math.floor(Number(row.updated_at) / 1000) || null
  };
}

/**
 * Looks up a single claim row by `id` (optionally scoped to `sessionId`).
 *
 * @param {object} db D1 binding
 * @param {string} id
 * @param {string} [sessionId]
 * @returns {Promise<object|null>}
 */
export async function findClaimById(db, id, sessionId) {
  const cleanId = text(id, 32).trim();
  const sid = text(sessionId, 255).trim();
  if (!db || !cleanId) return null;
  try {
    const row = sid
      ? await db
          .prepare(
            `SELECT ${CLAIM_FULL_COLUMNS} FROM order_claims WHERE id = ? AND session_id = ? LIMIT 1`
          )
          .bind(cleanId, sid)
          .first()
      : await db
          .prepare(`SELECT ${CLAIM_FULL_COLUMNS} FROM order_claims WHERE id = ? LIMIT 1`)
          .bind(cleanId)
          .first();
    return row ? formatClaimRow(row) : null;
  } catch (err) {
    if (isNoSuchTable(err)) return null;
    throw err;
  }
}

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
      "SELECT id, status, created_at FROM order_claims WHERE session_id = ? AND claim_type = ? " +
        "AND status NOT IN (" +
        closedMarks +
        ") ORDER BY created_at DESC LIMIT 1"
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
  const resolutionNote = text(c.resolutionNote || "", MAX_RESOLUTION_NOTE_LENGTH).trim();
  const isGiftRecipient = c.isGiftRecipient ? 1 : 0;
  await db
    .prepare(
      "INSERT INTO order_claims (id, session_id, email_hash, claim_type, resolution, items_json, " +
        "notes, photo_count, status, resolution_note, is_gift_recipient, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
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
      resolutionNote,
      isGiftRecipient,
      now,
      now
    )
    .run();
  const epochSec = Math.floor(now / 1000);
  return {
    id: c.id,
    sessionId: c.sessionId,
    claimType: c.claimType,
    resolution: c.resolution,
    items: Array.isArray(c.items) ? c.items : [],
    photoCount,
    status,
    resolutionNote,
    createdAt: epochSec,
    updatedAt: epochSec
  };
}

/**
 * Transitions an open order claim to a new status (`under_review`, `approved`,
 * `resolved`, `closed`, or `rejected`), optionally recording a staff
 * `resolution_note` (plain text, max 500 characters) and updating `updated_at`.
 * Blocks edits once a claim enters `CLOSED_CLAIM_STATUSES`.
 *
 * @param {object} db D1 binding
 * @param {{id: string, status: string, resolutionNote?: string, sessionId?: string}} params
 * @param {number} [now]
 * @returns {Promise<{ok: boolean, reason: string|null, claim: object|null}>}
 */
export async function updateClaimStatus(db, params, now = Date.now()) {
  const p = params || {};
  const id = text(p.id, 32).trim();
  const nextStatus = text(p.status, 32).trim().toLowerCase();
  const sid = text(p.sessionId, 255).trim();
  if (!db || !id || !UPDATABLE_CLAIM_STATUSES.includes(nextStatus)) {
    return { ok: false, reason: "invalid", claim: null };
  }

  let existing;
  try {
    if (sid) {
      existing = await db
        .prepare(
          `SELECT ${CLAIM_FULL_COLUMNS} FROM order_claims WHERE id = ? AND session_id = ? LIMIT 1`
        )
        .bind(id, sid)
        .first();
    } else {
      existing = await db
        .prepare(`SELECT ${CLAIM_FULL_COLUMNS} FROM order_claims WHERE id = ? LIMIT 1`)
        .bind(id)
        .first();
    }
  } catch (err) {
    if (isNoSuchTable(err)) return { ok: false, reason: "not_found", claim: null };
    throw err;
  }

  if (!existing) {
    return { ok: false, reason: "not_found", claim: null };
  }

  const formattedExisting = formatClaimRow(existing);
  if (CLOSED_CLAIM_STATUSES.includes(formattedExisting.status)) {
    return { ok: false, reason: "already_closed", claim: formattedExisting };
  }

  const allowedNext = CLAIM_STATUS_TRANSITIONS[formattedExisting.status] || [];
  if (!allowedNext.includes(nextStatus)) {
    return { ok: false, reason: "invalid_transition", claim: formattedExisting };
  }

  const nextNote =
    p.resolutionNote !== undefined && p.resolutionNote !== null
      ? text(p.resolutionNote, MAX_RESOLUTION_NOTE_LENGTH).trim()
      : formattedExisting.resolutionNote;

  const hasNewCredit =
    formattedExisting.creditIssuedAt == null &&
    Number.isInteger(p.creditCents) &&
    p.creditCents > 0;
  const nextCreditCents = hasNewCredit ? p.creditCents : (existing.credit_cents ?? null);
  const nextCreditIssuedAtMs = hasNewCredit
    ? Number.isFinite(Number(p.creditIssuedAtMs))
      ? Math.floor(Number(p.creditIssuedAtMs))
      : now
    : (existing.credit_issued_at ?? null);

  const closedMarks = CLOSED_CLAIM_STATUSES.map(() => "?").join(", ");
  const res = await db
    .prepare(
      "UPDATE order_claims SET status = ?, resolution_note = ?, credit_cents = ?, " +
        "credit_issued_at = ?, updated_at = ? " +
        "WHERE id = ? AND status NOT IN (" +
        closedMarks +
        ")"
    )
    .bind(
      nextStatus,
      nextNote,
      nextCreditCents,
      nextCreditIssuedAtMs,
      now,
      existing.id,
      ...CLOSED_CLAIM_STATUSES
    )
    .run();

  if (!res || !res.meta || res.meta.changes < 1) {
    return { ok: false, reason: "already_closed", claim: formattedExisting };
  }

  return {
    ok: true,
    reason: null,
    claim: {
      ...formattedExisting,
      status: nextStatus,
      resolutionNote: nextNote,
      creditCents: nextCreditCents == null ? null : Number(nextCreditCents) || null,
      creditIssuedAt:
        nextCreditIssuedAtMs == null
          ? null
          : Math.floor(Number(nextCreditIssuedAtMs) / 1000) || null,
      updatedAt: Math.floor(now / 1000) || null
    }
  };
}

/**
 * Batch lookup of open and recent claims keyed by `session_id`, used by
 * GET /api/fulfillment/orders so staff can view and update claims without N+1 queries.
 *
 * @param {object} db D1 binding
 * @param {string[]} sessionIds
 * @returns {Promise<Map<string, Array<object>>>}
 */
export async function listClaimsBySessions(db, sessionIds) {
  const map = new Map();
  const unique = Array.from(
    new Set(
      (Array.isArray(sessionIds) ? sessionIds : []).map((s) => text(s, 255).trim()).filter(Boolean)
    )
  );
  if (!db || unique.length === 0) return map;
  const CHUNK = 80;
  try {
    for (let i = 0; i < unique.length; i += CHUNK) {
      const slice = unique.slice(i, i + CHUNK);
      const placeholders = slice.map(() => "?").join(", ");
      const res = await db
        .prepare(
          `SELECT ${CLAIM_FULL_COLUMNS} FROM order_claims WHERE session_id IN (` +
            placeholders +
            ") ORDER BY created_at DESC, id DESC"
        )
        .bind(...slice)
        .all();
      for (const row of (res && res.results) || []) {
        if (!row || !row.session_id) continue;
        let bucket = map.get(row.session_id);
        if (!bucket) {
          bucket = [];
          map.set(row.session_id, bucket);
        }
        bucket.push(formatClaimRow(row));
      }
    }
  } catch (err) {
    if (isNoSuchTable(err)) return map;
    throw err;
  }
  return map;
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
    new Set(
      (Array.isArray(sessionIds) ? sessionIds : []).map((s) => text(s, 255).trim()).filter(Boolean)
    )
  );
  let res;
  if (ids.length > 0) {
    const placeholders = ids.map(() => "?").join(", ");
    res = await db
      .prepare(
        "SELECT id, session_id, claim_type, resolution, items_json, photo_count, status, " +
          "resolution_note, credit_cents, credit_issued_at, created_at, updated_at " +
          "FROM order_claims WHERE email_hash = ? AND COALESCE(is_gift_recipient, 0) = 0 AND session_id IN (" +
          placeholders +
          ") ORDER BY created_at DESC, id DESC"
      )
      .bind(hash, ...ids)
      .all();
  } else {
    res = await db
      .prepare(
        "SELECT id, session_id, claim_type, resolution, items_json, photo_count, status, " +
          "resolution_note, credit_cents, credit_issued_at, created_at, updated_at " +
          "FROM order_claims WHERE email_hash = ? AND COALESCE(is_gift_recipient, 0) = 0 ORDER BY created_at DESC, id DESC LIMIT 100"
      )
      .bind(hash)
      .all();
  }
  return ((res && res.results) || []).map((row) => ({
    id: row.id,
    sessionId: row.session_id,
    claimType: row.claim_type,
    resolution: row.resolution,
    items: parseClaimItems(row.items_json),
    photoCount: whole(row.photo_count, 0),
    status: row.status || "submitted",
    resolutionNote: text(row.resolution_note || "", MAX_RESOLUTION_NOTE_LENGTH).trim(),
    creditCents:
      row.credit_cents == null || row.credit_cents === ""
        ? null
        : whole(row.credit_cents, 0) || null,
    creditIssuedAt:
      row.credit_issued_at == null || row.credit_issued_at === ""
        ? null
        : Math.floor(Number(row.credit_issued_at) / 1000) || null,
    createdAt: Math.floor(Number(row.created_at) / 1000) || null,
    updatedAt: Math.floor(Number(row.updated_at) / 1000) || null
  }));
}

/**
 * Strips unit pricing from claim line items so recipient-facing responses
 * never expose item prices.
 *
 * @param {Array<object>} items
 * @returns {Array<{name: string, quantity: number, productId: string, variant: string}>}
 */
export function stripClaimItemPrices(items) {
  return (Array.isArray(items) ? items : []).map((item) => {
    const requestedVariant = text(item && item.requestedVariant, 80).trim();
    return {
      name: text(item && item.name, 160) || "Item",
      quantity: Math.max(1, whole(item && item.quantity, 1)),
      productId: text(item && item.productId, 80),
      variant: text(item && item.variant, 80),
      ...(requestedVariant ? { requestedVariant } : {})
    };
  });
}

/**
 * Lists submitted claims for a single `session_id` without exposing any item
 * prices or buyer email hashes. Used by GET /api/gift-receipt.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @returns {Promise<Array<object>>}
 */
export async function listClaimsForSession(db, sessionId, options = {}) {
  const sid = text(sessionId, 255).trim();
  if (!db || !sid) return [];
  const recipientClause = options && options.giftRecipientOnly ? " AND is_gift_recipient = 1" : "";
  const res = await db
    .prepare(
      "SELECT id, claim_type, resolution, items_json, photo_count, status, resolution_note, " +
        "created_at, updated_at FROM order_claims WHERE session_id = ?" +
        recipientClause +
        " ORDER BY created_at DESC, id DESC LIMIT 20"
    )
    .bind(sid)
    .all();
  return ((res && res.results) || []).map((row) => ({
    id: row.id,
    claimType: row.claim_type,
    resolution: row.resolution,
    items: stripClaimItemPrices(parseClaimItems(row.items_json)),
    photoCount: whole(row.photo_count, 0),
    status: row.status || "submitted",
    resolutionNote: text(row.resolution_note || "", MAX_RESOLUTION_NOTE_LENGTH).trim(),
    createdAt: Math.floor(Number(row.created_at) / 1000) || null,
    updatedAt: Math.floor(Number(row.updated_at) / 1000) || null
  }));
}
