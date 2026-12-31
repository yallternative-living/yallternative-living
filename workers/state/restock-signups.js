/**
 * @fileoverview `restock_signups` -- "tell me when it's back", stored.
 *
 * POST /api/restock used to do one thing: email the owner that somebody asked.
 * That put the shopper's address in a mailbox and nowhere else, so the only way
 * anyone was ever told a product had returned was the owner remembering to go
 * back through months of notification mail. This table is the other half: the
 * hourly cron reads it, sees which of those products are in stock again, and
 * writes to the shopper directly (workers/routes/restock.js).
 *
 * Shape notes, all of them load-bearing:
 *   - `UNIQUE (product_id, email)` plus `INSERT OR IGNORE` means a second
 *     signup for the same product is a NO-OP, not an error and not a second
 *     email. Someone who taps the button twice gets told the same thing twice
 *     and hears from us once.
 *   - `notified_at` is the done-flag. It is set AFTER the send returns ok, so a
 *     Resend failure is retried on the next tick instead of being lost, and it
 *     is set for a SUPPRESSED address too -- an unsubscribed shopper must not
 *     be reconsidered every hour forever.
 *   - Reads are served by `restock_signups_pending (product_id, notified_at)`;
 *     rows read is the metered resource on the D1 free plan, so nothing here
 *     scans the table.
 *
 * The address is stored in the clear because an email cannot be sent to a hash.
 * It is never logged: the alert job logs product ids and counts only.
 */

import { normalizeEmail } from "./loyalty.js";
import { randomId } from "./magic-link.js";

/**
 * How many signup rows one cron tick may handle. A restock on a popular item
 * drains over a few hourly ticks rather than firing hundreds of sends at once
 * (Resend rate limits, and a bad template should not reach the whole list
 * before anyone notices).
 */
export const RESTOCK_BATCH_LIMIT = 50;

function assertProductId(value) {
  const id = String(value === null || value === undefined ? "" : value).trim();
  if (!id || id.length > 200) {
    throw new TypeError("restock: productId must be a non-empty string.");
  }
  return id;
}

function normalizeVariant(value) {
  return String(value === null || value === undefined ? "" : value)
    .trim()
    .slice(0, 120);
}

/**
 * Records one "tell me when it's back". Idempotent per (product, variant, address).
 *
 * @param {object} db D1 binding
 * @param {{productId: string, variant?: string, email: string, id?: string}} args
 * @returns {Promise<{stored: boolean, duplicate: boolean}>} `stored` is false
 *   when the tuple was already on file -- which is a success, not a failure.
 */
export async function addRestockSignup(db, args, now = Date.now()) {
  const params = args || {};
  const productId = assertProductId(params.productId);
  const variant = normalizeVariant(params.variant);
  const email = normalizeEmail(params.email);
  const res = await db
    .prepare(
      "INSERT OR IGNORE INTO restock_signups (id, product_id, variant, email, created_at, " +
        "notified_at) VALUES (?, ?, ?, ?, ?, NULL)"
    )
    .bind(String(params.id || randomId()), productId, variant, email, Math.round(now))
    .run();
  const stored = (res && res.meta && res.meta.changes) === 1;
  return { stored, duplicate: !stored };
}

/**
 * Every (product, variant) with at least one un-notified signup, and how many are waiting.
 * One grouped query per tick, so the job knows which products/variants to look up in the
 * catalogue instead of asking about the entire catalog.
 *
 * @returns {Promise<Array<{productId: string, variant: string, waiting: number}>>}
 */
export async function pendingRestockCounts(db) {
  if (!db) return [];
  const res = await db
    .prepare(
      "SELECT product_id AS productId, variant, COUNT(*) AS waiting FROM restock_signups WHERE " +
        "notified_at IS NULL GROUP BY product_id, variant ORDER BY waiting DESC"
    )
    .all();
  return ((res && res.results) || []).map((row) => ({
    productId: String(row.productId),
    variant: normalizeVariant(row.variant),
    waiting: Number(row.waiting) || 0
  }));
}

export async function pendingRestockCountsFor(db, productIds) {
  if (!db || !productIds || !productIds.length) return [];
  const cleanIds = productIds.map((id) => assertProductId(id));
  const placeholders = cleanIds.map(() => "?").join(", ");
  const res = await db
    .prepare(
      "SELECT product_id AS productId, COUNT(*) AS waiting FROM restock_signups WHERE notified_at " +
        "IS NULL AND product_id IN (" +
        placeholders +
        ") GROUP BY product_id"
    )
    .bind(...cleanIds)
    .all();
  return ((res && res.results) || []).map((row) => ({
    productId: String(row.productId),
    waiting: Number(row.waiting) || 0
  }));
}

