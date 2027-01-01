/**
 * @fileoverview D1 access for pre-fulfillment order change requests (`order_change_requests`).
 *
 * Stores ONLY non-PII structured metadata keyed by a generated `YL-CR-XXXX-XXXX`
 * reference, linked to `orders.session_id` and `orders.email_hash`.
 * Raw customer street addresses, recipient names, raw email addresses, and
 * free-text notes are NEVER written here.
 */

import { isNoSuchTable } from "./migrations.js";
import { findOrderForEmailHash, text } from "./orders.js";

export const CHANGE_REQUEST_TYPES = [
  "cancel_order",
  "edit_address",
  "transfer_seat",
  "reschedule_pickup",
  "convert_to_shipping"
];
export const CLOSED_CHANGE_REQUEST_STATUSES = ["resolved", "closed", "rejected", "completed"];
export const RESOLVABLE_CHANGE_REQUEST_STATUSES = ["resolved", "rejected"];
export const MAX_CHANGE_RESOLUTION_NOTE_LENGTH = 500;

const CLOSED_CHANGE_STATUS_SET = new Set(CLOSED_CHANGE_REQUEST_STATUSES);

/**
 * Returns true if any `gift_card_deliveries` row for `sessionId` is already `sent`.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId Stripe Checkout Session id (`cs_...`)
 * @returns {Promise<boolean>}
 */
export async function hasSentGiftCardDelivery(db, sessionId) {
  const sid = text(sessionId, 255).trim();
  if (!db || !sid) return false;
  try {
    const row = await db
      .prepare(
        "SELECT 1 FROM gift_card_deliveries WHERE session_id = ? AND status = 'sent' LIMIT 1"
      )
      .bind(sid)
      .first();
    return Boolean(row);
  } catch (err) {
    if (isNoSuchTable(err)) return false;
    throw err;
  }
}

function hasOpenChangeRequestInList(list) {
  if (!Array.isArray(list) || list.length === 0) return false;
  return list.some((req) => {
    if (!req || typeof req !== "object") return false;
    const status = String(req.status || "pending")
      .trim()
      .toLowerCase();
    return !CLOSED_CHANGE_STATUS_SET.has(status);
  });
}

function hasSentGiftCardInList(list) {
  if (!Array.isArray(list) || list.length === 0) return false;
  return list.some(
    (card) =>
      card &&
      typeof card === "object" &&
      String(card.status || "")
        .trim()
        .toLowerCase() === "sent"
  );
}

/**
 * Evaluates pre-fulfillment change-request capabilities for an order.
 * Shared across GET /api/orders, POST /api/order-status, and POST /api/orders/change-request.
 *
 * @param {object} order Order record (`status`, `trackingUrl`, `delivery`, etc.)
 * @param {object} [context] Optional overrides (`hasTracking`, `isShipped`, `refund`,
 *   `disputed`, `activeChangeRequest`, `hasActiveChangeRequest`, `changeRequests`,
 *   `hasSentGiftCard`, `giftCardDeliveries`)
 * @returns {Array<"cancel_order"|"edit_address">}
 */
