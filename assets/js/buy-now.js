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
    var getAttr = (k, a) => d[k] || srcBtn.getAttribute?.(a) || "";
    var id = getAttr("itemId", "data-item-id");
    if (!id) return null;
    var parsedMax = parseInt(getAttr("itemMaxQuantity", "data-item-max-quantity"), 10);
    return {
      id,
      name: getAttr("itemName", "data-item-name") || id,
      variantLabel: getAttr("itemCustom1Value", "data-item-custom1-value") || "",
      qty: startQtyFromAttr(getAttr("itemQuantity", "data-item-quantity")),
      maxQty: parsedMax > 0 ? parsedMax : null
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
      if (fallbackUrl) {
        window.location = fallbackUrl;
        return Promise.resolve({ mode: "hosted" });
      }
      return Promise.reject(new Error("Checkout unavailable"));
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
    if (status === 400 || status === 409 || status === 429) {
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
    !err?.checkoutStatus && typeof navigator !== "undefined" && navigator?.onLine === false
      ? ctx.tr(
          "cart.checkoutOffline",
          null,
          "Looks like you're offline. Check your connection, then try Checkout again."
        )
      : ctx.genericCheckoutError();

  var run = (itemOrBtn, btnEl, ctx) => {
    var isDomBtn = !!(itemOrBtn?.nodeType === 1 || itemOrBtn?.tagName || itemOrBtn?.getAttribute);
    var btn = btnEl || (isDomBtn ? itemOrBtn : null);
    var item = isDomBtn ? readItem(itemOrBtn, ctx.startQtyFromAttr) : itemOrBtn;
    var payload = ctx.buildBuyNowPayload(item);
    if (!payload) return Promise.resolve(false);

    ctx.setInFlight(true);
    ctx.clearRedirectGuard();
    var origLabel = btn?.textContent || "";
    if (btn) {
      btn.disabled = true;
      btn.textContent = ctx.tr("cart.startingCheckout", null, "Starting checkout…");
      var oldErr = btn.parentNode?.querySelector?.(".yl-buy-now-error");
      oldErr?.parentNode?.removeChild(oldErr);
    }

    ctx.track("Checkout Start", {
      itemCount: payload.items[0].qty,
      isBuyNow: true
    });

    var restoreBtn = () => {
      ctx.clearRestore(restoreBtn);
      ctx.setInFlight(false);
      if (btn) {
        btn.disabled = false;
        btn.textContent = origLabel || "Buy Now";
      }
    };

    var startBuyNowRedirect = () => {
      if (btn) {
        btn.disabled = true;
        btn.textContent = ctx.tr("cart.redirecting", null, "Redirecting…");
      }
      ctx.markRedirecting(restoreBtn);
    };

    var stripePk = ctx.getStripePublishableKey();
    var promoStep = ctx.resolvePdpPromo?.(item) || Promise.resolve(null);

    return promoStep
      .then((promoRes) => {
        var sendPayload =
          (promoRes && ctx.buildBuyNowPayload(item, { discountCode: promoRes.discountCode })) ||
          payload;
        promoRes?.notice && showError(btn, promoRes.notice, ctx, true);
        return ctx.postCheckout(sendPayload);
      })
      .then((out) => {
        var res = out.res;
        var data = out.data;
        var clientSecret = data?.clientSecret || data?.client_secret;
        if (res?.ok) ctx.rememberCheckoutSession?.(data);
        if (res?.ok && stripePk && clientSecret) {
          return openEmbeddedCheckout(clientSecret, data.url || "", ctx).then((result) => {
            /^hosted/.test(result?.mode) ? startBuyNowRedirect() : restoreBtn();
            return result;
          });
        }
        if (res?.ok && data?.url)
          return (
            startBuyNowRedirect(),
            (window.location = data.url),
            { mode: "hosted", url: data.url }
          );
        throw checkoutRefusal(res, data, ctx);
      })
      .catch((err) => {
        restoreBtn();
        var msg = err?.shopperMessage || networkCheckoutError(err, ctx);
        showError(btn, msg, ctx);
        ctx.trackCheckoutFailed(err);
        return false;
      });
  };

  var classifyCheckoutRefusal = (res, data, ctx) => {
    var err = checkoutRefusal(res, data, ctx),
      status = err.checkoutStatus;
    if (status === 409) {
      err.clearGiftCard = true;
      err.clearGiftCardCode = str(data?.giftCardCode);
      if (!err.shopperMessage) {
        err.shopperMessage = ctx.tr("cart.giftCardConflict", null, ctx.giftCardConflict);
      }
    }
    if (data?.promo?.applied === false && data.promo.reason) {
      err.promoReason = ctx.promoReasonClass(data.promo.reason);
      err.clearPromo = status !== 0 && status < 500 && ctx.isFatalPromoReason(data.promo.reason);
      err.shopperMessage = ctx.promoCopy(data.promo.reason, data.promo);
    }
    if (status === 400 && data?.unavailable?.length && isArr(data.unavailable)) {
      err.unavailable = data.unavailable;
    }
    if (status === 400 && data?.shortened?.length && isArr(data.shortened) && ctx.state) {
      err.shortened = lowerQuantities(data.shortened, ctx.checkoutItems, ctx.state.items, ctx);
    }
    return err;
  };

  var reconcileCheckoutRefusal = (err, ctx) => {
    var state = ctx.state;
    if (state && err?.clearGiftCard) {
      state.appliedGiftCards = err.clearGiftCardCode
        ? state.appliedGiftCards.filter((c) => c.code !== err.clearGiftCardCode)
        : [];
      state.giftCardOpen = false;
      state.giftCardError = "";
      ctx.save();
    }
    if (err?.promoReason) {
      ctx.track("Promo Code Rejected", { reason: err.promoReason });
      if (state && err.clearPromo) {
        state.appliedPromo = null;
        state.promoOpen = true;
        state.promoError = err.shopperMessage || ctx.promoCopy("rejected");
        ctx.save();
      }
    }
    var dropped =
      state && err?.unavailable && dropUnavailableLines(err.unavailable, state.items, ctx);
    if (dropped?.notice) {
      state.items = dropped.items;
      state.undoItem = null;
      state.undoTimer && clearTimeout(state.undoTimer);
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
        var res = out.res;
        var data = out.data;
        var promoSkipped =
          state.appliedPromo && data?.promo?.applied === false && data.promo.reason;
        var clientSecret = data?.clientSecret || data?.client_secret;
        if (res?.ok) ctx.rememberCheckoutSession(data);
        if (res?.ok && stripePk && clientSecret && !promoSkipped) {
          return openEmbeddedCheckout(clientSecret, data.url || "", ctx).then((result) => {
            ctx.settle();
            /^hosted/.test(result?.mode) ? ctx.markRedirecting() : ctx.render();
            return result;
          });
        }
        if (res?.ok && data?.url && !promoSkipped) {
          ctx.settle();
          ctx.markRedirecting();
          window.location = data.url;
          return;
        }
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

  var sameLineId = (a, b) => {
    var x = String(a || "");
    var y = String(b || "");
    return x === y || "bundle-" + x === y || x === "bundle-" + y;
  };

  var removalNotice = (item, refusal, ctx) => {
    var name = lineLabel(item);
    if (refusal.reason === "coming_soon") {
      return ctx.tr(
        "tpl.cartRemovedComingSoon",
        { item: name },
        "Not available yet: " + name + " was removed from your cart."
      );
    }
    if (refusal.reason === "member_unavailable") {
      var member = str(refusal.member) && ctx.catalogProduct(refusal.member);
      var memberName =
        member?.name || refusal.member || ctx.tr("cart.oneOfItsItems", null, "one of its items");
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
    var removedKeys = {};
    var notices = [];
    (isArr(list) ? list : []).forEach((refusal) => {
      if (typeof refusal?.id !== "string") return;
      var wantVariant = low(str(refusal.variant));
      var member = str(refusal.member);
      items.forEach((it) => {
        if (!it || !sameLineId(it.id, refusal.id)) return;
        if (wantVariant) {
          var bv = it.bundleVariants && typeof it.bundleVariants === "object" && it.bundleVariants;
          var bundleVarMatch =
            bv &&
            (member && bv[member]
              ? low(bv[member]) === wantVariant
              : Object.values(bv).some((v) => low(v) === wantVariant));
          if (low(it.variantLabel) !== wantVariant && !bundleVarMatch) return;
        }
        if (
          it.id === "custom-box" &&
          member &&
          isArr(it.boxProductIds) &&
          !it.boxProductIds.includes(member)
        ) {
          return;
        }
        var key = ctx.lineKey(it);
        if (removedKeys[key]) return;
        removedKeys[key] = true;
        notices.push(removalNotice(it, refusal, ctx));
      });
    });
    if (!notices.length) return { items, notice: "" };
    return {
      items: items.filter((it) => !removedKeys[ctx.lineKey(it)]),
      notice: notices.join(" ")
    };
  };

  var lowerQuantities = (list, sent, items, ctx) => {
    var notices = [];
    (isArr(list) ? list : []).forEach((short) => {
      var asked = short && sent && sent[short.line];
      if (!asked || asked.id !== short.id || !(short.qty > 0) || short.qty >= asked.qty) return;
      (items || []).forEach((it) => {
        if (it.id !== asked.id || it.qty !== asked.qty) return;
        if (String(it.variantLabel || "") !== String(asked.variant || "")) return;
        it.qty = short.qty;
        var name = lineLabel(it);
        notices.push(
          ctx.tr(
            "tpl.quantityLowered",
            { count: short.qty, product: name, asked: asked.qty },
            "Only " +
              short.qty +
              " left of " +
              name +
              ", so your cart now has " +
              short.qty +
              " instead of " +
              asked.qty +
              ". Check your total, then tap Checkout again."
          )
        );
      });
    });
    if (notices.length) ctx.save();
    return notices.join(" ");
  };

  var api = {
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

  root.YL_BUY_NOW = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : this);
