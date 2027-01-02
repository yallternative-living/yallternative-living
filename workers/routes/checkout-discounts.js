/**
 * @fileoverview Shared promo-code, Alt-Points loyalty, gift-card, gift-option,
 * order-note, session-reclaim, and hold-reservation helpers used by both
 * one-time checkout (`workers/checkout.js`) and mixed-cart subscription
 * checkout (`workers/routes/subscriptions.js`).
 */

import { ClientError, stripControlChars } from "./http.js";
import {
  cancelPaymentIntent,
  deleteCoupon,
  expireSession,
  stripeGet,
  stripePost
} from "./stripe.js";
import { isGiftCardCode } from "./gift-cards.js";
import { alertOwner, maskGiftCardCode } from "./alerts.js";
import {
  PROMO_COPY,
  evaluatePromotion,
  findPromotionCode,
  isRewardPromoRevoked,
  welcomeCodeOwnerHasOrdered
} from "./promo-preview.js";
import { releaseAttendeesForSession } from "../state/workshop-attendees.js";
import { bytesToHex, hmacSha256, isUsableSecret, timingSafeEqualStrings } from "../state/crypto.js";
import { hasPriorBuyerOrder, hasReferredCanonical } from "../state/referrals.js";
import { canonicalEmailForDedupe, hashEmail, normalizeEmail } from "../state/retention.js";
import { giftCardLedger, LedgerError, normalizeCode } from "../state/gift-card-ledger.js";
import {
  hasPromoRedemptionCap,
  isPromoExhaustedInD1,
  releasePromoRedemption,
  reservePromoRedemption
} from "../state/promo-redemptions.js";
import { loadSiteSettings } from "../state/site-data.js";
import {
  releaseInventoryForSession,
  reserveForCheckout,
  TICKETS_UNCOUNTED_MESSAGE,
  unwindRefusedSession
} from "./inventory.js";
import {
  resolveGiftWrap,
  STRIPE_MIN_CHARGE_CENTS,
  unavailableDetails
} from "../checkout-internals.js";

export const MAX_GIFT_CARDS_PER_ORDER = 5;
export const MAX_GIFT_TEXT_LEN = 500;
export const MAX_METADATA_KEYS = 45;
export const MAX_HOLDS_RECLAIMED = 3;
export const MAX_LOYALTY_REWARDS_PER_ORDER = 5;
const TAX_CODE_GOODS = "txcd_99999999";

export function truncate(s, max) {
  return String(s || "").slice(0, max);
}

export function hasPromoInput(body) {
  return Boolean(
    body &&
    ((typeof body.discount_code === "string" && body.discount_code.trim()) ||
      (typeof body.discountCode === "string" && body.discountCode.trim()) ||
      (Array.isArray(body.loyaltyRewardCodes) && body.loyaltyRewardCodes.length > 0) ||
      (Array.isArray(body.loyalty_reward_codes) && body.loyalty_reward_codes.length > 0))
  );
}

export async function createFoldedPromoCoupon(
  env,
  metadata,
  {
    goodsTotalCents,
    shippingCents,
    promoDiscountCents,
    marketingPromoDiscountCents,
    loyaltyDiscountCents,
    allPromoMetas,
    allowSingle = false,
    errorMessage = "Stripe refused the combined discount coupon"
  }
) {
  if (!(allPromoMetas.length >= (allowSingle ? 1 : 2) && promoDiscountCents > 0)) return null;
  const dueBeforeCap = Math.max(0, goodsTotalCents - promoDiscountCents) + shippingCents;
  const foldedDiscountCents =
    dueBeforeCap > 0 && dueBeforeCap < STRIPE_MIN_CHARGE_CENTS
      ? Math.max(0, goodsTotalCents + shippingCents - STRIPE_MIN_CHARGE_CENTS)
      : promoDiscountCents;
  if (!(foldedDiscountCents > 0)) return null;
  const couponName =
    marketingPromoDiscountCents > 0 && loyaltyDiscountCents > 0
      ? "Promo + Alt-Points Rewards"
      : loyaltyDiscountCents > 0
        ? allPromoMetas.length > 1
          ? `Alt-Points Rewards (${allPromoMetas.length})`
          : `Alt-Points Reward (${allPromoMetas[0].code})`
        : allPromoMetas.length === 1
          ? `Promo (${allPromoMetas[0].code})`
          : "Combined Discounts";
  const ephemeralCoupon = await createEphemeralCheckoutCoupon(env, {
    amountOffCents: foldedDiscountCents,
    name: couponName,
    extraMetadata: { "metadata[promo_count]": String(allPromoMetas.length) }
  });
  if (!ephemeralCoupon || !ephemeralCoupon.id) throw new Error(errorMessage);
  metadata.gift_card_ephemeral_coupon_id = String(ephemeralCoupon.id);
  metadata.promo_discount_cents = String(foldedDiscountCents);
  return ephemeralCoupon.id;
}

