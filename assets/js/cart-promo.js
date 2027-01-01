/**
 * @fileoverview Lazy-loaded promo code normalization, discount math, API preview,
 * copy fallback, apply/remove, banner context, and debounced revalidation for
 * assets/js/cart.js.
 * Loaded on demand via loadModule("cart-promo", "YL_CART_PROMO") only when a promo
 * code exists in storage/URL/session or a shopper enters/applies a code.
 */
/* global module, require */
((root) => {
  "use strict";

  var isFn = (v) => typeof v === "function";
  var isStr = (v) => typeof v === "string";
  var cjsReq = (p) =>
    typeof module !== "undefined" && module.exports && isFn(require) ? require(p) : null;
  var env = () => (typeof window !== "undefined" ? window : root);
  var getUtils = () => env().YL_UTILS || root.YL_UTILS || cjsReq("./storefront-utils.js") || {};
  var tr = (...a) => getUtils().tr(...a);
  var money = (v) => getUtils().money(v);
  var normalizePromoCode = (v) => getUtils().normalizePromoCode(v);
  var normalizeBundleVariants = (v) => getUtils().normalizeBundleVariants(v);
  var postJson = (url, body, timeoutMs) => getUtils().postJson(url, body, timeoutMs);
  var shipsNothing = (it) => getUtils().shipsNothing(it);

  var bundleVariantKey = (bv) => {
    var clean = normalizeBundleVariants(bv);
    return clean
      ? Object.keys(clean)
          .sort()
          .map((pid) => pid + "=" + clean[pid])
          .join(";")
      : "";
  };
  var cartSignatureOf = (items, giftWrap) =>
    (items || [])
      .map((it) =>
        [
          it.id,
          it.variantLabel || "",
          it.qty,
          (it.boxProductIds || []).join("+"),
          bundleVariantKey(it.bundleVariants)
        ].join(":")
      )
      .join("|") + (giftWrap ? "|gw" : "");

  var PROMO_PREVIEW_URL = "/api/promo-preview";
  var PROMO_REVALIDATE_MS = 900;
  var PROMO_CHECK_TIMEOUT_MS = 15000;
  var PROMO_RECHECK_MS = 15 * 60 * 1000;

  var PROMO_FATAL_REASONS =
    "unknown expired minimum_not_met not_applicable malformed gift_card gift_card_purchase disabled rejected".split(
      " "
    );
  var PROMO_REASONS = PROMO_FATAL_REASONS.concat([
    "rate_limited",
    "unavailable",
    "cart_invalid",
    "network"
  ]);
  var promoReasonClass = (r) => (PROMO_REASONS.includes(r) ? r : "other");
  var isFatalPromoReason = (r) => PROMO_FATAL_REASONS.includes(r);

  var normalizeAppliedPromo = (raw) => {
    if (!raw || typeof raw !== "object" || raw.valid === false) return null;
    var code = normalizePromoCode(raw.code);
    if (!code) return null;
    var kind = raw.kind === "percent" || raw.kind === "amount" ? raw.kind : null;
    var percentOff = Number(raw.percentOff);
    var amountOffCents = Number(raw.amountOffCents);
    if (kind === "percent" && !(percentOff > 0)) return null;
    if (kind === "amount" && !(amountOffCents > 0)) return null;
    if (!kind) return null;
    var minimum = Number(raw.minimumAmountCents);
    var estimated = Number(raw.estimatedDiscountCents);
    var checkedAt = Number(raw.checkedAt);
    return {
      checkedAt: checkedAt > 0 ? checkedAt : Date.now(),
      code,
      kind,
      percentOff: kind === "percent" ? Math.min(percentOff, 100) : null,
      amountOffCents: kind === "amount" ? Math.round(amountOffCents) : null,
      minimumAmountCents: minimum > 0 ? Math.round(minimum) : 0,
      firstTimeOnly: Boolean(
        raw.firstTimeOnly || (raw.restrictions && raw.restrictions.firstTimeOnly)
      ),
      estimatedDiscountCents: estimated > 0 ? Math.round(estimated) : 0
    };
  };

  var promoDiscountFor = (promo, subtotalDollars) => {
    var p = normalizeAppliedPromo(promo);
    var subCents = Math.round((Number(subtotalDollars) || 0) * 100);
    if (!p || subCents <= 0) return 0;
    if (p.minimumAmountCents > 0 && subCents < p.minimumAmountCents) return 0;
    var cents =
      p.kind === "percent"
        ? Math.round((subCents * p.percentOff) / 100)
        : Math.min(subCents, p.amountOffCents);
    return Math.max(0, Math.min(subCents, cents)) / 100;
  };

  var checkPromoCode = (code, items, giftOpts, getCheckoutMod, loadCheckout) => {
    var clean = normalizePromoCode(code);
    if (!clean) return Promise.resolve({ valid: false, reason: "malformed" });
    var err = (msg, reason) => Object.assign(new Error(msg), { reason });
    var run = (co) => {
      var payload = { code: clean, items: co.toCheckoutPayload(items).items };
      if (giftOpts && giftOpts.isGiftOrder && giftOpts.giftWrap) {
        payload.isGiftOrder = true;
        payload.giftWrap = true;
      }
      return postJson(PROMO_PREVIEW_URL, payload, PROMO_CHECK_TIMEOUT_MS).then(
        (r) => {
          if (r.status === 429) throw err(getUtils().GIFT_CARD_THROTTLED, "rate_limited");
          if (!r.ok || !r.data || typeof r.data !== "object") {
            throw err("Codes can't be checked right now.", "unavailable");
          }
          return r.data;
        },
        (e) => {
          throw err(
            "Codes can't be checked right now.",
            e?.name === "AbortError" ? "unavailable" : "network"
          );
        }
      );
    };
    var mod = isFn(getCheckoutMod)
      ? getCheckoutMod()
      : env().YL_CART_CHECKOUT || cjsReq("./cart-checkout.js");
    return mod
      ? run(mod)
      : isFn(loadCheckout)
        ? loadCheckout().then(run, () => {
            throw err("Codes can't be checked right now.", "unavailable");
          })
        : Promise.reject(err("Codes can't be checked right now.", "unavailable"));
  };

  var promoCopy = (reason, verdict) => {
    var pb = env().YL_PROMO_BANNER || cjsReq("./promo-banner.js");
    if (pb && isFn(pb.promoCopy)) return pb.promoCopy(reason, verdict);
    var fb = verdict && isStr(verdict.error) ? verdict.error : "";
    return (
      fb || tr("cart.promoUnavailable", "Codes can't be checked right now. Try again in a moment.")
    );
  };

  var create = (ctx) => {
    var state = ctx.state;
    var promoCartSig = null;
    var promoRevalidateTimer = null;

    var cartSignature = (items) => cartSignatureOf(items, state.isGiftOrder && state.giftWrap);

    var removePromo = (focusToggle) => {
      state.appliedPromo = null;
      state.promoOpen = false;
      state.promoError = "";
      state.promoDraft = "";
      promoCartSig = null;
      ctx.pendingPromo("");
      ctx.save();
      ctx.render();
      if (focusToggle) ctx.restoreFooterFocus(".yl-cart-promo-toggle");
      ctx.announce(tr("cart.promoRemoved", "Promo code removed"));
    };

    var applyPromoCode = (verdict) => {
      var normalized = normalizeAppliedPromo(verdict);
      if (!normalized) return false;
      ctx.pendingPromo("");
      state.appliedPromo = normalized;
      state.promoOpen = false;
      state.promoError = "";
      state.promoDraft = "";
      promoCartSig = cartSignature(state.items);
      ctx.save();
      ctx.render();
      var off = money(promoDiscountFor(normalized, ctx.cartTotals().goodsSubtotal));
      ctx.announce(
        tr(
          "tpl.promoApplied",
          { code: normalized.code, amount: off },
          "Promo code " + normalized.code + " applied (" + off + " off)"
        )
      );
      ctx.track("Promo Code Applied");
      return true;
    };

    var bannerCtx = () => {
      var a11y = env().YL_A11y || root.YL_A11y || cjsReq("./modules/a11y-focus-live.js");
      return {
        state,
        siteConf: () => env().YL_CONTENT?.site || {},
        subtotal: ctx.subtotal,
        promoGoodsSubtotal: () => ctx.cartTotals().goodsSubtotal,
        tr,
        save: ctx.save,
        render: ctx.render,
        showNotice: ctx.showNotice,
        announce: ctx.announce,
        track: ctx.track,
        removePromo,
        pendingPromo: ctx.pendingPromo,
        normalizePromoCode,
        normalizeAppliedPromo,
        checkPromoCode: (code, items, giftOpts) =>
          checkPromoCode(
            code,
            items,
            giftOpts !== undefined
              ? giftOpts
              : state.isGiftOrder && state.giftWrap && items === state.items && !shipsNothing(items)
                ? { isGiftOrder: true, giftWrap: true }
                : null,
            () => env().YL_CART_CHECKOUT || cjsReq("./cart-checkout.js"),
            ctx.loadCheckout
          ),
        applyPromoCode,
        promoDiscountFor,
        promoReasonClass,
        isFatalPromoReason,
        focusIsIn: (sel) => (a11y?.focusIsIn ? a11y.focusIsIn(sel) : true),
        focusedFooterId: () => ctx.getDrawerCtrl()?.focusedFooterId?.() || "",
        restoreFooterFocus: ctx.restoreFooterFocus,
        clearSig: () => {
          promoCartSig = null;
        }
      };
    };

    var revalidatePromo = () => {
      promoRevalidateTimer = null;
      if (state.appliedPromo && !ctx.buyingGiftCard() && state.items.length) {
        ctx.runPromo((pb, c) => pb.revalidate(c));
      }
    };

    var schedulePromoRevalidate = () => {
      var sig = cartSignature(state.items);
      if (promoCartSig === null) {
        promoCartSig = sig;
        return;
      }
      if (sig === promoCartSig) return;
      promoCartSig = sig;
      clearTimeout(promoRevalidateTimer);
      promoRevalidateTimer = setTimeout(revalidatePromo, PROMO_REVALIDATE_MS);
    };

    var hydrateStored = () => {
      if (!state.appliedPromo) return;
      state.appliedPromo = normalizeAppliedPromo(state.appliedPromo);
      if (state.appliedPromo) {
        if (
          state.items.length &&
          Date.now() - Number(state.appliedPromo.checkedAt || 0) > PROMO_RECHECK_MS
        ) {
          promoCartSig = cartSignature(state.items);
          setTimeout(revalidatePromo, 0);
        }
      } else {
        ctx.save();
      }
      ctx.render();
    };

    var initPromo = (urlPromo) => {
      if (state.appliedPromo) hydrateStored();
      var staged = ctx.pendingPromo();
      if (urlPromo && staged === urlPromo) ctx.checkAndApplyPromoCode(urlPromo, 1);
      else if (staged && state.items.length) ctx.applyPendingPromo();
      else if (staged || state.appliedPromo) ctx.syncPromoBanner();
    };

    var trackPromoRejected = (reason) => {
      ctx.track("Promo Code Rejected", { reason: promoReasonClass(reason) });
    };

    return {
      removePromo,
      applyPromoCode,
      schedulePromoRevalidate,
      revalidatePromo,
      hydrateStored,
      initPromo,
      bannerCtx,
      trackPromoRejected,
      clearSig: () => {
        promoCartSig = null;
      },
      setSig: () => {
        promoCartSig = cartSignature(state.items);
      }
    };
  };

  root.YL_CART_PROMO = {
    cartSignatureOf,
    normalizeAppliedPromo,
    promoDiscountFor,
    promoReasonClass,
    isFatalPromoReason,
    checkPromoCode,
    promoCopy,
    create
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = root.YL_CART_PROMO;
  }
})(typeof window !== "undefined" ? window : globalThis);
