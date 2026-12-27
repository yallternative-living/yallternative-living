/**
 * @fileoverview Give-$5/Get-$5 referral program routes & webhook hooks.
 *
 *   POST /api/referral
 *     Issues or returns one stable referral link and friend Stripe Promotion
 *     Code per buyer email. Authenticates via either:
 *       - `{ sessionId }` of a paid, complete Stripe Checkout Session or
 *         express PaymentIntent (used by thank-you.html), or
 *       - `Authorization: Bearer <orders-session-token>` (used by orders.html).
 *     Never accepts an unauthenticated email address and never returns any
 *     customer email in its response.
 *
 *   attributeReferralForOrder(env, ctx, session, now)
 *     Called from checkout.session.completed / async_payment_succeeded.
 *     Attributes qualifying referred orders in D1, blocks self-referrals
 *     (matching canonical emails), mints an idempotent single-use $5 referrer
 *     Stripe Promotion Code, and queues a `referral-reward` email.
 *
 *   revokeReferralForOrder(env, sessionId, reason, now)
 *     Called from charge.refunded (full refund) and charge.dispute.created.
 *     Skips any pending `referral-reward` email, deactivates the unredeemed
 *     referrer Promotion Code in Stripe, and marks the attribution `revoked`.
 */

import { bearerToken, clientIp, json, readJson } from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { ensureSchema } from "../state/migrations.js";
import { openSubject, verifyToken } from "../state/magic-link.js";
import { loadSiteSettings } from "../state/site-data.js";
import { emailForHash } from "../state/orders.js";
import {
  canonicalEmailForDedupe,
  enqueueEmail,
  getQueuedEmail,
  hashEmail,
  isSuppressed,
  markEmailSkipped,
  normalizeEmail
} from "../state/retention.js";
import {
  getReferralAttribution,
  getReferralCodeByCanonical,
  getReferralCodeByPromoId,
  getReferralStats,
  hasPriorBuyerOrder,
  hasReferredCanonical,
  listActiveReferralRewards,
  markReferralAttributionRevoked,
  saveReferralAttribution,
  saveReferralCode
} from "../state/referrals.js";
import { hasCommittedPromoRedemption } from "../state/promo-redemptions.js";
import { alertOwner } from "./alerts.js";
import {
  buyerEmailOf,
  createPromotionCode,
  deactivatePromotionCode,
  STRIPE_API_BASE,
  STRIPE_API_VERSION,
  stripeGet
} from "./stripe.js";
import { retentionConfig } from "./retention-emails.js";

export const REFERRAL_RATE_LIMIT = { limit: 10, period: 60 };
export const REFERRAL_ADDRESS_RATE_LIMIT = { limit: 10, period: 3600 };
export const REFERRAL_DISCOUNT_CENTS = 500;
export const REFERRAL_MIN_SUBTOTAL_CENTS = 2000;
export const REFERRAL_FRIEND_MAX_REDEMPTIONS = 25;
export const REFERRAL_REWARD_DAYS = 30;

const ORDERS_SESSION_PURPOSE = "orders-session";
const SESSION_ID_RE = /^cs_(live|test)_[A-Za-z0-9]{8,255}$/;
const PAYMENT_INTENT_ID_RE = /^pi_[A-Za-z0-9_]{8,255}$/;

export function buildReferralShareUrl(siteOrigin, code) {
  const origin = String(siteOrigin || "https://yallternativeliving.com").replace(/\/+$/, "");
  return `${origin}/shop.html?ref=${encodeURIComponent(String(code || "").trim())}`;
}

/**
 * Returns the buyer's existing stable referral code, or mints a new friend
 * Stripe Promotion Code ($5 off, first-time customer, $20 minimum subtotal,
 * unlimited redemptions so multiple friends can use the same link) and stores
 * it idempotently in D1.
 *
 * @param {object} env
 * @param {object} db D1 binding
 * @param {string} rawEmail
 * @param {number} [now]
 * @returns {Promise<{configured: boolean, code?: string, promoId?: string, shareUrl?: string, canonicalEmail?: string}|null>}
 */
