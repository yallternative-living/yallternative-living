/**
 * @fileoverview Stripe Subscribe-and-Save Checkout, orders subscription list,
 * and Stripe Billing Portal session routes.
 */

import { ClientError, bearerToken, clientIp, json, readJson, resolveSiteOrigin } from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { ensureSchema } from "../state/migrations.js";
import {
  findOwnedCustomerId,
  getOwnedSubscription,
  listSubscriptionsRawByEmailHash,
  toPublicSubscription,
  updateSubscriptionStatus
} from "../state/subscriptions.js";
import { hashEmail } from "../state/retention.js";
import { availableCounts } from "../state/inventory.js";
import { isOptionCounted, optionKey, unitFor, unitId } from "../state/stock-units.js";
import { availabilityForCheckout, holdsFromAllocation } from "./inventory.js";
import { deleteCoupon, stripeDelete, stripeGet, stripePost } from "./stripe.js";
import { resolveOrdersSessionEmail } from "./orders-session.js";
import { retentionConfig } from "./retention-emails.js";
import { loadSiteSettings } from "../state/site-data.js";
import {
  CUSTOM_BOX_ID,
  FLAT_SHIPPING_CENTS,
  GIFT_CARD_ID,
  SESSION_EXPIRES_SECONDS,
  STRIPE_MIN_CHARGE_CENTS,
  SUBSCRIBE_DEFAULT_DISCOUNT_PERCENT,
  SUBSCRIBE_INTERVALS,
  allocateStock,
  appendStripeProductMetadata,
  applyFreeGift,
  assertBundleMembersAvailable,
  buildBundleCompositeFields,
  buildCustomBoxCompositeFields,
  bundleMapOf,
  canonicalizeCompositeVariants,
  computeSubscriptionUnitCents,
  findEntry,
  findVariantOption,
  getVolumePricingRules,
  hasVariantOptions,
  isSubscribableProduct,
  isTaxEnabled,
  itemMatchesVolumeRule,
  loadCatalog,
  productMapOf,
  resolveBoxVariantChoices,
  resolveBundlePriceDollars,
  resolveBundleVariantChoices,
  resolveCustomBoxCents,
  resolveFreeShippingThresholdCents,
  resolveUnitAmountCents,
  unavailableDetails
} from "../checkout-internals.js";
import {
  MAX_GIFT_TEXT_LEN,
  applyGiftOptions,
  applyOrderNote,
  assertMetadataFits,
  createEphemeralCheckoutCoupon,
  evaluateCheckoutGiftCards,
  evaluateCheckoutPromo,
  extractPresentedGiftCards,
  extractRawGiftCardCodes,
  priorSessionIds,
  priorSessionTokensOf,
  reclaimPriorBrowserSessions,
  reserveCheckoutHoldsAndPromos,
  signReclaimToken,
  truncate
} from "./checkout-discounts.js";

export const SUBSCRIBE_CHECKOUT_RATE_LIMIT = { limit: 10, period: 60 };
export const SUBSCRIBE_MANAGE_RATE_LIMIT = { limit: 40, period: 60 };
const MAX_SUB_QTY = 10;
const MAX_PENDING_ADDONS = 5;
const MAX_ADDON_QTY = 5;
const INVOICE_ITEM_ID_RE = /^ii_[A-Za-z0-9_]{4,200}$/;
const NON_PHYSICAL_ADDON_CATEGORIES = new Set([
  "gift-cards",
  "workshops",
  "custom-boxes",
  "bundles"
]);
const MAX_SKIP_HORIZON_MS = 180 * 86400 * 1000;
const TAX_CODE_GOODS = "txcd_99999999";
const TAX_CODE_SHIPPING = "txcd_92010001";

async function enforceManageRateLimit(request, env, origin) {
  const lim = await checkRateLimit(env, `sub-manage:${clientIp(request)}`, {
    ...SUBSCRIBE_MANAGE_RATE_LIMIT,
    failOpen: true
  });
  if (!lim.success) {
    return json(
      { error: "Too many subscription updates. Please wait a moment." },
      429,
      origin,
      env
    );
  }
  return null;
}

async function requireOrdersSessionEmail(request, env) {
  const token = bearerToken(request);
  const cfg = retentionConfig(env);
  if (!token || !cfg || !cfg.signingSecret) return null;
  return resolveOrdersSessionEmail(env, cfg, token);
}

function appendLineItem(params, idx, item, taxEnabled = false) {
  params.append(`line_items[${idx}][price_data][currency]`, "usd");
  params.append(`line_items[${idx}][price_data][product_data][name]`, item.name);
  if (item.description) {
    params.append(
      `line_items[${idx}][price_data][product_data][description]`,
      truncate(item.description, 500)
    );
  }
  if (taxEnabled && item.unitCents > 0) {
    params.append(
      `line_items[${idx}][price_data][product_data][tax_code]`,
      item.kind === "shipping" ? TAX_CODE_SHIPPING : TAX_CODE_GOODS
    );
    params.append(`line_items[${idx}][price_data][tax_behavior]`, "exclusive");
  }
  params.append(`line_items[${idx}][price_data][unit_amount]`, String(item.unitCents));
  if (item.recurring) {
    params.append(`line_items[${idx}][price_data][recurring][interval]`, item.recurring.interval);
    params.append(
      `line_items[${idx}][price_data][recurring][interval_count]`,
      String(item.recurring.intervalCount)
    );
  }
  appendStripeProductMetadata(params, idx, item);
  params.append(`line_items[${idx}][quantity]`, String(item.qty));
}