export function assertMetadataFits(metadata, extra = 0) {
  if (Object.keys(metadata).length + extra > MAX_METADATA_KEYS) {
    const hasGiftCards = Object.keys(metadata).some((k) => k.startsWith("gift_card_"));
    if (hasGiftCards) {
      throw new ClientError(
        "Please split orders of more than 12 gift cards into separate checkouts.",
        400,
        { errorCode: "too_many_gift_cards" }
      );
    }
    throw new ClientError(
      "This order has too many custom items for a single checkout. Please split it into separate orders.",
      400,
      { errorCode: "metadata_limit_exceeded" }
    );
  }
}

export function applyOrderNote(body, hasPhysicalItems, metadata) {
  if (!hasPhysicalItems || !body || typeof body !== "object") return;
  const rawOrderNote = body.order_note !== undefined ? body.order_note : body.orderNote;
  if (typeof rawOrderNote !== "string") return;
  const cleanNote = stripControlChars(rawOrderNote).trim().slice(0, MAX_GIFT_TEXT_LEN);
  if (!cleanNote) return;
  if (Object.keys(metadata).length < MAX_METADATA_KEYS) {
    metadata.order_note = cleanNote;
  } else {
    console.warn("checkout: dropped order_note due to MAX_METADATA_KEYS limit");
  }
}

export function applyGiftOptions(
  body,
  hasPhysicalItems,
  catalog,
  metadata,
  lineItems,
  requirePhysical
) {
  const isGift = Boolean(
    body &&
    (body.is_gift_order === true ||
      body.is_gift_order === "true" ||
      body.isGiftOrder === true ||
      body.isGiftOrder === "true")
  );
  if (!isGift || (requirePhysical && !hasPhysicalItems)) return 0;
  metadata.is_gift_order = "true";
  const rawGiftMessage =
    body && (body.gift_message !== undefined ? body.gift_message : body.giftMessage);
  if (typeof rawGiftMessage === "string") {
    metadata.gift_message = rawGiftMessage
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
      .trim()
      .slice(0, 500);
  } else {
    metadata.gift_message = "";
  }
  const rawHidePrices =
    body && (body.hide_prices !== undefined ? body.hide_prices : body.hidePrices);
  const hidePrices = !(rawHidePrices === false || rawHidePrices === "false");
  metadata.hide_prices = hidePrices ? "true" : "false";

  const giftWrapRequested = Boolean(
    body &&
    (body.gift_wrap === true ||
      body.gift_wrap === "true" ||
      body.giftWrap === true ||
      body.giftWrap === "true")
  );
  const giftWrap = hasPhysicalItems && giftWrapRequested ? resolveGiftWrap(catalog) : null;
  if (giftWrap) {
    metadata.gift_wrap = "true";
    lineItems.push({
      name: giftWrap.lineName,
      image: null,
      description: giftWrap.description || null,
      unitAmount: giftWrap.priceCents,
      qty: 1,
      isGiftCard: false,
      isGiftWrap: true,
      taxCode: TAX_CODE_GOODS
    });
    return giftWrap.priceCents;
  }
  metadata.gift_wrap = "false";
  return 0;
}

export function extractRawGiftCardCodes(body) {
  if (!body || typeof body !== "object") return [];
  const arr = Array.isArray(body.giftCardCodes)
    ? body.giftCardCodes
    : Array.isArray(body.gift_card_codes)
      ? body.gift_card_codes
      : null;
  if (arr) {
    return arr.filter((c) => typeof c === "string" && c.trim().length > 0);
  }
  const single = body.giftCardCode || body.gift_card_code;
  return typeof single === "string" && single.trim().length > 0 ? [single] : [];
}

export function priorSessionIds(body) {
  const raw = body && (body.priorSessions || body.prior_sessions);
  const ids = new Set();
  if (!Array.isArray(raw)) return ids;
  for (const id of raw.slice(0, MAX_HOLDS_RECLAIMED)) {
    if (typeof id === "string" && /^(cs|pi)_[A-Za-z0-9_]{6,255}$/.test(id)) ids.add(id);
  }
  return ids;
}

export async function reclaimUnpaidHolds(env, ledger, availableCents, ownSessionIds) {
  if (!ownSessionIds || ownSessionIds.size === 0) return availableCents;
  let holds;
  try {
    holds = (await ledger.activeHolds()).filter((hold) => ownSessionIds.has(hold.sessionId));
  } catch (err) {
    console.error("checkout: could not list a gift card's open holds:", err);
    return availableCents;
  }
  let reclaimed = false;
  for (const hold of holds.slice(0, MAX_HOLDS_RECLAIMED)) {
    let expired = false;
    try {
      expired = hold.sessionId.startsWith("pi_")
        ? await cancelPaymentIntent(env, hold.sessionId)
        : await expireSession(env, hold.sessionId);
    } catch (err) {
      console.error(`checkout: expiring superseded session ${hold.sessionId} threw:`, err);
    }
    if (!expired) continue;
    try {
      const result = await ledger.release({ sessionId: hold.sessionId, reason: "superseded" });
      if (result && result.released) reclaimed = true;
    } catch (err) {
      console.error(`checkout: releasing superseded hold ${hold.sessionId} threw:`, err);
    }
    if (env && env.STATE_DB) {
      try {
        await releasePromoRedemption(env.STATE_DB, hold.sessionId);
      } catch (err) {
        console.error(`checkout: releasing superseded D1 promo hold ${hold.sessionId} threw:`, err);
      }
    }
  }
  if (!reclaimed) return availableCents;
  const after = await ledger.getBalance();
  return after && after.issued ? after.balanceCents : availableCents;
}