/** How many shoppers are waiting on one product. Used by the low-stock note. */
export async function pendingRestockCount(db, productId) {
  if (!db) return 0;
  const row = await db
    .prepare(
      "SELECT COUNT(*) AS waiting FROM restock_signups WHERE product_id = ? AND notified_at IS NULL"
    )
    .bind(assertProductId(productId))
    .first();
  return (row && Number(row.waiting)) || 0;
}

/**
 * The oldest un-notified signups for one (product, variant), first come first served.
 *
 * @returns {Promise<Array<{id: string, email: string}>>}
 */
export async function pendingRestockSignups(
  db,
  productId,
  limit = RESTOCK_BATCH_LIMIT,
  variant = ""
) {
  if (!db) return [];
  const cap = Math.min(Math.max(Number(limit) || 1, 1), RESTOCK_BATCH_LIMIT);
  const res = await db
    .prepare(
      "SELECT id, email FROM restock_signups WHERE product_id = ? AND variant = ? AND notified_at " +
        "IS NULL ORDER BY created_at ASC LIMIT ?"
    )
    .bind(assertProductId(productId), normalizeVariant(variant), cap)
    .all();
  return ((res && res.results) || []).map((row) => ({
    id: String(row.id),
    email: String(row.email)
  }));
}

/** Marks one signup done. Only called after a send returned ok, or was skipped. */
export async function markRestockNotified(db, id, now = Date.now()) {
  await db
    .prepare("UPDATE restock_signups SET notified_at = ? WHERE id = ? AND notified_at IS NULL")
    .bind(Math.round(now), String(id))
    .run();
}

/**
 * Pending (un-notified) restock and workshop waitlist signups for one shopper,
 * newest first. Served by `restock_signups_email (email, notified_at)` so it
 * never scans the table, and strictly scoped to the normalized lowercase email.
 *
 * @param {object} db D1 binding
 * @param {string} email Shopper email (normalized to trimmed lowercase)
 * @param {number} [limit=50]
 * @returns {Promise<Array<{id: string, productId: string, variant: string, createdAt: number}>>}
 */
export async function listRestockSignupsForEmail(db, email, limit = RESTOCK_BATCH_LIMIT) {
  if (!db) return [];
  const normalized = normalizeEmail(email);
  const cap = Math.min(Math.max(Number(limit) || 1, 1), RESTOCK_BATCH_LIMIT);
  const res = await db
    .prepare(
      "SELECT id, product_id AS productId, variant, created_at AS createdAt FROM restock_signups " +
        "WHERE email = ? AND notified_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ?"
    )
    .bind(normalized, cap)
    .all();
  return ((res && res.results) || []).map((row) => ({
    id: String(row.id),
    productId: String(row.productId),
    variant: normalizeVariant(row.variant),
    createdAt: Number(row.createdAt) || 0
  }));
}

/**
 * Deletes a single pending waitlist signup strictly scoped to both `id` and
 * the normalized lowercase `email`, so one shopper cannot cancel another's row.
 *
 * @param {object} db D1 binding
 * @param {string} id Signup row id
 * @param {string} email Shopper email (normalized to trimmed lowercase)
 * @returns {Promise<{deleted: boolean}>}
 */
export async function deleteRestockSignupForEmail(db, id, email) {
  if (!db) return { deleted: false };
  const signupId = String(id === null || id === undefined ? "" : id).trim();
  if (!signupId || signupId.length > 128) return { deleted: false };
  const normalized = normalizeEmail(email);
  const res = await db
    .prepare("DELETE FROM restock_signups WHERE id = ? AND email = ? AND notified_at IS NULL")
    .bind(signupId, normalized)
    .run();
  return { deleted: (res && res.meta && res.meta.changes) === 1 };
}

/**
 * Cheap index-backed existence check for pending waitlist signups, used so
 * waitlist-only shoppers with no prior orders can still open `/orders.html`.
 *
 * @param {object} db D1 binding
 * @param {string} email Shopper email (normalized to trimmed lowercase)
 * @returns {Promise<boolean>}
 */
export async function hasPendingRestockSignups(db, email) {
  if (!db) return false;
  const normalized = normalizeEmail(email);
  const row = await db
    .prepare("SELECT 1 FROM restock_signups WHERE email = ? AND notified_at IS NULL LIMIT 1")
    .bind(normalized)
    .first();
  return Boolean(row);
}