async function handleMixedCartSubscribeCheckout(body, env, origin, ctx) {
  const rawItems = body.items;
  if (!Array.isArray(rawItems) || !rawItems.length || rawItems.length > 50) {
    throw new ClientError("Invalid cart items.", 400);
  }
  if (body.pickup === true || body.pickupMarket || body.pickup_market) {
    throw new ClientError(
      "Subscriptions ship directly and cannot be combined with local market pickup.",
      400
    );
  }
  if (rawItems.some((it) => it && String(it.id) === GIFT_CARD_ID)) {
    throw new ClientError(
      "Gift cards cannot be combined with Subscribe & Save. Please check out gift cards separately.",
      400
    );
  }
  const intervalKey = String(
    body.subscribeInterval || body.subscribe_interval || body.intervalKey || "every-30-days"
  ).trim();
  const spec = SUBSCRIBE_INTERVALS[intervalKey];
  if (!spec) throw new ClientError("Invalid delivery cadence.", 400);

  if (!rawItems.some((it) => it && it.subscribe === true)) {
    throw new ClientError("Select at least one Subscribe & Save item.", 400);
  }

  let appliedGiftCardCouponId = null;
  let sessionCreated = false;
  try {
    const hasPromoInput = Boolean(
      (typeof body.discount_code === "string" && body.discount_code.trim()) ||
      (typeof body.discountCode === "string" && body.discountCode.trim()) ||
      (Array.isArray(body.loyaltyRewardCodes) && body.loyaltyRewardCodes.length > 0) ||
      (Array.isArray(body.loyalty_reward_codes) && body.loyalty_reward_codes.length > 0)
    );
    const siteSettingsPromise = hasPromoInput ? loadSiteSettings(env, ctx) : null;

    await reclaimPriorBrowserSessions(
      env,
      priorSessionIds(body),
      priorSessionTokensOf(body),
      extractPresentedGiftCards(body)
    );

    const catalog = await loadCatalog(env, ctx);
    const liveCounts = await availabilityForCheckout(env, catalog);
    const productMap = productMapOf(catalog);
    const bundleMap = bundleMapOf(catalog);
    const allocationItems = [];
    const validatedItems = [];
    const stripeLines = [];
    const subItems = [];
    const metaItems = [];
    let physicalSubtotalCents = 0;

    for (const raw of rawItems) {
      if (!raw || typeof raw !== "object" || !raw.id) {
        throw new ClientError("Invalid cart item.", 400);
      }
      const id = String(raw.id).trim();
      const qty = Math.max(1, Math.min(MAX_SUB_QTY, parseInt(raw.qty, 10) || 1));
      const isSub = raw.subscribe === true;
      const variantLabel = String(raw.variant || raw.variantLabel || "").trim();

      if (id === CUSTOM_BOX_ID) {
        if (isSub) {
          throw new ClientError("Custom boxes are not eligible for Subscribe & Save.", 400);
        }
        const boxIds = Array.isArray(raw.boxProductIds) ? raw.boxProductIds.map(String) : [];
        const boxCents = resolveCustomBoxCents(catalog, boxIds, liveCounts, raw.bundleVariants);
        if (!(boxCents > 0)) {
          throw new ClientError("Custom box contents are unavailable.", 400);
        }
        const boxChoices = resolveBoxVariantChoices(catalog, boxIds, raw.bundleVariants);
        const canonicalBoxVariants = canonicalizeCompositeVariants(boxChoices);
        allocationItems.push({
          id: CUSTOM_BOX_ID,
          qty,
          boxProductIds: boxIds,
          bundleVariants: canonicalBoxVariants || raw.bundleVariants
        });
        validatedItems.push({ kind: "custom-box", qty, boxIds, boxCents, boxChoices });
        continue;
      }

      const entry = findEntry(catalog, id);
      if (!entry) throw new ClientError("Unknown item in cart.", 400);

      const isBundle = Boolean(
        entry.kind === "bundle" ||
        Array.isArray(entry.items) ||
        id.startsWith("bundle-") ||
        (!productMap.has(id) && bundleMap.has(entry.id))
      );
      if (isBundle) {
        if (isSub) {
          throw new ClientError("Bundles are not eligible for Subscribe & Save.", 400);
        }
        if (entry.comingSoon) {
          throw new ClientError(`Not available yet: ${entry.name || id}`, 400, {
            ...unavailableDetails({ id, reason: "coming_soon" }),
            errorCode: "item_coming_soon",
            errorParams: { item: String(entry.name || id) }
          });
        }
        if (entry.inStock === false) {
          throw new ClientError(`Sold out: ${entry.name || id}`, 400, {
            ...unavailableDetails({ id, reason: "sold_out" }),
            errorCode: "item_sold_out",
            errorParams: { item: String(entry.name || id) }
          });
        }
        assertBundleMembersAvailable(catalog, entry, id, liveCounts);
        const bundleChoices = resolveBundleVariantChoices(catalog, entry, raw.bundleVariants, id);
        const dollars = resolveBundlePriceDollars(catalog, entry, bundleChoices);
        if (dollars === null || !Number.isFinite(dollars) || !(dollars > 0)) {
          throw new ClientError(`Product not purchasable: ${id}`, 400, {
            errorCode: "product_not_purchasable",
            errorParams: { item: String(id) }
          });
        }
        const unitCents = Math.round(dollars * 100);
        if (unitCents < STRIPE_MIN_CHARGE_CENTS) {
          throw new ClientError(`Product not purchasable: ${id}`, 400, {
            errorCode: "product_not_purchasable",
            errorParams: { item: String(entry.name || id) }
          });
        }
        const bName = String(entry.name || id);
        const canonicalBundleVariants = canonicalizeCompositeVariants(bundleChoices);
        allocationItems.push({
          id,
          qty,
          bundleVariants: canonicalBundleVariants || raw.bundleVariants
        });
        validatedItems.push({ kind: "bundle", id, name: bName, unitCents, qty, bundleChoices });
        continue;
      }

      const product = entry;
      if (product.isGiftCard || product.category === "gift-cards") {
        throw new ClientError(
          "Subscriptions cannot be combined with gift cards in the same checkout.",
          400
        );
      }
      if (product.isTicket === true) {
        throw new ClientError(
          "Workshop tickets cannot be combined with Subscribe & Save. Please check out tickets separately.",
          400
        );
      }
      if (product.comingSoon || product.inStock === false) {
        throw new ClientError("An item in your cart is currently unavailable.", 409, {
          errorCode: "sold_out"
        });
      }
      if (isSub && !isSubscribableProduct(product)) {
        throw new ClientError("This item is not eligible for Subscribe & Save.", 400);
      }

      let opt = null;
      if (Array.isArray(product.variants?.options) && product.variants.options.length) {
        opt = variantLabel ? findVariantOption(product, variantLabel) : product.variants.options[0];
        if (!opt || opt.soldOut || opt.inStock === false || opt.stock === 0) {
          throw new ClientError("Selected option is out of stock.", 409, { errorCode: "sold_out" });
        }
      }

      const chosenLabel = opt ? String(opt.label || "") : "";
      allocationItems.push({
        id: product.id,
        qty,
        ...(chosenLabel ? { variant: chosenLabel } : {})
      });
      validatedItems.push({ kind: "product", product, opt, chosenLabel, qty, isSub });
    }

    const allocation = allocateStock(allocationItems, catalog, liveCounts);
    for (let i = 0; i < allocationItems.length; i++) {
      if (allocation[i].qty < allocationItems[i].qty) {
        throw new ClientError(
          "Not enough small-batch stock left to start that subscription.",
          409,
          {
            errorCode: "sold_out"
          }
        );
      }
    }
    const holds = holdsFromAllocation(allocationItems, allocation, CUSTOM_BOX_ID);

    const volumeRules = getVolumePricingRules(catalog);
    const ruleCounts = new Map();
    for (const rule of volumeRules) {
      const count = allocationItems.reduce((sum, item, idx) => {
        if (itemMatchesVolumeRule(item, rule, catalog)) {
          return sum + allocation[idx].qty;
        }
        return sum;
      }, 0);
      ruleCounts.set(rule.id || rule.name || rule.category, count);
    }

    const metadata = {};
    let boxLineIndex = 0;
    let bundleLineIndex = 0;

    for (const item of validatedItems) {
      if (item.kind === "custom-box") {
        boxLineIndex += 1;
        const boxComposite = buildCustomBoxCompositeFields({
          productIds: item.boxIds,
          productMap,
          boxChoices: item.boxChoices,
          lineIndex: boxLineIndex,
          maxTextLen: MAX_GIFT_TEXT_LEN
        });
        Object.assign(metadata, boxComposite.metadata);
        stripeLines.push({
          name: boxComposite.name,
          description: boxComposite.description,
          unitCents: item.boxCents,
          qty: item.qty,
          productId: CUSTOM_BOX_ID,
          kind: "custom-box",
          boxProductIds: boxComposite.boxProductIds,
          ...(boxComposite.bundleVariants ? { bundleVariants: boxComposite.bundleVariants } : {})
        });
        metaItems.push({
          id: CUSTOM_BOX_ID,
          n: "Build-Your-Own Box",
          q: item.qty,
          a: item.boxCents,
          v: "",
          k: "custom-box",
          boxProductIds: boxComposite.boxProductIds,
          ...(boxComposite.bundleVariants ? { bundleVariants: boxComposite.bundleVariants } : {})
        });
        physicalSubtotalCents += item.boxCents * item.qty;
        continue;
      }

      if (item.kind === "bundle") {
        const hasChoices = Array.isArray(item.bundleChoices) && item.bundleChoices.length > 0;
        if (hasChoices) bundleLineIndex += 1;
        const bundleComposite = buildBundleCompositeFields({
          bundleName: item.name,
          bundleChoices: item.bundleChoices,
          lineIndex: bundleLineIndex,
          maxTextLen: MAX_GIFT_TEXT_LEN
        });
        Object.assign(metadata, bundleComposite.metadata);
        stripeLines.push({
          name: item.name,
          description: bundleComposite.description,
          unitCents: item.unitCents,
          qty: item.qty,
          productId: item.id,
          kind: bundleComposite.kind,
          ...(bundleComposite.bundleVariants
            ? { bundleVariants: bundleComposite.bundleVariants }
            : {})
        });
        metaItems.push({
          id: item.id,
          n: item.name.slice(0, 80),
          q: item.qty,
          a: item.unitCents,
          v: "",
          k: bundleComposite.kind,
          ...(bundleComposite.bundleVariants
            ? { bundleVariants: bundleComposite.bundleVariants }
            : {})
        });
        physicalSubtotalCents += item.unitCents * item.qty;
        continue;
      }

      const { product, opt, chosenLabel, qty, isSub } = item;
      let unitCents;
      if (isSub) {
        const basePrice = Number(product.price) || 0;
        const delta = opt && typeof opt.priceDelta === "number" ? opt.priceDelta : 0;
        unitCents = computeSubscriptionUnitCents(
          basePrice,
          delta,
          SUBSCRIBE_DEFAULT_DISCOUNT_PERCENT
        );
      } else {
        unitCents = resolveUnitAmountCents(catalog, product, chosenLabel, false, ruleCounts);
        if (unitCents === null || unitCents < STRIPE_MIN_CHARGE_CENTS) {
          throw new ClientError(`Product not purchasable: ${product.id}`, 400, {
            errorCode: "product_not_purchasable",
            errorParams: { item: String(product.name || product.id) }
          });
        }
      }

      const displayName = `${product.name || product.id}${chosenLabel ? ` (${chosenLabel})` : ""}${
        isSub ? ` — ${spec.label}` : ""
      }`;

      stripeLines.push({
        name: displayName,
        unitCents,
        qty,
        productId: product.id,
        variantLabel: chosenLabel,
        kind: isSub ? "subscription" : "product",
        recurring: isSub ? spec : null
      });
      metaItems.push({
        id: product.id,
        n: String(product.name || product.id).slice(0, 80),
        q: qty,
        a: unitCents,
        v: chosenLabel.slice(0, 60),
        k: isSub ? "subscription" : "product"
      });
      if (isSub) {
        subItems.push({
          id: product.id,
          name: String(product.name || product.id),
          variant: chosenLabel,
          qty,
          unitCents
        });
      }
      physicalSubtotalCents += unitCents * qty;
    }

    const hasPhysicalItems = physicalSubtotalCents > 0;
    const freeShipThresholdCents = resolveFreeShippingThresholdCents(catalog);
    const shippingCents =
      hasPhysicalItems &&
      !(freeShipThresholdCents > 0 && physicalSubtotalCents >= freeShipThresholdCents)
        ? FLAT_SHIPPING_CENTS
        : 0;

    // Normalize optional `freeGift` object shorthand alongside `freeGiftId` / `freeGiftOptOut`.
    const freeGiftBody =
      body.freeGift && typeof body.freeGift === "object"
        ? {
            ...body,
            ...(body.freeGift.optOut ? { freeGiftOptOut: true } : {}),
            ...(body.freeGift.id ? { freeGiftId: body.freeGift.id } : {})
          }
        : body;
    const extraOneTimeLines = [];
    applyFreeGift(
      freeGiftBody,
      catalog,
      physicalSubtotalCents,
      metadata,
      extraOneTimeLines,
      liveCounts
    );
    for (const fgLine of extraOneTimeLines) {
      stripeLines.push({
        name: fgLine.name,
        description: fgLine.description || null,
        unitCents: fgLine.unitAmount || 0,
        qty: fgLine.qty || 1,
        kind: "free-gift"
      });
      metaItems.push({
        id: fgLine.productId || "free-gift",
        n: String(fgLine.name || "Free Gift").slice(0, 80),
        q: fgLine.qty || 1,
        a: fgLine.unitAmount || 0,
        v: "",
        k: "free-gift"
      });
    }

    const giftWrapBody =
      (body.giftWrap === true ||
        body.giftWrap === "true" ||
        body.gift_wrap === true ||
        body.gift_wrap === "true") &&
      body.isGiftOrder === undefined &&
      body.is_gift_order === undefined
        ? { ...body, isGiftOrder: true }
        : body;
    const giftOptionLines = [];
    const giftWrapCents = applyGiftOptions(
      giftWrapBody,
      hasPhysicalItems,
      catalog,
      metadata,
      giftOptionLines,
      true
    );
    for (const gwLine of giftOptionLines) {
      stripeLines.push({
        name: gwLine.name,
        description: gwLine.description || null,
        unitCents: gwLine.unitAmount || 0,
        qty: gwLine.qty || 1,
        kind: "gift-wrap"
      });
      metaItems.push({
        id: "gift-wrap",
        n: String(gwLine.name || "Gift wrapping").slice(0, 80),
        q: gwLine.qty || 1,
        a: gwLine.unitAmount || 0,
        v: "",
        k: "gift-wrap"
      });
    }

    const goodsTotalCents = physicalSubtotalCents + giftWrapCents;
    const rawGiftCardList = extractRawGiftCardCodes(body);

    const {
      promoDiscountCents,
      marketingPromoDiscountCents,
      loyaltyDiscountCents,
      promoCodeMeta,
      allPromoMetas,
      promoOutcome
    } = await evaluateCheckoutPromo(env, ctx, body, metadata, goodsTotalCents, false, {
      logPrefix: "subscribe-checkout",
      preloadedSiteSettings: siteSettingsPromise
    });

    const gcResult = await evaluateCheckoutGiftCards(
      env,
      body,
      metadata,
      rawGiftCardList,
      false,
      goodsTotalCents,
      promoDiscountCents,
      shippingCents,
      { allowReclaim: true, createEphemeralCoupon: true, promoCodeMeta }
    );
    const { gcShippingAppliedCents, activeGiftCardRedemptions } = gcResult;
    appliedGiftCardCouponId = gcResult.appliedGiftCardCouponId;

    // In mode=subscription, ALWAYS fold any single or stacked promo/loyalty
    // discount into one `duration: "once"` ephemeral coupon so renewals bill
    // at the 10% Subscribe & Save price without carrying one-time codes onto
    // future invoices (FTC 16 CFR 465 compliance).
    if (!appliedGiftCardCouponId && allPromoMetas.length > 0 && promoDiscountCents > 0) {
      const dueBeforeCap = Math.max(0, goodsTotalCents - promoDiscountCents) + shippingCents;
      const foldedDiscountCents =
        dueBeforeCap > 0 && dueBeforeCap < STRIPE_MIN_CHARGE_CENTS
          ? Math.max(0, goodsTotalCents + shippingCents - STRIPE_MIN_CHARGE_CENTS)
          : promoDiscountCents;
      if (foldedDiscountCents > 0) {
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
        if (!ephemeralCoupon || !ephemeralCoupon.id) {
          throw new Error("Stripe refused the subscription first-order discount coupon");
        }
        appliedGiftCardCouponId = ephemeralCoupon.id;
        metadata.gift_card_ephemeral_coupon_id = String(ephemeralCoupon.id);
        metadata.promo_discount_cents = String(foldedDiscountCents);
      }
    }

    if (allPromoMetas.length > 0) {
      metadata.promo_via = "ephemeral_coupon";
    }

    if (shippingCents > 0) {
      const effectiveShippingCents = Math.max(0, shippingCents - gcShippingAppliedCents);
      const shippingName =
        gcShippingAppliedCents >= shippingCents
          ? "Flat-rate tracked shipping (covered by gift card)"
          : gcShippingAppliedCents > 0
            ? "Flat-rate tracked shipping (partially covered by gift card)"
            : "Flat-rate tracked shipping";
      stripeLines.push({
        name: shippingName,
        unitCents: effectiveShippingCents,
        qty: 1,
        kind: "shipping"
      });
    }

    const firstSub = subItems[0];
    const recurringTotalCents = subItems.reduce((s, it) => s + it.unitCents * it.qty, 0);
    const summaryName =
      subItems.length === 1 ? firstSub.name : `${firstSub.name} + ${subItems.length - 1} more`;
    const compactSubItems = JSON.stringify(
      subItems.map((s) => ({ id: s.id, q: s.qty, ...(s.variant ? { v: s.variant } : {}) }))
    );
    const compactAllItems = JSON.stringify(metaItems);

    const subMeta = {
      yl_product_id: firstSub.id,
      yl_product_name: summaryName.slice(0, 200),
      yl_variant_label: firstSub.variant,
      yl_interval_key: intervalKey,
      yl_quantity: String(
        subItems.length === 1 ? firstSub.qty : subItems.reduce((s, i) => s + i.qty, 0)
      ),
      yl_unit_amount_cents: String(
        subItems.length === 1 ? firstSub.unitCents : recurringTotalCents
      ),
      yl_discount_percent: String(SUBSCRIBE_DEFAULT_DISCOUNT_PERCENT),
      yl_mixed_cart: "1"
    };
    if (compactSubItems.length <= 490) subMeta.yl_subscribe_items = compactSubItems;
    for (const [k, v] of Object.entries(subMeta)) {
      metadata[k] = v;
    }
    if (compactAllItems.length <= 490) {
      metadata.yl_items = compactAllItems;
    }

    applyOrderNote(body, hasPhysicalItems, metadata);
    assertMetadataFits(metadata);

    const taxEnabled = await isTaxEnabled(env, ctx).catch(() => false);
    const siteOrigin = resolveSiteOrigin(env);
    const params = new URLSearchParams();
    params.append("mode", "subscription");
    if (taxEnabled) {
      params.append("automatic_tax[enabled]", "true");
    }
    params.append("consent_collection[terms_of_service]", "required");
    params.append(
      "custom_text[terms_of_service_acceptance][message]",
      `I agree to the [Terms of Service & Policies](${siteOrigin}/policies.html).`
    );
    stripeLines.forEach((li, idx) => appendLineItem(params, idx, li, taxEnabled));
    params.append("shipping_address_collection[allowed_countries][0]", "US");
    if (appliedGiftCardCouponId) {
      params.append("discounts[0][coupon]", appliedGiftCardCouponId);
    }
    for (const [k, v] of Object.entries(metadata)) {
      params.append(`metadata[${k}]`, v);
    }
    for (const [k, v] of Object.entries(subMeta)) {
      params.append(`subscription_data[metadata][${k}]`, v);
    }
    params.append(
      "success_url",
      `${siteOrigin}/thank-you.html?session_id={CHECKOUT_SESSION_ID}&subscription=1`
    );
    params.append("cancel_url", `${siteOrigin}/shop.html`);
    params.append("expires_at", String(Math.floor(Date.now() / 1000) + SESSION_EXPIRES_SECONDS));
    if (body.locale === "es") params.append("locale", "es-419");

    const session = await stripePost(env, "/checkout/sessions", params);
    if (!session || !session.url) {
      if (appliedGiftCardCouponId) {
        await deleteCoupon(env, appliedGiftCardCouponId).catch(() => {});
      }
      return json({ error: "Could not start subscription checkout." }, 502, origin, env);
    }
    sessionCreated = true;

    await reserveCheckoutHoldsAndPromos(
      env,
      ctx,
      session.id,
      holds,
      allPromoMetas,
      activeGiftCardRedemptions,
      { appliedGiftCardCouponId, forceReservePromos: true }
    );

    const sessionReclaimToken = await signReclaimToken(env, session.id);
    return json(
      {
        ok: true,
        url: session.url,
        sessionId: session.id,
        ...(sessionReclaimToken ? { reclaimToken: sessionReclaimToken } : {}),
        ...(promoOutcome ? { promo: promoOutcome } : {})
      },
      200,
      origin,
      env
    );
  } catch (err) {
    if (appliedGiftCardCouponId && !sessionCreated) {
      await deleteCoupon(env, appliedGiftCardCouponId).catch(() => {});
    }
    throw err;
  }
}

