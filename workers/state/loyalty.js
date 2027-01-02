/**
 * @fileoverview Alt-Points loyalty ledger, in D1, append-only, keyed by email.
 *
 * WHY
 * Audit finding C-1: the retired `redeem-points.js` minted a real, unlimited-use
 * $25 Stripe coupon for anyone who POSTed `{"points":500}`. There was no ledger
 * anywhere -- the only "balance" was `localStorage["yl_loyalty_points"]`, which
 * the shopper owns, and nothing in the codebase ever credited it. Store credit
 * cannot be minted from a client-side number. This module is the server-side
 * balance the fix needs.
 *
 * SHAPE
 * One append-only table. A credit is a positive row, a debit is a negative row,
 * and the balance is SUM(points) for the email. Nothing is ever updated or
 * deleted, so every reward and every redemption stays auditable and a bug can
 * be reasoned about after the fact rather than guessed at.
 *
 * IDENTITY
 * The key is the lowercased, trimmed email. That is deliberately weak identity:
 * it is the same key Stripe puts on the order, and it is what the magic-link
 * module proves ownership of before any debit is allowed. Points are never
 * credited or debited on the strength of a request body alone -- credits come
 * from a verified Stripe webhook, debits from a magic-link-authenticated caller.
 *
 * IDEMPOTENCY AND RACES
 * - credit() is idempotent on `order_id`, enforced by a UNIQUE index, so a
 *   redelivered `checkout.session.completed` cannot pay the customer twice.
 * - debit() must never overdraw. The check and the write are ONE conditional
 *   INSERT ... SELECT ... WHERE (SELECT SUM(points) ...) >= ?, which SQLite
 *   evaluates atomically inside the statement. A read-then-write pair would be
 *   a TOCTOU race across two concurrent Worker invocations; this cannot be.
 */

/** Non-throwing canonical email normalization (trim + lowercase, or `""` for non-strings). */
export function cleanEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/** Canonical customer key. Lowercase + trim only -- no provider-specific games. */
export function normalizeEmail(email) {
  if (typeof email !== "string") throw new TypeError("loyalty: email must be a string.");
  const clean = cleanEmail(email);
  if (clean.length < 3 || clean.length > 254 || !/^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(clean)) {
    throw new TypeError("loyalty: email is not a valid address.");
  }
  return clean;
}

function assertPoints(points) {
  if (!Number.isInteger(points) || points <= 0 || points > 1000000) {
    throw new TypeError("loyalty: points must be a positive integer.");
  }
  return points;
}

function assertRef(value, field) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 255) {
    throw new TypeError(`loyalty: ${field} must be a non-empty string.`);
  }
  return value.trim();
}

/**
 * Awards points for an order. Idempotent on orderId.
 *
 * @param {object} db D1 binding
 * @param {{email: string, points: number, orderId: string, reason?: string}} args
 * @returns {Promise<{credited: boolean, duplicate: boolean, balance: number}>}
 *   `credited` is false with `duplicate` true when this order was already paid out.
 */
export async function credit(db, args, now = Date.now()) {
  const params = args || {};
  const email = normalizeEmail(params.email);
  const points = assertPoints(params.points);
  const orderId = assertRef(params.orderId, "orderId");
  const reason = typeof params.reason === "string" ? params.reason.slice(0, 64) : "order";

  const res = await db
    .prepare(
      "INSERT OR IGNORE INTO loyalty_ledger (email, points, order_id, reason, created_at) VALUES " +
        "(?, ?, ?, ?, ?)"
    )
    .bind(email, points, orderId, reason, now)
    .run();
  const credited = (res && res.meta && res.meta.changes) === 1;
  return { credited, duplicate: !credited, balance: await balance(db, email) };
}

/**
 * @param {object} db D1 binding
 * @param {string} email
 * @returns {Promise<number>} current point balance (0 for an unknown customer)
 */
export async function balance(db, email) {
  const key = normalizeEmail(email);
  const row = await db
    .prepare("SELECT COALESCE(SUM(points), 0) AS total FROM loyalty_ledger WHERE email = ?")
    .bind(key)
    .first();
  return (row && row.total) || 0;
}