export async function getOrCreateReferralCode(env, db, rawEmail, now = Date.now()) {
  if (!db || !rawEmail) return null;
  let email;
  try {
    email = normalizeEmail(rawEmail);
  } catch {
    return null;
  }
  const canonical = canonicalEmailForDedupe(email);
  const config = retentionConfig(env);

  const existing = await getReferralCodeByCanonical(db, canonical);
  if (existing && existing.code) {
    return {
      configured: true,
      code: existing.code,
      promoId: existing.promo_id,
      shareUrl: buildReferralShareUrl(config.siteOrigin, existing.code),
      canonicalEmail: canonical
    };
  }

  if (!config.referralCouponId || !env.STRIPE_SECRET_KEY) {
    return { configured: false, canonicalEmail: canonical };
  }

  const canonicalHash = await hashEmail(canonical);
  const promo = await createPromotionCode(
    env,
    {
      couponId: config.referralCouponId,
      maxRedemptions: REFERRAL_FRIEND_MAX_REDEMPTIONS,
      firstTimeTransaction: true,
      minimumAmountCents: REFERRAL_MIN_SUBTOTAL_CENTS,
      metadata: {
        purpose: "referral_friend",
        referrer_email_hash: canonicalHash
      }
    },
    `referral-friend-${canonicalHash}`
  );
  if (!promo || !promo.code) {
    // Another concurrent request may have hit Stripe first (causing a 409 lock)
    // and saved the code to D1 -- re-check before failing.
    const raced = await getReferralCodeByCanonical(db, canonical);
    if (raced && raced.code) {
      return {
        configured: true,
        code: raced.code,
        promoId: raced.promo_id,
        shareUrl: buildReferralShareUrl(config.siteOrigin, raced.code),
        canonicalEmail: canonical
      };
    }
    return null;
  }

  await saveReferralCode(
    db,
    {
      canonicalEmail: canonical,
      email,
      emailHash: canonicalHash,
      code: promo.code.toUpperCase(),
      promoId: promo.id
    },
    now
  );

  const stored = (await getReferralCodeByCanonical(db, canonical)) || {
    code: promo.code.toUpperCase(),
    promo_id: promo.id
  };
  return {
    configured: true,
    code: stored.code,
    promoId: stored.promo_id,
    shareUrl: buildReferralShareUrl(config.siteOrigin, stored.code),
    canonicalEmail: canonical
  };
}

/**
 * Resolves the buyer's referral summary (link + counts) for GET /api/orders.
 * Best-effort: returns null when unconfigured or if Stripe is unreachable.
 *
 * @param {object} env
 * @param {object} db D1 binding
 * @param {string} email
 * @param {number} [now]
 */
export async function getReferralSummaryForBuyer(env, db, email, now = Date.now()) {
  if (!db || !email) return null;
  try {
    const issued = await getOrCreateReferralCode(env, db, email, now);
    if (!issued || !issued.configured || !issued.code) return null;
    const [stats, activeRewards] = await Promise.all([
      getReferralStats(db, issued.canonicalEmail),
      listActiveReferralRewards(db, issued.canonicalEmail, now, 20, REFERRAL_DISCOUNT_CENTS)
    ]);
    return {
      code: issued.code,
      shareUrl: issued.shareUrl,
      completedReferrals: stats.completedReferrals,
      earnedRewards: stats.earnedRewards,
      discountCents: REFERRAL_DISCOUNT_CENTS,
      minimumCents: REFERRAL_MIN_SUBTOTAL_CENTS,
      activeRewards
    };
  } catch (err) {
    console.warn("referrals: could not build buyer summary:", err && err.message);
    return null;
  }
}