export async function handleSubscribeCheckout(request, env, origin, ctx) {
  const lim = await checkRateLimit(env, `subscribe:${clientIp(request)}`, {
    ...SUBSCRIBE_CHECKOUT_RATE_LIMIT,
    failOpen: true
  });
  if (!lim.success) {
    return json({ error: "Too many checkout attempts. Please wait a moment." }, 429, origin, env);
  }
  const body = await readJson(request, "Invalid subscription request.");
  if (Array.isArray(body && body.items)) {
    return handleMixedCartSubscribeCheckout(body, env, origin, ctx);
  }
  const productId = String((body && body.productId) || "").trim();
  const variantLabel = String((body && body.variantLabel) || "").trim();
  const qty = Math.max(1, Math.min(MAX_SUB_QTY, parseInt(body && body.qty, 10) || 1));
  const normalizedBody = {
    ...(body && typeof body === "object" ? body : {}),
    items: [
      {
        id: productId,
        qty,
        ...(variantLabel ? { variant: variantLabel } : {}),
        subscribe: true
      }
    ]
  };
  return handleMixedCartSubscribeCheckout(normalizedBody, env, origin, ctx);
}

function mapPendingAddonItem(item) {
  if (!item || typeof item !== "object") return null;
  const md = (item.metadata && typeof item.metadata === "object" && item.metadata) || {};
  if (String(md.yl_addon || "") !== "1") return null;
  const qty = Math.max(1, Math.floor(Number(item.quantity || md.yl_quantity || 1)) || 1);
  const amountCents = Math.max(0, Math.round(Number(item.amount) || 0));
  const unitAmountCents =
    Math.max(0, Math.round(Number(item.unit_amount || md.yl_unit_amount_cents) || 0)) ||
    Math.round(amountCents / qty);
  const rawName = String(md.yl_product_name || "").trim();
  const fallbackDesc = String(item.description || "")
    .replace(/\s+[—-]\s+One-time add-on$/i, "")
    .trim();
  return {
    invoiceItemId: String(item.id || ""),
    productId: String(md.yl_product_id || "").trim(),
    productName: rawName || fallbackDesc || "One-time add-on",
    variantLabel: String(md.yl_variant_label || "").trim(),
    quantity: qty,
    unitAmountCents,
    amountCents: amountCents || unitAmountCents * qty
  };
}