/**
 * Spends points. Refuses rather than overdrawing, and refuses a repeated refId
 * so a double-submitted redemption cannot spend twice.
 *
 * The balance test lives inside the INSERT so there is no window between the
 * check and the write: two simultaneous 500-point redemptions on a 500-point
 * balance produce exactly one success and one `insufficient`.
 *
 * @param {object} db D1 binding
 * @param {{email: string, points: number, reason: string, refId: string}} args
 * @returns {Promise<{ok: boolean, reason?: 'insufficient'|'duplicate', balance: number}>}
 */
export async function debit(db, args, now = Date.now()) {
  const params = args || {};
  const email = normalizeEmail(params.email);
  const points = assertPoints(params.points);
  const refId = assertRef(params.refId, "refId");
  const reason = assertRef(params.reason, "reason").slice(0, 64);

  const res = await db
    .prepare(
      "INSERT INTO loyalty_ledger (email, points, order_id, reason, ref_id, created_at) SELECT ?, " +
        "?, NULL, ?, ?, ? WHERE (SELECT COALESCE(SUM(points), 0) FROM loyalty_ledger WHERE email = " +
        "?) >= ? AND NOT EXISTS (SELECT 1 FROM loyalty_ledger WHERE email = ? AND ref_id = ? AND " +
        "points < 0)"
    )
    .bind(email, -points, reason, refId, now, email, points, email, refId)
    .run();

  const current = await balance(db, email);
  if ((res && res.meta && res.meta.changes) === 1) return { ok: true, balance: current };

  // The conditional insert cannot tell us which clause failed, so ask once.
  const dupe = await db
    .prepare(
      "SELECT 1 AS hit FROM loyalty_ledger WHERE email = ? AND ref_id = ? AND points < 0 LIMIT 1"
    )
    .bind(email, refId)
    .first();
  return { ok: false, reason: dupe ? "duplicate" : "insufficient", balance: current };
}

/**
 * @param {object} db D1 binding
 * @param {string} email
 * @param {number} [limit] newest-first cap, 1..200
 * @returns {Promise<{email: string, balance: number, entries: object[]}>}
 */
export async function statement(db, email, limit = 50) {
  const key = normalizeEmail(email);
  const cap = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const res = await db
    .prepare(
      "SELECT id, points, order_id, reason, ref_id, created_at FROM loyalty_ledger WHERE email = " +
        "? ORDER BY id DESC LIMIT ?"
    )
    .bind(key, cap)
    .all();
  return { email: key, balance: await balance(db, key), entries: (res && res.results) || [] };
}

function serializeRewardRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    code: row.code,
    promoId: row.promo_id,
    amountCents: Number(row.amount_cents) || 0,
    pointsSpent: Number(row.points_spent) || 0,
    orderId: row.order_id || null,
    status: row.status,
    expiresAt: Number(row.expires_at) || 0,
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0
  };
}

/**
 * Persists a minted Alt-Points Stripe promotion code to the customer's reward vault.
 * Idempotent on `id` (the redemption `ref_id`).
 *
 * @param {object} db D1 binding
 * @param {{id: string, email: string, code: string, promoId: string, amountCents: number, pointsSpent: number, orderId?: string|null, expiresAt: number}} args
 * @returns {Promise<{recorded: boolean, reward: object|null}>}
 */
