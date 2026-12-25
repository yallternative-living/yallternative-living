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
    var d = (srcBtn && srcBtn.dataset) || {};
    var id = d.itemId || (srcBtn.getAttribute && srcBtn.getAttribute("data-item-id")) || "";
    if (!id && typeof btn.closest === "function") {
      var scope = btn.closest(".pdp-details, .pdp-actions, .card") || document;
      var addPeer =
        scope && typeof scope.querySelector === "function"
          ? scope.querySelector("#pdpAddToCart, .yl-add-item")
          : null;
      if (addPeer) {
        srcBtn = addPeer;
        d = addPeer.dataset || {};
        id = d.itemId || (addPeer.getAttribute && addPeer.getAttribute("data-item-id")) || "";
      }
    }
    if (!id) return null;
    var getAttr = function (dataKey, attrName) {
      if (d && d[dataKey] !== undefined && d[dataKey] !== "") return d[dataKey];
      return srcBtn.getAttribute ? srcBtn.getAttribute(attrName) || "" : "";
    };
    var parsedMax = parseInt(getAttr("itemMaxQuantity", "data-item-max-quantity"), 10);
    return {
      id: id,
      name: getAttr("itemName", "data-item-name") || id,
      variantLabel: getAttr("itemCustom1Value", "data-item-custom1-value") || "",
      qty: startQtyFromAttr(getAttr("itemQuantity", "data-item-quantity")),
      maxQty: !isNaN(parsedMax) && parsedMax > 0 ? parsedMax : null
    };
  }

  function showError(btn, msg, ctx) {
    ctx.announce(ctx.tr("tpl.checkoutErrorAnnounce", { message: msg }, "Checkout error: " + msg));
    var parent = (btn && btn.parentNode) || null;
    if (parent && typeof parent.querySelector === "function") {
      var errEl = parent.querySelector(".yl-buy-now-error");
      if (!errEl) {
        errEl = document.createElement("p");
        errEl.className = "yl-buy-now-error yl-cart-error";
        errEl.setAttribute("role", "alert");
        parent.appendChild(errEl);
      }
      errEl.textContent = msg;
      return;
    }
    ctx.showCheckoutError(msg);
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
      var oldErr =
        btn.parentNode && typeof btn.parentNode.querySelector === "function"
          ? btn.parentNode.querySelector(".yl-buy-now-error")
          : null;
      if (oldErr && oldErr.parentNode) oldErr.parentNode.removeChild(oldErr);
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

    return ctx
      .postCheckout(payload)
      .then(function (out) {
        var res = out.res;
        var data = out.data;
        var clientSecret = data && (data.clientSecret || data.client_secret);
        if (res && res.ok && stripePk && clientSecret) {
          return ctx.openEmbeddedCheckout(clientSecret, data.url || "").then(function (result) {
            if (result && (result.mode === "hosted" || result.mode === "hosted-fallback")) {
              startBuyNowRedirect();
            } else {
              restoreBtn();
            }
            return result;
          });
        }
        if (res && res.ok && data && data.url) {
          startBuyNowRedirect();
          window.location = data.url;
          return { mode: "hosted", url: data.url };
        }
        throw ctx.checkoutRefusal(res, data);
      })
      .catch(function (err) {
        restoreBtn();
        var msg = (err && err.shopperMessage) || ctx.networkCheckoutError(err);
        showError(btn, msg, ctx);
        ctx.track("Checkout Failed", { reason: ctx.checkoutFailureReason(err) });
        return false;
      });
  }

  var api = {
    readItem: readItem,
    showError: showError,
    run: run
  };

  root.YL_BUY_NOW = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : this);