function addonBelongsToSubscription(item, subscriptionId) {
  if (!item || !subscriptionId) return false;
  const itemSub =
    typeof item.subscription === "string"
      ? item.subscription
      : (item.subscription && item.subscription.id) || "";
  const mdSub =
    item.metadata && typeof item.metadata === "object"
      ? String(item.metadata.yl_subscription_id || "")
      : "";
  return itemSub === subscriptionId || mdSub === subscriptionId;
}

async function fetchPendingInvoiceItemsByCustomer(env, customerId) {
  if (!customerId || !env || !env.STRIPE_SECRET_KEY) return [];
  const res = await stripeGet(
    env,
    `/invoiceitems?customer=${encodeURIComponent(customerId)}&pending=true&limit=50`
  );
  return res && Array.isArray(res.data) ? res.data : [];
}

async function listPendingAddonsForSubscription(env, sub) {
  if (
    !sub ||
    !sub.customerId ||
    sub.status !== "active" ||
    sub.cancelAtPeriodEnd ||
    !env ||
    !env.STRIPE_SECRET_KEY
  ) {
    return [];
  }
  const rawItems = await fetchPendingInvoiceItemsByCustomer(env, sub.customerId);
  return rawItems
    .filter((it) => it && !it.invoice && addonBelongsToSubscription(it, sub.subscriptionId))
    .map(mapPendingAddonItem)
    .filter(Boolean);
}

const MULTI_ITEM_NAME_RE = /(?:\(\+\d+\s+more\)|\s+\+\s+\d+\s+more\b)/i;
const SUB_ITEM_ID_RE = /^si_[A-Za-z0-9_]{4,200}$/;

function isMultiItemSummary(sub) {
  return Boolean(sub && MULTI_ITEM_NAME_RE.test(String(sub.productName || "")));
}

function serializeSubscribeItemsMetadata(entries) {
  if (!Array.isArray(entries) || !entries.length) return "";
  const compact = JSON.stringify(
    entries
      .filter((it) => it && it.productId)
      .map((it) => ({
        id: it.productId,
        q: Math.max(1, Math.min(MAX_SUB_QTY, Math.floor(Number(it.qty) || 1))),
        ...(it.variantLabel ? { v: it.variantLabel } : {})
      }))
  );
  return compact.length <= 490 ? compact : "";
}

function buildHydratedSubItems(live, sub, catalog) {
  const stripeItems = live && live.items && Array.isArray(live.items.data) ? live.items.data : [];
  if (!stripeItems.length) return [];
  const liveMeta =
    (live && live.metadata && typeof live.metadata === "object" && live.metadata) || {};
  const parsedMeta = parseSubscribeItemsMetadata(liveMeta.yl_subscribe_items).items;
  const fallbackFirstName = String((sub && sub.productName) || "")
    .replace(/\s*(?:\(\+\d+\s+more\)|\+\s+\d+\s+more)$/i, "")
    .trim();
  const out = [];
  for (let i = 0; i < stripeItems.length; i++) {
    const si = stripeItems[i];
    const stripeItemId = si && si.id ? String(si.id).trim() : "";
    if (!stripeItemId) continue;
    const metaItem = parsedMeta[i] || null;
    const prodObj =
      si && si.price && si.price.product && typeof si.price.product === "object"
        ? si.price.product
        : null;
    const productId =
      (metaItem && metaItem.productId) ||
      String(
        (prodObj && prodObj.metadata && prodObj.metadata.yl_product_id) ||
          (si && si.metadata && si.metadata.yl_product_id) ||
          (i === 0 && sub ? sub.productId : "") ||
          ""
      ).trim();
    const entry = catalog && productId ? findEntry(catalog, productId) : null;
    const variantLabel = String(
      (metaItem && metaItem.variantLabel) ||
        (prodObj && prodObj.metadata && prodObj.metadata.yl_variant_label) ||
        (i === 0 && sub ? sub.variantLabel : "") ||
        ""
    ).trim();
    const quantity = Math.max(
      1,
      Math.min(
        MAX_SUB_QTY,
        Math.floor(Number((si && si.quantity) || (metaItem && metaItem.qty) || 1)) || 1
      )
    );
    const liveUnit = si && si.price ? Number(si.price.unit_amount) : NaN;
    let unitAmountCents = Number.isFinite(liveUnit) && liveUnit > 0 ? Math.round(liveUnit) : 0;
    if (!unitAmountCents && entry) {
      const opt = variantLabel ? findVariantOption(entry, variantLabel) : null;
      unitAmountCents = computeSubscriptionUnitCents(
        entry.price,
        (opt && opt.priceDelta) || 0,
        SUBSCRIBE_DEFAULT_DISCOUNT_PERCENT
      );
    }
    const productName =
      (entry && entry.name) ||
      (prodObj && prodObj.name ? String(prodObj.name).trim() : "") ||
      (i === 0 ? fallbackFirstName : "") ||
      productId ||
      "Recurring item";
    out.push({
      stripeItemId,
      productId,
      productName,
      variantLabel,
      quantity,
      unitAmountCents
    });
  }
  return out;
}

function resolveSubscriptionItemTarget(
  items,
  parsedSubItems,
  requestedItemId,
  conflictMessage,
  origin,
  env
) {
  if (requestedItemId) {
    if (!SUB_ITEM_ID_RE.test(requestedItemId)) {
      throw new ClientError("Invalid subscription item.", 400);
    }
    const targetIndex = items.findIndex(
      (it) => it && String(it.id || "").trim() === requestedItemId
    );
    if (targetIndex < 0) {
      return { response: json({ error: "Subscription item not found." }, 404, origin, env) };
    }
    return { targetIndex, targetItem: items[targetIndex], itemId: requestedItemId };
  }
  if (items.length > 1 || parsedSubItems.rawCount > 1) {
    return { response: json({ error: conflictMessage }, 409, origin, env) };
  }
  const item0 = items[0] || null;
  const itemId = item0 && item0.id ? String(item0.id).trim() : "";
  return { targetIndex: 0, targetItem: item0, itemId };
}

function alignSubscribeMetaItems(items, parsedSubItems, sub, liveMeta) {
  return items.map((si, idx) => {
    const m = parsedSubItems.items[idx] || null;
    const prodObj =
      si && si.price && si.price.product && typeof si.price.product === "object"
        ? si.price.product
        : null;
    const productId = String(
      (m && m.productId) ||
        (prodObj && prodObj.metadata && prodObj.metadata.yl_product_id) ||
        (idx === 0 ? sub.productId || liveMeta.yl_product_id || "" : "")
    ).trim();
    const variantLabel = String(
      (m && m.variantLabel) ||
        (prodObj && prodObj.metadata && prodObj.metadata.yl_variant_label) ||
        (idx === 0 ? sub.variantLabel || liveMeta.yl_variant_label || "" : "")
    ).trim();
    const qty = Math.max(
      1,
      Math.min(MAX_SUB_QTY, Math.floor(Number((si && si.quantity) || (m && m.qty) || 1)) || 1)
    );
    return { productId, qty, variantLabel };
  });
}

export async function handleOrdersSubscriptionsGet(request, env, origin, ctx = null) {
  const email = await requireOrdersSessionEmail(request, env);
  if (!email) return json({ error: "Unauthorized" }, 401, origin, env);
  if (!env.STATE_DB)
    return json({ ok: true, subscriptions: [], canOpenBillingPortal: false }, 200, origin, env);
  await ensureSchema(env.STATE_DB);
  const emailHash = await hashEmail(email);
  const rawSubs = await listSubscriptionsRawByEmailHash(env.STATE_DB, emailHash, 25);
  const activeCustomerIds = [
    ...new Set(
      rawSubs
        .filter((s) => s && s.status === "active" && !s.cancelAtPeriodEnd && s.customerId)
        .map((s) => s.customerId)
    )
  ];
  const activeMultiSubs = rawSubs.filter(
    (s) => s && s.status === "active" && !s.cancelAtPeriodEnd && isMultiItemSummary(s)
  );
  const pendingByCustomer = new Map();
  const liveBySubId = new Map();
  let catalog = null;
  if (env.STRIPE_SECRET_KEY && (activeCustomerIds.length || activeMultiSubs.length)) {
    const tasks = activeCustomerIds.map(async (cid) => {
      const items = await fetchPendingInvoiceItemsByCustomer(env, cid).catch(() => []);
      pendingByCustomer.set(cid, items);
    });
    if (activeMultiSubs.length) {
      tasks.push(
        loadCatalog(env, ctx)
          .then((c) => {
            catalog = c;
          })
          .catch(() => {})
      );
      for (const s of activeMultiSubs) {
        tasks.push(
          stripeGet(env, `/subscriptions/${encodeURIComponent(s.subscriptionId)}`)
            .then((live) => {
              if (live) liveBySubId.set(s.subscriptionId, live);
            })
            .catch(() => {})
        );
      }
    }
    await Promise.all(tasks);
  }
  const subscriptions = rawSubs.map((s) => {
    const isActive = s.status === "active" && !s.cancelAtPeriodEnd;
    const rawItems = isActive && s.customerId ? pendingByCustomer.get(s.customerId) || [] : [];
    const pendingAddons = rawItems
      .filter((it) => it && !it.invoice && addonBelongsToSubscription(it, s.subscriptionId))
      .map(mapPendingAddonItem)
      .filter(Boolean);
    const live = isActive ? liveBySubId.get(s.subscriptionId) : null;
    const hydratedItems = live ? buildHydratedSubItems(live, s, catalog) : [];
    return toPublicSubscription({
      ...s,
      pendingAddons,
      ...(hydratedItems.length ? { items: hydratedItems } : {})
    });
  });
  return json(
    { ok: true, subscriptions, canOpenBillingPortal: subscriptions.length > 0 },
    200,
    origin,
    env
  );
}