function reclaimSigningSecret(env) {
  if (!env) return "";
  for (const candidate of [
    env.STRIPE_WEBHOOK_SECRET,
    env.MAGIC_LINK_SECRET,
    env.STRIPE_SECRET_KEY
  ]) {
    if (isUsableSecret(candidate)) return candidate;
  }
  return "";
}

export async function signReclaimToken(env, sessionId) {
  const secret = reclaimSigningSecret(env);
  if (!secret || typeof sessionId !== "string" || !sessionId) return "";
  try {
    return bytesToHex(await hmacSha256(secret, `yl-reclaim-v1:${sessionId}`));
  } catch {
    return "";
  }
}

export async function verifyReclaimToken(env, sessionId, token) {
  if (typeof token !== "string" || !/^[0-9a-f]{64}$/i.test(token)) return false;
  const expected = await signReclaimToken(env, sessionId);
  return expected.length === 64 && timingSafeEqualStrings(expected, token.toLowerCase());
}

export function extractPresentedGiftCards(body) {
  const codes = new Set();
  if (!body || typeof body !== "object") return codes;
  const candidates = [];
  if (typeof body.gift_card_code === "string") candidates.push(body.gift_card_code);
  if (typeof body.giftCardCode === "string") candidates.push(body.giftCardCode);
  if (Array.isArray(body.gift_card_codes)) candidates.push(...body.gift_card_codes);
  if (Array.isArray(body.giftCardCodes)) candidates.push(...body.giftCardCodes);
  for (const raw of candidates) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    try {
      codes.add(normalizeCode(raw));
    } catch {
      /* ignore invalid code strings */
    }
  }
  return codes;
}

export function priorSessionTokensOf(body) {
  const raw = body && (body.priorSessionTokens || body.prior_session_tokens);
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
}

function metadataGiftCardCodes(metadata) {
  const codes = new Set();
  if (!metadata || typeof metadata !== "object") return codes;
  if (typeof metadata.gift_card_redeemed_code === "string") {
    try {
      codes.add(normalizeCode(metadata.gift_card_redeemed_code));
    } catch {
      /* ignore */
    }
  }
  if (typeof metadata.gift_card_redemptions === "string") {
    try {
      const arr = JSON.parse(metadata.gift_card_redemptions);
      if (Array.isArray(arr)) {
        for (const r of arr) {
          if (r && typeof r.c === "string") {
            try {
              codes.add(normalizeCode(r.c));
            } catch {
              /* ignore */
            }
          }
        }
      }
    } catch {
      /* ignore malformed metadata */
    }
  }
  return codes;
}

export async function reclaimPriorBrowserSessions(
  env,
  ownSessionIds,
  priorSessionTokens = null,
  presentedGiftCards = null
) {
  if (!ownSessionIds || ownSessionIds.size === 0 || !env || !env.STRIPE_SECRET_KEY) return;
  const hasPresentedCards = presentedGiftCards && presentedGiftCards.size > 0;
  for (const id of ownSessionIds) {
    try {
      const tokenAuthorized = Boolean(
        priorSessionTokens && (await verifyReclaimToken(env, id, priorSessionTokens[id]))
      );
      if (!tokenAuthorized && !hasPresentedCards) continue;
      const isPi = id.startsWith("pi_");
      const obj = await stripeGet(
        env,
        isPi
          ? `/payment_intents/${encodeURIComponent(id)}`
          : `/checkout/sessions/${encodeURIComponent(id)}`
      );
      if (!obj || typeof obj !== "object") continue;
      if (!tokenAuthorized) {
        const heldCodes = metadataGiftCardCodes(obj.metadata);
        let sharesCard = false;
        for (const code of heldCodes) {
          if (presentedGiftCards.has(code)) {
            sharesCard = true;
            break;
          }
        }
        if (!sharesCard) continue;
      }
      const canCancel = isPi
        ? obj.metadata &&
          obj.metadata.yl_checkout_flow === "express" &&
          (obj.status === "requires_payment_method" ||
            obj.status === "requires_confirmation" ||
            obj.status === "requires_action")
        : obj.status === "open" && obj.payment_status === "unpaid";
      if (!canCancel) continue;
      const stopped = isPi ? await cancelPaymentIntent(env, id) : await expireSession(env, id);
      if (!stopped) continue;
      if (!isPi && obj.metadata && obj.metadata.gift_card_ephemeral_coupon_id) {
        await deleteCoupon(env, obj.metadata.gift_card_ephemeral_coupon_id).catch(() => {});
      }
      if (env.STATE_DB) {
        await releaseInventoryForSession({ id }, env, "superseded").catch(() => {});
        await releasePromoRedemption(env.STATE_DB, id).catch(() => {});
        await releaseAttendeesForSession(env.STATE_DB, id).catch(() => {});
      }
      if (env.GIFT_CARD_LEDGER && obj.metadata) {
        const codes = metadataGiftCardCodes(obj.metadata);
        for (const code of codes) {
          await giftCardLedger(env, code)
            .release({ sessionId: id, reason: "superseded" })
            .catch(() => {});
        }
      }
    } catch (err) {
      console.warn(`checkout: reclaimPriorBrowserSessions skipped ${id}:`, err && err.message);
    }
  }
}

