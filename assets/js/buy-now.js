/* global module */
/**
 * @fileoverview Single-item Buy Now flow for product detail pages (split out
 * of cart.js so non-PDP pages stay under the core JS budget).
 */
((root) => {
  "use strict";

  var isArr = Array.isArray,
    str = (v) => (typeof v === "string" ? v : "");
  var low = (s) =>
    String(s || "")
      .trim()
      .toLowerCase();
  var lineLabel = (it) =>
    (it.name || it.id) + (it.variantLabel ? " (" + it.variantLabel + ")" : "");

  var readItem = (btn, startQtyFromAttr) => {
    if (!btn) return null;
    var srcBtn =
      !(btn.dataset?.itemId || btn.getAttribute?.("data-item-id")) && btn.closest
        ? (btn.closest(".pdp-details, .pdp-actions, .card") || document)?.querySelector?.(
            "#pdpAddToCart, .yl-add-item"
          ) || btn
        : btn;
    var d = srcBtn.dataset || {};
    var attr = (k, a) => d["item" + k] || srcBtn.getAttribute?.("data-item-" + a) || "";
    var id = attr("Id", "id");
    if (!id) return null;
    var max = parseInt(attr("MaxQuantity", "max-quantity"), 10);
    return {
      id,
      name: attr("Name", "name") || id,
      variantLabel: attr("Custom1Value", "custom1-value"),
      qty: startQtyFromAttr(attr("Quantity", "quantity")),
      maxQty: max > 0 ? max : null
    };
  };

  var showError = (btn, msg, ctx, isNote) => {
    ctx.announce(
      isNote ? msg : ctx.tr("tpl.checkoutErrorAnnounce", { message: msg }, "Checkout error: " + msg)
    );
    var parent = btn?.parentNode;
    if (parent?.querySelector) {
      var cls = isNote ? "yl-buy-now-promo-note" : "yl-buy-now-error";
      var errEl = parent.querySelector("." + cls);
      if (!errEl) {
        errEl = document.createElement("p");
        errEl.className = isNote ? cls : cls + " yl-cart-error";
        errEl.setAttribute("role", isNote ? "status" : "alert");
        parent.appendChild(errEl);
      }
      errEl.textContent = msg;
      return;
    }
    if (!isNote) ctx.showCheckoutError(msg);
  };

  var openEmbeddedCheckout = (clientSecret, fallbackUrl, ctx) => {
    var pk = ctx.getStripePublishableKey();
    if (!pk || !clientSecret) {
      return fallbackUrl
        ? ((window.location = fallbackUrl), Promise.resolve({ mode: "hosted" }))
        : Promise.reject(new Error("Checkout unavailable"));
    }
    return ctx
      .loadModule("embedded-checkout", "YL_EMBEDDED_CHECKOUT")
      .then((embedded) => embedded.open({ pk, clientSecret, onReady: ctx.closeDrawer }))
      .catch((err) => {
        if (fallbackUrl) return ((window.location = fallbackUrl), { mode: "hosted-fallback" });
        throw err;
      });
  };

  var checkoutRefusal = (res, data, ctx) => {
    var status = res?.status || 0;
    var err = new Error("Checkout unavailable");
    if (status === 400 || status === 409 || status === 429 || (status === 503 && data?.errorCode)) {
      var raw = str(data?.error).trim();
      if (data?.errorCode) {
        err.shopperMessage = ctx.serverErrorCopy(data.errorCode, data.errorParams, raw);
      } else if (raw) {
        err.shopperMessage = raw;
      }
    }
    err.checkoutStatus = status;
    return err;
  };

  var networkCheckoutError = (err, ctx) =>
    !err?.checkoutStatus && globalThis.navigator?.onLine === false
      ? ctx.tr(
          "cart.checkoutOffline",
          null,
          "Looks like you're offline. Check your connection, then try Checkout again."
        )
      : ctx.genericCheckoutError();

  var openOrRedirect = (res, data, pk, ctx, blocked, onDone) => {
    if (!res?.ok) return;
    ctx.rememberCheckoutSession?.(data);
    if (blocked) return;
    var cs = data?.clientSecret || data?.client_secret;
    if (pk && cs) {
      ctx.stripStoredAttendees?.();
      return openEmbeddedCheckout(cs, data.url || "", ctx).then((r) => (onDone(r), r));
    }
    if (data?.url)
      return (
        ctx.stripStoredAttendees?.(),
        onDone({ mode: "hosted" }),
        (window.location = data.url),
        { mode: "hosted", url: data.url }
      );
  };

  var run = (itemOrBtn, btnEl, ctx, skip) => {
    var isDomBtn = !!(itemOrBtn?.nodeType === 1 || itemOrBtn?.tagName || itemOrBtn?.getAttribute);
    var btn = btnEl || (isDomBtn ? itemOrBtn : null);
    var item = isDomBtn ? readItem(itemOrBtn, ctx.startQtyFromAttr) : itemOrBtn;
    var payload = ctx.buildBuyNowPayload(item);
    if (!payload) return Promise.resolve(false);

    var setBtn = (dis, txt) => btn && ((btn.disabled = dis), (btn.textContent = txt));
    ctx.setInFlight(true);
    ctx.clearRedirectGuard();
    var p = (id) => btn?.parentNode?.querySelector?.(id);
    var origLabel = btn?.textContent || "Buy Now";
    if (btn) {
      setBtn(true, ctx.tr("cart.startingCheckout", null, "Starting checkout…"));
      p(".yl-buy-now-error")?.remove?.();
    }

    ctx.track("Checkout Start", { itemCount: payload.items[0].qty, isBuyNow: true });

    var restoreBtn = () => {
      ctx.clearRestore(restoreBtn);
      ctx.setInFlight(false);
      setBtn(false, origLabel);
    };

    var startBuyNowRedirect = () => {
      setBtn(true, ctx.tr("cart.redirecting", null, "Redirecting…"));
      ctx.markRedirecting(restoreBtn);
    };

    var stripePk = ctx.getStripePublishableKey();
    return (
      skip
        ? Promise.resolve({ discountCode: null })
        : ctx.resolvePdpPromo?.(item) || Promise.resolve(null)
    )
      .then((promoRes) => {
        if (promoRes?.requiresConfirmation) {
          restoreBtn();
          ctx.confirmPromo
            ? ctx.confirmPromo(btn, promoRes, item, () => run(itemOrBtn, btnEl, ctx, 1))
            : showError(btn, promoRes.notice, ctx, true);
          return;
        }
        promoRes?.notice && showError(btn, promoRes.notice, ctx, true);
        payload =
          (promoRes && ctx.buildBuyNowPayload(item, { discountCode: promoRes.discountCode })) ||
          payload;
        return ctx.postCheckout(payload);
      })
      .then((out) => {
        if (!out) return false;
        var { res, data } = out;
        var promoSkipped =
          payload.discountCode && data?.promo?.applied === false && data.promo.reason;
        var launched = openOrRedirect(res, data, stripePk, ctx, promoSkipped, (r) =>
          /^hosted/.test(r?.mode) ? startBuyNowRedirect() : restoreBtn()
        );
        if (launched) return launched;
        throw classifyCheckoutRefusal(res, data, {
          ...ctx,
          checkoutItems: payload.items,
          isBuyNow: true
        });
      })
      .catch((err) => {
        restoreBtn();
        var msg = reconcileCheckoutRefusal(err, ctx);
        ctx.render?.();
        showError(btn, msg, ctx);
        ctx.trackCheckoutFailed(err);
        return false;
      });
  };

  var classifyCheckoutRefusal = (res, data, ctx) => {
    var err = checkoutRefusal(res, data, ctx),
      s = err.checkoutStatus;
    if (s === 409) {
      if (data?.errorCode === "pickup_market_unavailable") {
        err.pickupUnavailable = true;
        err.pickupReason = str(data?.reason);
      } else {
        err.clearGiftCard = true;
        err.gc = str(data?.giftCardCode);
        err.shopperMessage ||= ctx.tr("cart.giftCardConflict", null, ctx.giftCardConflict);
      }
    }
    if (data?.promo?.applied === false && data.promo.reason) {
      err.promoReason = ctx.promoReasonClass(data.promo.reason);
      err.promoCode = str(data.promo.code).trim().toUpperCase();
      // On single-item Buy Now, never wipe a cart's valid promo for item-scoped
      // refusals like minimum_not_met or not_applicable -- only globally dead codes.
      var fatalPromo = ctx.isBuyNow
        ? /^(?:expired|unknown|disabled|malformed)$/.test(String(data.promo.reason))
        : ctx.isFatalPromoReason(data.promo.reason);
      err.dp = s !== 0 && s < 500 && fatalPromo;
      err.shopperMessage = ctx.promoCopy(data.promo.reason, {
        ...data.promo,
        error: data.promo.error || data.error
      });
    }
    if (s === 400) {
      if (isArr(data?.unavailable) && data.unavailable.length) err.unavailable = data.unavailable;
      if (!ctx.isBuyNow && isArr(data?.shortened) && data.shortened.length && ctx.state) {
        err.shortened = lowerQuantities(data.shortened, ctx.checkoutItems, ctx.state.items, ctx);
      }
    }
    return err;
  };

  var reconcileCheckoutRefusal = (err, ctx) => {
    var state = ctx.state;
    if (state && err?.pickupUnavailable) {
      state.optionsOpen = true;
      state.pickupMarket = "";
      if (ctx.upcomingPickupEvents && !ctx.upcomingPickupEvents().length) state.isPickup = false;
      ctx.save();
    }
    if (state && err?.clearGiftCard) {
      state.appliedGiftCards = err.gc
        ? state.appliedGiftCards.filter((c) => c.code !== err.gc)
        : [];
      state.giftCardOpen = false;
      state.giftCardError = "";
      ctx.save();
    }
    if (err?.promoReason) {
      ctx.track("Promo Code Rejected", { reason: err.promoReason });
      if (state && err.dp) {
        var rej = err.promoCode;
        var lr = isArr(state.appliedLoyaltyRewards) ? state.appliedLoyaltyRewards : [];
        if (rej && lr.some((r) => str(r?.code).trim().toUpperCase() === rej)) {
          state.appliedLoyaltyRewards = lr.filter((r) => str(r?.code).trim().toUpperCase() !== rej);
          state.loyaltyLoadError = err.shopperMessage || ctx.promoCopy("rejected");
        } else {
          state.appliedPromo = null;
          state.promoOpen = true;
          state.promoError = err.shopperMessage || ctx.promoCopy("rejected");
        }
        ctx.save();
      }
    }
    var dropped =
      state && err?.unavailable && dropUnavailableLines(err.unavailable, state.items, ctx);
    if (dropped?.notice) {
      state.items = dropped.items;
      state.undoItem = null;
      clearTimeout(state.undoTimer);
      ctx.save();
    }
    return (
      dropped?.notice || err?.shortened || err?.shopperMessage || networkCheckoutError(err, ctx)
    );
  };

  var handleCheckoutRefusal = (res, data, ctx) => {
    var err = classifyCheckoutRefusal(res, data, ctx);
    var message = reconcileCheckoutRefusal(err, ctx);
    ctx.render?.();
    ctx.trackCheckoutFailed?.(err);
    return { err, message };
  };

  var finishCartCheckout = (postPromise, stripePk, ctx) => {
    var state = ctx.state;
    return postPromise
      .then((out) => {
        var { res, data } = out;
        var promoSkipped =
          state.appliedPromo && data?.promo?.applied === false && data.promo.reason;
        var launched = openOrRedirect(res, data, stripePk, ctx, promoSkipped, (r) => {
          ctx.settle();
          /^hosted/.test(r?.mode) ? ctx.markRedirecting() : ctx.render();
        });
        if (launched) return launched;
        throw classifyCheckoutRefusal(res, data, ctx);
      })
      .catch((err) => {
        ctx.settle();
        var msg = reconcileCheckoutRefusal(err, ctx);
        ctx.render();
        ctx.announce(
          ctx.tr("tpl.checkoutErrorAnnounce", { message: msg }, "Checkout error: " + msg)
        );
        ctx.showCheckoutError(msg);
        ctx.restoreCheckoutFocus();
        ctx.trackCheckoutFailed(err);
      });
  };

  var sameLineId = (a, b) => (
    (a = str(a)),
    (b = str(b)),
    a === b || "bundle-" + a === b || a === "bundle-" + b
  );

  var removalNotice = (item, refusal, ctx) => {
    var name = lineLabel(item),
      r = refusal.reason;
    if (r === "coming_soon") {
      return ctx.tr(
        "tpl.cartRemovedComingSoon",
        { item: name },
        "Not available yet: " + name + " was removed from your cart."
      );
    }
    if (r === "member_unavailable") {
      var m = str(refusal.member),
        memberName =
          (m && ctx.catalogProduct(m)?.name) ||
          m ||
          ctx.tr("cart.oneOfItsItems", null, "one of its items");
      return ctx.tr(
        "tpl.cartRemovedMemberUnavailable",
        { item: name, member: memberName },
        name + " was removed from your cart: " + memberName + " is unavailable."
      );
    }
    return ctx.tr(
      "tpl.cartRemovedSoldOut",
      { item: name },
      "Sold out: " + name + " was removed from your cart."
    );
  };

  var dropUnavailableLines = (list, items, ctx) => {
    var removed = {},
      notices = [];
    (isArr(list) ? list : []).forEach((ref) => {
      if (typeof ref?.id !== "string") return;
      var want = low(str(ref.variant)),
        member = str(ref.member);
      items.forEach((it) => {
        if (!it || !sameLineId(it.id, ref.id)) return;
        if (want) {
          var bv = it.bundleVariants && typeof it.bundleVariants === "object" && it.bundleVariants;
          if (
            low(it.variantLabel) !== want &&
            !(
              bv &&
              (member && bv[member]
                ? low(bv[member]) === want
                : Object.values(bv).some((v) => low(v) === want))
            )
          )
            return;
        }
        if (it.id === "custom-box" && member && it.boxProductIds?.includes?.(member) === false)
          return;
        var k = ctx.lineKey(it);
        if (removed[k]) return;
        removed[k] = 1;
        notices.push(removalNotice(it, ref, ctx));
      });
    });
    return {
      items: notices.length ? items.filter((it) => !removed[ctx.lineKey(it)]) : items,
      notice: notices.join(" ")
    };
  };

  var lowerQuantities = (list, sent, items, ctx) => {
    var notices = [];
    (isArr(list) ? list : []).forEach((sh) => {
      var ask = sh && sent?.[sh.line];
      if (!ask || ask.id !== sh.id || !(sh.qty > 0) || sh.qty >= ask.qty) return;
      (items || []).forEach((it) => {
        if (it.id !== ask.id || it.qty !== ask.qty || str(it.variantLabel) !== str(ask.variant))
          return;
        it.qty = sh.qty;
        var nm = lineLabel(it);
        notices.push(
          ctx.tr(
            "tpl.quantityLowered",
            { count: sh.qty, product: nm, asked: ask.qty },
            "Only " +
              sh.qty +
              " left of " +
              nm +
              ", so your cart now has " +
              sh.qty +
              " instead of " +
              ask.qty +
              ". Check your total, then tap Checkout again."
          )
        );
      });
    });
    if (notices.length) ctx.save();
    return notices.join(" ");
  };

  root.YL_BUY_NOW = {
    readItem,
    showError,
    openEmbeddedCheckout,
    checkoutRefusal,
    classifyCheckoutRefusal,
    reconcileCheckoutRefusal,
    handleCheckoutRefusal,
    run,
    finishCartCheckout,
    dropUnavailableLines,
    lowerQuantities
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.YL_BUY_NOW;
})(typeof window !== "undefined" ? window : this);