export async function handleOrdersBillingPortal(request, env, origin) {
  const limited = await enforceManageRateLimit(request, env, origin);
  if (limited) return limited;
  const email = await requireOrdersSessionEmail(request, env);
  if (!email) return json({ error: "Unauthorized" }, 401, origin, env);
  if (!env.STATE_DB) return json({ error: "STATE_DB unavailable" }, 503, origin, env);
  await ensureSchema(env.STATE_DB);
  const emailHash = await hashEmail(email);
  const customerId = await findOwnedCustomerId(env.STATE_DB, emailHash);
  if (!customerId) {
    return json({ error: "No active subscription billing profile found." }, 404, origin, env);
  }
  const siteOrigin = resolveSiteOrigin(env);
  const params = new URLSearchParams();
  params.append("customer", customerId);
  params.append("return_url", `${siteOrigin}/orders.html`);
  const portal = await stripePost(env, "/billing_portal/sessions", params);
  if (!portal || !portal.url) {
    return json({ error: "Could not open billing portal." }, 502, origin, env);
  }
  return json({ ok: true, url: portal.url }, 200, origin, env);
}

const SUB_ID_RE = /^sub_[A-Za-z0-9_]{4,200}$/;

function addMonthsUtc(ms, months) {
  const d = new Date(ms);
  const targetMonth = d.getUTCMonth() + months;
  const next = new Date(
    Date.UTC(
      d.getUTCFullYear(),
      targetMonth,
      d.getUTCDate(),
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds()
    )
  );
  const expectedMonth = ((targetMonth % 12) + 12) % 12;
  if (next.getUTCMonth() !== expectedMonth) next.setUTCDate(0);
  return next.getTime();
}

async function requireOwnedSubscription(
  request,
  env,
  origin,
  subscriptionId,
  allowedStatuses = ["active"],
  conflictMessage = "Only active subscriptions can be updated."
) {
  const email = await requireOrdersSessionEmail(request, env);
  if (!email) return { response: json({ error: "Unauthorized" }, 401, origin, env) };
  if (!env.STATE_DB) return { response: json({ error: "STATE_DB unavailable" }, 503, origin, env) };
  const id = String(subscriptionId || "").trim();
  if (!SUB_ID_RE.test(id)) {
    return { response: json({ error: "Subscription not found." }, 404, origin, env) };
  }
  await ensureSchema(env.STATE_DB);
  const emailHash = await hashEmail(email);
  const sub = await getOwnedSubscription(env.STATE_DB, id, emailHash);
  if (!sub) return { response: json({ error: "Subscription not found." }, 404, origin, env) };
  if (!allowedStatuses.includes(sub.status) || sub.cancelAtPeriodEnd) {
    return {
      response: json({ error: conflictMessage }, 409, origin, env)
    };
  }
  return { sub };
}

async function requireOwnedActiveSubscription(request, env, origin, subscriptionId) {
  return requireOwnedSubscription(request, env, origin, subscriptionId);
}

function parseSubscribeItemsMetadata(raw) {
  if (typeof raw !== "string" || !raw.trim()) return { rawCount: 0, items: [] };
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { rawCount: 0, items: [] };
    const items = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const productId = String(entry.id || entry.productId || "").trim();
      if (!productId) continue;
      const qty = Math.max(1, Math.floor(Number(entry.q || entry.qty || 1)) || 1);
      const variantLabel = String(entry.v || entry.variant || entry.variantLabel || "").trim();
      items.push({ productId, qty, variantLabel });
    }
    return { rawCount: parsed.length, items };
  } catch {
    return { rawCount: 0, items: [] };
  }
}

function resolveStockUnitCandidates(item, catalog) {
  const productId = String((item && item.productId) || "").trim();
  if (!productId) return [];
  const variantLabel = String((item && item.variantLabel) || "").trim();
  const entry = catalog ? findEntry(catalog, productId) : null;
  if (entry) {
    const unit = unitFor(entry, variantLabel);
    if (unit && unit.id) return [unit.id];
    if (!isOptionCounted(entry)) return [entry.id || productId];
    return [];
  }
  if (variantLabel && optionKey(variantLabel)) {
    return [unitId(productId, variantLabel), productId];
  }
  return [productId];
}

async function assertSubscriptionStock(env, items, ctx = null) {
  if (!env.STATE_DB) return;
  const list = (Array.isArray(items) ? items : [items]).filter(
    (it) => it && typeof it.productId === "string" && it.productId.trim()
  );
  if (!list.length) return;
  const catalog = await loadCatalog(env, ctx).catch(() => null);
  if (catalog) {
    for (const item of list) {
      const entry = findEntry(catalog, item.productId);
      if (!entry) continue;
      if (entry.comingSoon || entry.inStock === false) {
        throw new ClientError("This item is currently out of stock.", 409, {
          errorCode: "sold_out"
        });
      }
      if (item.variantLabel) {
        const opt = findVariantOption(entry, item.variantLabel);
        if (opt && (opt.soldOut || opt.inStock === false || opt.stock === 0)) {
          throw new ClientError("Selected option is out of stock.", 409, {
            errorCode: "sold_out"
          });
        }
      }
    }
  }
  const resolved = list.map((item) => ({
    qty: Math.max(1, Math.floor(Number(item.qty) || 1)),
    candidates: resolveStockUnitCandidates(item, catalog)
  }));
  const uniqueIds = [...new Set(resolved.flatMap((r) => r.candidates))];
  if (!uniqueIds.length) return;
  const counts = await availableCounts(env.STATE_DB, uniqueIds).catch(() => null);
  if (!counts || typeof counts.get !== "function") return;
  const requiredByUnit = new Map();
  for (const item of resolved) {
    const matchedId = item.candidates.find((cid) => typeof counts.get(cid) === "number");
    if (!matchedId) continue;
    requiredByUnit.set(matchedId, (requiredByUnit.get(matchedId) || 0) + item.qty);
  }
  for (const [unitKey, neededQty] of requiredByUnit) {
    const liveStock = counts.get(unitKey);
    if (liveStock <= 0 || neededQty > liveStock) {
      throw new ClientError(
        liveStock <= 0
          ? "This item is currently out of stock."
          : `Only ${liveStock} in stock right now.`,
        409,
        { errorCode: "sold_out" }
      );
    }
  }
}

export async function handleOrdersSubscriptionPause(request, env, origin, subscriptionId) {
  const limited = await enforceManageRateLimit(request, env, origin);
  if (limited) return limited;
  const owned = await requireOwnedActiveSubscription(request, env, origin, subscriptionId);
  if (owned.response) return owned.response;
  const { sub } = owned;
  const body = await readJson(request, "Invalid pause request.");
  const rawMonths = body && body.months;
  if (
    typeof rawMonths !== "number" ||
    !Number.isInteger(rawMonths) ||
    rawMonths < 1 ||
    rawMonths > 3
  ) {
    throw new ClientError("Pause duration must be 1, 2, or 3 months.", 400);
  }
  const months = rawMonths;
  const baseMs = Math.max(Number(sub.currentPeriodEnd) || 0, Date.now());
  const resumesAtMs = addMonthsUtc(baseMs, months);
  const resumesAtSec = Math.floor(resumesAtMs / 1000);
  const params = new URLSearchParams();
  params.append("pause_collection[behavior]", "void");
  params.append("pause_collection[resumes_at]", String(resumesAtSec));
  params.append("metadata[yl_paused]", "1");
  const updated = await stripePost(
    env,
    `/subscriptions/${encodeURIComponent(sub.subscriptionId)}`,
    params
  );
  if (!updated || !updated.id) {
    return json({ error: "Could not pause this subscription right now." }, 502, origin, env);
  }
  const persistedMs =
    (updated.pause_collection && Number(updated.pause_collection.resumes_at) > 0
      ? Number(updated.pause_collection.resumes_at) * 1000
      : null) || resumesAtMs;
  await updateSubscriptionStatus(env.STATE_DB, sub.subscriptionId, {
    status: "paused",
    currentPeriodEnd: persistedMs
  });
  return json(
    {
      ok: true,
      subscription: toPublicSubscription({
        ...sub,
        status: "paused",
        currentPeriodEnd: persistedMs
      })
    },
    200,
    origin,
    env
  );
}

export async function handleOrdersSubscriptionResume(request, env, origin, subscriptionId) {
  const limited = await enforceManageRateLimit(request, env, origin);
  if (limited) return limited;
  const owned = await requireOwnedSubscription(
    request,
    env,
    origin,
    subscriptionId,
    ["paused"],
    "Only paused subscriptions can be resumed."
  );
  if (owned.response) return owned.response;
  const { sub } = owned;
  const params = new URLSearchParams();
  params.append("pause_collection", "");
  params.append("metadata[yl_paused]", "");
  const updated = await stripePost(
    env,
    `/subscriptions/${encodeURIComponent(sub.subscriptionId)}`,
    params
  );
  if (!updated || !updated.id) {
    return json({ error: "Could not resume this subscription right now." }, 502, origin, env);
  }
  const periodEndMs =
    Number(updated.current_period_end) > 0 ? Number(updated.current_period_end) * 1000 : null;
  const persistedMs = periodEndMs || sub.currentPeriodEnd;
  await updateSubscriptionStatus(env.STATE_DB, sub.subscriptionId, {
    status: "active",
    ...(persistedMs ? { currentPeriodEnd: persistedMs } : {})
  });
  return json(
    {
      ok: true,
      subscription: toPublicSubscription({
        ...sub,
        status: "active",
        currentPeriodEnd: persistedMs
      })
    },
    200,
    origin,
    env
  );
}