async function resolveBuyerEmailFromSession(env, rawId) {
  const key = env && env.STRIPE_SECRET_KEY;
  if (!key) return { status: 503, error: "Referral links are temporarily unavailable." };
  const doFetch = (env && env.fetchImpl) || fetch;

  if (PAYMENT_INTENT_ID_RE.test(rawId)) {
    const res = await doFetch(
      `${STRIPE_API_BASE}/payment_intents/${encodeURIComponent(rawId)}?expand[]=latest_charge`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${key}`, "Stripe-Version": STRIPE_API_VERSION }
      }
    );
    if (!res || !res.ok) {
      if (res && (res.status === 404 || res.status === 400)) {
        return { status: 404, error: "not_found" };
      }
      throw new Error(`referrals: Stripe returned ${res ? res.status : "no response"}.`);
    }
    const pi = await res.json();
    const meta = (pi && pi.metadata) || {};
    if (
      !pi ||
      pi.error ||
      pi.id !== rawId ||
      pi.status !== "succeeded" ||
      meta.yl_checkout_flow !== "express"
    ) {
      return { status: 404, error: "not_found" };
    }
    const charge = pi.latest_charge && typeof pi.latest_charge === "object" ? pi.latest_charge : null;
    if (charge && (charge.refunded === true || charge.disputed === true)) {
      return { status: 404, error: "not_found" };
    }
    const email =
      (typeof pi.receipt_email === "string" && pi.receipt_email.trim()) ||
      (charge &&
        charge.billing_details &&
        typeof charge.billing_details.email === "string" &&
        charge.billing_details.email.trim()) ||
      (typeof meta.buyer_email === "string" && meta.buyer_email.trim()) ||
      "";
    return email ? { status: 200, email } : { status: 404, error: "not_found" };
  }

  if (!SESSION_ID_RE.test(rawId)) {
    return { status: 400, error: "invalid_session_id" };
  }

  const res = await doFetch(
    `${STRIPE_API_BASE}/checkout/sessions/${encodeURIComponent(rawId)}`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${key}`, "Stripe-Version": STRIPE_API_VERSION }
    }
  );
  if (!res || !res.ok) {
    if (res && (res.status === 404 || res.status === 400)) {
      return { status: 404, error: "not_found" };
    }
    throw new Error(`referrals: Stripe returned ${res ? res.status : "no response"}.`);
  }
  const session = await res.json();
  if (!session || session.error || session.id !== rawId) {
    return { status: 404, error: "not_found" };
  }
  const paid =
    session.payment_status === "paid" || session.payment_status === "no_payment_required";
  if (!paid || session.status !== "complete") {
    return { status: 404, error: "not_found" };
  }
  const email = buyerEmailOf(session);
  return email ? { status: 200, email } : { status: 404, error: "not_found" };
}

/**
 * POST /api/referral
 * Issues or returns one stable referral link and friend promo code per buyer.
 */
export async function handleReferralIssue(request, env, origin, ctx) {
  if (!env || !env.STATE_DB) {
    return json({ error: "Referral links are temporarily unavailable." }, 503, origin, env);
  }
  const site = await loadSiteSettings(env, ctx);
  if (site && site.enablePromoCodes === false) {
    return json({ error: "Referral links are switched off." }, 404, origin, env);
  }

  const ipLimit = await checkRateLimit(env, `referral:${await clientIp(request, env)}`, {
    ...REFERRAL_RATE_LIMIT,
    failOpen: true
  });
  if (!ipLimit.success) {
    return json({ error: "Too many requests. Please try again in a minute." }, 429, origin, env);
  }

  let email;
  const headerToken = bearerToken(request);
  if (headerToken) {
    const config = retentionConfig(env);
    if (!config.signingSecret) {
      return json({ error: "Referral links are temporarily unavailable." }, 503, origin, env);
    }
    const check = await verifyToken(config.signingSecret, headerToken, {
      purpose: ORDERS_SESSION_PURPOSE
    });
    if (!check.valid || !check.subject) {
      return json({ error: "Unauthorized" }, 403, origin, env);
    }
    const emailHash = await openSubject(config.signingSecret, check.subject);
    if (!emailHash) return json({ error: "Unauthorized" }, 403, origin, env);
    await ensureSchema(env.STATE_DB);
    email = (await emailForHash(env.STATE_DB, emailHash)) || "";
    if (!email) return json({ error: "not_found" }, 404, origin, env);
  } else {
    const body = await readJson(request, "Please provide a session ID.");
    const rawId = String(
      body.sessionId || body.session_id || body.paymentIntentId || body.payment_intent || ""
    ).trim();
    if (!rawId) {
      return json({ error: "invalid_session_id" }, 400, origin, env);
    }
    const resolved = await resolveBuyerEmailFromSession(env, rawId);
    if (resolved.status !== 200 || !resolved.email) {
      return json({ error: resolved.error || "not_found" }, resolved.status || 404, origin, env);
    }
    email = resolved.email;
    await ensureSchema(env.STATE_DB);
  }

  let normalized;
  try {
    normalized = normalizeEmail(email);
  } catch {
    return json({ error: "not_found" }, 404, origin, env);
  }
  const canonical = canonicalEmailForDedupe(normalized);
  const existingCode = await getReferralCodeByCanonical(env.STATE_DB, canonical);
  if (!existingCode || !existingCode.code) {
    const canonicalHash = await hashEmail(canonical);
    const addrLimit = await checkRateLimit(env, `referral:h:${canonicalHash}`, {
      ...REFERRAL_ADDRESS_RATE_LIMIT,
      failOpen: true
    });
    if (!addrLimit.success) {
      return json({ error: "Too many requests. Please try again later." }, 429, origin, env);
    }
  }

  const issued = await getOrCreateReferralCode(env, env.STATE_DB, normalized);
  if (!issued) {
    return json({ error: "Could not issue a referral link right now." }, 502, origin, env);
  }
  if (!issued.configured) {
    return json({ configured: false }, 200, origin, env);
  }

  return json(
    {
      configured: true,
      code: issued.code,
      shareUrl: issued.shareUrl,
      discountCents: REFERRAL_DISCOUNT_CENTS,
      minimumCents: REFERRAL_MIN_SUBTOTAL_CENTS
    },
    200,
    origin,
    env
  );
}

