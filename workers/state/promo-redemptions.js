/**
 * @fileoverview D1 redemption tracking for promo codes folded into combined
 * ephemeral Stripe coupons alongside gift cards.
 *
 * When a promo code is stacked with one or more gift cards, Checkout attaches
 * a single-use ephemeral `amount_off` coupon to `discounts[0][coupon]`, so
 * Stripe never increments `promotion_code.times_redeemed` or
 * `coupon.times_redeemed`. This module records active holds (35-minute TTL,
 * matching checkout session expiry + inventory holds) and permanent commits
 * in D1 so single-use or capped promo codes cannot be reused.
 */

import { ensureSchema } from "./migrations.js";

/** Stale active holds expire after 35 minutes (sessions expire at 31m). */
export const PROMO_HOLD_TTL_MS = 35 * 60 * 1000;

/**
 * Maximum hold window for unexpiring PaymentIntents (`pi_*`) and delayed
 * async payments (ACH/SEPA), matching ASYNC_PAYMENT_HOLD_MS in inventory.js.
 */
export const ASYNC_PROMO_HOLD_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Counts committed + non-stale active redemptions in D1 for a promotion code
 * and its underlying coupon. Express Checkout PaymentIntents (`pi_*`) have no
 * Stripe-side `expires_at`, so they remain counted for up to
 * `ASYNC_PROMO_HOLD_MS` until explicitly canceled/released.
 *
 * @param {object} db D1 binding
 * @param {string} promoId Stripe promotion_code id
 * @param {string|null} [couponId] Stripe coupon id
 * @param {number} [now] epoch ms
 * @returns {Promise<{promoCount: number, couponCount: number}>}
 */
export async function countPromoRedemptions(db, promoId, couponId = null, now = Date.now()) {
  if (!db || !promoId) return { promoCount: 0, couponCount: 0 };
  await ensureSchema(db);
  const cutoff = now - PROMO_HOLD_TTL_MS;
  const asyncCutoff = now - ASYNC_PROMO_HOLD_MS;
  const promoRow = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM promo_redemptions WHERE promo_id = ? AND (state = 'committed' OR " +
        "(state = 'active' AND (created_at > ? OR (session_id LIKE 'pi_%' AND created_at > ?) OR " +
        "session_id LIKE 'sub_%')))"
    )
    .bind(String(promoId), cutoff, asyncCutoff)
    .first();
  let couponCount = 0;
  if (couponId) {
    const couponRow = await db
      .prepare(
        "SELECT COUNT(*) AS n FROM promo_redemptions WHERE coupon_id = ? AND (state = 'committed' " +
          "OR (state = 'active' AND (created_at > ? OR (session_id LIKE 'pi_%' AND created_at > ?) " +
          "OR session_id LIKE 'sub_%')))"
      )
      .bind(String(couponId), cutoff, asyncCutoff)
      .first();
    couponCount = Number(couponRow && couponRow.n) || 0;
  }
  return {
    promoCount: Number(promoRow && promoRow.n) || 0,
    couponCount
  };
}

/**
 * Returns true strictly when `promoId` has at least one permanently committed
 * redemption (`state = 'committed'`) in D1, ignoring unpaid `'active'` holds
 * that may still expire or be released.
 *
 * @param {object} db D1 binding
 * @param {string} promoId Stripe promotion_code id
 * @returns {Promise<boolean>}
 */
export async function hasCommittedPromoRedemption(db, promoId) {
  const pid = typeof promoId === "string" ? promoId.trim() : "";
  if (!db || !pid) return false;
  await ensureSchema(db);
  const row = await db
    .prepare(
      "SELECT 1 AS hit FROM promo_redemptions WHERE promo_id = ? AND state = 'committed' LIMIT 1"
    )
    .bind(pid)
    .first();
  return Boolean(row);
}