export async function handleOrdersSubscriptionQuantity(
  request,
  env,
  origin,
  subscriptionId,
  ctx = null
) {
  const limited = await enforceManageRateLimit(request, env, origin);
  if (limited) return limited;
  const owned = await requireOwnedActiveSubscription(request, env, origin, subscriptionId);
  if (owned.response) return owned.response;
  const { sub } = owned;
  const body = await readJson(request, "Invalid quantity update request.");
  const rawQty = body && body.quantity;
  if (
    typeof rawQty !== "number" ||
    !Number.isInteger(rawQty) ||
    rawQty < 1 ||
    rawQty > MAX_SUB_QTY
  ) {
    throw new ClientError(`Quantity must be a whole number between 1 and ${MAX_SUB_QTY}.`, 400);
  }
  const quantity = rawQty;
  const requestedItemId = String((body && body.stripeItemId) || "").trim();
  const live = await stripeGet(env, `/subscriptions/${encodeURIComponent(sub.subscriptionId)}`);
  const items = live && live.items && Array.isArray(live.items.data) ? live.items.data : [];
  if (!live || !items.length) {
    return json({ error: "Could not update quantity right now." }, 502, origin, env);
  }
  const liveMeta = (live && live.metadata) || {};
  const parsedSubItems = parseSubscribeItemsMetadata(liveMeta.yl_subscribe_items);
  const target = resolveSubscriptionItemTarget(
    items,
    parsedSubItems,
    requestedItemId,
    "This subscription includes multiple items. Use the billing portal to update item quantities.",
    origin,
    env
  );
  if (target.response) return target.response;
  const { targetIndex, targetItem, itemId } = target;
  if (!itemId) {
    return json({ error: "Could not update quantity right now." }, 502, origin, env);
  }
  const isMulti = items.length > 1 || parsedSubItems.rawCount > 1;
  const metaList = alignSubscribeMetaItems(items, parsedSubItems, sub, liveMeta);
  const targetMeta = metaList[targetIndex] || { productId: "", variantLabel: "", qty: 1 };
  const currentQty = isMulti
    ? Math.max(1, Number((targetItem && targetItem.quantity) || targetMeta.qty || 1))
    : sub.quantity;
  if (currentQty === quantity) {
    const catalog = isMulti ? await loadCatalog(env, ctx).catch(() => null) : null;
    const hydratedItems = isMulti ? buildHydratedSubItems(live, sub, catalog) : [];
    return json(
      {
        ok: true,
        subscription: toPublicSubscription({
          ...sub,
          ...(hydratedItems.length ? { items: hydratedItems } : {})
        })
      },
      200,
      origin,
      env
    );
  }
  const stockProductId = targetMeta.productId || (targetIndex === 0 ? sub.productId : "");
  const stockVariant =
    targetMeta.variantLabel ||
    (targetIndex === 0 ? sub.variantLabel || String(liveMeta.yl_variant_label || "").trim() : "");
  await assertSubscriptionStock(
    env,
    [{ productId: stockProductId, variantLabel: stockVariant, qty: quantity }],
    ctx
  );
  metaList[targetIndex] = { ...targetMeta, qty: quantity };
  const nextTotalQty = isMulti
    ? items.reduce(
        (sum, it, j) =>
          sum + (j === targetIndex ? quantity : Math.max(1, Number(it.quantity) || 1)),
        0
      )
    : quantity;
  const nextSummaryCents = isMulti
    ? items.reduce((sum, it, j) => {
        const unit = Math.max(0, Math.round(Number(it && it.price && it.price.unit_amount) || 0));
        const q = j === targetIndex ? quantity : Math.max(1, Number(it.quantity) || 1);
        return sum + unit * q;
      }, 0)
    : sub.unitAmountCents;
  const params = new URLSearchParams();
  params.append("items[0][id]", itemId);
  params.append("items[0][quantity]", String(quantity));
  params.append("proration_behavior", "none");
  params.append("metadata[yl_quantity]", String(nextTotalQty));
  if (isMulti && nextSummaryCents > 0) {
    params.append("metadata[yl_unit_amount_cents]", String(nextSummaryCents));
  }
  if (isMulti || parsedSubItems.items.length === 1) {
    const serialized = serializeSubscribeItemsMetadata(metaList);
    if (serialized) {
      params.append("metadata[yl_subscribe_items]", serialized);
    }
  }
  const updated = await stripePost(
    env,
    `/subscriptions/${encodeURIComponent(sub.subscriptionId)}`,
    params
  );
  if (!updated || !updated.id) {
    return json({ error: "Could not update quantity right now." }, 502, origin, env);
  }
  const d1Patch =
    isMulti && nextSummaryCents > 0
      ? { quantity: nextTotalQty, unitAmountCents: nextSummaryCents }
      : { quantity: nextTotalQty };
  await updateSubscriptionStatus(env.STATE_DB, sub.subscriptionId, d1Patch);
  let hydratedItems = [];
  if (isMulti) {
    const catalog = await loadCatalog(env, ctx).catch(() => null);
    const updatedLive = {
      ...live,
      metadata: {
        ...liveMeta,
        ...(serializeSubscribeItemsMetadata(metaList)
          ? { yl_subscribe_items: serializeSubscribeItemsMetadata(metaList) }
          : {})
      },
      items: {
        data: items.map((it, j) => (j === targetIndex ? { ...it, quantity } : it))
      }
    };
    hydratedItems = buildHydratedSubItems(updatedLive, sub, catalog);
  }
  return json(
    {
      ok: true,
      subscription: toPublicSubscription({
        ...sub,
        ...d1Patch,
        ...(hydratedItems.length ? { items: hydratedItems } : {})
      })
    },
    200,
    origin,
    env
  );
}

export async function handleOrdersSubscriptionOrderNow(
  request,
  env,
  origin,
  subscriptionId,
  ctx = null
) {
  const limited = await enforceManageRateLimit(request, env, origin);
  if (limited) return limited;
  const owned = await requireOwnedActiveSubscription(request, env, origin, subscriptionId);
  if (owned.response) return owned.response;
  const { sub } = owned;
  const live = await stripeGet(
    env,
    `/subscriptions/${encodeURIComponent(sub.subscriptionId)}`
  ).catch(() => null);
  const liveMeta = (live && live.metadata) || {};
  const parsedSubItems = parseSubscribeItemsMetadata(liveMeta.yl_subscribe_items);
  const stockItems = parsedSubItems.items.length
    ? [...parsedSubItems.items]
    : [
        {
          productId: sub.productId || String(liveMeta.yl_product_id || "").trim(),
          variantLabel: sub.variantLabel || String(liveMeta.yl_variant_label || "").trim(),
          qty: sub.quantity || 1
        }
      ];
  const pendingAddons = await listPendingAddonsForSubscription(env, sub).catch(() => []);
  for (const ex of pendingAddons) {
    if (ex && ex.productId) {
      stockItems.push({
        productId: ex.productId,
        variantLabel: ex.variantLabel || "",
        qty: Math.max(1, Number(ex.quantity) || 1)
      });
    }
  }
  await assertSubscriptionStock(env, stockItems, ctx);
  const params = new URLSearchParams();
  params.append("pause_collection", "");
  params.append("metadata[yl_paused]", "");
  params.append("billing_cycle_anchor", "now");
  params.append("proration_behavior", "none");
  const updated = await stripePost(
    env,
    `/subscriptions/${encodeURIComponent(sub.subscriptionId)}`,
    params
  );
  if (!updated || !updated.id) {
    return json({ error: "Could not trigger an immediate shipment right now." }, 502, origin, env);
  }
  const periodEndMs =
    Number(updated.current_period_end) > 0 ? Number(updated.current_period_end) * 1000 : null;
  const spec = SUBSCRIBE_INTERVALS[sub.intervalKey] || SUBSCRIBE_INTERVALS["every-30-days"];
  const persistedMs = periodEndMs || addMonthsUtc(Date.now(), spec.intervalCount);
  const rawUpdatedStatus = String(updated.status || "active").toLowerCase();
  const nextStatus =
    rawUpdatedStatus === "past_due" || rawUpdatedStatus === "unpaid" ? "past_due" : "active";
  await updateSubscriptionStatus(env.STATE_DB, sub.subscriptionId, {
    status: nextStatus,
    currentPeriodEnd: persistedMs
  });
  return json(
    {
      ok: true,
      subscription: toPublicSubscription({
        ...sub,
        status: nextStatus,
        currentPeriodEnd: persistedMs,
        pendingAddons: []
      })
    },
    200,
    origin,
    env
  );
}

export async function handleOrdersSubscriptionSkip(request, env, origin, subscriptionId) {
  const limited = await enforceManageRateLimit(request, env, origin);
  if (limited) return limited;
  const owned = await requireOwnedActiveSubscription(request, env, origin, subscriptionId);
  if (owned.response) return owned.response;
  const { sub } = owned;
  const spec = SUBSCRIBE_INTERVALS[sub.intervalKey] || SUBSCRIBE_INTERVALS["every-30-days"];
  let baseMs = Number(sub.currentPeriodEnd) || 0;
  let anchorMs = 0;
  if (!baseMs) {
    const live = await stripeGet(env, `/subscriptions/${encodeURIComponent(sub.subscriptionId)}`);
    const resumesAt =
      live && live.pause_collection && Number(live.pause_collection.resumes_at) > 0
        ? Number(live.pause_collection.resumes_at) * 1000
        : 0;
    const periodEnd =
      live && Number(live.current_period_end) > 0 ? Number(live.current_period_end) * 1000 : 0;
    anchorMs = periodEnd;
    baseMs = Math.max(resumesAt, periodEnd, Date.now());
  } else if (
    Number(sub.updatedAt) > 0 &&
    Number(sub.createdAt) > 0 &&
    sub.updatedAt > sub.createdAt
  ) {
    // Only enforce the cumulative skip horizon against repeat skips (where the
    // subscription row has already been updated past creation), keeping
    // first-time skips on any valid future period end unaffected.
    anchorMs = Math.max(Date.now(), Number(sub.createdAt));
  }
  const nextRenewalMs = addMonthsUtc(baseMs, spec.intervalCount);
  if (anchorMs > 0 && nextRenewalMs > anchorMs + MAX_SKIP_HORIZON_MS) {
    throw new ClientError(
      "Next shipment is already pushed as far out as allowed. Pause or manage your plan instead.",
      409
    );
  }
  const resumesAtSec = Math.floor(nextRenewalMs / 1000);
  const params = new URLSearchParams();
  params.append("pause_collection[behavior]", "void");
  params.append("pause_collection[resumes_at]", String(resumesAtSec));
  const updated = await stripePost(
    env,
    `/subscriptions/${encodeURIComponent(sub.subscriptionId)}`,
    params
  );
  if (!updated || !updated.id) {
    return json({ error: "Could not skip the next shipment right now." }, 502, origin, env);
  }
  const persistedMs =
    (updated.pause_collection && Number(updated.pause_collection.resumes_at) > 0
      ? Number(updated.pause_collection.resumes_at) * 1000
      : null) || nextRenewalMs;
  await updateSubscriptionStatus(env.STATE_DB, sub.subscriptionId, {
    currentPeriodEnd: persistedMs
  });
  return json(
    { ok: true, subscription: toPublicSubscription({ ...sub, currentPeriodEnd: persistedMs }) },
    200,
    origin,
    env
  );
}

