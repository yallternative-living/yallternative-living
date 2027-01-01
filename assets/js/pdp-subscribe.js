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

  function currentSelection(fallbackId) {
    var addBtn = document.getElementById("pdpAddToCart");
    var qtyEl = document.getElementById("pdpQty");
    var checkedVar = document.querySelector('.pdp-variant-group input[type="radio"]:checked');
    var base = parseFloat(addBtn?.getAttribute("data-item-price") || "0") || 0;
    var delta = parseFloat(checkedVar?.getAttribute("data-delta") || "0") || 0;
    var label = checkedVar
      ? checkedVar.value
      : addBtn?.getAttribute("data-item-custom1-value") || "";
    var qty = Math.max(1, Math.min(10, parseInt(qtyEl?.value || "1", 10) || 1));
    var parsedMax = parseInt(addBtn?.getAttribute("data-item-max-quantity") || "", 10);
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
      qty: qty
    };
  }

  function init(box) {
    if (!box || box._subInit) return;
    box._subInit = true;
    ensureCss();
    var productId = box.getAttribute("data-product-id") || "";
    var discount = parseFloat(box.getAttribute("data-discount") || "10") || 10;
    var controls = box.querySelector("#pdpSubscribeControls");
    var intervalSel = box.querySelector("#pdpSubscribeInterval");
    var startBtn = box.querySelector("#pdpSubscribeBtn");
    var priceEl = box.querySelector("#pdpSubscribePrice");
    var statusEl = box.querySelector("#pdpSubscribeStatus");
    var radios = box.querySelectorAll('input[name="pdpPurchaseMode"]');

    var setStatus = (msg, isErr) => {
      if (!statusEl) return;
      statusEl.textContent = msg;
      statusEl.hidden = !msg;
      statusEl.className = isErr ? "contact-form-error" : "muted";
    };
    var syncPrice = () => {
      var sel = currentSelection(productId);
      var cents = Math.max(
        50,
        Math.round(Math.max(0, (sel.base + sel.delta) * 100) * (1 - discount / 100))
      );
      if (priceEl) priceEl.textContent = money(cents / 100);
    };
    var syncMode = () => {
      var subMode =
        box.querySelector('input[name="pdpPurchaseMode"]:checked')?.value === "subscribe";
      if (controls) controls.hidden = !subMode;
      syncPrice();
    };
    radios.forEach((r) => r.addEventListener("change", syncMode));
    document.addEventListener("change", (e) => {
      if (e.target?.matches?.('.pdp-variant-group input[type="radio"], #pdpQty')) syncPrice();
    });
    syncMode();

    if (startBtn) {
      startBtn.addEventListener("click", () => {
        var sel = currentSelection(productId);
        var intervalKey = intervalSel ? intervalSel.value : "every-30-days";
        var cart = root.YLCart;
        if (!cart || typeof cart.add !== "function") {
          setStatus(tr("sub.error", "Could not add subscription to cart right now."), true);
          return;
        }
        setStatus("", false);
        cart.add({
          id: sel.id,
          name: sel.name,
          price: sel.base,
          image: sel.image,
          category: sel.category,
          variantName: sel.variantName,
          variantLabel: sel.label,
          variantDelta: sel.delta,
          maxQty: sel.maxQty,
          qty: sel.qty,
          subscribe: true,
          subscribeInterval: intervalKey
        });
      });
    }
  }

  var api = { init: init };
  root.YL_PDP_SUBSCRIBE = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
