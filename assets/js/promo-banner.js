/* global module, require */
/**
 * @fileoverview Storefront promo status banner and PDP staged-promo validator.
 * Loaded on demand by assets/js/cart.js only when a promo code is staged or
 * applied so shoppers without a promo code download zero extra JS.
 */
(function (root) {
  "use strict";

  var utils =
    (root && root.YL_UTILS) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./storefront-utils.js")
      : {});
  var BANNER_ID = "yl-promo-banner";
  var DISMISSED_KEY = "yl_promo_banner_dismissed";
  var MIN_KEY = "yl_pending_promo_min";
  var GIFT_CARD_ID = utils.GIFT_CARD_ID || "yallternative-gift-card";
  var PDP_CACHE_TTL_MS = 60000;
  var PROMO_UNAVAILABLE = "Codes can't be checked right now. Try again in a moment.";
  var PROMO_COPY_MAP = {
    unknown: ["cart.promoUnknown", "That code isn't valid."],
    expired: ["cart.promoExpired", "That code has expired or has already been used."],
    not_applicable: [
      "cart.promoNotApplicable",
      "That code doesn't apply to anything in this cart."
    ],
    malformed: ["cart.promoMalformed", "Codes are letters and numbers only, up to 40 characters."],
    gift_card: [
      "cart.promoLooksLikeGiftCard",
      "That looks like a gift card. Enter it in the gift card box instead."
    ],
    disabled: ["cart.promoDisabled", "Promo codes aren't available right now."],
    rate_limited: ["cart.promoThrottled", utils.GIFT_CARD_THROTTLED],
    rejected: ["cart.promoRejected", "That code couldn't be applied to this order."]
  };

  function promoGiftCardPurchaseNotice(trFn) {
    var t = typeof trFn === "function" ? trFn : utils.tr;
    return t(
      "cart.promoGiftCardPurchase",
      "Codes can't be used to buy gift cards. Take the gift card out of the cart to use one."
    );
  }

  function promoCopy(reason, verdict, trFn) {
    var t = typeof trFn === "function" ? trFn : utils.tr;
    var fallback = verdict && typeof verdict.error === "string" ? verdict.error : "";
    if (reason === "minimum_not_met") {
      var minCents = verdict && Number(verdict.minimumAmountCents);
      if (Number.isFinite(minCents) && minCents > 0) {
        var amount = utils.money(minCents / 100);
        return t(
          "tpl.promoMinimum",
          { amount: amount },
          fallback || "This code needs a subtotal of at least " + amount + "."
        );
      }
      return fallback || t("cart.promoRejected", "That code couldn't be applied to this order.");
    }
    if (reason === "gift_card_purchase") return promoGiftCardPurchaseNotice(t);
    if (reason === "cart_invalid") {
      return fallback || t("cart.promoUnavailable", PROMO_UNAVAILABLE);
    }
    var pair = PROMO_COPY_MAP[reason];
    return pair
      ? t(pair[0], fallback || pair[1])
      : t("cart.promoUnavailable", fallback || PROMO_UNAVAILABLE);
  }
  var dismissedMem = "";
  var minMem = 0;
  var pdpPreviewCache = {};
  var watchBannerResize = null;
  var lastOutsideFocus = null;
  var focusTrackerBound = false;
  var pdpConfirmState = {
    el: null,
    observer: null,
    qtyInput: null,
    qtyHandler: null,
    onInvalidate: null,
    promoSig: ""
  };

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
    return utils.money(Math.max(0, Number(dollars) || 0));
  }

  function cartPromoSubtotal(ctx) {
    if (ctx && typeof ctx.promoGoodsSubtotal === "function") return ctx.promoGoodsSubtotal();
    return ctx && typeof ctx.subtotal === "function" ? ctx.subtotal(ctx.state.items) : 0;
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
    var sub = cartPromoSubtotal(ctx);
    var subCents = Math.max(0, Math.round((Number(sub) || 0) * 100));

    if (applied && applied.code) {
      var minCents = Math.max(0, Math.round(Number(applied.minimumAmountCents) || 0));
      var discount = ctx.promoDiscountFor(applied, sub);
      if (isGC) {
        return {
          code: applied.code,
          state: "gift-card",
          key: applied.code + ":gift-card",
          text: promoGiftCardPurchaseNotice(ctx.tr)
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
        text: promoGiftCardPurchaseNotice(ctx.tr)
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

  function getA11y() {
    if (root && root.YL_A11y) return root.YL_A11y;
    if (typeof window !== "undefined" && window.YL_A11y) return window.YL_A11y;
    if (typeof require === "function") {
      try {
        return require("./modules/a11y-focus-live.js");
      } catch {
        return null;
      }
    }
    return null;
  }

  function trackOutsideFocus(e) {
    var target = e && e.target;
    if (
      !target ||
      typeof document === "undefined" ||
      target === document ||
      target === document.body ||
      target === document.documentElement ||
      typeof target.focus !== "function"
    ) {
      return;
    }
    var banner =
      typeof document.getElementById === "function" ? document.getElementById(BANNER_ID) : null;
    if (banner && typeof banner.contains === "function" && banner.contains(target)) {
      return;
    }
    lastOutsideFocus = target;
  }

  function ensureFocusTracker() {
    if (
      focusTrackerBound ||
      typeof document === "undefined" ||
      typeof document.addEventListener !== "function"
    ) {
      return;
    }
    document.addEventListener("focusin", trackOutsideFocus, true);
    focusTrackerBound = true;
  }

  function isFocusInside(el) {
    if (!el || typeof document === "undefined") return false;
    var active = document.activeElement;
    if (!active || active === document.body || active === document.documentElement) return false;
    if (active === el) return true;
    if (typeof el.contains === "function" && el.contains(active)) return true;
    if (typeof active.closest === "function" && active.closest("#" + BANNER_ID) === el) {
      return true;
    }
    var cur = active.parentNode;
    while (cur) {
      if (cur === el) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  function recoverBannerFocus(el) {
    if (!isFocusInside(el)) return false;
    var target = lastOutsideFocus;
    if (
      target &&
      el &&
      (target === el || (typeof el.contains === "function" && el.contains(target)))
    ) {
      target = null;
    }
    var a11y = getA11y();
    if (a11y && typeof a11y.restoreFocus === "function") {
      var restored = a11y.restoreFocus(target, {
        fallback: ["main", ".cart-toggle"],
        allowProgrammatic: true
      });
      if (restored) return true;
    }
    var fb =
      (target && typeof target.focus === "function" && target) ||
      (typeof document.querySelector === "function" &&
        (document.querySelector("main") || document.querySelector(".cart-toggle")));
    if (fb && typeof fb.focus === "function") {
      if (
        fb.tagName === "MAIN" &&
        typeof fb.setAttribute === "function" &&
        (!fb.hasAttribute || !fb.hasAttribute("tabindex"))
      ) {
        fb.setAttribute("tabindex", "-1");
      }
      fb.focus();
      return true;
    }
    return false;
  }

  function clearBannerHeightVar() {
    if (watchBannerResize) watchBannerResize([null]);
    if (
      typeof document !== "undefined" &&
      document.documentElement &&
      document.documentElement.style &&
      typeof document.documentElement.style.removeProperty === "function"
    ) {
      document.documentElement.style.removeProperty("--promo-banner-h");
    }
  }

  function syncBannerHeight(el) {
    if (
      typeof document === "undefined" ||
      !document.documentElement ||
      !document.documentElement.style
    ) {
      return;
    }
    var rootStyle = document.documentElement.style;
    var target =
      el ||
      (typeof document.getElementById === "function" ? document.getElementById(BANNER_ID) : null);
    if (!target) {
      clearBannerHeightVar();
      return;
    }
    var rect =
      typeof target.getBoundingClientRect === "function" ? target.getBoundingClientRect() : null;
    var h = Math.ceil((rect && rect.height) || target.offsetHeight || 0);
    if (h > 0 && typeof rootStyle.setProperty === "function") {
      rootStyle.setProperty("--promo-banner-h", h + "px");
    } else if (typeof rootStyle.removeProperty === "function") {
      rootStyle.removeProperty("--promo-banner-h");
    }
  }

  function removeEl() {
    if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
    var el = document.getElementById(BANNER_ID);
    if (el) {
      recoverBannerFocus(el);
      if (el.parentNode) el.parentNode.removeChild(el);
    }
    clearBannerHeightVar();
  }

  function promoSigFor(ctx) {
    if (!ctx || !ctx.state) return "";
    var a = ctx.state.appliedPromo;
    var p = typeof ctx.pendingPromo === "function" ? ctx.pendingPromo() : "";
    return (a && a.code ? "a:" + a.code + ":" + (a.minimumAmountCents || 0) : "") + "|" + (p || "");
  }

  function disconnectConfirmWatchers() {
    if (pdpConfirmState.observer) {
      try {
        pdpConfirmState.observer.disconnect();
      } catch {
        /* ignore */
      }
      pdpConfirmState.observer = null;
    }
    if (pdpConfirmState.qtyInput && pdpConfirmState.qtyHandler) {
      if (typeof pdpConfirmState.qtyInput.removeEventListener === "function") {
        pdpConfirmState.qtyInput.removeEventListener("input", pdpConfirmState.qtyHandler);
        pdpConfirmState.qtyInput.removeEventListener("change", pdpConfirmState.qtyHandler);
      }
      pdpConfirmState.qtyInput = null;
      pdpConfirmState.qtyHandler = null;
    }
  }

  function clearPdpConfirm(notify) {
    disconnectConfirmWatchers();
    var el = pdpConfirmState.el;
    pdpConfirmState.el = null;
    if (el && el.parentNode && typeof el.parentNode.removeChild === "function") {
      el.parentNode.removeChild(el);
    }
    var cb = pdpConfirmState.onInvalidate;
    pdpConfirmState.onInvalidate = null;
    pdpConfirmState.promoSig = "";
    if (notify && typeof cb === "function") cb();
  }

  function clearPdpCache() {
    pdpPreviewCache = {};
  }

  function sync(ctx) {
    var nextSig = promoSigFor(ctx);
    if (pdpConfirmState.el && pdpConfirmState.promoSig && pdpConfirmState.promoSig !== nextSig) {
      clearPdpConfirm(true);
    }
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
    ensureFocusTracker();
    var a11y = getA11y();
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
    if (!lastOutsideFocus && a11y && typeof a11y.pickOpener === "function") {
      lastOutsideFocus = a11y.pickOpener(null, el);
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
    var activeLang =
      typeof window !== "undefined" &&
      window.YL_TRANSLATOR &&
      typeof window.YL_TRANSLATOR.getCurrentLanguage === "function"
        ? window.YL_TRANSLATOR.getCurrentLanguage()
        : "en";
    if (activeLang && activeLang !== "en") {
      removeBtn.setAttribute("data-yl-localized", activeLang);
    }
    removeBtn.setAttribute(
      "aria-label",
      ctx.tr("cart.promoRemove", null, "Remove promo code") + " " + model.code
    );
    removeBtn.addEventListener("click", function () {
      recoverBannerFocus(el);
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
      if (ctx && typeof ctx.announce === "function") {
        ctx.announce(
          typeof ctx.tr === "function"
            ? ctx.tr("promo.bannerDismissed", null, "Promo banner dismissed")
            : "Promo banner dismissed"
        );
      }
    });

    actionsEl.appendChild(removeBtn);
    actionsEl.appendChild(dismissBtn);

    el.textContent = "";
    el.appendChild(bodyEl);
    el.appendChild(actionsEl);
    if (!watchBannerResize && a11y && typeof a11y.createResizeWatcher === "function") {
      if (
        typeof window !== "undefined" &&
        !window.YL_A11yModal &&
        window.YL_UTILS &&
        typeof window.YL_UTILS.loadModule === "function"
      ) {
        window.YL_UTILS.loadModule("modules/a11y-modal", "YL_A11yModal")
          .then(function () {
            if (!watchBannerResize && a11y && typeof a11y.createResizeWatcher === "function") {
              watchBannerResize = a11y.createResizeWatcher(function () {
                syncBannerHeight();
              });
              watchBannerResize([el]);
            }
          })
          .catch(function () {});
      } else {
        watchBannerResize = a11y.createResizeWatcher(function () {
          syncBannerHeight();
        });
      }
    }
    if (watchBannerResize) watchBannerResize([el]);
    syncBannerHeight(el);
    if (pdpConfirmState.el) {
      var confirmBtnEl = pdpConfirmState.el.querySelector(".yl-buy-now-promo-confirm");
      var addBtnEl = pdpConfirmState.el.querySelector(".yl-buy-now-promo-add");
      if (confirmBtnEl && typeof ctx.tr === "function") {
        confirmBtnEl.textContent = ctx.tr("cart.continueFullPrice", null, "Continue at full price");
      }
      if (addBtnEl && typeof ctx.tr === "function") {
        addBtnEl.textContent = ctx.tr("shop.addToCart", null, "Add to Cart");
      }
      if (pdpConfirmState.lastReason) {
        var msgElLive = pdpConfirmState.el.querySelector(".yl-buy-now-promo-msg");
        if (msgElLive) {
          msgElLive.textContent = promoCopy(
            pdpConfirmState.lastReason,
            pdpConfirmState.lastData,
            ctx && ctx.tr
          );
        }
      }
    }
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
    s.promoError = promoCopy(reason, data, ctx && ctx.tr);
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
        ctx.showNotice(promoGiftCardPurchaseNotice(ctx.tr));
      } else {
        var savedSpec = [
          "tpl.promoSaved",
          { code: code },
          "Promo code " + code + " saved — applies when you add an item."
        ];
        ctx.showNotice(ctx.tr(...savedSpec), savedSpec);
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
          var off = ctx.promoDiscountFor(s.appliedPromo, cartPromoSubtotal(ctx));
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
          ctx.showNotice(ctx.tr(...appliedSpec), appliedSpec);
          return true;
        }
        var reason = ctx.promoReasonClass(data && data.reason);
        if (reason === "minimum_not_met") {
          ctx.pendingPromo(code);
          pendingMin(Number(data && data.minimumAmountCents) || 0);
          ctx.track("Promo Code Rejected", { reason: reason });
          ctx.render();
          ctx.announce(promoCopy(reason, data, ctx.tr));
          return false;
        }
        if (reason === "gift_card_purchase") {
          ctx.pendingPromo(code);
          ctx.showNotice(promoGiftCardPurchaseNotice(ctx.tr));
          return false;
        }
        if (isClearPending(reason, ctx.isFatalPromoReason)) ctx.pendingPromo("");
        return fail(reason, data);
      })
      .catch(function (err) {
        return fail(ctx.promoReasonClass((err && err.reason) || "network"));
      });
  }

  function singleItemSubtotalCents(item, ctx) {
    if (!item || !item.id || !ctx || typeof ctx.subtotal !== "function") return 0;
    var qty = Math.max(1, Number(item.qty) || 1);
    var variant = item.variantLabel || item.variant || "";
    if (Number(item.price) > 0 && typeof item.variantDelta === "number") {
      return Math.max(0, Math.round(ctx.subtotal([item]) * 100));
    }
    var catalog = root && root.YL_PRODUCTS && root.YL_PRODUCTS.products;
    var found = Array.isArray(catalog)
      ? catalog.find(function (p) {
          return p && String(p.id) === String(item.id);
        })
      : null;
    if (found && Number(found.price) > 0) {
      var delta = 0;
      if (variant && found.variants && Array.isArray(found.variants.options)) {
        var opt = found.variants.options.find(function (o) {
          return o && String(o.label) === String(variant);
        });
        if (opt) delta = Number(opt.priceDelta) || 0;
      }
      var priced = {
        id: String(item.id),
        price: Number(found.price) || 0,
        variantDelta: delta,
        qty: qty,
        variantLabel: variant
      };
      return Math.max(0, Math.round(ctx.subtotal([priced]) * 100));
    }
    if (Number(item.price) > 0) {
      return Math.max(0, Math.round(ctx.subtotal([item]) * 100));
    }
    return 0;
  }

  function readPdpCache(key) {
    var entry = pdpPreviewCache[key];
    if (!entry) return null;
    if (Date.now() - entry.at > PDP_CACHE_TTL_MS) {
      delete pdpPreviewCache[key];
      return null;
    }
    return entry.val;
  }

  function writePdpCache(key, val) {
    pdpPreviewCache[key] = { at: Date.now(), val: val };
    return val;
  }

  function isGlobalDeadPromo(reason) {
    return (
      reason === "expired" ||
      reason === "unknown" ||
      reason === "disabled" ||
      reason === "malformed"
    );
  }

  function resolvePdpPromo(item, ctx) {
    var empty = { discountCode: null, notice: "", requiresConfirmation: false };
    if (
      !item ||
      !item.id ||
      !ctx ||
      ctx.siteConf().enablePromoCodes === false ||
      String(item.id) === GIFT_CARD_ID
    ) {
      return Promise.resolve(empty);
    }
    var s = ctx.state;
    var applied = s && s.appliedPromo && s.appliedPromo.code ? s.appliedPromo : null;
    var staged = !applied ? ctx.pendingPromo() : "";
    var code = applied ? applied.code : staged;
    var source = applied ? "applied" : "staged";
    if (!code) return Promise.resolve(empty);

    var qty = Math.max(1, Number(item.qty) || 1);
    var variant = item.variantLabel || item.variant || "";
    var subCents = singleItemSubtotalCents(item, ctx);

    // Local minimum check before hitting /api/promo-preview (saves 5 req/min/IP rate-limit slots).
    var localMinCents = applied
      ? Math.max(0, Math.round(Number(applied.minimumAmountCents) || 0))
      : pendingMin();
    if (localMinCents > 0 && subCents > 0 && subCents < localMinCents) {
      var localMinData = { minimumAmountCents: localMinCents };
      return Promise.resolve({
        discountCode: null,
        notice: promoCopy("minimum_not_met", localMinData, ctx.tr),
        reason: "minimum_not_met",
        rawData: localMinData,
        code: code,
        source: source,
        requiresConfirmation: true
      });
    }

    var cacheKey = source + "|" + code + "|" + item.id + "|" + variant + "|" + qty + "|" + subCents;
    var cached = readPdpCache(cacheKey);
    if (cached) {
      return Promise.resolve(
        cached.reason
          ? Object.assign({}, cached, {
              notice: promoCopy(cached.reason, cached.rawData, ctx.tr)
            })
          : cached
      );
    }

    return ctx
      .checkPromoCode(code, [item])
      .then(function (data) {
        if (data && data.valid) {
          return writePdpCache(cacheKey, {
            discountCode: ctx.normalizePromoCode(data.code) || code,
            notice: "",
            requiresConfirmation: false,
            verdict: data
          });
        }
        var reason = ctx.promoReasonClass(data && data.reason);
        if (reason === "minimum_not_met") {
          var minCents = Number(data && data.minimumAmountCents) || 0;
          if (applied) {
            if (minCents > 0 && !applied.minimumAmountCents) {
              applied.minimumAmountCents = Math.round(minCents);
              ctx.save();
            }
          } else if (minCents > 0) {
            pendingMin(minCents);
            sync(ctx);
          }
          var minNotice = promoCopy(reason, data, ctx.tr);
          writePdpCache(cacheKey, {
            discountCode: null,
            notice: minNotice,
            reason: reason,
            rawData: data,
            code: code,
            source: source,
            requiresConfirmation: true
          });
          return {
            discountCode: null,
            notice: minNotice,
            reason: reason,
            rawData: data,
            code: code,
            source: source,
            requiresConfirmation: true
          };
        }
        if (applied) {
          if (data && data.valid === false) {
            if (isGlobalDeadPromo(reason)) {
              s.appliedPromo = null;
              if (typeof ctx.clearSig === "function") ctx.clearSig();
              ctx.save();
              if (typeof ctx.render === "function") ctx.render();
              sync(ctx);
            }
            if (ctx.isFatalPromoReason(reason) || reason === "first_order_only") {
              var appNotice = promoCopy(reason, data, ctx.tr);
              writePdpCache(cacheKey, {
                discountCode: null,
                notice: appNotice,
                reason: reason,
                rawData: data,
                code: code,
                source: source,
                requiresConfirmation: true
              });
              return {
                discountCode: null,
                notice: appNotice,
                reason: reason,
                rawData: data,
                code: code,
                source: source,
                requiresConfirmation: true
              };
            }
          }
          return { discountCode: applied.code, notice: "", requiresConfirmation: false };
        }
        if (isClearPending(reason, ctx.isFatalPromoReason)) {
          ctx.pendingPromo("");
          sync(ctx);
          var pendingNotice = promoCopy(reason, data, ctx.tr);
          writePdpCache(cacheKey, {
            discountCode: null,
            notice: pendingNotice,
            reason: reason,
            rawData: data,
            code: code,
            source: source,
            requiresConfirmation: true
          });
          return {
            discountCode: null,
            notice: pendingNotice,
            reason: reason,
            rawData: data,
            code: code,
            source: source,
            requiresConfirmation: true
          };
        }
        if (reason === "gift_card_purchase") {
          var gcNotice = promoCopy(reason, data, ctx.tr);
          writePdpCache(cacheKey, {
            discountCode: null,
            notice: gcNotice,
            reason: reason,
            rawData: data,
            code: code,
            source: source,
            requiresConfirmation: true
          });
          return {
            discountCode: null,
            notice: gcNotice,
            reason: reason,
            rawData: data,
            code: code,
            source: source,
            requiresConfirmation: true
          };
        }
        return empty;
      })
      .catch(function () {
        if (code) {
          return { discountCode: code, notice: "", requiresConfirmation: false };
        }
        return empty;
      });
  }

  function showPdpConfirm(btn, promoRes, opts) {
    opts = opts || {};
    var ctx = opts.ctx;
    var msg = (promoRes && promoRes.notice) || "";
    if (!msg) return null;
    clearPdpConfirm(false);
    var parent = btn && btn.parentNode;
    if (ctx && typeof ctx.announce === "function") {
      ctx.announce(msg);
    }
    if (
      !parent ||
      typeof document === "undefined" ||
      typeof document.createElement !== "function"
    ) {
      return null;
    }
    var existing =
      typeof parent.querySelector === "function"
        ? parent.querySelector(".yl-buy-now-promo-note")
        : null;
    if (existing && existing.parentNode && typeof existing.parentNode.removeChild === "function") {
      existing.parentNode.removeChild(existing);
    }

    var wrap = document.createElement("div");
    wrap.className = "yl-buy-now-promo-note";
    wrap.setAttribute("role", "status");

    var msgEl = document.createElement("p");
    msgEl.className = "yl-buy-now-promo-msg";
    msgEl.textContent = msg;
    wrap.appendChild(msgEl);

    var actionsEl = document.createElement("div");
    actionsEl.className = "yl-buy-now-promo-actions";

    var tr = function (key, fallback) {
      return ctx && typeof ctx.tr === "function" ? ctx.tr(key, null, fallback) : fallback;
    };

    var addBtn = null;
    var confirmBtn = document.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.className = "yl-buy-now-promo-btn yl-buy-now-promo-confirm";
    if (!opts.confirmLabel) {
      confirmBtn.setAttribute("data-i18n", "cart.continueFullPrice");
    }
    confirmBtn.textContent =
      opts.confirmLabel || tr("cart.continueFullPrice", "Continue at full price");
    confirmBtn.addEventListener("click", function () {
      if (opts.keepAfterConfirm) {
        var hadFocus = isFocusInside(confirmBtn);
        if (typeof opts.onConfirm === "function") opts.onConfirm(wrap, msgEl, confirmBtn);
        if (hadFocus && typeof document !== "undefined") {
          var active = document.activeElement;
          var btnDetached = !confirmBtn.parentNode || confirmBtn.isConnected === false;
          var focusLost =
            !active ||
            active === document.body ||
            active === document.documentElement ||
            (btnDetached && isFocusInside(confirmBtn));
          if (focusLost) {
            var a11y = getA11y();
            var recovered =
              a11y && typeof a11y.focusFallback === "function"
                ? a11y.focusFallback([msgEl, addBtn, btn, wrap], { allowProgrammatic: true })
                : false;
            if (!recovered && msgEl && typeof msgEl.focus === "function") {
              if (typeof msgEl.setAttribute === "function") {
                msgEl.setAttribute("tabindex", "-1");
              }
              msgEl.focus();
            }
          }
        }
        return;
      }
      clearPdpConfirm(false);
      if (typeof opts.onConfirm === "function") opts.onConfirm();
    });
    actionsEl.appendChild(confirmBtn);

    var siblingAdd =
      !opts.hideAddToCart && typeof parent.querySelector === "function"
        ? parent.querySelector("#pdpAddToCart, .yl-add-item")
        : null;
    var hasItemAdd = !!(opts.item && ctx && typeof ctx.addItem === "function");
    if (
      !opts.hideAddToCart &&
      (siblingAdd || typeof opts.onAddToCart === "function" || hasItemAdd)
    ) {
      addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "yl-buy-now-promo-btn yl-buy-now-promo-add";
      if (!opts.addLabel) {
        addBtn.setAttribute("data-i18n", "shop.addToCart");
      }
      addBtn.textContent = opts.addLabel || tr("shop.addToCart", "Add to Cart");
      addBtn.addEventListener("click", function () {
        clearPdpConfirm(false);
        if (siblingAdd && typeof siblingAdd.click === "function") {
          siblingAdd.click();
        } else if (typeof opts.onAddToCart === "function") {
          opts.onAddToCart();
        } else if (hasItemAdd) {
          ctx.addItem(opts.item);
        }
      });
      actionsEl.appendChild(addBtn);
    }

    wrap.appendChild(actionsEl);
    parent.appendChild(wrap);

    pdpConfirmState.el = wrap;
    pdpConfirmState.lastReason = (promoRes && promoRes.reason) || "";
    pdpConfirmState.lastData = (promoRes && promoRes.rawData) || null;
    pdpConfirmState.onInvalidate =
      typeof opts.onInvalidate === "function" ? opts.onInvalidate : null;
    pdpConfirmState.promoSig = promoSigFor(ctx);

    var onMutate = function () {
      clearPdpConfirm(true);
    };
    if (typeof MutationObserver === "function" && btn && btn.nodeType === 1) {
      pdpConfirmState.observer = new MutationObserver(onMutate);
      pdpConfirmState.observer.observe(btn, {
        attributes: true,
        attributeFilter: [
          "data-item-id",
          "data-item-price",
          "data-item-quantity",
          "data-item-custom1-value"
        ]
      });
    }
    var qtyInput =
      typeof document.getElementById === "function" ? document.getElementById("pdpQty") : null;
    if (qtyInput && typeof qtyInput.addEventListener === "function") {
      pdpConfirmState.qtyInput = qtyInput;
      pdpConfirmState.qtyHandler = onMutate;
      qtyInput.addEventListener("input", onMutate);
      qtyInput.addEventListener("change", onMutate);
    }

    if (typeof confirmBtn.focus === "function") confirmBtn.focus();
    return wrap;
  }

  function promoSectionHTML(d) {
    var tr = utils.tr;
    var escapeHtml = utils.escapeHtml;
    var money = utils.money;
    var state = d.state;
    var promo = state.appliedPromo;
    var staged = !promo ? d.pendingPromo() : "";
    var buyingCard = d.buyingCard;
    var html = '<div class="yl-cart-giftcard-wrap yl-cart-promo-wrap">';
    if (promo || staged) {
      var minCents = promo ? promo.minimumAmountCents : pendingMin();
      var detail = buyingCard
        ? promoGiftCardPurchaseNotice()
        : !promo
          ? stagedDetail(minCents, Math.round(d.subtotal(state.items) * 100), tr)
          : minCents > 0 && !(d.promoDiscount > 0)
            ? tr(
                "tpl.promoMinimum",
                { amount: money(minCents / 100) },
                "This code needs a subtotal of at least " + money(minCents / 100) + "."
              )
            : (promo.kind === "percent"
                ? tr(
                    "tpl.promoPercentOff",
                    { percent: promo.percentOff },
                    promo.percentOff + "% off"
                  )
                : tr(
                    "tpl.promoAmountOff",
                    { amount: money(promo.amountOffCents / 100) },
                    money(promo.amountOffCents / 100) + " off"
                  )) +
              (promo.firstTimeOnly ? " · " + tr("cart.promoFirstOrder", "first order only") : "");
      html += d.appliedBannerHTML(
        " yl-cart-promo-applied" + (buyingCard || !promo ? " yl-cart-promo-idle" : ""),
        "tag",
        promo ? promo.code : staged,
        buyingCard || !promo ? " yl-cart-promo-notice" : " yl-cart-promo-terms",
        escapeHtml(detail),
        "",
        " yl-cart-promo-remove",
        "",
        escapeHtml(tr("cart.promoRemove", "Remove promo code")),
        escapeHtml(tr("cart.remove", "Remove"))
      );
    } else {
      var ph = escapeHtml(tr("cart.promoPlaceholder", "Promo code"));
      html +=
        '<button type="button" class="yl-cart-giftcard-toggle yl-cart-promo-toggle" aria-expanded="' +
        (state.promoOpen ? "true" : "false") +
        '">' +
        d.tagIcon +
        " " +
        escapeHtml(d.prompt) +
        "</button>" +
        d.codeFormHTML(
          state.promoOpen,
          true,
          ph,
          48,
          ph,
          state.promoDraft,
          state.promoError,
          state.promoLoading,
          buyingCard
            ? '<div class="yl-cart-promo-hint">' +
                escapeHtml(promoGiftCardPurchaseNotice()) +
                "</div>"
            : ""
        );
    }
    return html + "</div>";
  }

  function bindPromoControls(d) {
    if (!d.footEl) return;
    var state = d.state;
    var ctx = d.ctx;
    var tr = utils.tr;
    d.onFoot(".yl-cart-promo-toggle", "click", function () {
      state.promoOpen = !state.promoOpen;
      state.promoError = "";
      d.render();
      d.restoreFooterFocus(state.promoOpen ? ".yl-cart-promo-input" : ".yl-cart-promo-toggle");
    });
    var applyBtn = d.footQuery(".yl-cart-promo-btn");
    var input = d.footQuery(".yl-cart-promo-input");
    var failPromo = function (msg) {
      state.promoError = msg;
      d.render();
      d.restoreFooterFocus(".yl-cart-promo-input");
    };
    var doApplyPromo = function () {
      if (!input || state.promoLoading) return;
      state.promoDraft = String(input.value || "");
      var code = state.promoDraft.trim() ? ctx.normalizePromoCode(state.promoDraft) : null;
      if (!code) {
        if (code === "") ctx.trackPromoRejected("malformed");
        return failPromo(
          code === ""
            ? promoCopy("malformed")
            : tr("cart.promoEnterCode", "Please enter a promo code.")
        );
      }
      state.promoLoading = true;
      ctx.pendingPromo("");
      failPromo("");
      ctx.runPromo(
        function (pb, c) {
          return pb.applyFromDrawer(code, c);
        },
        function () {
          state.promoLoading = false;
          failPromo(promoCopy("unavailable"));
        }
      );
    };
    d.bindCodeInput(input, applyBtn, "promoDraft", doApplyPromo);
    d.onFoot(".yl-cart-promo-remove", "click", function () {
      d.removePromo(true);
    });
  }

  function applyFromDrawer(code, ctx) {
    var s = ctx.state;
    var fail = function (reason, data) {
      var hadFocus = ctx.focusIsIn(".yl-cart-promo-wrap");
      s.promoError = promoCopy(reason, data, ctx && ctx.tr);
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
    promoCopy: promoCopy,
    promoGiftCardPurchaseNotice: promoGiftCardPurchaseNotice,
    promoSectionHTML: promoSectionHTML,
    bindPromoControls: bindPromoControls,
    buildBannerModel: buildBannerModel,
    pendingMin: pendingMin,
    resetPending: function () {
      pendingMin(0);
      writeDismissed("");
      clearPdpCache();
      clearPdpConfirm(true);
    },
    stagedDetail: stagedDetail,
    revalidate: revalidate,
    sync: sync,
    clearDismissed: function () {
      writeDismissed("");
    },
    applyFromDrawer: applyFromDrawer,
    checkAndApply: checkAndApply,
    resolvePdpPromo: resolvePdpPromo,
    showPdpConfirm: showPdpConfirm,
    clearPdpConfirm: clearPdpConfirm,
    clearPdpCache: clearPdpCache
  };

  root.YL_PROMO_BANNER = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : this);
