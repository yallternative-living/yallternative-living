/**
 * @fileoverview D1 state access for the Give-$5/Get-$5 referral program.
 *
 * `referral_codes` stores one stable friend Stripe Promotion Code per
 * canonical buyer email.
 * `referral_attributions` stores one row per qualifying referred order
 * (keyed on `referred_session_id` for webhook idempotency) along with the
 * referrer's single-use reward promotion code and email queue id so full
 * refunds or disputes can cleanly revoke unredeemed rewards.
 */

/**
 * Looks up a buyer's stable referral code by canonical email.
 *
 * @param {object} db D1 binding
 * @param {string} canonicalEmail
 * @returns {Promise<object|null>}
 */
export async function getReferralCodeByCanonical(db, canonicalEmail) {
  if (!db || !canonicalEmail) return null;
  const row = await db
    .prepare(
      `SELECT canonical_email, email, email_hash, code, promo_id, created_at
       FROM referral_codes WHERE canonical_email = ? LIMIT 1`
    )
    .bind(canonicalEmail)
    .first();
  return row || null;
}

/**
 * Looks up a referral code record by Stripe Promotion Code id (`promo_...`).
 *
 * @param {object} db D1 binding
 * @param {string} promoId
 * @returns {Promise<object|null>}
 */
export async function getReferralCodeByPromoId(db, promoId) {
  if (!db || !promoId) return null;
  const row = await db
    .prepare(
      `SELECT canonical_email, email, email_hash, code, promo_id, created_at
       FROM referral_codes WHERE promo_id = ? LIMIT 1`
    )
    .bind(String(promoId).trim())
    .first();
  return row || null;
}

/**
 * Looks up a referral code record by customer-facing code string.
 *
 * @param {object} db D1 binding
 * @param {string} code
 * @returns {Promise<object|null>}
 */
export async function getReferralCodeByCode(db, code) {
  if (!db || !code) return null;
  const row = await db
    .prepare(
      `SELECT canonical_email, email, email_hash, code, promo_id, created_at
       FROM referral_codes WHERE code = ? LIMIT 1`
    )
    .bind(String(code).trim().toUpperCase())
    .first();
  return row || null;
}

/**
 * Idempotently persists a buyer's stable referral code (`INSERT OR IGNORE`).
 *
 * @param {object} db D1 binding
 * @param {{canonicalEmail: string, email: string, emailHash: string, code: string, promoId: string}} record
 * @param {number} [now]
 * @returns {Promise<{saved: boolean}>}
 */