export async function handleOrdersSubscriptionCadence(request, env, origin, subscriptionId) {
  const limited = await enforceManageRateLimit(request, env, origin);
  if (limited) return limited;
  const owned = await requireOwnedActiveSubscription(request, env, origin, subscriptionId);
  if (owned.response) return owned.response;
  const { sub } = owned;
  const body = await readJson(request, "Invalid cadence update request.");
  const intervalKey = String((body && body.intervalKey) || "").trim();
  const spec = SUBSCRIBE_INTERVALS[intervalKey];
  if (!spec) throw new ClientError("Invalid delivery cadence.", 400);
  if (sub.intervalKey === intervalKey) {
    return json({ ok: true, subscription: toPublicSubscription(sub) }, 200, origin, env);
  }
  const live = await stripeGet(env, `/subscriptions/${encodeURIComponent(sub.subscriptionId)}`);
  const items = live && live.items && Array.isArray(live.items.data) ? live.items.data : [];
  if (!live || !items.length) {
    return json({ error: "Could not update delivery cadence right now." }, 502, origin, env);
  }
  const params = new URLSearchParams();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const itemId = item && item.id ? String(item.id).trim() : "";
    const productId =
      item && item.price
        ? typeof item.price.product === "string"
          ? item.price.product.trim()
          : String((item.price.product && item.price.product.id) || "").trim()
        : "";
    const currency =
      (item &&
        item.price &&
        typeof item.price.currency === "string" &&
        item.price.currency.trim().toLowerCase()) ||
      "usd";
    const rawUnitAmount = item && item.price ? item.price.unit_amount : undefined;
    const hasLiveUnitAmount = rawUnitAmount !== undefined && rawUnitAmount !== null;
    const unitAmount = hasLiveUnitAmount
      ? Number(rawUnitAmount)
      : items.length === 1
        ? Number(sub.unitAmountCents)
        : 0;
    if (!itemId || !productId || !Number.isFinite(unitAmount) || unitAmount <= 0) {
      return json({ error: "Could not update delivery cadence right now." }, 502, origin, env);
    }
    params.append(`items[${i}][id]`, itemId);
    params.append(`items[${i}][price_data][currency]`, currency);
    params.append(`items[${i}][price_data][product]`, productId);
    params.append(`items[${i}][price_data][unit_amount]`, String(Math.round(unitAmount)));
    params.append(`items[${i}][price_data][recurring][interval]`, spec.interval);
    params.append(`items[${i}][price_data][recurring][interval_count]`, String(spec.intervalCount));
  }
  params.append("proration_behavior", "none");
  params.append("metadata[yl_interval_key]", intervalKey);
  const updated = await stripePost(
    env,
    `/subscriptions/${encodeURIComponent(sub.subscriptionId)}`,
    params
  );
  if (!updated || !updated.id) {
    return json({ error: "Could not update delivery cadence right now." }, 502, origin, env);
  }
  const resumesAtMs =
    updated.pause_collection && Number(updated.pause_collection.resumes_at) > 0
      ? Number(updated.pause_collection.resumes_at) * 1000
      : null;
  const periodEndMs =
    Number(updated.current_period_end) > 0 ? Number(updated.current_period_end) * 1000 : null;
  const persistedMs =
    (resumesAtMs && (!periodEndMs || resumesAtMs > periodEndMs) ? resumesAtMs : periodEndMs) ||
    sub.currentPeriodEnd;
  await updateSubscriptionStatus(env.STATE_DB, sub.subscriptionId, {
    intervalKey,
    ...(persistedMs ? { currentPeriodEnd: persistedMs } : {})
  });
  return json(
    {
      ok: true,
      subscription: toPublicSubscription({
        ...sub,
        intervalKey,
        currentPeriodEnd: persistedMs
      })
    },
    200,
    origin,
    env
  );
}

export async function handleOrdersSubscriptionSwap(
  request,
  env,
  origin,
  subscriptionId,
  ctx = null
) {
  const limited = await enforceManageRateLimit(request, env, origin);
  if (limited) return limited;
  const owned = await requireOwnedActiveSubscription(request, env, origin, subscriptionId);
  if (owned.response) return owned.response;
  const { sub } = owned;
  const body = await readJson(request, "Invalid variant swap request.");
  const requestedVariant = String((body && (body.variantLabel || body.variant)) || "").trim();
  if (!requestedVariant) {
    throw new ClientError("Please select a scent or size.", 400);
  }
  const requestedItemId = String((body && body.stripeItemId) || "").trim();
  const live = await stripeGet(env, `/subscriptions/${encodeURIComponent(sub.subscriptionId)}`);
  const items = live && live.items && Array.isArray(live.items.data) ? live.items.data : [];
  if (!live || !items.length) {
    return json({ error: "Could not update this subscription right now." }, 502, origin, env);
  }
  const liveMeta = (live && live.metadata) || {};
  const parsedSubItems = parseSubscribeItemsMetadata(liveMeta.yl_subscribe_items);
  const target = resolveSubscriptionItemTarget(
    items,
    parsedSubItems,
    requestedItemId,
    "This subscription includes multiple items. Use the billing portal to update item options.",
    origin,
    env
  );
  if (target.response) return target.response;
  const { targetIndex, targetItem, itemId } = target;
  if (!itemId || !targetItem) {
    return json({ error: "Could not update this subscription right now." }, 502, origin, env);
  }
  const isMulti = items.length > 1 || parsedSubItems.rawCount > 1;
  const metaList = alignSubscribeMetaItems(items, parsedSubItems, sub, liveMeta);
  const targetMeta = metaList[targetIndex] || { productId: "", variantLabel: "", qty: 1 };
  const productId =
    targetMeta.productId ||
    (targetIndex === 0 ? sub.productId || String(liveMeta.yl_product_id || "").trim() : "");
  const catalog = await loadCatalog(env, ctx);
  const entry = findEntry(catalog, productId);
  if (!entry || !isSubscribableProduct(entry)) {
    throw new ClientError("This subscription item cannot be swapped right now.", 409);
  }
  const opt = findVariantOption(entry, requestedVariant);
  if (!opt) {
    throw new ClientError("Selected option is not available for this product.", 400);
  }
  const nextVariant = String(opt.label || requestedVariant).trim();
  const currentVariant = String(
    (!isMulti ? sub.variantLabel : "") ||
      targetMeta.variantLabel ||
      (targetIndex === 0 ? sub.variantLabel || liveMeta.yl_variant_label || "" : "")
  ).trim();
  if (currentVariant && currentVariant.toLowerCase() === nextVariant.toLowerCase()) {
    const hydratedItems = isMulti ? buildHydratedSubItems(live, sub, catalog) : [];
    return json(
      {
        ok: true,
        subscription: toPublicSubscription({
          ...sub,
          ...(hydratedItems.length ? { items: hydratedItems } : {})
        })
      },
      200,
      origin,
      env
    );
  }
  const qty = isMulti
    ? Math.max(1, Number((targetItem && targetItem.quantity) || targetMeta.qty || 1))
    : Math.max(1, Number(sub.quantity) || targetMeta.qty || 1);
  await assertSubscriptionStock(
    env,
    [{ productId: entry.id || productId, variantLabel: nextVariant, qty }],
    ctx
  );
  const nextUnitCents = computeSubscriptionUnitCents(
    entry.price,
    opt.priceDelta || 0,
    SUBSCRIBE_DEFAULT_DISCOUNT_PERCENT
  );
  const stripeProductId =
    targetItem && targetItem.price
      ? typeof targetItem.price.product === "string"
        ? targetItem.price.product.trim()
        : String((targetItem.price.product && targetItem.price.product.id) || "").trim()
      : "";
  const currency =
    (targetItem &&
      targetItem.price &&
      typeof targetItem.price.currency === "string" &&
      targetItem.price.currency.trim().toLowerCase()) ||
    "usd";
  const spec = SUBSCRIBE_INTERVALS[sub.intervalKey] || SUBSCRIBE_INTERVALS["every-30-days"];
  const interval =
    (targetItem &&
      targetItem.price &&
      targetItem.price.recurring &&
      targetItem.price.recurring.interval) ||
    spec.interval;
  const intervalCount =
    Number(
      targetItem &&
        targetItem.price &&
        targetItem.price.recurring &&
        targetItem.price.recurring.interval_count
    ) || spec.intervalCount;
  if (!stripeProductId) {
    return json({ error: "Could not update this subscription right now." }, 502, origin, env);
  }
  metaList[targetIndex] = { productId: entry.id || productId, qty, variantLabel: nextVariant };
  const nextSummaryCents = isMulti
    ? items.reduce((sum, it, j) => {
        const unit =
          j === targetIndex
            ? nextUnitCents
            : Math.max(0, Math.round(Number(it && it.price && it.price.unit_amount) || 0));
        const q = j === targetIndex ? qty : Math.max(1, Number(it.quantity) || 1);
        return sum + unit * q;
      }, 0)
    : nextUnitCents;
  const params = new URLSearchParams();
  params.append("items[0][id]", itemId);
  params.append("items[0][price_data][currency]", currency);
  params.append("items[0][price_data][product]", stripeProductId);
  params.append("items[0][price_data][unit_amount]", String(nextUnitCents));
  params.append("items[0][price_data][recurring][interval]", interval);
  params.append("items[0][price_data][recurring][interval_count]", String(intervalCount));
  params.append("items[0][quantity]", String(qty));
  params.append("proration_behavior", "none");
  if (!isMulti || targetIndex === 0) {
    params.append("metadata[yl_variant_label]", nextVariant);
  }
  params.append("metadata[yl_unit_amount_cents]", String(nextSummaryCents));
  const serialized = serializeSubscribeItemsMetadata(metaList);
  if (serialized) {
    params.append("metadata[yl_subscribe_items]", serialized);
  }
  const updated = await stripePost(
    env,
    `/subscriptions/${encodeURIComponent(sub.subscriptionId)}`,
    params
  );
  if (!updated || !updated.id) {
    return json({ error: "Could not update this subscription right now." }, 502, origin, env);
  }
  const d1Patch = {
    unitAmountCents: nextSummaryCents,
    ...(!isMulti || targetIndex === 0 ? { variantLabel: nextVariant } : {})
  };
  await updateSubscriptionStatus(env.STATE_DB, sub.subscriptionId, d1Patch);
  let hydratedItems = [];
  if (isMulti) {
    const updatedLive = {
      ...live,
      metadata: {
        ...liveMeta,
        ...(serialized ? { yl_subscribe_items: serialized } : {})
      },
      items: {
        data: items.map((it, j) =>
          j === targetIndex
            ? { ...it, quantity: qty, price: { ...(it.price || {}), unit_amount: nextUnitCents } }
            : it
        )
      }
    };
    hydratedItems = buildHydratedSubItems(updatedLive, sub, catalog);
  }
  return json(
    {
      ok: true,
      subscription: toPublicSubscription({
        ...sub,
        ...d1Patch,
        ...(hydratedItems.length ? { items: hydratedItems } : {})
      })
    },
    200,
    origin,
    env
  );
}