export async function recordReward(db, args, now = Date.now()) {
  const params = args || {};
  const id = assertRef(params.id, "id");
  const email = normalizeEmail(params.email);
  const code = assertRef(params.code, "code");
  const promoId = assertRef(params.promoId, "promoId");
  const amountCents = assertPoints(Math.round(Number(params.amountCents)));
  const pointsSpent = assertPoints(Math.round(Number(params.pointsSpent)));
  const orderId =
    typeof params.orderId === "string" && params.orderId.trim() ? params.orderId.trim() : null;
  const expiresAt = Math.floor(Number(params.expiresAt) || 0);
  if (!(expiresAt > 0)) {
    throw new TypeError("loyalty: expiresAt must be a positive epoch-seconds integer.");
  }

  const res = await db
    .prepare(
      "INSERT OR IGNORE INTO loyalty_rewards (id, email, code, promo_id, amount_cents, " +
        "points_spent, order_id, status, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, " +
        "?, ?, 'active', ?, ?, ?)"
    )
    .bind(id, email, code, promoId, amountCents, pointsSpent, orderId, expiresAt, now, now)
    .run();
  const recorded = (res && res.meta && res.meta.changes) === 1;
  const reward = await getRewardById(db, id);
  return { recorded, reward };
}

/**
 * Fetches a single reward row by its primary key (`ref_id`), optionally scoped
 * to the owning customer email so callers can never read another user's code.
 */
export async function getRewardById(db, id, email = null) {
  const clean = typeof id === "string" ? id.trim() : "";
  if (!clean) return null;
  let row;
  if (email !== null && email !== undefined) {
    const key = normalizeEmail(email);
    row = await db
      .prepare(
        "SELECT id, email, code, promo_id, amount_cents, points_spent, order_id, status, " +
          "expires_at, created_at, updated_at FROM loyalty_rewards WHERE id = ? AND email = ? LIMIT 1"
      )
      .bind(clean, key)
      .first();
  } else {
    row = await db
      .prepare(
        "SELECT id, email, code, promo_id, amount_cents, points_spent, order_id, status, " +
          "expires_at, created_at, updated_at FROM loyalty_rewards WHERE id = ? LIMIT 1"
      )
      .bind(clean)
      .first();
  }
  return serializeRewardRow(row);
}

/**
 * Fetches a reward row by its Stripe promotion code ID (`promo_...`).
 */
export async function getRewardByPromoId(db, promoId) {
  const clean = typeof promoId === "string" ? promoId.trim() : "";
  if (!clean) return null;
  const row = await db
    .prepare(
      "SELECT id, email, code, promo_id, amount_cents, points_spent, order_id, status, " +
        "expires_at, created_at, updated_at FROM loyalty_rewards WHERE promo_id = ? LIMIT 1"
    )
    .bind(clean)
    .first();
  return serializeRewardRow(row);
}

/**
 * Finds the reward minted for a given order payout (if any).
 */
export async function findRewardForOrder(db, orderId) {
  const clean = typeof orderId === "string" ? orderId.trim() : "";
  if (!clean) return null;
  const row = await db
    .prepare(
      "SELECT id, email, code, promo_id, amount_cents, points_spent, order_id, status, " +
        "expires_at, created_at, updated_at FROM loyalty_rewards WHERE order_id = ? ORDER BY " +
        "created_at DESC LIMIT 1"
    )
    .bind(clean)
    .first();
  return serializeRewardRow(row);
}

/**
 * Lists unexpired active rewards for a customer, newest first.
 */
export async function listActiveRewards(db, email, now = Date.now(), limit = 20) {
  const key = normalizeEmail(email);
  const cap = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const nowSec = Math.floor(now / 1000);
  const res = await db
    .prepare(
      "SELECT id, email, code, promo_id, amount_cents, points_spent, order_id, status, " +
        "expires_at, created_at, updated_at FROM loyalty_rewards WHERE email = ? AND status = " +
        "'active' AND expires_at > ? ORDER BY created_at DESC LIMIT ?"
    )
    .bind(key, nowSec, cap)
    .all();
  return ((res && res.results) || []).map(serializeRewardRow);
}

/**
 * Fetches a single reward row for a customer by its promotion code string
 * (case-insensitive), scoped to the owning customer email.
 */
export async function findRewardByCode(db, email, code) {
  const cleanCode = typeof code === "string" ? code.trim().toUpperCase() : "";
  if (!cleanCode) return null;
  const key = normalizeEmail(email);
  const row = await db
    .prepare(
      "SELECT id, email, code, promo_id, amount_cents, points_spent, order_id, status, " +
        "expires_at, created_at, updated_at FROM loyalty_rewards WHERE email = ? AND UPPER(code) = ? " +
        "ORDER BY created_at DESC LIMIT 1"
    )
    .bind(key, cleanCode)
    .first();
  return serializeRewardRow(row);
}

