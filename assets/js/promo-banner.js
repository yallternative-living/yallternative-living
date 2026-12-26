/* global module */
/**
 * @fileoverview Storefront promo status banner and PDP staged-promo validator.
 * Loaded on demand by assets/js/cart.js only when a promo code is staged or
 * applied so shoppers without a promo code download zero extra JS.
 */
(function (root) {
  "use strict";

  var BANNER_ID = "yl-promo-banner";
  var DISMISSED_KEY = "yl_promo_banner_dismissed";
  var MIN_KEY = "yl_pending_promo_min";
  var GIFT_CARD_ID = "yallternative-gift-card";
  var dismissedMem = "";
  var minMem = 0;

  function buyingGC(items) {
    return (items || []).some(function (it) {
      return it && String(it.id) === GIFT_CARD_ID;
    });
  }

  function readDismissed() {
    try {
      if (typeof sessionStorage !== "undefined") {
        return sessionStorage.getItem(DISMISSED_KEY) || "";
      }
    } catch {
      /* storage unavailable */
    }
    return dismissedMem;
  }

  function writeDismissed(val) {
    dismissedMem = val || "";
    try {
      if (typeof sessionStorage !== "undefined") {
        if (dismissedMem) sessionStorage.setItem(DISMISSED_KEY, dismissedMem);
        else sessionStorage.removeItem(DISMISSED_KEY);
      }
    } catch {
      /* storage unavailable */
    }
  }

  function pendingMin(cents) {
    var set = arguments.length > 0;
    if (set) minMem = cents > 0 ? Math.round(Number(cents)) : 0;
    try {
      if (typeof sessionStorage !== "undefined") {
        if (!set) return Math.max(0, parseInt(sessionStorage.getItem(MIN_KEY), 10) || 0);
        if (minMem) sessionStorage.setItem(MIN_KEY, String(minMem));
        else sessionStorage.removeItem(MIN_KEY);
      }
    } catch {
      /* storage unavailable */
    }
    return minMem;
  }

  function isClearPending(reason, isFatal) {
    return (
      reason !== "minimum_not_met" &&
      reason !== "gift_card_purchase" &&
      (isFatal(reason) || reason === "first_order_only")
    );
  }

  function formatMoney(dollars) {
    var n = Math.max(0, Number(dollars) || 0);
    var cents = Math.round(n * 100);
    return cents % 100 === 0 ? "$" + cents / 100 : "$" + (cents / 100).toFixed(2);
  }

  function buildBannerModel(ctx) {
    if (!ctx || ctx.siteConf().enablePromoCodes === false) return null;
    var tr =
      typeof ctx.tr === "function"
        ? ctx.tr
        : function (k, v, fb) {
            return fb;
          };
    var s = ctx.state;
    var applied = s.appliedPromo;
    var pending = ctx.pendingPromo();
    var isGC = buyingGC(s.items);
    var sub = ctx.subtotal(s.items);
    var subCents = Math.max(0, Math.round((Number(sub) || 0) * 100));

    if (applied && applied.code) {
      var minCents = Math.max(0, Math.round(Number(applied.minimumAmountCents) || 0));
      var discount = ctx.promoDiscountFor(applied, sub);
      if (isGC) {
        return {
          code: applied.code,
          state: "gift-card",
          key: applied.code + ":gift-card",
          text: ctx.promoGiftCardPurchaseNotice()
        };
      }
      if (minCents > 0 && !(discount > 0)) {
        var remCents = Math.max(0, minCents - subCents);
        var minStr = formatMoney(minCents / 100);
        return {
          code: applied.code,
          state: "minimum",
          key: applied.code + ":minimum:" + minCents,
          text:
            remCents > 0
              ? tr(
                  "tpl.promoBannerAddMore",
                  { amount: formatMoney(remCents / 100), min: minStr },
                  "Add " + formatMoney(remCents / 100) + " more (" + minStr + " minimum) to apply."
                )
              : tr(
                  "tpl.promoBannerNeedsMin",
                  { min: minStr },
                  "Needs a subtotal of at least " + minStr + " to apply."
                )
        };
      }
      return {
        code: applied.code,
        state: "applied",
        key: applied.code + ":applied",
        text:
          discount > 0
            ? tr(
                "tpl.promoBannerAppliedOff",
                { amount: formatMoney(discount) },
                "Applied (" + formatMoney(discount) + " off)."
              )
            : tr("promo.bannerApplied", null, "Applied to your order.")
      };
    }

    if (!pending) return null;
    if (isGC) {
      return {
        code: pending,
        state: "gift-card",
        key: pending + ":gift-card",
        text: ctx.promoGiftCardPurchaseNotice()
      };
    }
    var pendingMinCents = pendingMin();
    if (pendingMinCents > 0) {
      var shortfallCents = Math.max(0, pendingMinCents - subCents);
      var thresholdStr = formatMoney(pendingMinCents / 100);
      return {
        code: pending,
        state: "minimum",
        key: pending + ":minimum:" + pendingMinCents,
        text:
          shortfallCents > 0
            ? tr(
                "tpl.promoBannerAddMore",
                { amount: formatMoney(shortfallCents / 100), min: thresholdStr },
                "Add " +
                  formatMoney(shortfallCents / 100) +
                  " more (" +
                  thresholdStr +
                  " minimum) to apply."
              )
            : tr(
                "tpl.promoBannerSavedMin",
                { min: thresholdStr },
                "Saved (" + thresholdStr + " minimum) — applies automatically."
              )
      };
    }
    return {
      code: pending,
      state: "staged",
      key: pending + ":staged",
      text: tr("promo.bannerSaved", null, "Saved — applies automatically when you add an item.")
    };
  }

  function removeEl() {
    if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
    var el = document.getElementById(BANNER_ID);
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  function sync(ctx) {
    var model = buildBannerModel(ctx);
    if (!model) {
      writeDismissed("");
      removeEl();
      return null;
    }
    if (readDismissed() === model.key) {
      removeEl();
      return model;
    }
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
      return model;
    }
    var el =
      typeof document.getElementById === "function" ? document.getElementById(BANNER_ID) : null;
    if (!el) {
      el = document.createElement("div");
      el.id = BANNER_ID;
      el.className = "yl-promo-banner";
      el.setAttribute("role", "status");
      el.setAttribute("aria-live", "polite");
      var host =
        (typeof document.querySelector === "function" && document.querySelector("main")) ||
        document.body;
      if (host && typeof host.appendChild === "function") host.appendChild(el);
    }
    el.setAttribute("data-state", model.state);

    var bodyEl = document.createElement("div");
    bodyEl.className = "yl-promo-banner-body";

    var codeEl = document.createElement("span");
    codeEl.className = "yl-promo-banner-code";
    codeEl.textContent = model.code;

    var textEl = document.createElement("span");
    textEl.className = "yl-promo-banner-text";
    textEl.textContent = model.text;

    bodyEl.appendChild(codeEl);
    bodyEl.appendChild(textEl);

    var actionsEl = document.createElement("div");
    actionsEl.className = "yl-promo-banner-actions";

    var removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "yl-promo-banner-remove";
    removeBtn.textContent = ctx.tr("cart.remove", null, "Remove");
    removeBtn.setAttribute(
      "aria-label",
      ctx.tr("cart.promoRemove", null, "Remove promo code") + " " + model.code
    );
    removeBtn.addEventListener("click", function () {
      writeDismissed("");
      ctx.removePromo(false);
    });

    var dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "yl-promo-banner-dismiss";
    dismissBtn.setAttribute(
      "aria-label",
      typeof ctx.tr === "function"
        ? ctx.tr("promo.bannerDismiss", null, "Dismiss promo banner")
        : "Dismiss promo banner"
    );
    dismissBtn.textContent = "\u00d7";
    dismissBtn.addEventListener("click", function () {
      writeDismissed(model.key);
      removeEl();
    });

    actionsEl.appendChild(removeBtn);
    actionsEl.appendChild(dismissBtn);

    el.textContent = "";
    el.appendChild(bodyEl);
    el.appendChild(actionsEl);
    return model;
  }

  function stagedDetail(minCents, subCents, tr) {
    var t =
      typeof tr === "function"
        ? tr
        : function (k, v, fb) {
            return fb;
          };
    if (!(minCents > 0)) {
      return t("promo.stagedEligible", null, "Saved — applies automatically when eligible.");
    }
    var shortfall = Math.max(0, minCents - subCents);
    var minStr = formatMoney(minCents / 100);
    return shortfall > 0
      ? t(
          "tpl.promoStagedAddMore",
          { amount: formatMoney(shortfall / 100), min: minStr },
          "Add " + formatMoney(shortfall / 100) + " more (" + minStr + " minimum)."
        )
      : t(
          "tpl.promoMinimum",
          { amount: minStr },
          "This code needs a subtotal of at least " + minStr + "."
        );
  }

  function failDrawer(ctx, code, reason, data) {
    var s = ctx.state;
    s.promoOpen = true;
    if (code) s.promoDraft = code;
    s.promoError = ctx.promoCopy(reason, data);
    s.optionsOpen = null;
    ctx.track("Promo Code Rejected", { reason: reason });
    ctx.render();
    ctx.announce(s.promoError);
  }

  function revalidate(ctx) {
    var s = ctx && ctx.state;
    var promo = s && s.appliedPromo;
    if (!promo || buyingGC(s.items) || !s.items.length) return Promise.resolve();
    return ctx
      .checkPromoCode(promo.code, s.items)
      .then(function (data) {
        if (!s.appliedPromo || s.appliedPromo.code !== promo.code) return;
        if (data && data.valid) {
          s.appliedPromo = ctx.normalizeAppliedPromo(data) || s.appliedPromo;
          ctx.save();
          ctx.render();
          return;
        }
        var reason = ctx.promoReasonClass(data && data.reason);
        ctx.track("Promo Code Rejected", { reason: reason });
        if (reason === "minimum_not_met") {
          s.appliedPromo.minimumAmountCents = Number(data && data.minimumAmountCents) || 0;
          ctx.save();
          ctx.render();
          return;
        }
        if (!ctx.isFatalPromoReason(reason)) return;
        s.appliedPromo = null;
        ctx.clearSig();
        ctx.save();
        failDrawer(ctx, "", reason, data);
      })
      .catch(function () {
        /* offline or throttled: local estimate stands */
      });
  }

  function checkAndApply(rawCode, showErrors, ctx) {
    if (!ctx || ctx.siteConf().enablePromoCodes === false) return Promise.resolve(false);
    var s = ctx.state;
    var code = ctx.normalizePromoCode(rawCode);
    if (!code) return Promise.resolve(false);
    var buying = buyingGC(s.items);
    if (!s.items.length || buying) {
      ctx.pendingPromo(code);
      if (buying) {
        ctx.showNotice(ctx.promoGiftCardPurchaseNotice());
      } else {
        var savedSpec = [
          "tpl.promoSaved",
          { code: code },
          "Promo code " + code + " saved — applies when you add an item."
        ];
        ctx.showNotice(ctx.tr.apply(null, savedSpec), savedSpec);
      }
      return Promise.resolve(false);
    }
    var fail = function (reason, data) {
      if (!showErrors) return false;
      failDrawer(ctx, code, reason, data);
      return false;
    };
    return ctx
      .checkPromoCode(code, s.items)
      .then(function (data) {
        if (ctx.applyPromoCode(data)) {
          var off = ctx.promoDiscountFor(s.appliedPromo, ctx.subtotal(s.items));
          var appliedSpec =
            off > 0
              ? [
                  "tpl.promoApplied",
                  { code: s.appliedPromo.code, amount: formatMoney(off) },
                  "Promo code " + s.appliedPromo.code + " applied (" + formatMoney(off) + " off)"
                ]
              : [
                  "tpl.promoAppliedSimple",
                  { code: s.appliedPromo.code },
                  "Promo code " + s.appliedPromo.code + " applied."
                ];
          ctx.showNotice(ctx.tr.apply(null, appliedSpec), appliedSpec);
          return true;
        }
        var reason = ctx.promoReasonClass(data && data.reason);
        if (reason === "minimum_not_met") {
          ctx.pendingPromo(code);
          pendingMin(Number(data && data.minimumAmountCents) || 0);
          ctx.track("Promo Code Rejected", { reason: reason });
          ctx.render();
          ctx.announce(ctx.promoCopy(reason, data));
          return false;
        }
        if (reason === "gift_card_purchase") {
          ctx.pendingPromo(code);
          ctx.showNotice(ctx.promoGiftCardPurchaseNotice());
          return false;
        }
        if (isClearPending(reason, ctx.isFatalPromoReason)) ctx.pendingPromo("");
        return fail(reason, data);
      })
      .catch(function (err) {
        return fail(ctx.promoReasonClass((err && err.reason) || "network"));
      });
  }

  function resolvePdpPromo(item, ctx) {
    if (
      !item ||
      !item.id ||
      !ctx ||
      ctx.siteConf().enablePromoCodes === false ||
      String(item.id) === GIFT_CARD_ID
    ) {
      return Promise.resolve({ discountCode: null, notice: "" });
    }
    var s = ctx.state;
    if (s.appliedPromo && s.appliedPromo.code) {
      return Promise.resolve({ discountCode: s.appliedPromo.code, notice: "" });
    }
    var staged = ctx.pendingPromo();
    if (!staged) return Promise.resolve({ discountCode: null, notice: "" });
    return ctx
      .checkPromoCode(staged, [item])
      .then(function (data) {
        if (data && data.valid) {
          return {
            discountCode: ctx.normalizePromoCode(data.code) || staged,
            notice: "",
            verdict: data
          };
        }
        var reason = ctx.promoReasonClass(data && data.reason);
        if (reason === "minimum_not_met") {
          var minCents = Number(data && data.minimumAmountCents) || 0;
          if (minCents > 0) pendingMin(minCents);
          sync(ctx);
          return { discountCode: null, notice: ctx.promoCopy(reason, data) };
        }
        if (isClearPending(reason, ctx.isFatalPromoReason)) {
          ctx.pendingPromo("");
          sync(ctx);
          return { discountCode: null, notice: ctx.promoCopy(reason, data) };
        }
        return { discountCode: null, notice: "" };
      })
      .catch(function () {
        return { discountCode: null, notice: "" };
      });
  }

  function applyFromDrawer(code, ctx) {
    var s = ctx.state;
    var fail = function (reason, data) {
      var hadFocus = ctx.focusIsIn(".yl-cart-promo-wrap");
      s.promoError = ctx.promoCopy(reason, data);
      ctx.track("Promo Code Rejected", { reason: reason });
      var elsewhere = hadFocus ? "" : ctx.focusedFooterId();
      ctx.render();
      if (hadFocus) ctx.restoreFooterFocus(".yl-cart-promo-input");
      else if (elsewhere) ctx.restoreFooterFocus("#" + elsewhere);
    };
    return ctx
      .checkPromoCode(code, s.items)
      .then(function (data) {
        s.promoLoading = false;
        var hadFocus = ctx.focusIsIn(".yl-cart-promo-wrap");
        if (ctx.applyPromoCode(data)) {
          if (hadFocus) ctx.restoreFooterFocus(".yl-cart-promo-remove");
        } else {
          fail(ctx.promoReasonClass(data && data.reason), data);
        }
      })
      .catch(function (err) {
        s.promoLoading = false;
        fail(ctx.promoReasonClass((err && err.reason) || "network"));
      });
  }

  var api = {
    BANNER_ID: BANNER_ID,
    buildBannerModel: buildBannerModel,
    pendingMin: pendingMin,
    resetPending: function () {
      pendingMin(0);
      writeDismissed("");
    },
    stagedDetail: stagedDetail,
    revalidate: revalidate,
    sync: sync,
    clearDismissed: function () {
      writeDismissed("");
    },
    applyFromDrawer: applyFromDrawer,
    checkAndApply: checkAndApply,
    resolvePdpPromo: resolvePdpPromo
  };

  root.YL_PROMO_BANNER = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : this);