function isRewardPurpose(found) {
  const purpose =
    found && found.metadata && typeof found.metadata.purpose === "string"
      ? found.metadata.purpose.trim()
      : "";
  return purpose === "loyalty" || purpose === "referral_reward";
}

export function extractRawLoyaltyRewardCodes(body) {
  const raw =
    body &&
    (body.loyalty_reward_codes !== undefined ? body.loyalty_reward_codes : body.loyaltyRewardCodes);
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const clean = entry
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\s]/g, "")
      .toUpperCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  if (out.length > MAX_LOYALTY_REWARDS_PER_ORDER) {
    throw new ClientError(
      `You can apply up to ${MAX_LOYALTY_REWARDS_PER_ORDER} Alt-Points rewards per order.`,
      400
    );
  }
  return out;
}

export async function evaluateCheckoutPromo(
  env,
  ctx,
  body,
  metadata,
  totalCents,
  cartHasGiftCard,
  opts = {}
) {
  const { expressEmail = null, logPrefix = "checkout", preloadedSiteSettings = null } = opts;
  const rawDiscount =
    body && (body.discount_code !== undefined ? body.discount_code : body.discountCode);
  let cleanDiscount = "";
  if (rawDiscount && typeof rawDiscount === "string") {
    cleanDiscount = rawDiscount
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
      .trim()
      .toUpperCase();
  }
  const loyaltyCodes = extractRawLoyaltyRewardCodes(body);
  if (!cleanDiscount && loyaltyCodes.length === 0) {
    return {
      appliedPromotionCodeId: null,
      promoDiscountCents: 0,
      marketingPromoDiscountCents: 0,
      loyaltyDiscountCents: 0,
      promoCodeMeta: null,
      allPromoMetas: [],
      promoOutcome: null
    };
  }
  const siteSettings = preloadedSiteSettings
    ? await preloadedSiteSettings
    : await loadSiteSettings(env, ctx);
  const promoCodesOn = siteSettings.enablePromoCodes !== false;
  const primaryRefuseCode = truncate(cleanDiscount || loyaltyCodes[0], 100);
  const refuse = (reason, message, code = primaryRefuseCode) => {
    throw new ClientError(message, 400, {
      promo: { code, applied: false, reason }
    });
  };
  if (cartHasGiftCard) {
    refuse("gift_card_purchase", PROMO_COPY.gift_card_purchase);
  } else if (!promoCodesOn) {
    refuse("disabled", PROMO_COPY.disabled);
  }

  const buildPromoMeta = (found, code) => {
    const couponObj = found.coupon && typeof found.coupon === "object" ? found.coupon : null;
    return {
      promoId: String(found.id),
      couponId: couponObj && couponObj.id ? String(couponObj.id) : null,
      code: truncate(code, 100),
      maxPromoRedemptions: Number(found.max_redemptions) || null,
      maxCouponRedemptions: couponObj ? Number(couponObj.max_redemptions) || null : null,
      stripePromoTimesRedeemed: Number(found.times_redeemed) || 0,
      stripeCouponTimesRedeemed: couponObj ? Number(couponObj.times_redeemed) || 0 : 0
    };
  };

  const seenPromoIds = new Set();
  const allPromoMetas = [];
  let marketingPromoDiscountCents = 0;
  let loyaltyRewardCount = 0;

  if (cleanDiscount) {
    const promoCode = truncate(cleanDiscount, 100);
    const found = await findPromotionCode(env, promoCode);
    if (found === null) {
      throw new ClientError(PROMO_COPY.unavailable, 503, {
        promo: { code: promoCode, applied: false, reason: "unavailable" }
      });
    }
    const verdict = found
      ? evaluatePromotion(found, totalCents)
      : { valid: false, reason: "unknown", error: PROMO_COPY.unknown };
    if (!verdict.valid) {
      throw new ClientError(verdict.error, 400, {
        promo: {
          code: promoCode,
          applied: false,
          reason: verdict.reason,
          ...(verdict.minimumAmountCents ? { minimumAmountCents: verdict.minimumAmountCents } : {})
        }
      });
    }
    if (await isPromoExhaustedInD1(env, found)) {
      refuse("expired", PROMO_COPY.expired, promoCode);
    }
    if (await isRewardPromoRevoked(env, found, logPrefix)) {
      refuse("expired", PROMO_COPY.expired, promoCode);
    }
    if (await welcomeCodeOwnerHasOrdered(env, found)) {
      refuse("rejected", PROMO_COPY.first_order_only, promoCode);
    }
    if (
      found.metadata &&
      found.metadata.purpose === "referral_friend" &&
      typeof expressEmail === "string" &&
      expressEmail.trim()
    ) {
      let expressNorm;
      try {
        expressNorm = normalizeEmail(expressEmail);
      } catch {
        expressNorm = "";
      }
      if (expressNorm) {
        const expressCanon = canonicalEmailForDedupe(expressNorm);
        const expressCanonHash = await hashEmail(expressCanon);
        if (
          found.metadata.referrer_email_hash &&
          expressCanonHash === String(found.metadata.referrer_email_hash)
        ) {
          refuse("rejected", PROMO_COPY.first_order_only, promoCode);
        }
        if (env && env.STATE_DB) {
          const expressHash = await hashEmail(expressNorm);
          if (
            (await hasReferredCanonical(env.STATE_DB, expressCanonHash)) ||
            (await hasPriorBuyerOrder(env.STATE_DB, {
              emailHash: expressHash,
              canonicalEmail: expressCanon
            }))
          ) {
            refuse("rejected", PROMO_COPY.first_order_only, promoCode);
          }
        }
      }
    }
    marketingPromoDiscountCents = Math.min(
      totalCents,
      Math.max(0, Number(verdict.estimatedDiscountCents) || 0)
    );
    seenPromoIds.add(String(found.id));
    allPromoMetas.push(buildPromoMeta(found, verdict.code || promoCode));
    if (isRewardPurpose(found)) loyaltyRewardCount++;
  }

  const remainingAfterMarketing = Math.max(0, totalCents - marketingPromoDiscountCents);
  let rawLoyaltyDiscountCents = 0;
  const loyaltyAppliedCodes = [];
  for (const rawRewardCode of loyaltyCodes) {
    const rewardCode = truncate(rawRewardCode, 100);
    if (cleanDiscount && rewardCode === truncate(cleanDiscount, 100)) continue;
    const found = await findPromotionCode(env, rewardCode);
    if (found === null) {
      throw new ClientError(PROMO_COPY.unavailable, 503, {
        promo: { code: rewardCode, applied: false, reason: "unavailable" }
      });
    }
    if (!found) {
      throw new ClientError(PROMO_COPY.unknown, 400, {
        promo: { code: rewardCode, applied: false, reason: "unknown" }
      });
    }
    if (seenPromoIds.has(String(found.id))) continue;
    if (!isRewardPurpose(found)) {
      throw new ClientError(
        "Only Alt-Points or referral reward codes can be stacked as loyalty rewards.",
        400,
        { promo: { code: rewardCode, applied: false, reason: "rejected" } }
      );
    }
    if (loyaltyRewardCount >= MAX_LOYALTY_REWARDS_PER_ORDER) {
      throw new ClientError(
        `You can apply up to ${MAX_LOYALTY_REWARDS_PER_ORDER} Alt-Points rewards per order.`,
        400,
        { promo: { code: rewardCode, applied: false, reason: "rejected" } }
      );
    }
    const remainingAfterPrior = remainingAfterMarketing - rawLoyaltyDiscountCents;
    if (remainingAfterPrior <= 0) {
      throw new ClientError(
        "Your order subtotal is already covered — remove extra Alt-Points rewards so they are not wasted.",
        400,
        { promo: { code: rewardCode, applied: false, reason: "rejected" } }
      );
    }
    const verdict = evaluatePromotion(found, remainingAfterMarketing);
    if (!verdict.valid) {
      throw new ClientError(verdict.error, 400, {
        promo: {
          code: rewardCode,
          applied: false,
          reason: verdict.reason,
          ...(verdict.minimumAmountCents ? { minimumAmountCents: verdict.minimumAmountCents } : {})
        }
      });
    }
    if (await isPromoExhaustedInD1(env, found)) {
      refuse("expired", PROMO_COPY.expired, rewardCode);
    }
    if (await isRewardPromoRevoked(env, found, logPrefix)) {
      refuse("expired", PROMO_COPY.expired, rewardCode);
    }
    seenPromoIds.add(String(found.id));
    loyaltyRewardCount++;
    const meta = buildPromoMeta(found, verdict.code || rewardCode);
    allPromoMetas.push(meta);
    loyaltyAppliedCodes.push(meta.code);
    rawLoyaltyDiscountCents += Math.max(0, Number(verdict.estimatedDiscountCents) || 0);
  }

  const loyaltyDiscountCents = Math.min(remainingAfterMarketing, rawLoyaltyDiscountCents);
  const promoDiscountCents = Math.min(
    totalCents,
    marketingPromoDiscountCents + loyaltyDiscountCents
  );

  const promoCodeMeta = allPromoMetas[0] || null;
  if (promoCodeMeta) {
    metadata.discount_code = promoCodeMeta.code;
    metadata.promo_id = promoCodeMeta.promoId;
    if (promoCodeMeta.couponId) {
      metadata.promo_coupon_id = promoCodeMeta.couponId;
    }
  }
  if (allPromoMetas.length > 0) {
    metadata.promo_redemption_ids = allPromoMetas.map((m) => m.promoId).join(",");
  }
  if (loyaltyAppliedCodes.length > 0) {
    metadata.loyalty_reward_codes = truncate(loyaltyAppliedCodes.join(","), 200);
  }
  const appliedPromotionCodeId = allPromoMetas.length === 1 ? allPromoMetas[0].promoId : null;
  const promoOutcome = promoCodeMeta
    ? {
        code: metadata.discount_code,
        applied: true,
        estimatedDiscountCents: promoDiscountCents,
        ...(loyaltyAppliedCodes.length > 0 ? { loyaltyRewardCodes: loyaltyAppliedCodes } : {})
      }
    : null;
  return {
    appliedPromotionCodeId,
    promoDiscountCents,
    marketingPromoDiscountCents,
    loyaltyDiscountCents,
    promoCodeMeta,
    allPromoMetas,
    promoOutcome
  };
}

