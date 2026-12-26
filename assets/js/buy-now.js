/* global module */
/**
 * @fileoverview Single-item Buy Now flow for product detail pages (split out
 * of cart.js so non-PDP pages stay under the core JS budget).
 */
(function (root) {
  "use strict";

  function readItem(btn, startQtyFromAttr) {
    if (!btn) return null;
    var srcBtn = btn;
    var d = srcBtn.dataset || {};
    var id = d.itemId || srcBtn.getAttribute?.("data-item-id") || "";
    if (!id && btn.closest) {
      var addPeer = (btn.closest(".pdp-details, .pdp-actions, .card") || document)?.querySelector?.(
        "#pdpAddToCart, .yl-add-item"
      );
      if (addPeer) {
        srcBtn = addPeer;
        d = addPeer.dataset || {};
        id = d.itemId || addPeer.getAttribute?.("data-item-id") || "";
      }
    }
    if (!id) return null;
    var getAttr = (dataKey, attrName) =>
      d[dataKey] !== undefined && d[dataKey] !== ""
        ? d[dataKey]
        : srcBtn.getAttribute?.(attrName) || "";
    var parsedMax = parseInt(getAttr("itemMaxQuantity", "data-item-max-quantity"), 10);
    return {
      id,
      name: getAttr("itemName", "data-item-name") || id,
      variantLabel: getAttr("itemCustom1Value", "data-item-custom1-value") || "",
      qty: startQtyFromAttr(getAttr("itemQuantity", "data-item-quantity")),
      maxQty: !isNaN(parsedMax) && parsedMax > 0 ? parsedMax : null
    };
  }

  function showError(btn, msg, ctx, isNote) {
    ctx.announce(
      isNote ? msg : ctx.tr("tpl.checkoutErrorAnnounce", { message: msg }, "Checkout error: " + msg)
    );
    var parent = btn?.parentNode || null;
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
  }

  function openEmbeddedCheckout(clientSecret, fallbackUrl, ctx) {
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
        if (fallbackUrl) {
          window.location = fallbackUrl;
          return { mode: "hosted-fallback" };
        }
        throw err;
      });
  }

  function checkoutRefusal(res, data, ctx) {
    var status = res ? res.status : 0;
    var err = new Error("Checkout unavailable");
    if (status === 400 || status === 409 || status === 429) {
      var raw = typeof data?.error === "string" ? data.error.trim() : "";
      if (data?.errorCode) {
        err.shopperMessage = ctx.serverErrorCopy(data.errorCode, data.errorParams, raw);
      } else if (raw) {
        err.shopperMessage = raw;
      }
    }
    err.checkoutStatus = status;
    return err;
  }

  function networkCheckoutError(err, ctx) {
    var unanswered = !err || typeof err.checkoutStatus !== "number" || err.checkoutStatus === 0;
    var offline = typeof navigator !== "undefined" && navigator?.onLine === false;
    return unanswered && offline
      ? ctx.tr(
          "cart.checkoutOffline",
          null,
          "Looks like you're offline. Check your connection, then try Checkout again."
        )
      : ctx.genericCheckoutError();
  }

  function run(itemOrBtn, btnEl, ctx) {
    var isDomBtn =
      !!itemOrBtn &&
      typeof itemOrBtn === "object" &&
      (itemOrBtn.nodeType === 1 ||
        !!itemOrBtn.tagName ||
        typeof itemOrBtn.getAttribute === "function");
    var btn = btnEl || (isDomBtn ? itemOrBtn : null);
    var item = isDomBtn ? readItem(itemOrBtn, ctx.startQtyFromAttr) : itemOrBtn;
    var payload = ctx.buildBuyNowPayload(item);
    if (!payload) return Promise.resolve(false);

    ctx.setInFlight(true);
    ctx.clearRedirectGuard();
    var origLabel = btn ? btn.textContent : "";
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

    function restoreBtn() {
      ctx.clearRestore(restoreBtn);
      ctx.setInFlight(false);
      if (btn) {
        btn.disabled = false;
        btn.textContent = origLabel || "Buy Now";
      }
    }

    function startBuyNowRedirect() {
      if (btn) {
        btn.disabled = true;
        btn.textContent = ctx.tr("cart.redirecting", null, "Redirecting…");
      }
      ctx.markRedirecting(restoreBtn);
    }

    var stripePk = ctx.getStripePublishableKey();
    var promoStep = ctx.resolvePdpPromo ? ctx.resolvePdpPromo(item) : Promise.resolve(null);

    return promoStep
      .then((promoRes) => {
        var sendPayload = promoRes
          ? ctx.buildBuyNowPayload(item, { discountCode: promoRes.discountCode }) || payload
          : payload;
        if (promoRes && promoRes.notice) showError(btn, promoRes.notice, ctx, true);
        return ctx.postCheckout(sendPayload);
      })
      .then((out) => {
        var res = out.res;
        var data = out.data;
        var clientSecret = data?.clientSecret || data?.client_secret;
        if (res?.ok) ctx.rememberCheckoutSession?.(data);
        if (res?.ok && stripePk && clientSecret) {
          return openEmbeddedCheckout(clientSecret, data.url || "", ctx).then((result) => {
            if (result?.mode === "hosted" || result?.mode === "hosted-fallback") {
              startBuyNowRedirect();
            } else {
              restoreBtn();
            }
            return result;
          });
        }
        if (res?.ok && data?.url) {
          startBuyNowRedirect();
          window.location = data.url;
          return { mode: "hosted", url: data.url };
        }
        throw checkoutRefusal(res, data, ctx);
      })
      .catch((err) => {
        restoreBtn();
        var msg = err?.shopperMessage || networkCheckoutError(err, ctx);
        showError(btn, msg, ctx);
        ctx.trackCheckoutFailed(err);
        return false;
      });
  }

  function classifyCheckoutRefusal(res, data, ctx) {
    var err = checkoutRefusal(res, data, ctx);
    var status = err.checkoutStatus;
    if (status === 409) {
      err.clearGiftCard = true;
      err.clearGiftCardCode = typeof data?.giftCardCode === "string" ? data.giftCardCode : "";
      if (!err.shopperMessage) {
        err.shopperMessage = ctx.tr("cart.giftCardConflict", null, ctx.giftCardConflict);
      }
    }
    if (data?.promo?.applied === false && data.promo.reason) {
      err.promoReason = ctx.promoReasonClass(data.promo.reason);
      err.clearPromo = status !== 0 && status < 500 && ctx.isFatalPromoReason(data.promo.reason);
      err.shopperMessage = ctx.promoCopy(data.promo.reason, data.promo);
    }
    if (status === 400 && Array.isArray(data?.unavailable) && data.unavailable.length) {
      err.unavailable = data.unavailable;
    }
    if (status === 400 && Array.isArray(data?.shortened) && data.shortened.length && ctx.state) {
      err.shortened = lowerQuantities(data.shortened, ctx.checkoutItems, ctx.state.items, ctx);
    }
    return err;
  }

  function reconcileCheckoutRefusal(err, ctx) {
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
    var removedNotice = "";
    if (state && err?.unavailable) {
      var dropped = dropUnavailableLines(err.unavailable, state.items, ctx);
      if (dropped.notice) {
        state.items = dropped.items;
        state.undoItem = null;
        if (state.undoTimer) clearTimeout(state.undoTimer);
        ctx.save();
        removedNotice = dropped.notice;
      }
    }
    return removedNotice || err?.shortened || err?.shopperMessage || networkCheckoutError(err, ctx);
  }

  function handleCheckoutRefusal(res, data, ctx) {
    var err = classifyCheckoutRefusal(res, data, ctx);
    var message = reconcileCheckoutRefusal(err, ctx);
    ctx.render?.();
    ctx.trackCheckoutFailed?.(err);
    return { err, message };
  }

  function finishCartCheckout(postPromise, stripePk, ctx) {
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
            if (result?.mode === "hosted" || result?.mode === "hosted-fallback") {
              ctx.markRedirecting();
              return result;
            }
            ctx.render();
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
  }

  function sameLineId(a, b) {
    var x = String(a || "");
    var y = String(b || "");
    return x === y || "bundle-" + x === y || x === "bundle-" + y;
  }

  function removalNotice(item, refusal, ctx) {
    var name = item.name || item.id;
    if (item.variantLabel) name += " (" + item.variantLabel + ")";
    if (refusal.reason === "coming_soon") {
      return ctx.tr(
        "tpl.cartRemovedComingSoon",
        { item: name },
        "Not available yet: " + name + " was removed from your cart."
      );
    }
    if (refusal.reason === "member_unavailable") {
      var member = typeof refusal.member === "string" ? ctx.catalogProduct(refusal.member) : null;
      var memberName =
        (member && member.name) ||
        refusal.member ||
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
  }

  function dropUnavailableLines(list, items, ctx) {
    var removedKeys = {};
    var notices = [];
    (Array.isArray(list) ? list : []).forEach((refusal) => {
      if (!refusal || typeof refusal !== "object" || typeof refusal.id !== "string") return;
      var wantVariant =
        typeof refusal.variant === "string" ? refusal.variant.trim().toLowerCase() : "";
      var member = typeof refusal.member === "string" ? refusal.member : "";
      items.forEach((it) => {
        if (!it || !sameLineId(it.id, refusal.id)) return;
        if (wantVariant) {
          var lineVar = String(it.variantLabel || "")
            .trim()
            .toLowerCase();
          var bundleVarMatch = false;
          if (it.bundleVariants && typeof it.bundleVariants === "object") {
            bundleVarMatch =
              member && it.bundleVariants[member]
                ? String(it.bundleVariants[member]).trim().toLowerCase() === wantVariant
                : Object.keys(it.bundleVariants).some(
                    (k) =>
                      String(it.bundleVariants[k] || "")
                        .trim()
                        .toLowerCase() === wantVariant
                  );
          }
          if (lineVar !== wantVariant && !bundleVarMatch) return;
        }
        if (
          it.id === "custom-box" &&
          member &&
          Array.isArray(it.boxProductIds) &&
          it.boxProductIds.indexOf(member) === -1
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
  }

  function lowerQuantities(list, sent, items, ctx) {
    var notices = [];
    (Array.isArray(list) ? list : []).forEach((short) => {
      var asked = short && sent && sent[short.line];
      if (!asked || asked.id !== short.id || !(short.qty > 0) || short.qty >= asked.qty) return;
      (items || []).forEach((it) => {
        if (it.id !== asked.id || it.qty !== asked.qty) return;
        if (String(it.variantLabel || "") !== String(asked.variant || "")) return;
        it.qty = short.qty;
        var name = (it.name || it.id) + (it.variantLabel ? " (" + it.variantLabel + ")" : "");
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
  }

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