/**
 * Checks whether a promotion code (or its coupon) has hit max_redemptions
 * when combining Stripe's `times_redeemed` with D1-tracked redemptions.
 *
 * Fails open on database errors so a transient D1 outage does not block a
 * legitimate checkout.
 *
 * @param {object} env Worker env
 * @param {object} promotionCode Promotion code object from findPromotionCode
 * @param {number} [now]
 * @returns {Promise<boolean>}
 */
export async function isPromoExhaustedInD1(env, promotionCode, now = Date.now()) {
  if (!env || !env.STATE_DB || !promotionCode || !promotionCode.id) return false;
  const maxPromo = Number(promotionCode.max_redemptions);
  const coupon =
    promotionCode.coupon && typeof promotionCode.coupon === "object" ? promotionCode.coupon : null;
  const maxCoupon = coupon ? Number(coupon.max_redemptions) : 0;
  const hasPromoCap = Number.isFinite(maxPromo) && maxPromo > 0;
  const hasCouponCap = Number.isFinite(maxCoupon) && maxCoupon > 0;
  if (!hasPromoCap && !hasCouponCap) return false;

  try {
    const counts = await countPromoRedemptions(
      env.STATE_DB,
      promotionCode.id,
      hasCouponCap && coupon && coupon.id ? coupon.id : null,
      now
    );
    if (hasPromoCap && Number(promotionCode.times_redeemed || 0) + counts.promoCount >= maxPromo) {
      return true;
    }
    if (hasCouponCap && Number(coupon.times_redeemed || 0) + counts.couponCount >= maxCoupon) {
      return true;
    }
  } catch (err) {
    console.error("promo: could not read D1 promo_redemptions:", err && err.message);
  }
  return false;
}

/**
 * Returns true when either the promotion code or its underlying coupon has a
 * finite positive `max_redemptions` cap.
 *
 * @param {{maxPromoRedemptions?: number|null, maxCouponRedemptions?: number|null}|null|undefined} meta
 * @returns {boolean}
 */
export function hasPromoRedemptionCap(meta) {
  if (!meta) return false;
  const maxPromo = Number(meta.maxPromoRedemptions);
  const maxCoupon = Number(meta.maxCouponRedemptions);
  return (
    (Number.isFinite(maxPromo) && maxPromo > 0) || (Number.isFinite(maxCoupon) && maxCoupon > 0)
  );
}