export async function saveReferralCode(db, record, now = Date.now()) {
  const res = await db
    .prepare(
      `INSERT OR IGNORE INTO referral_codes
         (canonical_email, email, email_hash, code, promo_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(
      record.canonicalEmail,
      record.email,
      record.emailHash,
      record.code,
      record.promoId,
      now
    )
    .run();
  return { saved: Number(res && res.meta && res.meta.changes) > 0 };
}

/**
 * Fetches an attribution row by referred Stripe Checkout Session / PI id.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @returns {Promise<object|null>}
 */
export async function getReferralAttribution(db, sessionId) {
  if (!db || !sessionId) return null;
  const row = await db
    .prepare(
      `SELECT referred_session_id, referrer_canonical, referrer_email_hash,
              referred_canonical_hash, friend_code, friend_promo_id,
              reward_promo_id, reward_code, reward_email_id, status,
              created_at, updated_at
       FROM referral_attributions WHERE referred_session_id = ? LIMIT 1`
    )
    .bind(String(sessionId).trim())
    .first();
  return row || null;
}

/**
 * Returns true if this canonical email hash has already been attributed as a
 * referred buyer on a non-revoked order.
 *
 * @param {object} db D1 binding
 * @param {string} referredCanonicalHash
 * @returns {Promise<boolean>}
 */
export async function hasReferredCanonical(db, referredCanonicalHash) {
  if (!db || !referredCanonicalHash) return false;
  const row = await db
    .prepare(
      `SELECT 1 FROM referral_attributions
       WHERE referred_canonical_hash = ? AND status != 'revoked' LIMIT 1`
    )
    .bind(referredCanonicalHash)
    .first();
  return Boolean(row);
}

/**
 * Idempotently records a referred order attribution (`INSERT OR IGNORE`).
 *
 * @param {object} db D1 binding
 * @param {object} record
 * @param {number} [now]
 * @returns {Promise<{recorded: boolean}>}
 */
export async function saveReferralAttribution(db, record, now = Date.now()) {
  const res = await db
    .prepare(
      `INSERT OR IGNORE INTO referral_attributions
         (referred_session_id, referrer_canonical, referrer_email_hash,
          referred_canonical_hash, friend_code, friend_promo_id,
          reward_promo_id, reward_code, reward_email_id, status,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      record.referredSessionId,
      record.referrerCanonical,
      record.referrerEmailHash,
      record.referredCanonicalHash,
      record.friendCode,
      record.friendPromoId,
      record.rewardPromoId || null,
      record.rewardCode || null,
      record.rewardEmailId || null,
      record.status || "rewarded",
      now,
      now
    )
    .run();
  return { recorded: Number(res && res.meta && res.meta.changes) > 0 };
}

/**
 * Returns true if the buyer already has a prior order in `orders` or
 * `order_signals` (excluding the current `excludeSessionId` when provided).
 * Prevents returning customers from triggering referral rewards.
 */
export async function hasPriorBuyerOrder(
  db,
  { emailHash, canonicalEmail = "", excludeSessionId = "" }
) {
  if (!db) return false;
  const ex = String(excludeSessionId || "").trim();
  if (emailHash) {
    const orderRow = await db
      .prepare(
        ex
          ? "SELECT 1 AS hit FROM orders WHERE email_hash = ? AND session_id != ? LIMIT 1"
          : "SELECT 1 AS hit FROM orders WHERE email_hash = ? LIMIT 1"
      )
      .bind(...(ex ? [String(emailHash), ex] : [String(emailHash)]))
      .first();
    if (orderRow) return true;
    const sigRow = await db
      .prepare(
        ex
          ? "SELECT 1 AS hit FROM order_signals WHERE email_hash = ? AND order_id != ? LIMIT 1"
          : "SELECT 1 AS hit FROM order_signals WHERE email_hash = ? LIMIT 1"
      )
      .bind(...(ex ? [String(emailHash), ex] : [String(emailHash)]))
      .first();
    if (sigRow) return true;
  }
  if (canonicalEmail) {
    const sigByEmail = await db
      .prepare(
        ex
          ? "SELECT 1 AS hit FROM order_signals WHERE LOWER(email) = ? AND order_id != ? LIMIT 1"
          : "SELECT 1 AS hit FROM order_signals WHERE LOWER(email) = ? LIMIT 1"
      )
      .bind(...(ex ? [String(canonicalEmail).toLowerCase(), ex] : [String(canonicalEmail).toLowerCase()]))
      .first();
    if (sigByEmail) return true;
  }
  return false;
}

/**
 * Marks a referral attribution as revoked (or `revoked_redeemed` when the
 * referrer's reward code was already spent, so `hasReferredCanonical` stays
 * true and the buyer cannot repeat a refund-after-redeem loop).
 *
 * @param {object} db D1 binding
 * @param {string} sessionId
 * @param {number} [now]
 * @param {'revoked'|'revoked_redeemed'} [nextStatus='revoked']
 * @returns {Promise<{revoked: boolean}>}
 */
export async function markReferralAttributionRevoked(
  db,
  sessionId,
  now = Date.now(),
  nextStatus = "revoked"
) {
  const status = nextStatus === "revoked_redeemed" ? "revoked_redeemed" : "revoked";
  const res = await db
    .prepare(
      `UPDATE referral_attributions
       SET status = ?, updated_at = ?
       WHERE referred_session_id = ? AND status NOT IN ('revoked', 'revoked_redeemed')`
    )
    .bind(status, now, String(sessionId).trim())
    .run();
  return { revoked: Number(res && res.meta && res.meta.changes) > 0 };
}

/**
 * Returns referral counts for one referrer (excluding revoked orders).
 *
 * @param {object} db D1 binding
 * @param {string} referrerCanonical
 * @returns {Promise<{completedReferrals: number, earnedRewards: number}>}
 */
export async function getReferralStats(db, referrerCanonical) {
  if (!db || !referrerCanonical) {
    return { completedReferrals: 0, earnedRewards: 0 };
  }
  const rows = await db
    .prepare(
      `SELECT status FROM referral_attributions
       WHERE referrer_canonical = ? AND status NOT IN ('revoked', 'revoked_redeemed')`
    )
    .bind(referrerCanonical)
    .all();
  const list = (rows && rows.results) || [];
  let completedReferrals = 0;
  let earnedRewards = 0;
  for (const row of list) {
    if (!row) continue;
    completedReferrals += 1;
    if (row.status === "rewarded") earnedRewards += 1;
  }
  return { completedReferrals, earnedRewards };
}
