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
 * Counts committed + non-stale active redemptions in D1 for a promotion code
 * and its underlying coupon.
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
  const promoRow = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM promo_redemptions
        WHERE promo_id = ?
          AND (state = 'committed' OR (state = 'active' AND created_at > ?))`
    )
    .bind(String(promoId), cutoff)
    .first();
  let couponCount = 0;
  if (couponId) {
    const couponRow = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM promo_redemptions
          WHERE coupon_id = ?
            AND (state = 'committed' OR (state = 'active' AND created_at > ?))`
      )
      .bind(String(couponId), cutoff)
      .first();
    couponCount = Number(couponRow && couponRow.n) || 0;
  }
  return {
    promoCount: Number(promoRow && promoRow.n) || 0,
    couponCount
  };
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

  if (!hasPromoCap && !hasCouponCap) {
    await db
      .prepare(
        `INSERT INTO promo_redemptions
           (session_id, promo_id, coupon_id, code, state, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           promo_id = excluded.promo_id,
           coupon_id = excluded.coupon_id,
           code = excluded.code,
           state = 'active',
           updated_at = excluded.updated_at`
      )
      .bind(sessionId, promoId, couponId, code, now, now)
      .run();
    return { ok: true };
  }

  const cutoff = now - PROMO_HOLD_TTL_MS;
  const predicates = [];
  const bindings = [sessionId, promoId, couponId, code, now, now];

  if (hasPromoCap) {
    predicates.push(
      `(SELECT COUNT(*) FROM promo_redemptions
         WHERE promo_id = ?
           AND session_id != ?
           AND (state = 'committed' OR (state = 'active' AND created_at > ?))) + ? < ?`
    );
    bindings.push(promoId, sessionId, cutoff, Number(args.stripePromoTimesRedeemed || 0), maxPromo);
  }

  if (hasCouponCap) {
    if (couponId) {
      predicates.push(
        `(SELECT COUNT(*) FROM promo_redemptions
           WHERE coupon_id = ?
             AND session_id != ?
             AND (state = 'committed' OR (state = 'active' AND created_at > ?))) + ? < ?`
      );
      bindings.push(
        couponId,
        sessionId,
        cutoff,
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
      `INSERT INTO promo_redemptions
         (session_id, promo_id, coupon_id, code, state, created_at, updated_at)
       SELECT ?, ?, ?, ?, 'active', ?, ?
        WHERE ${predicates.join("\n          AND ")}
       ON CONFLICT(session_id) DO UPDATE SET
         promo_id = excluded.promo_id,
         coupon_id = excluded.coupon_id,
         code = excluded.code,
         state = 'active',
         updated_at = excluded.updated_at`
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
        `INSERT INTO promo_redemptions
           (session_id, promo_id, coupon_id, code, state, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'committed', ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           state = 'committed',
           updated_at = excluded.updated_at`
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
      `UPDATE promo_redemptions SET state = 'committed', updated_at = ?
        WHERE session_id = ? AND state = 'active'`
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
export async function releasePromoRedemption(db, sessionId, now = Date.now()) {
  if (!db || !sessionId) return { released: false };
  await ensureSchema(db);
  const res = await db
    .prepare(
      `UPDATE promo_redemptions SET state = 'released', updated_at = ?
        WHERE session_id = ? AND state = 'active'`
    )
    .bind(now, String(sessionId))
    .run();
  return { released: Boolean(res && res.meta && res.meta.changes > 0) };
}
