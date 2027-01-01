/**
 * @fileoverview Lazy-loaded drawer gift-card balance, loyalty reward,
 * subscribe handlers, and cart totals calculation for assets/js/cart.js.
 * Loaded on demand via loadModule("cart-rewards", "YL_CART_REWARDS") when the
 * cart drawer opens or a caller invokes gift-card, loyalty, or subscribe actions.
 */
/* global module, require */
((root) => {
  "use strict";

  var isArr = Array.isArray;
  var isFn = (v) => typeof v === "function";
  var isStr = (v) => typeof v === "string";
  var cjsReq = (p) =>
    typeof module !== "undefined" && module.exports && isFn(require) ? require(p) : null;
  var env = () => (typeof window !== "undefined" ? window : root);
  var getUtils = () => env().YL_UTILS || root.YL_UTILS || cjsReq("./storefront-utils.js") || {};
  var getCart = () => env().YLCart || root.YLCart || cjsReq("./cart.js") || {};
  var tr = (...a) => getUtils().tr(...a);
  var money = (v) => getUtils().money(v);
  var normalizePromoCode = (v) => getUtils().normalizePromoCode(v);
  var normalizeGiftCardCode = (v) => getCart().normalizeGiftCardCode(v);

  var normList = (raw, fn) => {
    var out = [];
    (isArr(raw) ? raw : raw ? [raw] : []).forEach((x) => {
      if (out.length >= getUtils().MAX_GIFT_CARDS) return;
      var v = fn(x);
      if (v && !out.some((c) => c.code === v.code)) out.push(v);
    });
    return out;
  };
  var normalizeGiftCard = (gc) => {
    if (!gc || typeof gc !== "object" || gc.valid === false) return null;
    var code = isStr(gc.code) ? normalizeGiftCardCode(gc.code) : "";
    var balance = Number(gc.balance);
    return code && isFinite(balance) && balance > 0
      ? { code, balance: Math.round(balance * 100) / 100, valid: true }
      : null;
  };
  var normalizeGiftCards = (raw) => normList(raw, normalizeGiftCard);
  var normalizeLoyaltyReward = (rw) => {
    if (!rw || typeof rw !== "object" || rw.valid === false) return null;
    var code = normalizePromoCode(rw.code);
    var c = Math.round(Number(rw.amountOffCents || rw.amountCents));
    return code && isFinite(c) && c > 0 ? { code, amountOffCents: c, valid: true } : null;
  };
  var normalizeLoyaltyRewards = (raw) => normList(raw, normalizeLoyaltyReward);
  var hydrateStored = (ctx) => {
    var s = ctx.state;
    var prevGc = s.appliedGiftCards.length,
      prevRw = s.appliedLoyaltyRewards.length;
    s.appliedGiftCards = normalizeGiftCards(s.appliedGiftCards);
    s.appliedLoyaltyRewards = normalizeLoyaltyRewards(s.appliedLoyaltyRewards);
    if (s.appliedGiftCards.length !== prevGc || s.appliedLoyaltyRewards.length !== prevRw) {
      ctx.save();
    }
    ctx.render();
  };

  var FLAT_SHIPPING = 10;
  var cardCents = (c) => Math.max(0, Math.round((Number(c.balance) || 0) * 100));
  var gcBalanceCents = (state) => state.appliedGiftCards.reduce((s, c) => s + cardCents(c), 0);

  var cartTotals = (ctx) => {
    var state = ctx.state;
    var sub = ctx.subtotal(state.items);
    var physSub = ctx.physicalSubtotal(state.items);
    var shipThreshold = getUtils().freeShipThreshold();
    var shippingCost =
      physSub > 0 && !state.isPickup && !(shipThreshold > 0 && physSub >= shipThreshold)
        ? FLAT_SHIPPING
        : 0;

    var gwCfg = ctx.giftWrapConfig();
    var giftWrapCost =
      physSub > 0 && state.isGiftOrder && state.giftWrap && gwCfg ? gwCfg.price : 0;
    var buyingGC = ctx.buyingGiftCard();
    var siteCfg = env().YL_CONTENT?.site || {};
    var promoEnabled = siteCfg.enablePromoCodes !== false;
    var promoActive = promoEnabled && !!state.appliedPromo && !buyingGC;
    var goodsCents = Math.round(sub * 100) + Math.round(giftWrapCost * 100);
    var promoDiscount = promoActive
      ? ctx.promoDiscountFor(state.appliedPromo, goodsCents / 100)
      : 0;
    var promoCents = Math.round(promoDiscount * 100);
    var promoCode = promoActive ? normalizePromoCode(state.appliedPromo.code) : "";
    var dedupedRewards =
      promoEnabled && !buyingGC
        ? state.appliedLoyaltyRewards.filter((r) => !promoCode || r.code !== promoCode)
        : [];
    var loyaltyActive = dedupedRewards.length > 0;
    var rawLoyaltyCents = loyaltyActive
      ? dedupedRewards.reduce((s, r) => s + (r.amountOffCents || 0), 0)
      : 0;
    var loyaltyCents = Math.min(Math.max(0, goodsCents - promoCents), rawLoyaltyCents);

    var remGoodsCents = Math.max(0, goodsCents - promoCents - loyaltyCents);
    var shipCents = Math.round(shippingCost * 100);
    var maxCoverableCents = remGoodsCents + shipCents;
    var gcDiscountCents = 0;
    var gcShares = [];
    if (state.appliedGiftCards.length && !buyingGC) {
      var totalAvailCents = gcBalanceCents(state);
      gcDiscountCents = Math.min(maxCoverableCents, totalAvailCents);
      var dueAfterCardCents = maxCoverableCents - gcDiscountCents;
      if (dueAfterCardCents > 0 && dueAfterCardCents < 50) {
        gcDiscountCents = Math.max(0, maxCoverableCents - 50);
      }
      var leftToAlloc = gcDiscountCents;
      gcShares = state.appliedGiftCards.map((card) => {
        var take = Math.min(cardCents(card), leftToAlloc);
        leftToAlloc -= take;
        return { code: card.code, balance: card.balance, applied: take / 100 };
      });
    }
    var minChargeCapped = false;
    if (
      !gcDiscountCents &&
      ((promoActive && loyaltyActive) || dedupedRewards.length >= 2) &&
      maxCoverableCents > 0 &&
      maxCoverableCents < 50
    ) {
      loyaltyCents = Math.max(0, loyaltyCents - (50 - maxCoverableCents));
      maxCoverableCents = Math.max(0, goodsCents - promoCents - loyaltyCents) + shipCents;
      minChargeCapped = true;
    }
    var gcDiscount = gcDiscountCents / 100;
    var subSavings =
      Math.round(
        state.items.reduce((sum, it) => {
          if (!it || it.subscribe !== true) return sum;
          var baseC = Math.max(
            0,
            Math.round(((Number(it.price) || 0) + (Number(it.variantDelta) || 0)) * 100)
          );
          var subC = Math.max(50, Math.round(baseC * 0.9));
          return sum + Math.max(0, baseC - subC) * (Number(it.qty) || 1);
        }, 0)
      ) / 100;
    return {
      subtotal: sub,
      physicalSubtotal: physSub,
      subscribeSavings: subSavings,
      hasSubscription: state.items.some((it) => it?.subscribe === true),
      giftWrapCost: giftWrapCost,
      goodsSubtotal: goodsCents / 100,
      shippingCost: shippingCost,
      gcDiscount: gcDiscount,
      gcShares: gcShares,
      buyingGiftCard: buyingGC,
      promoEnabled: promoEnabled,
      promoActive: promoActive,
      promoDiscount: promoDiscount,
      loyaltyActive: loyaltyActive,
      loyaltyDiscount: loyaltyCents / 100,
      minChargeCapped: minChargeCapped,
      estimatedTotal: Math.max(0, (maxCoverableCents - gcDiscountCents) / 100)
    };
  };

  var checkGiftCardBalance = (code, ctx) => {
    var mod = env().YL_CART_CHECKOUT || cjsReq("./cart-checkout.js");
    if (mod) return mod.checkGiftCardBalance(code);
    return ctx.loadCheckout().then(
      (co) => co.checkGiftCardBalance(code),
      () =>
        Promise.reject(
          new Error(
            tr(
              "cart.giftCardDown",
              "Gift cards can't be checked right now. Your card is fine; try again in a moment."
            )
          )
        )
    );
  };

  var toggleSubscribe = (key, ctx) => {
    var state = ctx.state;
    var idx = ctx.findLineIndex(state.items, key);
    var it = idx !== -1 ? state.items[idx] : null;
    if (!it) return;
    var subMod = ctx.getSubMod();
    if (!it.subscribe && (state.isPickup || ctx.buyingGiftCard())) {
      ctx.announce(
        subMod?.subscriptionConflict?.(state)?.reason ||
          "Subscriptions ship directly and do not combine with local market pickup or gift cards."
      );
      return;
    }
    if (!it.subscribe && subMod && !subMod.isSubscribableItem(it, ctx.getCatalog())) return;
    it.subscribe = !it.subscribe;
    if (!it.subscribe) delete it.subscribe;
    if (it.subscribe) state.subscribeInterval = ctx.normSubInterval(state.subscribeInterval);
    ctx.save();
    ctx.render();
    ctx.getDrawer()?.restoreLineFocus?.(key, "toggle-subscribe");
    var lbl = subMod?.intervalLabel?.(state.subscribeInterval) || "Every 30 days";
    ctx.announce(
      it.subscribe
        ? it.name + " switched to Subscribe & Save 10%, " + lbl + "."
        : it.name + " switched to one-time purchase."
    );
  };

  var setSubscribeInterval = (key, nextInterval, ctx) => {
    var state = ctx.state;
    var clean = ctx.normSubInterval(nextInterval);
    if (clean === state.subscribeInterval) return;
    state.subscribeInterval = clean;
    ctx.save();
    ctx.render();
    ctx.getDrawer()?.restoreLineFocus?.(key, "subscribe-interval");
    var lbl = ctx.getSubMod()?.intervalLabel?.(clean) || clean;
    ctx.announce("Delivery schedule updated to " + lbl + " for all subscribed items.");
  };

  var applyLoyaltyReward = (rw, ctx) => {
    var state = ctx.state;
    var normalized = normalizeLoyaltyReward(rw);
    if (!normalized) return false;
    var idx = state.appliedLoyaltyRewards.findIndex((r) => r.code === normalized.code);
    if (idx !== -1) state.appliedLoyaltyRewards[idx] = normalized;
    else if (state.appliedLoyaltyRewards.length >= getUtils().MAX_GIFT_CARDS) return false;
    else state.appliedLoyaltyRewards.push(normalized);
    ctx.save();
    ctx.render();
    ctx.announce(
      "Alt-Points reward " +
        normalized.code +
        " applied (" +
        money(normalized.amountOffCents / 100) +
        " off)"
    );
    return true;
  };

  var removeLoyaltyReward = (code, ctx) => {
    var state = ctx.state;
    var clean = normalizePromoCode(code);
    state.appliedLoyaltyRewards = clean
      ? state.appliedLoyaltyRewards.filter((r) => r.code !== clean)
      : [];
    ctx.save();
    ctx.render();
    ctx.announce("Alt-Points reward removed");
  };

  var applyGiftCard = (gc, ctx) => {
    var state = ctx.state;
    var normalized = normalizeGiftCard(gc);
    if (!normalized) return false;
    var idx = state.appliedGiftCards.findIndex((c) => c.code === normalized.code);
    if (idx !== -1) state.appliedGiftCards[idx] = normalized;
    else if (state.appliedGiftCards.length >= getUtils().MAX_GIFT_CARDS) return false;
    else state.appliedGiftCards.push(normalized);
    state.giftCardOpen = false;
    state.giftCardError = "";
    ctx.save();
    ctx.render();
    ctx.announce(
      "Gift card " + normalized.code + " applied (" + money(normalized.balance) + " available)"
    );
    ctx.track("Gift Card Applied");
    return true;
  };

  var redeemLoyaltyPoints = (opts, ctx) => {
    var rCtx = {
      sessionToken: ctx.getOrdersSessionToken(),
      tr,
      applyPromoCode: ctx.applyPromoCode,
      applyRw: ctx.applyLoyaltyReward,
      onSession: ctx.onLoyaltySession
    };
    var mod = env().YL_LOYALTY_DRAWER || cjsReq("./loyalty-drawer.js");
    if (mod && isFn(mod.redeem)) return mod.redeem(opts, rCtx);
    return ctx.loadModule("loyalty-drawer", "YL_LOYALTY_DRAWER").then((m) => m.redeem(opts, rCtx));
  };

  root.YL_CART_REWARDS = {
    normalizeGiftCard,
    normalizeGiftCards,
    normalizeLoyaltyReward,
    normalizeLoyaltyRewards,
    hydrateStored,
    gcBalanceCents,
    cartTotals,
    checkGiftCardBalance,
    toggleSubscribe,
    setSubscribeInterval,
    applyLoyaltyReward,
    removeLoyaltyReward,
    applyGiftCard,
    redeemLoyaltyPoints
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = root.YL_CART_REWARDS;
  }
})(typeof window !== "undefined" ? window : globalThis);