function isIneligibleAddonEntry(productId, entry) {
  if (!productId || !entry) return true;
  if (
    productId === GIFT_CARD_ID ||
    productId === CUSTOM_BOX_ID ||
    productId.startsWith("bundle-") ||
    productId.startsWith("workshop-")
  ) {
    return true;
  }
  if (
    entry.id === GIFT_CARD_ID ||
    entry.id === CUSTOM_BOX_ID ||
    entry.isBundle ||
    Array.isArray(entry.products) ||
    entry.isDigital ||
    entry.isWorkshop ||
    NON_PHYSICAL_ADDON_CATEGORIES.has(String(entry.category || "").toLowerCase())
  ) {
    return true;
  }
  return false;
}

export async function handleOrdersSubscriptionAddAddon(
  request,
  env,
  origin,
  subscriptionId,
  ctx = null
) {
  const limited = await enforceManageRateLimit(request, env, origin);
  if (limited) return limited;
  const owned = await requireOwnedActiveSubscription(request, env, origin, subscriptionId);
  if (owned.response) return owned.response;
  const { sub } = owned;
  if (!sub.customerId) {
    return json(
      { error: "Could not add an item to this subscription right now." },
      409,
      origin,
      env
    );
  }
  const body = await readJson(request, "Invalid add-on request.");
  const productId = String((body && (body.productId || body.id)) || "").trim();
  const requestedVariant = String((body && (body.variantLabel || body.variant)) || "").trim();
  const rawQty = body && (body.quantity !== undefined ? body.quantity : body.qty);
  const qty = rawQty === undefined ? 1 : Number(rawQty);
  if (!productId || productId.length > 120) {
    throw new ClientError("Please select a product to add.", 400);
  }
  if (!Number.isInteger(qty) || qty < 1 || qty > MAX_ADDON_QTY) {
    throw new ClientError(`Quantity must be between 1 and ${MAX_ADDON_QTY}.`, 400);
  }
  if (
    productId === GIFT_CARD_ID ||
    productId === CUSTOM_BOX_ID ||
    productId.startsWith("bundle-") ||
    productId.startsWith("workshop-")
  ) {
    throw new ClientError(
      "Gift cards, custom boxes, bundles, and workshops cannot be added to a subscription box.",
      400
    );
  }
  const catalog = await loadCatalog(env, ctx);
  const entry = findEntry(catalog, productId);
  if (!entry) {
    throw new ClientError("Product not found.", 404);
  }
  if (isIneligibleAddonEntry(productId, entry)) {
    throw new ClientError("Only physical in-stock items can be added to a subscription box.", 400);
  }
  if (entry.comingSoon || entry.inStock === false) {
    throw new ClientError("This item is currently out of stock.", 409, { errorCode: "sold_out" });
  }
  let canonicalVariant = "";
  if (hasVariantOptions(entry)) {
    const opt = findVariantOption(entry, requestedVariant);
    if (!opt) {
      throw new ClientError("Please select a valid option for this item.", 400);
    }
    if (opt.soldOut || opt.inStock === false || opt.stock === 0) {
      throw new ClientError("Selected option is out of stock.", 409, { errorCode: "sold_out" });
    }
    canonicalVariant = String(opt.label || requestedVariant).trim();
  }
  const unitAmountCents = resolveUnitAmountCents(catalog, entry, canonicalVariant, false);
  if (!Number.isFinite(unitAmountCents) || unitAmountCents < STRIPE_MIN_CHARGE_CENTS) {
    throw new ClientError("This item cannot be added right now.", 400);
  }
  const existingAddons = await listPendingAddonsForSubscription(env, sub);
  if (existingAddons.length >= MAX_PENDING_ADDONS) {
    throw new ClientError(
      `You can attach up to ${MAX_PENDING_ADDONS} one-time items per shipment.`,
      409
    );
  }
  const combinedStockItems = [];
  if (sub.productId) {
    combinedStockItems.push({
      productId: sub.productId,
      variantLabel: sub.variantLabel || "",
      qty: Math.max(1, Number(sub.quantity) || 1)
    });
  }
  for (const ex of existingAddons) {
    if (ex && ex.productId) {
      combinedStockItems.push({
        productId: ex.productId,
        variantLabel: ex.variantLabel || "",
        qty: Math.max(1, Number(ex.quantity) || 1)
      });
    }
  }
  combinedStockItems.push({
    productId: entry.id || productId,
    variantLabel: canonicalVariant,
    qty
  });
  await assertSubscriptionStock(env, combinedStockItems, ctx);
  const taxEnabled = await isTaxEnabled(env).catch(() => false);
  const description = `${entry.name}${canonicalVariant ? ` (${canonicalVariant})` : ""} — One-time add-on`;
  const params = new URLSearchParams();
  params.append("customer", sub.customerId);
  params.append("subscription", sub.subscriptionId);
  params.append("currency", "usd");
  params.append("unit_amount", String(unitAmountCents));
  params.append("quantity", String(qty));
  params.append("description", truncate(description, 500));
  if (taxEnabled) {
    params.append("tax_behavior", "exclusive");
    params.append("tax_code", TAX_CODE_GOODS);
  }
  params.append("metadata[yl_addon]", "1");
  params.append("metadata[yl_product_id]", String(entry.id || productId));
  params.append("metadata[yl_product_name]", truncate(String(entry.name || productId), 200));
  params.append("metadata[yl_variant_label]", truncate(canonicalVariant, 120));
  params.append("metadata[yl_quantity]", String(qty));
  params.append("metadata[yl_unit_amount_cents]", String(unitAmountCents));
  params.append("metadata[yl_subscription_id]", sub.subscriptionId);

  const created = await stripePost(env, "/invoiceitems", params);
  if (!created || !created.id) {
    return json({ error: "Could not add this item right now." }, 502, origin, env);
  }
  const addon = mapPendingAddonItem(created) || {
    invoiceItemId: String(created.id),
    productId: String(entry.id || productId),
    productName: String(entry.name || productId),
    variantLabel: canonicalVariant,
    quantity: qty,
    unitAmountCents,
    amountCents: unitAmountCents * qty
  };
  const pendingAddons = [...existingAddons, addon];
  return json(
    {
      ok: true,
      addon,
      pendingAddons,
      subscription: toPublicSubscription({ ...sub, pendingAddons })
    },
    200,
    origin,
    env
  );
}

export async function handleOrdersSubscriptionRemoveAddon(request, env, origin, subscriptionId) {
  const limited = await enforceManageRateLimit(request, env, origin);
  if (limited) return limited;
  const owned = await requireOwnedActiveSubscription(request, env, origin, subscriptionId);
  if (owned.response) return owned.response;
  const { sub } = owned;
  const body = await readJson(request, "Invalid remove add-on request.");
  const invoiceItemId = String((body && body.invoiceItemId) || "").trim();
  if (!INVOICE_ITEM_ID_RE.test(invoiceItemId)) {
    throw new ClientError("Invalid add-on item ID.", 400);
  }
  const item = await stripeGet(env, `/invoiceitems/${encodeURIComponent(invoiceItemId)}`);
  const itemCustomer =
    item && (typeof item.customer === "string" ? item.customer : item.customer && item.customer.id);
  const isAddon = Boolean(item && item.metadata && String(item.metadata.yl_addon || "") === "1");
  if (
    !item ||
    !item.id ||
    item.invoice ||
    !isAddon ||
    itemCustomer !== sub.customerId ||
    !addonBelongsToSubscription(item, sub.subscriptionId)
  ) {
    return json({ error: "Pending add-on not found." }, 404, origin, env);
  }
  const deleted = await stripeDelete(env, `/invoiceitems/${encodeURIComponent(invoiceItemId)}`);
  if (!deleted) {
    return json({ error: "Could not remove this add-on right now." }, 502, origin, env);
  }
  const pendingAddons = (await listPendingAddonsForSubscription(env, sub)).filter(
    (a) => a.invoiceItemId !== invoiceItemId
  );
  return json(
    {
      ok: true,
      removedInvoiceItemId: invoiceItemId,
      pendingAddons,
      subscription: toPublicSubscription({ ...sub, pendingAddons })
    },
    200,
    origin,
    env
  );
}