export async function createEphemeralCheckoutCoupon(
  env,
  { amountOffCents, name, extraMetadata = {} }
) {
  return stripePost(env, "/coupons", {
    amount_off: String(amountOffCents),
    currency: "usd",
    duration: "once",
    max_redemptions: "1",
    name: truncate(name, 40),
    "metadata[applied_cents]": String(amountOffCents),
    ...extraMetadata
  });
}

export async function evaluateCheckoutGiftCards(
  env,
  body,
  metadata,
  rawGiftCardList,
  cartHasGiftCard,
  totalCents,
  promoDiscountCents,
  shippingCents,
  opts = {}
) {
  if (rawGiftCardList.length === 0) {
    return {
      appliedGiftCardDiscountCents: 0,
      gcGoodsAppliedCents: 0,
      gcShippingAppliedCents: 0,
      activeGiftCardRedemptions: [],
      appliedGiftCardCouponId: null
    };
  }
  const { allowReclaim = false, createEphemeralCoupon = false, promoCodeMeta = null } = opts;
  let appliedGiftCardCouponId = null;
  const activeGiftCardRedemptions = [];

  if (cartHasGiftCard) {
    throw new ClientError(
      "Gift cards cannot be used to buy another gift card. Remove the gift card code or check out separately.",
      400,
      { errorCode: "gift_card_purchase_conflict" }
    );
  }
  if (!env.GIFT_CARD_LEDGER) {
    if (createEphemeralCoupon) {
      console.error("checkout: GIFT_CARD_LEDGER binding is missing; refusing to apply a card");
    }
    throw new ClientError(
      "Gift cards are temporarily unavailable. Please try again shortly.",
      400,
      { errorCode: "gift_card_unavailable" }
    );
  }

  const uniqueCodes = [];
  const seenCodes = new Set();
  for (const rawCode of rawGiftCardList) {
    if (!isGiftCardCode(rawCode)) {
      throw new ClientError("That gift card code doesn't look right. Please check it.", 400, {
        errorCode: "gift_card_invalid_format"
      });
    }
    const normalized = normalizeCode(rawCode);
    if (!seenCodes.has(normalized)) {
      seenCodes.add(normalized);
      uniqueCodes.push(normalized);
    }
  }
  if (uniqueCodes.length > MAX_GIFT_CARDS_PER_ORDER) {
    throw new ClientError(
      `You can apply up to ${MAX_GIFT_CARDS_PER_ORDER} gift cards per order.`,
      400
    );
  }
  assertMetadataFits(metadata, 9);

  const remainingGoodsCents = Math.max(0, totalCents - promoDiscountCents);
  const maxCoverableCents = remainingGoodsCents + shippingCents;
  const evaluatedCards = [];
  let runningAvailable = 0;
  for (const code of uniqueCodes) {
    const ledger = giftCardLedger(env, code);
    let snapshot;
    try {
      snapshot = await ledger.getBalance();
    } catch (err) {
      if (err instanceof LedgerError) snapshot = null;
      else throw err;
    }
    let availableCents = snapshot && snapshot.issued ? snapshot.balanceCents : 0;
    const stillNeeded = Math.max(0, maxCoverableCents - runningAvailable);
    if (
      allowReclaim &&
      snapshot &&
      snapshot.issued &&
      snapshot.pendingCents > 0 &&
      availableCents < stillNeeded
    ) {
      availableCents = await reclaimUnpaidHolds(env, ledger, availableCents, priorSessionIds(body));
    }
    if (!(availableCents > 0)) {
      throw new ClientError(
        uniqueCodes.length === 1
          ? "That gift card has no balance left."
          : `Gift card ${ledger.code} has no balance left.`,
        400,
        uniqueCodes.length === 1 ? { errorCode: "gift_card_empty" } : undefined
      );
    }
    evaluatedCards.push({ code: ledger.code, availableCents });
    runningAvailable += availableCents;
  }

  let totalGcAppliedCents = Math.min(maxCoverableCents, runningAvailable);
  const dueAfterCardsCents = maxCoverableCents - totalGcAppliedCents;
  if (dueAfterCardsCents > 0 && dueAfterCardsCents < STRIPE_MIN_CHARGE_CENTS) {
    totalGcAppliedCents = Math.max(0, maxCoverableCents - STRIPE_MIN_CHARGE_CENTS);
  }
  const appliedGiftCardDiscountCents = totalGcAppliedCents;
  const gcGoodsAppliedCents = Math.min(remainingGoodsCents, totalGcAppliedCents);
  const gcShippingAppliedCents = totalGcAppliedCents - gcGoodsAppliedCents;

  let remGoods = gcGoodsAppliedCents;
  let remShip = gcShippingAppliedCents;
  for (const card of evaluatedCards) {
    const takeGoods = Math.min(card.availableCents, remGoods);
    remGoods -= takeGoods;
    const takeShip = Math.min(card.availableCents - takeGoods, remShip);
    remShip -= takeShip;
    const applied = takeGoods + takeShip;
    if (applied > 0) {
      activeGiftCardRedemptions.push({
        code: card.code,
        availableCents: card.availableCents,
        appliedCents: applied,
        goodsCents: takeGoods,
        shippingCents: takeShip
      });
    }
  }

  const combinedGoodsDiscountCents = promoDiscountCents + gcGoodsAppliedCents;
  if (
    createEphemeralCoupon &&
    activeGiftCardRedemptions.length > 0 &&
    combinedGoodsDiscountCents > 0
  ) {
    const couponName =
      promoDiscountCents > 0
        ? truncate(`Promo + Gift Card${activeGiftCardRedemptions.length > 1 ? "s" : ""}`, 40)
        : activeGiftCardRedemptions.length === 1
          ? `Gift Card (${activeGiftCardRedemptions[0].code})`
          : `Gift Cards (${activeGiftCardRedemptions.length})`;
    const ephemeralCoupon = await createEphemeralCheckoutCoupon(env, {
      amountOffCents: combinedGoodsDiscountCents,
      name: couponName,
      extraMetadata: { "metadata[gift_card_code]": activeGiftCardRedemptions[0].code }
    });
    if (!ephemeralCoupon || !ephemeralCoupon.id) {
      throw new Error("Stripe refused the gift-card coupon");
    }
    appliedGiftCardCouponId = ephemeralCoupon.id;
    metadata.gift_card_ephemeral_coupon_id = String(ephemeralCoupon.id);
  }

  if (activeGiftCardRedemptions.length > 0) {
    metadata.gift_card_redemptions = JSON.stringify(
      activeGiftCardRedemptions.map((r) => ({
        c: r.code,
        a: r.appliedCents,
        g: r.goodsCents,
        s: r.shippingCents
      }))
    );
    metadata.gift_card_redeemed_code = activeGiftCardRedemptions[0].code;
    metadata.gift_card_amount_applied_cents = String(appliedGiftCardDiscountCents);
    if (activeGiftCardRedemptions.length === 1) {
      metadata.gift_card_original_balance_cents = String(
        activeGiftCardRedemptions[0].availableCents
      );
    }
    if (gcShippingAppliedCents > 0) {
      metadata.gift_card_shipping_applied_cents = String(gcShippingAppliedCents);
    }
    if (createEphemeralCoupon && promoCodeMeta) {
      metadata.promo_discount_cents = String(promoDiscountCents);
    }
  }

  return {
    appliedGiftCardDiscountCents,
    gcGoodsAppliedCents,
    gcShippingAppliedCents,
    activeGiftCardRedemptions,
    appliedGiftCardCouponId
  };
}