/**
 * Reserves a promo redemption for a checkout session when folded into a
 * combined ephemeral coupon or Express Checkout PaymentIntent. Enforces promo
 * and coupon caps atomically inside a single SQLite statement so concurrent
 * requests cannot exceed `max_redemptions`.
 *
 * @param {object} db D1 binding
 * @param {{
 *   sessionId: string,
 *   promoId: string,
 *   couponId?: string|null,
 *   code: string,
 *   maxPromoRedemptions?: number|null,
 *   maxCouponRedemptions?: number|null,
 *   stripePromoTimesRedeemed?: number,
 *   stripeCouponTimesRedeemed?: number
 * }} args
 * @param {number} [now]
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
export async function reservePromoRedemption(db, args, now = Date.now()) {
  if (!db || !args || !args.sessionId || !args.promoId) return { ok: true };
  await ensureSchema(db);
  const sessionId = String(args.sessionId);
  const promoId = String(args.promoId);
  const couponId = args.couponId ? String(args.couponId) : null;
  const code = String(args.code || "");
  const maxPromo = Number(args.maxPromoRedemptions);
  const maxCoupon = Number(args.maxCouponRedemptions);
  const hasPromoCap = Number.isFinite(maxPromo) && maxPromo > 0;
  const hasCouponCap = Number.isFinite(maxCoupon) && maxCoupon > 0;

  const isSubHold = sessionId.startsWith("sub_");
  if (!hasPromoCap && !hasCouponCap && !isSubHold) {
    await db
      .prepare(
        "INSERT INTO promo_redemptions (session_id, promo_id, coupon_id, code, state, created_at, " +
          "updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?) ON CONFLICT(session_id, promo_id) DO " +
          "UPDATE SET coupon_id = excluded.coupon_id, code = excluded.code, state = 'active', " +
          "updated_at = excluded.updated_at"
      )
      .bind(sessionId, promoId, couponId, code, now, now)
      .run();
    return { ok: true };
  }

  const cutoff = now - PROMO_HOLD_TTL_MS;
  const asyncCutoff = now - ASYNC_PROMO_HOLD_MS;
  const predicates = [];
  const bindings = [sessionId, promoId, couponId, code, now, now];

  if (isSubHold) {
    // At most one active reward hold per subscription at a time (blocks concurrent
    // same-subscription double-attach of either the same or a second promo).
    predicates.push(
      "NOT EXISTS (SELECT 1 FROM promo_redemptions WHERE session_id = ? AND state = 'active')"
    );
    bindings.push(sessionId);
  }

  if (hasPromoCap) {
    predicates.push(
      "(SELECT COUNT(*) FROM promo_redemptions WHERE promo_id = ? AND session_id != ? AND (state " +
        "= 'committed' OR (state = 'active' AND (created_at > ? OR (session_id LIKE 'pi_%' AND " +
        "created_at > ?) OR session_id LIKE 'sub_%')))) + ? < ?"
    );
    bindings.push(
      promoId,
      sessionId,
      cutoff,
      asyncCutoff,
      Number(args.stripePromoTimesRedeemed || 0),
      maxPromo
    );
  }

  if (hasCouponCap) {
    if (couponId) {
      predicates.push(
        "(SELECT COUNT(*) FROM promo_redemptions WHERE coupon_id = ? AND NOT (session_id = ? AND " +
          "promo_id = ?) AND (state = 'committed' OR (state = 'active' AND (created_at > ? OR " +
          "(session_id LIKE 'pi_%' AND created_at > ?) OR session_id LIKE 'sub_%')))) + ? < ?"
      );
      bindings.push(
        couponId,
        sessionId,
        promoId,
        cutoff,
        asyncCutoff,
        Number(args.stripeCouponTimesRedeemed || 0),
        maxCoupon
      );
    } else {
      predicates.push(`? < ?`);
      bindings.push(Number(args.stripeCouponTimesRedeemed || 0), maxCoupon);
    }
  }

  const res = await db
    .prepare(
      "INSERT INTO promo_redemptions (session_id, promo_id, coupon_id, code, state, created_at, " +
        "updated_at) SELECT ?, ?, ?, ?, 'active', ?, ? WHERE " +
        predicates.join(" AND ") +
        " ON CONFLICT(session_id, promo_id) DO UPDATE SET coupon_id = excluded.coupon_id, code = " +
        "excluded.code, state = 'active', updated_at = excluded.updated_at"
    )
    .bind(...bindings)
    .run();

  const changes = Number(res && res.meta && res.meta.changes) || 0;
  if (changes === 0) {
    return { ok: false, reason: "expired" };
  }
  return { ok: true };
}

/**
 * Permanently commits a promo redemption on `checkout.session.completed`.
 * Idempotent: creates the row as committed if it was not previously reserved.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @param {{promoId?: string, couponId?: string|null, code?: string}} [meta]
 * @param {number} [now]
 */
export async function commitPromoRedemption(db, sessionId, meta = {}, now = Date.now()) {
  if (!db || !sessionId) return { committed: false };
  await ensureSchema(db);
  const promoId = meta && meta.promoId ? String(meta.promoId) : "";
  if (promoId) {
    await db
      .prepare(
        "INSERT INTO promo_redemptions (session_id, promo_id, coupon_id, code, state, created_at, " +
          "updated_at) VALUES (?, ?, ?, ?, 'committed', ?, ?) ON CONFLICT(session_id, promo_id) " +
          "DO UPDATE SET coupon_id = COALESCE(NULLIF(excluded.coupon_id, ''), " +
          "promo_redemptions.coupon_id), code = CASE WHEN excluded.code != '' THEN excluded.code " +
          "ELSE promo_redemptions.code END, state = 'committed', updated_at = excluded.updated_at"
      )
      .bind(
        String(sessionId),
        promoId,
        meta.couponId ? String(meta.couponId) : null,
        String(meta.code || ""),
        now,
        now
      )
      .run();
    return { committed: true };
  }
  const res = await db
    .prepare(
      "UPDATE promo_redemptions SET state = 'committed', updated_at = ? WHERE session_id = ? AND " +
        "state = 'active'"
    )
    .bind(now, String(sessionId))
    .run();
  return { committed: Boolean(res && res.meta && res.meta.changes > 0) };
}