function promoIdFromSession(session) {
  const s = session || {};
  const meta = s.metadata || {};
  if (typeof meta.promo_id === "string" && meta.promo_id.trim()) {
    return meta.promo_id.trim();
  }
  const scan = (list) => {
    if (!Array.isArray(list)) return "";
    for (const entry of list) {
      const d = (entry && entry.discount) || entry;
      const pc = d && d.promotion_code;
      if (typeof pc === "string" && pc.trim()) return pc.trim();
      if (pc && typeof pc.id === "string" && pc.id.trim()) return pc.id.trim();
    }
    return "";
  };
  return (
    scan(s.discounts) ||
    scan(s.total_details && s.total_details.breakdown && s.total_details.breakdown.discounts)
  );
}

async function resolvePromoIdForAttribution(env, session) {
  const direct = promoIdFromSession(session);
  if (direct) return direct;
  // Manual promotion codes entered directly inside Stripe's hosted Checkout
  // (`allow_promotion_codes=true`) do not appear in session.metadata.promo_id
  // and may not be expanded in the webhook payload.
  if (
    env &&
    env.STRIPE_SECRET_KEY &&
    session &&
    typeof session.id === "string" &&
    session.id.startsWith("cs_") &&
    Number(session.total_details && session.total_details.amount_discount) > 0
  ) {
    try {
      const expanded = await stripeGet(
        env,
        `/checkout/sessions/${encodeURIComponent(session.id)}?expand[]=discounts&expand[]=total_details.breakdown`
      );
      if (expanded) return promoIdFromSession(expanded);
    } catch (err) {
      console.warn("referrals: could not expand manual promo on session:", err && err.message);
    }
  }
  return "";
}

function sessionBuyerEmail(session) {
  const fromCheckout = buyerEmailOf(session);
  if (fromCheckout) return fromCheckout;
  const s = session || {};
  if (typeof s.receipt_email === "string" && s.receipt_email.trim()) return s.receipt_email.trim();
  const meta = s.metadata || {};
  if (typeof meta.buyer_email === "string" && meta.buyer_email.trim()) {
    return meta.buyer_email.trim();
  }
  return null;
}

/**
 * Attributes a paid order that used a friend referral code, blocks
 * self-referrals and repeat referrals, mints an idempotent single-use $5
 * referrer Stripe Promotion Code, and queues the `referral-reward` email.
 *
 * @param {object} env
 * @param {object} ctx
 * @param {object} session Stripe Checkout Session or express PaymentIntent
 * @param {number} [now]
 */