export async function reserveCheckoutHoldsAndPromos(
  env,
  ctx,
  sessionId,
  checkoutHolds,
  promoCodeMeta,
  activeGiftCardRedemptions,
  opts = {}
) {
  const { isExpress = false, appliedGiftCardCouponId = null, forceReservePromos = false } = opts;
  const logPrefix = isExpress ? "express-checkout" : "checkout";
  const unwindTarget = () =>
    isExpress
      ? cancelPaymentIntent(env, sessionId).catch(() => {})
      : unwindRefusedSession(env, sessionId, appliedGiftCardCouponId);

  const held = await reserveForCheckout(env, sessionId, checkoutHolds);
  if (!held.ok) {
    await unwindTarget();
    if (held.uncounted) {
      throw new ClientError(
        TICKETS_UNCOUNTED_MESSAGE,
        503,
        isExpress ? undefined : { errorCode: "tickets_uncounted" }
      );
    }
    throw new ClientError(
      `Sold out: ${held.name}`,
      400,
      isExpress
        ? unavailableDetails(held.refusal)
        : {
            ...unavailableDetails(held.refusal),
            errorCode: "item_sold_out",
            errorParams: { item: String(held.name) }
          }
    );
  }

  let promoReservedInD1 = false;
  let promoAttemptedInD1 = false;
  const promoMetaList = Array.isArray(promoCodeMeta)
    ? promoCodeMeta.filter(Boolean)
    : promoCodeMeta
      ? [promoCodeMeta]
      : [];
  const hasStackedPromos = promoMetaList.length >= 2;
  if (promoMetaList.length > 0 && env && env.STATE_DB) {
    for (const promoMeta of promoMetaList) {
      const shouldReservePromo =
        forceReservePromos ||
        isExpress ||
        hasStackedPromos ||
        activeGiftCardRedemptions.length > 0 ||
        hasPromoRedemptionCap(promoMeta);
      if (!shouldReservePromo) continue;
      const promoHasCap = hasPromoRedemptionCap(promoMeta);
      let promoRes = { ok: true };
      let promoErrored = false;
      promoAttemptedInD1 = true;
      try {
        promoRes = await reservePromoRedemption(env.STATE_DB, { sessionId, ...promoMeta });
      } catch (promoErr) {
        promoErrored = true;
        console.error(`${logPrefix}: D1 promo_redemptions reserve failed:`, promoErr);
        if (promoHasCap) {
          promoRes = { ok: false, reason: "unavailable" };
        }
      }
      if (!promoRes.ok) {
        if (promoAttemptedInD1 || promoReservedInD1) {
          await releasePromoRedemption(env.STATE_DB, sessionId).catch(() => {});
        }
        await unwindTarget();
        try {
          await releaseInventoryForSession({ id: sessionId }, env, "promo-unwind");
        } catch (unwindErr) {
          if (!isExpress) {
            console.error(`Promo unwind: releasing inventory for ${sessionId} threw:`, unwindErr);
          }
        }
        if (promoRes.reason === "unavailable") {
          throw new ClientError(PROMO_COPY.unavailable, 503, {
            promo: { code: promoMeta.code, applied: false, reason: "unavailable" }
          });
        }
        throw new ClientError(PROMO_COPY.expired, 400, {
          promo: { code: promoMeta.code, applied: false, reason: "expired" }
        });
      }
      if (!promoErrored) {
        promoReservedInD1 = true;
      }
    }
  }

  if (activeGiftCardRedemptions.length > 0) {
    const orderedToReserve = activeGiftCardRedemptions
      .slice()
      .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    const reservedCards = [];
    let appliedGiftCardCode = orderedToReserve[0].code;
    try {
      for (const card of orderedToReserve) {
        appliedGiftCardCode = card.code;
        await giftCardLedger(env, card.code).reserve({
          sessionId,
          cents: card.appliedCents
        });
        reservedCards.push(card);
      }
    } catch (err) {
      const logUnwind = (what, unwindErr) => {
        if (!isExpress) console.error(`Gift card unwind: ${what} threw:`, unwindErr);
      };
      for (const prev of reservedCards) {
        try {
          await giftCardLedger(env, prev.code).release({
            sessionId,
            reason: "checkout_unwind"
          });
        } catch (unwindErr) {
          logUnwind(`releasing ${maskGiftCardCode(prev.code)} for ${sessionId}`, unwindErr);
        }
      }
      if ((promoAttemptedInD1 || promoReservedInD1) && env.STATE_DB) {
        try {
          await releasePromoRedemption(env.STATE_DB, sessionId);
        } catch (unwindErr) {
          logUnwind(`releasing D1 promo hold for ${sessionId}`, unwindErr);
        }
      }
      const couponId = appliedGiftCardCouponId;
      let couponDeleted = !couponId;
      let expired = isExpress;
      if (isExpress) {
        await cancelPaymentIntent(env, sessionId).catch(() => {});
      } else {
        if (couponId) {
          try {
            couponDeleted = await deleteCoupon(env, couponId);
          } catch (unwindErr) {
            logUnwind(`deleting coupon ${couponId}`, unwindErr);
          }
        }
        for (let attempt = 1; attempt <= 2 && !expired; attempt++) {
          try {
            expired = await expireSession(env, sessionId);
          } catch (unwindErr) {
            if (!isExpress) {
              console.error(
                `Gift card unwind: expiring session ${sessionId} threw (attempt ${attempt}):`,
                unwindErr
              );
            }
          }
        }
      }
      const session = { id: sessionId };
      try {
        await releaseInventoryForSession(session, env, "gift-card-unwind");
      } catch (unwindErr) {
        logUnwind(`releasing inventory for ${sessionId}`, unwindErr);
      }
      if (!isExpress && (!expired || !couponDeleted)) {
        console.error(
          `Gift card unwind incomplete for session ${session.id}: ` +
            `coupon ${couponId} ${couponDeleted ? "deleted" : "NOT deleted"}, ` +
            `session ${expired ? "expired" : "NOT expired after 2 attempts"}. ` +
            `Expire the session in the Stripe Dashboard so it cannot be paid.`
        );
        alertOwner(env, ctx, {
          key: `gift-card-unwind:${session.id}`,
          subject: "A gift-card checkout could not be cancelled -- expire it by hand",
          details: {
            "checkout session": session.id,
            "session expired": expired ? "yes" : "NO -- still payable at the discounted total",
            coupon: couponId,
            "coupon deleted": couponDeleted ? "yes" : "NO",
            "gift card": maskGiftCardCode(appliedGiftCardCode),
            "what to do":
              "Stripe Dashboard -> Payments -> Checkout Sessions -> open the session -> Expire; " +
              "then Products -> Coupons -> delete the coupon if it is still there"
          }
        });
      }
      if (!(err instanceof LedgerError)) throw err;
      if (!isExpress) {
        console.warn(
          `Gift card ${maskGiftCardCode(appliedGiftCardCode)} could not be held for ${sessionId}: ${err.code}`
        );
      }
      const conflictMsg =
        orderedToReserve.length === 1
          ? "That gift card balance changed; please re-apply it."
          : `Gift card ${appliedGiftCardCode} balance changed; please check and re-apply it.`;
      throw new ClientError(conflictMsg, 409, {
        errorCode: "gift_card_conflict",
        giftCardCode: appliedGiftCardCode
      });
    }
  }
}