/**
 * Releases an active promo redemption hold on session expiry or checkout unwind.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @param {number} [now]
 */
export async function releasePromoRedemption(db, sessionId, now = Date.now(), promoId = null) {
  if (!db || !sessionId) return { released: false };
  await ensureSchema(db);
  const pid = typeof promoId === "string" ? promoId.trim() : "";
  const res = pid
    ? await db
        .prepare(
          "UPDATE promo_redemptions SET state = 'released', updated_at = ? WHERE session_id = ? " +
            "AND promo_id = ? AND state = 'active'"
        )
        .bind(now, String(sessionId), pid)
        .run()
    : await db
        .prepare(
          "UPDATE promo_redemptions SET state = 'released', updated_at = ? WHERE session_id = ? " +
            "AND state = 'active'"
        )
        .bind(now, String(sessionId))
        .run();
  return { released: Boolean(res && res.meta && res.meta.changes > 0) };
}

/**
 * Extends an active promo hold (e.g. for delayed ACH/SEPA clearing) so it
 * stays counted until the async payment succeeds or fails. Idempotent: only
 * advances rows whose `created_at` has not already been pushed past `now`.
 */
export async function extendPromoRedemption(
  db,
  sessionId,
  ttlMs = ASYNC_PROMO_HOLD_MS,
  now = Date.now()
) {
  if (!db || !sessionId) return { extended: false };
  await ensureSchema(db);
  const extendedCreatedAt = now + Math.max(0, Number(ttlMs) - PROMO_HOLD_TTL_MS);
  const res = await db
    .prepare(
      "UPDATE promo_redemptions SET created_at = ?, updated_at = ? WHERE session_id = ? AND state " +
        "= 'active' AND created_at <= ?"
    )
    .bind(extendedCreatedAt, now, String(sessionId), now)
    .run();
  return { extended: Boolean(res && res.meta && res.meta.changes > 0) };
}

/**
 * Releases stale active promo holds (including untracked Express Checkout
 * PaymentIntents with no `inventory_holds` row). Calls `beforeRelease(id)`
 * first; returning `false` leaves the hold active for retry.
 */
export async function sweepStalePromoHolds(
  db,
  now = Date.now(),
  ttlMs = PROMO_HOLD_TTL_MS,
  options = {}
) {
  if (!db) return { released: 0, skipped: 0 };
  await ensureSchema(db);
  const cutoff = now - ttlMs;
  const rows = await db
    .prepare(
      "SELECT session_id FROM promo_redemptions WHERE state = 'active' AND created_at < ? AND " +
        "session_id NOT LIKE 'sub_%' GROUP BY session_id ORDER BY MIN(created_at) ASC LIMIT 100"
    )
    .bind(cutoff)
    .all();
  const list = (rows && rows.results) || [];
  let released = 0;
  let skipped = 0;
  const beforeRelease =
    options && typeof options.beforeRelease === "function" ? options.beforeRelease : null;
  for (const row of list) {
    const sid = row && row.session_id ? String(row.session_id) : "";
    if (!sid) continue;
    if (beforeRelease) {
      const ok = await beforeRelease(sid);
      if (ok === false) {
        skipped++;
        continue;
      }
    }
    const res = await db
      .prepare(
        "UPDATE promo_redemptions SET state = 'released', updated_at = ? WHERE session_id = ? AND " +
          "state = 'active'"
      )
      .bind(now, sid)
      .run();
    if (res && res.meta && res.meta.changes > 0) released++;
  }
  return { released, skipped };
}