export async function attributeReferralForOrder(env, ctx, session, now = Date.now()) {
  const db = env && env.STATE_DB;
  if (!db || !session || !session.id) return { attributed: false, reason: "no_db" };
  await ensureSchema(db);

  const site = await loadSiteSettings(env, ctx);
  if (site && site.enablePromoCodes === false) {
    return { attributed: false, reason: "disabled" };
  }

  const promoId = await resolvePromoIdForAttribution(env, session);
  if (!promoId) return { attributed: false, reason: "no_promo" };

  const referral = await getReferralCodeByPromoId(db, promoId);
  if (!referral) return { attributed: false, reason: "not_referral" };

  // Defense-in-depth server-side minimum spend check alongside Stripe's promo
  // minimum_amount so edited promos or sub-threshold orders never mint rewards.
  const rawSubtotal = Number(session.amount_subtotal);
  if (Number.isFinite(rawSubtotal) && rawSubtotal < REFERRAL_MIN_SUBTOTAL_CENTS) {
    return { attributed: false, reason: "below_minimum" };
  }

  const buyerEmail = sessionBuyerEmail(session);
  if (!buyerEmail) return { attributed: false, reason: "no_buyer_email" };

  let buyerNormalized;
  try {
    buyerNormalized = normalizeEmail(buyerEmail);
  } catch {
    return { attributed: false, reason: "invalid_buyer_email" };
  }
  const buyerCanonical = canonicalEmailForDedupe(buyerNormalized);
  if (buyerCanonical === referral.canonical_email) {
    return { attributed: false, reason: "self_referral" };
  }

  const existing = await getReferralAttribution(db, session.id);
  if (existing) {
    // Recover a lost reward email if a previous webhook delivery recorded the
    // attribution row and died before enqueueEmail() succeeded.
    if (
      existing.status === "rewarded" &&
      existing.reward_email_id &&
      existing.reward_code &&
      !(await isSuppressed(db, referral.email, "lifecycle"))
    ) {
      await enqueueEmail(
        db,
        {
          id: existing.reward_email_id,
          kind: "referral-reward",
          email: referral.email,
          payload: {
            code: existing.reward_code,
            promoId: existing.reward_promo_id,
            sessionId: session.id,
            amountCents: REFERRAL_DISCOUNT_CENTS
          },
          sendAfter: now
        },
        now
      );
    }
    return { attributed: false, duplicate: true, status: existing.status };
  }

  const buyerEmailHash = await hashEmail(buyerNormalized);
  const buyerCanonicalHash = await hashEmail(buyerCanonical);
  if (await hasReferredCanonical(db, buyerCanonicalHash)) {
    return { attributed: false, reason: "already_referred" };
  }
  if (
    await hasPriorBuyerOrder(db, {
      emailHash: buyerEmailHash,
      canonicalEmail: buyerCanonical,
      excludeSessionId: session.id
    })
  ) {
    return { attributed: false, reason: "existing_customer" };
  }

  const config = retentionConfig(env);
  if (!config.referralCouponId) {
    console.error("referrals: STRIPE_REFERRAL_COUPON_ID is not set -- reward cannot be minted");
    return { attributed: false, reason: "unconfigured" };
  }

  const expiresAt = Math.floor(now / 1000) + REFERRAL_REWARD_DAYS * 86400;
  const promo = await createPromotionCode(
    env,
    {
      couponId: config.referralCouponId,
      maxRedemptions: 1,
      expiresAt,
      metadata: {
        purpose: "referral_reward",
        email_hash: referral.email_hash,
        referred_session_id: session.id
      }
    },
    `referral-reward-${referral.email_hash}-${session.id}`
  );
  if (!promo) {
    throw new Error(`Stripe refused the referral reward promotion code for order ${session.id}`);
  }

  // Skip only the marketing email when lifecycle mail is suppressed: the code
  // is still minted and stored in referral_attributions so earned rewards are
  // always spendable in /orders.html and the cart drawer.
  const suppressed = await isSuppressed(db, referral.email, "lifecycle");
  const emailId = suppressed ? null : `referral-reward:${referral.email_hash}:${session.id}`;
  const rewardExpiresAt = Number(promo.expiresAt) || expiresAt;
  const saved = await saveReferralAttribution(
    db,
    {
      referredSessionId: session.id,
      referrerCanonical: referral.canonical_email,
      referrerEmailHash: referral.email_hash,
      referredCanonicalHash: buyerCanonicalHash,
      friendCode: referral.code,
      friendPromoId: referral.promo_id,
      rewardPromoId: promo.id,
      rewardCode: promo.code,
      rewardEmailId: emailId,
      rewardExpiresAt,
      status: "rewarded"
    },
    now
  );
  if (!saved.recorded) {
    // Lost a concurrent unique-index race (same session or same canonical
    // referred buyer): deactivate the unused extra Stripe promo code.
    if (promo.id && env.STRIPE_SECRET_KEY) {
      await deactivatePromotionCode(env, promo.id).catch(() => {});
    }
    return { attributed: false, duplicate: true };
  }

  if (!suppressed && emailId) {
    await enqueueEmail(
      db,
      {
        id: emailId,
        kind: "referral-reward",
        email: referral.email,
        payload: {
          code: promo.code,
          promoId: promo.id,
          sessionId: session.id,
          amountCents: REFERRAL_DISCOUNT_CENTS
        },
        sendAfter: now
      },
      now
    );
  }

  return {
    attributed: true,
    rewarded: true,
    rewardCode: promo.code,
    rewardPromoId: promo.id,
    rewardExpiresAt,
    emailId,
    emailSuppressed: suppressed
  };
}

