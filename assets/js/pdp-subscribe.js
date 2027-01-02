/* global module, require */
/** @fileoverview Lazy PDP Subscribe-and-Save selector and Checkout redirect. */
(function (root) {
  "use strict";
  var utils =
    (root && root.YL_UTILS) ||
    (typeof module !== "undefined" && module.exports && require("./storefront-utils.js")) ||
    {};
  var money = utils.money || ((n) => "$" + Number(n || 0).toFixed(2));
  var tr = utils.tr || ((k, v, fb) => (fb !== undefined ? fb : v));

  function ensureCss() {
    if (
      typeof document === "undefined" ||
      document.querySelector('link[href*="pdp-subscribe.css"]')
    )
      return;
    var link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/assets/css/pdp-subscribe.css";
    (document.head || document.documentElement).appendChild(link);
  }

  var PDP_VAR_SEL =
    '.pdp-details .pdp-variant-group:not(.bundle-variant-group):not(.pdp-ritual-variant-group) input[type="radio"]';

  function currentSelection(fallbackId) {
    var addBtn = document.getElementById("pdpAddToCart");
    var qtyEl = document.getElementById("pdpQty");
    var checkedVar = document.querySelector(PDP_VAR_SEL + ":checked");
    var base = parseFloat(addBtn?.getAttribute("data-item-price") || "0") || 0;
    var delta = parseFloat(checkedVar?.getAttribute("data-delta") || "0") || 0;
    var label = checkedVar
      ? checkedVar.value
      : addBtn?.getAttribute("data-item-custom1-value") || "";
    var qty = Math.max(1, Math.min(10, parseInt(qtyEl?.value || "1", 10) || 1));
    var parsedMax = parseInt(addBtn?.getAttribute("data-item-max-quantity") || "", 10);
    var soldOut =
      !addBtn ||
      addBtn.hidden ||
      addBtn.disabled ||
      checkedVar?.getAttribute("data-sold-out") === "true";
    return {
      id: fallbackId || addBtn?.getAttribute("data-item-id") || "",
      name: addBtn?.getAttribute("data-item-name") || fallbackId || "",
      image: addBtn?.getAttribute("data-item-image") || "",
      category: addBtn?.getAttribute("data-item-categories") || "",
      variantName: addBtn?.getAttribute("data-item-custom1-name") || "",
      maxQty: !isNaN(parsedMax) && parsedMax > 0 ? parsedMax : null,
      base: base,
      delta: delta,
      label: label,
      qty: qty,
      soldOut: soldOut
    };
  }

  function syncSubAttrs(btn, subMode, intervalKey) {
    if (!btn) return;
    if (subMode) {
      if (btn.getAttribute("data-item-subscribe") !== "true")
        btn.setAttribute("data-item-subscribe", "true");
      if (btn.getAttribute("data-item-subscribe-interval") !== intervalKey)
        btn.setAttribute("data-item-subscribe-interval", intervalKey);
    } else {
      if (btn.hasAttribute("data-item-subscribe")) btn.removeAttribute("data-item-subscribe");
      if (btn.hasAttribute("data-item-subscribe-interval"))
        btn.removeAttribute("data-item-subscribe-interval");
    }
  }

  function syncBtnLabel(btn, key, fb) {
    if (!btn) return;
    var label = tr(key, fb);
    if (btn.getAttribute("data-i18n") !== key) {
      btn.setAttribute("data-i18n", key);
      btn.__ylOriginalText = undefined;
    }
    if (btn.textContent !== label) btn.textContent = label;
  }

  function init(box) {
    if (!box || box._subInit) return;
    box._subInit = true;
    ensureCss();
    var productId = box.getAttribute("data-product-id") || "";
    var discount = parseFloat(box.getAttribute("data-discount") || "10") || 10;
    var controls = box.querySelector("#pdpSubscribeControls");
    var intervalSel = box.querySelector("#pdpSubscribeInterval");
    var oneTimePriceEl = box.querySelector("#pdpOneTimePrice");
    var priceEl = box.querySelector("#pdpSubscribePrice");
    var statusEl = box.querySelector("#pdpSubscribeStatus");
    var radios = box.querySelectorAll('input[name="pdpPurchaseMode"]');
    var cards = box.querySelectorAll(".pdp-subscribe-card");

    var setStatus = (msg, isErr) => {
      if (!statusEl) return;
      statusEl.textContent = msg;
      statusEl.hidden = !msg;
      statusEl.className = isErr ? "contact-form-error" : "muted";
    };
    var isSubMode = () =>
      box.querySelector('input[name="pdpPurchaseMode"]:checked')?.value === "subscribe";

    var syncPrice = () => {
      var sel = currentSelection(productId);
      var subMode = isSubMode();
      var addBtn = document.getElementById("pdpAddToCart");
      var buyBtn = document.getElementById("pdpBuyNow");
      var stickyBtn = document.querySelector("#pdpStickyBar .pdp-sticky-add-btn.yl-add-item");
      var stickyPrice = document.querySelector("#pdpStickyBar .pdp-sticky-price");
      box.hidden = sel.soldOut;
      if (sel.soldOut) {
        syncSubAttrs(addBtn, false);
        syncSubAttrs(stickyBtn, false);
        return;
      }
      var unitCents = Math.max(0, Math.round((sel.base + sel.delta) * 100));
      var subCents = Math.max(50, Math.round(unitCents * (1 - discount / 100)));
      var unitStr = money(unitCents / 100);
      var subStr = money(subCents / 100);
      if (oneTimePriceEl) oneTimePriceEl.textContent = unitStr;
      if (priceEl) priceEl.textContent = subStr;

      var intervalKey = intervalSel ? intervalSel.value : "every-30-days";
      var cadenceText =
        (intervalSel?.options &&
          intervalSel.selectedIndex >= 0 &&
          intervalSel.options[intervalSel.selectedIndex]?.textContent) ||
        "";
      syncSubAttrs(addBtn, subMode, intervalKey);
      syncSubAttrs(stickyBtn, subMode, intervalKey);
      syncBtnLabel(
        addBtn,
        subMode ? "sub.startBtn" : "shop.addToCart",
        subMode ? "Add Subscription to Cart" : "Add to Cart"
      );
      syncBtnLabel(
        stickyBtn,
        subMode ? "sub.stickyBtn" : "shop.addToCart",
        subMode ? "Subscribe" : "Add to Cart"
      );
      if (buyBtn && buyBtn.hidden !== subMode) buyBtn.hidden = subMode;
      if (stickyPrice) {
        var nextSticky =
          subMode && cadenceText.trim()
            ? subStr + " \u00b7 " + cadenceText.trim()
            : subMode
              ? subStr
              : unitStr;
        if (stickyPrice.textContent !== nextSticky) stickyPrice.textContent = nextSticky;
      }
    };
    var syncMode = () => {
      var subMode = isSubMode();
      if (controls) controls.hidden = !subMode;
      cards.forEach((c) => {
        c.classList.toggle(
          "is-active",
          c.getAttribute("data-mode") === (subMode ? "subscribe" : "once")
        );
      });
      syncPrice();
    };
    radios.forEach((r) => r.addEventListener("change", syncMode));
    if (intervalSel) intervalSel.addEventListener("change", syncPrice);
    document.addEventListener("click", (e) => {
      var btn = e.target?.closest?.("#pdpAddToCart, #pdpStickyBar .pdp-sticky-add-btn.yl-add-item");
      if (!btn || !isSubMode()) return;
      if (!root.YLCart || typeof root.YLCart.add !== "function") {
        setStatus(tr("sub.error", "Could not add subscription to cart right now."), true);
      } else {
        setStatus("", false);
      }
    });
    document.addEventListener("change", (e) => {
      if (
        e.target?.matches?.(
          PDP_VAR_SEL +
            ', #pdpQty, .pdp-sticky-variant-group input[type="radio"], .pdp-sticky-variant-select'
        )
      )
        syncPrice();
    });
    var actionsEl = document.querySelector(".pdp-actions");
    if (actionsEl && typeof MutationObserver === "function") {
      new MutationObserver(syncPrice).observe(actionsEl, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          "hidden",
          "disabled",
          "data-item-price",
          "data-item-custom1-value",
          "data-item-quantity"
        ]
      });
    }
    syncMode();
  }

  var api = { init: init };
  root.YL_PDP_SUBSCRIBE = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