export function getAllowedChangeActions(order, context = {}) {
  if (!order || typeof order !== "object") return [];
  const ctx = context && typeof context === "object" ? context : {};

  const status = String(ctx.status != null ? ctx.status : order.status || "")
    .trim()
    .toLowerCase();
  if (status !== "processing") return [];

  const hasTracking = Boolean(
    ctx.hasTracking ||
    order.trackingUrl ||
    (order.fulfillment && order.fulfillment.trackingUrl) ||
    (order.fulfilment && order.fulfilment.trackingUrl)
  );
  if (hasTracking) return [];

  const fulfillmentStatus = String(
    (order.fulfillment && order.fulfillment.status) ||
      (order.fulfilment && order.fulfilment.status) ||
      ""
  );
  const isShipped = Boolean(
    ctx.isShipped || /shipped|delivered|fulfilled|complete/i.test(fulfillmentStatus)
  );
  if (isShipped) return [];

  if (ctx.refund || order.refund) return [];
  if (ctx.disputed === true || order.disputed === true) return [];

  const hasActiveChange = Boolean(
    ctx.hasActiveChangeRequest ||
    ctx.activeChangeRequest ||
    hasOpenChangeRequestInList(
      ctx.changeRequests != null ? ctx.changeRequests : order.changeRequests
    )
  );
  if (hasActiveChange) return [];

  let delivery = String(ctx.delivery != null ? ctx.delivery : order.delivery || "")
    .trim()
    .toLowerCase();
  if (!delivery && Array.isArray(order.items) && order.items.length > 0) {
    const allTickets = order.items.every(
      (it) =>
        it &&
        typeof it === "object" &&
        (String(it.kind || "")
          .trim()
          .toLowerCase() === "ticket" ||
          String(it.productId || "")
            .trim()
            .startsWith("ticket-"))
    );
    if (allTickets) delivery = "workshop";
  }

  // Mixed orders (ship/pickup/workshop + digital gift card) also emit
  // gift_card_deliveries rows that send immediately on payment; never allow
  // online cancellation once any digital gift card on the order has been sent.
  const hasSentGiftCard = Boolean(
    ctx.hasSentGiftCard ||
    hasSentGiftCardInList(
      ctx.giftCardDeliveries != null ? ctx.giftCardDeliveries : order.giftCardDeliveries
    )
  );

  if (delivery === "workshop") {
    return hasSentGiftCard ? ["transfer_seat"] : ["transfer_seat", "cancel_order"];
  }
  if (delivery === "pickup") {
    return hasSentGiftCard
      ? ["reschedule_pickup", "convert_to_shipping"]
      : ["reschedule_pickup", "convert_to_shipping", "cancel_order"];
  }
  if (delivery === "digital") {
    return hasSentGiftCard ? [] : ["cancel_order"];
  }

  return hasSentGiftCard ? ["edit_address"] : ["cancel_order", "edit_address"];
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
  const order = await findOrderForEmailHash(db, sessionId, emailHash);
  if (!order) return null;
  return {
    ...order,
    status: String(order.status || "processing")
      .trim()
      .toLowerCase()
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
  let row;
  try {
    row = await db
      .prepare(
        "SELECT id, request_type, status, created_at FROM order_change_requests WHERE session_id = " +
          "? AND status NOT IN (" +
          closedMarks +
          ") ORDER BY created_at DESC, id DESC LIMIT 1"
      )
      .bind(sid, ...CLOSED_CHANGE_REQUEST_STATUSES)
      .first();
  } catch (err) {
    if (isNoSuchTable(err)) return null;
    throw err;
  }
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
      "INSERT INTO order_change_requests (id, session_id, email_hash, request_type, status, " +
        "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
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
 * Closes an active pre-fulfillment change request in `order_change_requests`
 * by updating its `status` (`resolved` or `rejected`), optional non-PII staff
 * `resolution_note` (plain text, max 500 characters), and `updated_at`.
 *
 * @param {object} db D1 binding
 * @param {{id: string, status: string, resolutionNote?: string, sessionId?: string}} params
 * @param {number} [now]
 * @returns {Promise<{ok: boolean, reason: string|null, request: object|null}>}
 */
export async function resolveChangeRequest(db, params, now = Date.now()) {
  const p = params || {};
  const id = text(p.id, 32).trim();
  const nextStatus = text(p.status, 32).trim().toLowerCase();
  const sid = text(p.sessionId, 255).trim();
  if (!db || !id || !RESOLVABLE_CHANGE_REQUEST_STATUSES.includes(nextStatus)) {
    return { ok: false, reason: "invalid", request: null };
  }

  let existing;
  try {
    if (sid) {
      existing = await db
        .prepare(
          "SELECT id, session_id, email_hash, request_type, status, resolution_note, created_at, " +
            "updated_at FROM order_change_requests WHERE id = ? AND session_id = ? LIMIT 1"
        )
        .bind(id, sid)
        .first();
    } else {
      existing = await db
        .prepare(
          "SELECT id, session_id, email_hash, request_type, status, resolution_note, created_at, " +
            "updated_at FROM order_change_requests WHERE id = ? LIMIT 1"
        )
        .bind(id)
        .first();
    }
  } catch (err) {
    if (isNoSuchTable(err)) return { ok: false, reason: "not_found", request: null };
    throw err;
  }

  if (!existing) {
    return { ok: false, reason: "not_found", request: null };
  }

  const currentStatus = String(existing.status || "pending")
    .trim()
    .toLowerCase();
  const existingNote =
    typeof existing.resolution_note === "string" ? existing.resolution_note.trim() : "";
  const formattedExisting = {
    id: existing.id,
    sessionId: existing.session_id,
    emailHash: existing.email_hash || "",
    requestType: existing.request_type,
    status: currentStatus,
    resolutionNote: existingNote,
    createdAt: Math.floor(Number(existing.created_at) / 1000) || null,
    updatedAt: Math.floor(Number(existing.updated_at) / 1000) || null
  };

  if (CLOSED_CHANGE_REQUEST_STATUSES.includes(currentStatus)) {
    return { ok: false, reason: "already_closed", request: formattedExisting };
  }

  const nextNote =
    p.resolutionNote !== undefined && p.resolutionNote !== null
      ? text(p.resolutionNote, MAX_CHANGE_RESOLUTION_NOTE_LENGTH).trim()
      : existingNote;

  const closedMarks = CLOSED_CHANGE_REQUEST_STATUSES.map(() => "?").join(", ");
  const res = await db
    .prepare(
      "UPDATE order_change_requests SET status = ?, resolution_note = ?, updated_at = ? " +
        "WHERE id = ? AND status NOT IN (" +
        closedMarks +
        ")"
    )
    .bind(nextStatus, nextNote, now, existing.id, ...CLOSED_CHANGE_REQUEST_STATUSES)
    .run();

  if (!res || !res.meta || res.meta.changes < 1) {
    return { ok: false, reason: "already_closed", request: formattedExisting };
  }

  return {
    ok: true,
    reason: null,
    request: {
      id: existing.id,
      sessionId: existing.session_id,
      emailHash: existing.email_hash || "",
      requestType: existing.request_type,
      status: nextStatus,
      resolutionNote: nextNote,
      createdAt: Math.floor(Number(existing.created_at) / 1000) || null,
      updatedAt: Math.floor(now / 1000) || null
    }
  };
}

/**
 * Lists open and closed change requests for a buyer's orders, newest first.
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
  let res;
  try {
    if (ids.length > 0) {
      const placeholders = ids.map(() => "?").join(", ");
      res = await db
        .prepare(
          "SELECT id, session_id, request_type, status, resolution_note, created_at, updated_at " +
            "FROM order_change_requests WHERE email_hash = ? AND session_id IN (" +
            placeholders +
            ") ORDER BY created_at DESC, id DESC"
        )
        .bind(hash, ...ids)
        .all();
    } else {
      res = await db
        .prepare(
          "SELECT id, session_id, request_type, status, resolution_note, created_at, updated_at " +
            "FROM order_change_requests WHERE email_hash = ? ORDER BY created_at DESC, id DESC LIMIT 100"
        )
        .bind(hash)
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
    resolutionNote: typeof row.resolution_note === "string" ? row.resolution_note.trim() : "",
    createdAt: Math.floor(Number(row.created_at) / 1000) || null,
    updatedAt: Math.floor(Number(row.updated_at) / 1000) || null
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
          "SELECT id, session_id, request_type, status, created_at FROM order_change_requests WHERE " +
            "session_id IN (" +
            placeholders +
            ") AND status NOT IN (" +
            closedMarks +
            ") ORDER BY created_at DESC, id DESC"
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