/**
 * Atomically transitions an active, unexpired loyalty reward to 'redeemed'.
 * Returns true only for the single caller whose conditional UPDATE matched.
 */
export async function claimRewardForRedemption(db, id, email, now = Date.now()) {
  const cleanId = typeof id === "string" ? id.trim() : "";
  if (!cleanId) return false;
  const key = normalizeEmail(email);
  const nowSec = Math.floor(now / 1000);
  const res = await db
    .prepare(
      "UPDATE loyalty_rewards SET status = 'redeemed', updated_at = ? " +
        "WHERE id = ? AND email = ? AND status = 'active' AND expires_at > ?"
    )
    .bind(now, cleanId, key, nowSec)
    .run();
  return Boolean(res && res.meta && res.meta.changes > 0);
}

/**
 * Rolls back a claimed loyalty reward back to 'active' if the downstream
 * Stripe update fails.
 */
export async function rollbackRewardClaim(db, id, email, now = Date.now()) {
  const cleanId = typeof id === "string" ? id.trim() : "";
  if (!cleanId) return false;
  const key = normalizeEmail(email);
  const res = await db
    .prepare(
      "UPDATE loyalty_rewards SET status = 'active', updated_at = ? " +
        "WHERE id = ? AND email = ? AND status = 'redeemed'"
    )
    .bind(now, cleanId, key)
    .run();
  return Boolean(res && res.meta && res.meta.changes > 0);
}

/**
 * Transitions a reward row to 'redeemed' or 'revoked' by id, promoId, or orderId.
 */
export async function markRewardStatus(db, lookup, status, now = Date.now()) {
  if (status !== "redeemed" && status !== "revoked") {
    throw new TypeError("loyalty: status must be 'redeemed' or 'revoked'.");
  }
  const by = lookup || {};
  let res = null;
  if (typeof by.id === "string" && by.id.trim()) {
    res = await db
      .prepare("UPDATE loyalty_rewards SET status = ?, updated_at = ? WHERE id = ?")
      .bind(status, now, by.id.trim())
      .run();
  } else if (typeof by.promoId === "string" && by.promoId.trim()) {
    res = await db
      .prepare("UPDATE loyalty_rewards SET status = ?, updated_at = ? WHERE promo_id = ?")
      .bind(status, now, by.promoId.trim())
      .run();
  } else if (typeof by.orderId === "string" && by.orderId.trim()) {
    res = await db
      .prepare("UPDATE loyalty_rewards SET status = ?, updated_at = ? WHERE order_id = ?")
      .bind(status, now, by.orderId.trim())
      .run();
  }
  return Boolean(res && res.meta && res.meta.changes > 0);
}

/**
 * Builds the full Alt-Points snapshot returned by GET /api/orders,
 * POST /api/loyalty-balance, and POST /api/loyalty/redeem.
 */
export async function buildLoyaltySnapshot(db, email, config, now = Date.now(), limit = 25) {
  const [stmt, rewards] = await Promise.all([
    statement(db, email, limit),
    listActiveRewards(db, email, now)
  ]);
  const threshold = Number(config && config.loyaltyThreshold) || 100;
  const rewardCents = Number(config && config.loyaltyRewardCents) || 500;
  const canRedeem = stmt.balance >= threshold && Boolean(config && config.loyaltyCouponId);
  return {
    balance: stmt.balance,
    threshold,
    rewardCents,
    pointsToReward: Math.max(0, threshold - stmt.balance),
    canRedeem,
    entries: stmt.entries.map((entry) => ({
      id: entry.id,
      points: Number(entry.points) || 0,
      orderId: entry.order_id || null,
      reason: entry.reason || "",
      refId: entry.ref_id || null,
      createdAt: Number(entry.created_at) || 0
    })),
    rewards
  };
}