/**
 * Revokes an unredeemed referrer reward code and marks the referral
 * attribution `revoked` (or `revoked_redeemed` if already spent) when the
 * qualifying referred order is fully refunded or disputed. Throws on transient
 * Stripe failures so the webhook stays in Stripe's retry loop rather than
 * leaving an unrevoked active promo code. Idempotent per `sessionId`.
 *
 * @param {object} env
 * @param {string} sessionId
 * @param {string} [reason]
 * @param {number} [now]
 * @param {object|null} [ctx]
 */
export async function revokeReferralForOrder(
  env,
  sessionId,
  reason = "refund",
  now = Date.now(),
  ctx = null
) {
  const db = env && env.STATE_DB;
  const sid = String(sessionId || "").trim();
  if (!db || !sid) return { revoked: false };
  await ensureSchema(db);

  const attribution = await getReferralAttribution(db, sid);
  if (!attribution) return { revoked: false, reason: "no_attribution" };
  if (attribution.status === "revoked" || attribution.status === "revoked_redeemed") {
    return { revoked: false, duplicate: true };
  }

  let emailSkipped = false;
  if (attribution.reward_email_id) {
    const queued = await getQueuedEmail(db, attribution.reward_email_id);
    if (queued && queued.status === "pending") {
      await markEmailSkipped(db, attribution.reward_email_id, now);
      emailSkipped = true;
    }
  }

  let promoDeactivated = false;
  let alreadyRedeemed = attribution.status === "redeemed";
  const rewardPromoId =
    typeof attribution.reward_promo_id === "string" ? attribution.reward_promo_id.trim() : "";
  if (rewardPromoId) {
    if (!alreadyRedeemed) {
      const committedInD1 = await hasCommittedPromoRedemption(db, rewardPromoId);
      if (committedInD1) {
        alreadyRedeemed = true;
      }
    }
    if (env.STRIPE_SECRET_KEY) {
      const promoObj = await stripeGet(env, `/promotion_codes/${encodeURIComponent(rewardPromoId)}`);
      if (!promoObj) {
        if (!alreadyRedeemed) {
          throw new Error(
            `referrals: Stripe lookup returned null for reward promo ${rewardPromoId} (${reason})`
          );
        }
      } else if (promoObj.active === false || Number(promoObj.times_redeemed || 0) > 0) {
        alreadyRedeemed = true;
        if (promoObj.active !== false) {
          promoDeactivated = await deactivatePromotionCode(env, rewardPromoId).catch(() => false);
        }
      } else {
        promoDeactivated = await deactivatePromotionCode(env, rewardPromoId);
        if (!promoDeactivated && !alreadyRedeemed) {
          throw new Error(
            `referrals: Stripe refused to deactivate reward promo ${rewardPromoId} (${reason})`
          );
        }
      }
    }
  }

  const nextStatus = alreadyRedeemed ? "revoked_redeemed" : "revoked";
  const updated = await markReferralAttributionRevoked(db, sid, now, nextStatus);
  if (alreadyRedeemed) {
    await alertOwner(env, ctx, {
      key: `referral:redeemed-clawback:${sid}`,
      subject: `Referral reward already redeemed before ${reason} (${sid})`,
      details: {
        "referred order": sid,
        reason: String(reason || "refund"),
        "reward promo": rewardPromoId || "(none)",
        status: "revoked_redeemed (buyer blocked from re-triggering referral)"
      }
    });
  }
  return {
    revoked: updated.revoked,
    promoDeactivated,
    alreadyRedeemed,
    emailSkipped
  };
}
