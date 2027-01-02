/* global module */
/**
 * @fileoverview Lazy-loaded Complete the Ritual builder for Product Detail Pages.
 * Loaded on demand by assets/js/pdp-engine.js via YL_UTILS.loadModule when
 * #pdpRitualSection nears the viewport (300px IntersectionObserver margin) or
 * receives pointerdown/focusin (or synchronously via CommonJS in Node unit tests).
 */
((root) => {
  "use strict";

  /* A cart line for a ritual/cross-sell add. Reads the tile's inline variant
   <select> first so shoppers confirm sizes, scents, or blends directly inside
   the ritual card; falls back to the checked PDP variant radio on the
   product's own page, or the first in-stock option. */
  function ritualCartLine(product, section, qs) {
    var query = qs || ((sel) => document.querySelector(sel));
    var line = {
      id: product.id,
      name: product.name,
      price: product.price,
      image: product.image,
      category: product.category,
      qty: 1
    };
    if (typeof product.stock === "number" && product.stock > 0) {
      line.maxQty = product.stock;
    }
    var variants = product.variants;
    if (!variants || !Array.isArray(variants.options) || !variants.options.length) return line;
    var chosen = null;
    var tileRow = null;
    if (section && typeof section.querySelectorAll === "function") {
      var rows = section.querySelectorAll(".pdp-ritual-item");
      for (var ri = 0; ri < rows.length; ri++) {
        if (rows[ri].getAttribute("data-product-id") === product.id) {
          tileRow = rows[ri];
          break;
        }
      }
    }
    var inlineRadio = tileRow
      ? tileRow.querySelector('.pdp-ritual-variant-group input[type="radio"]:checked')
      : null;
    if (inlineRadio && inlineRadio.value) {
      var radioVal = inlineRadio.value;
      chosen = variants.options.find(function (o) {
        return o && o.label === radioVal && !o.soldOut;
      });
    }
    if (!chosen) {
      var thisItem = section ? section.querySelector(".pdp-ritual-checkbox[disabled]") : null;
      var thisRow = thisItem?.closest?.(".pdp-ritual-item");
      var current = thisRow ? thisRow.getAttribute("data-product-id") : null;
      var radio = query('.pdp-variant-group input[type="radio"]:checked');
      if (radio && document.body.classList.contains("pdp-page") && current === product.id) {
        var radioLabel = radio.value;
        chosen = variants.options.find(function (o) {
          return o && o.label === radioLabel && !o.soldOut;
        });
      }
    }
    if (!chosen) {
      chosen = variants.options.find(function (o) {
        return o && !o.soldOut;
      });
    }
    if (!chosen) return line;
    var delta = Number(chosen.priceDelta) || 0;
    line.variantName = variants.name || "Option";
    line.variantLabel = chosen.label;
    line.variantDelta = delta;
    /* Keep base product.price because cart.js computes unitPrice as
     item.price + item.variantDelta; adding delta here would double-apply it. */
    line.price = product.price;
    return line;
  }

  function init(section, deps, containerEl) {
    if (typeof document === "undefined" || !section || section._ylRitualInit) return;
    section._ylRitualInit = true;
    deps = deps || {};
    var _S = deps._S || { a: "", cart: "" };
    var attrEsc = deps.attrEsc || ((s) => String(s ?? ""));
    var formatMoney = deps.formatMoney || ((n) => "$" + Number(n || 0).toFixed(2));
    var getProductMap = deps.getProductMap || (() => new Map());
    var qs = deps.qs || ((sel) => document.querySelector(sel));
    var qsa = deps.qsa || ((sel) => document.querySelectorAll(sel));
    var stockListeners = deps.stockListeners || [];
    var tr = deps.tr || ((k, v, fb) => (fb !== undefined ? fb : v));
    var setRitualRefresh = deps.setRitualRefresh || (() => {});

    var checkboxes = section.querySelectorAll(".pdp-ritual-checkbox");
    var variantRadios = section.querySelectorAll(".pdp-ritual-variant-radio");
    var totalPriceEl =
      section.querySelector("#pdpRitualTotalPrice") ||
      section.querySelector(".pdp-ritual-total-price");
    var btnPriceEl = section.querySelector(".ritual-btn-price");
    var addBtn =
      section.querySelector("#pdpRitualAddBtn") || section.querySelector(".pdp-ritual-add-btn");
    var shippingBadge =
      section.querySelector("#pdpRitualShippingBadge") ||
      section.querySelector(".pdp-ritual-shipping-badge");

    function syncThisItemSelectFromPdp() {
      if (containerEl || !document.body.classList.contains("pdp-page")) return;
      var thisCb = section.querySelector(".pdp-ritual-checkbox[disabled]");
      var thisRow = thisCb?.closest?.(".pdp-ritual-item");
      var thisGroup = thisRow ? thisRow.querySelector(".pdp-ritual-variant-group") : null;
      if (!thisGroup) return;
      var radio = qs('.pdp-details .pdp-variant-group input[type="radio"]:checked');
      if (radio && radio.value) {
        Array.from(thisGroup.querySelectorAll('input[type="radio"]')).forEach(function (r) {
          if (r.value === radio.value && !r.checked && !r.disabled) r.checked = true;
        });
      }
    }

    /* Prices come from the line Add All would put in the cart, so the size on
     screen is the size in the total: the block quoted $30 and added $38
     after a size picked in the sticky bar, and the photo viewer always
     quoted the default size (live audit 2026-12-11). A partner that has
     sold out leaves the block; if this product has, the block goes. */
    function priceItems() {
      var pMap = getProductMap();
      checkboxes = [...checkboxes].filter(function (cb) {
        var row = cb.closest(".pdp-ritual-item");
        var product = row && pMap ? pMap.get(row.getAttribute("data-product-id")) : null;
        if (!product) return true;
        if (product.comingSoon || product.inStock === false || product.stock === 0) {
          if (cb.disabled) {
            section.hidden = true;
            return true;
          }
          var plus = row.previousElementSibling;
          if (plus && plus.classList.contains("pdp-ritual-plus")) plus.remove();
          row.remove();
          return false;
        }
        var line = ritualCartLine(product, section, qs);
        var price = Math.max(0, (Number(line.price) || 0) + (Number(line.variantDelta) || 0));
        var priceEl = row.querySelector(".pdp-ritual-item-price");
        cb.setAttribute("data-price", price.toFixed(2));
        if (priceEl) priceEl.textContent = formatMoney(price);
        return true;
      });
      if (checkboxes.length < 2) section.hidden = true;
    }

    function updateTotals() {
      var sum = 0;
      var count = 0;
      syncThisItemSelectFromPdp();
      priceItems();
      var totalAvailable = checkboxes.length;
      checkboxes.forEach(function (cb) {
        var tile = cb.closest(".pdp-ritual-item");
        var tileGroup = tile ? tile.querySelector(".pdp-ritual-variant-group") : null;
        if (cb.checked) {
          sum += parseFloat(cb.getAttribute("data-price")) || 0;
          count++;
          if (tile) tile.classList.add("is-checked");
          if (tileGroup) tileGroup.disabled = false;
        } else {
          if (tile) tile.classList.remove("is-checked");
          if (tileGroup) tileGroup.disabled = true;
        }
      });

      if (totalPriceEl) totalPriceEl.textContent = formatMoney(sum);
      if (btnPriceEl) btnPriceEl.textContent = formatMoney(sum);

      if (addBtn) {
        var iconSvg =
          '<svg class="yl-icon" width="18" height="18" ' + _S.a + ">" + _S.cart + "</svg>";
        var label =
          count === totalAvailable
            ? tr("pdp.addAllToCart", null, "Add All to Cart")
            : count > 1
              ? tr(
                  "tpl.addSelectedToCart",
                  { count: count },
                  "Add Selected (" + count + ") to Cart"
                )
              : count === 1
                ? tr("pdp.addItemToCart", null, "Add Item to Cart")
                : tr("pdp.selectItems", null, "Select Items");
        addBtn.innerHTML =
          iconSvg +
          "<span>" +
          attrEsc(label) +
          ' · <span class="ritual-btn-price">' +
          (count > 0 ? formatMoney(sum) : "$0") +
          "</span></span>";
        addBtn.disabled = count === 0;
      }

      if (shippingBadge) {
        var rawShipThresh =
          window.YL_PRODUCTS && window.YL_PRODUCTS.shop
            ? window.YL_PRODUCTS.shop.freeShippingThreshold
            : undefined;
        var shipThresh =
          rawShipThresh === null || rawShipThresh === undefined || rawShipThresh === ""
            ? 40
            : isFinite(Number(rawShipThresh))
              ? Number(rawShipThresh)
              : 40;
        if (shipThresh > 0 && sum >= shipThresh) {
          shippingBadge.hidden = false;
          shippingBadge.removeAttribute("hidden");
        } else {
          shippingBadge.hidden = true;
          shippingBadge.setAttribute("hidden", "");
        }
      }
    }

    checkboxes.forEach(function (cb) {
      cb.addEventListener("change", updateTotals);
    });

    variantRadios.forEach(function (rad) {
      rad.addEventListener("change", function () {
        if (!rad.checked) return;
        var row = rad.closest ? rad.closest(".pdp-ritual-item") : null;
        var isThisItem = Boolean(row && row.querySelector(".pdp-ritual-checkbox[disabled]"));
        if (isThisItem && !containerEl && document.body.classList.contains("pdp-page")) {
          var radios = qsa('.pdp-details .pdp-variant-group input[type="radio"]');
          for (var i = 0; i < radios.length; i++) {
            if (radios[i].value === rad.value) {
              if (!radios[i].checked) {
                radios[i].checked = true;
                radios[i].dispatchEvent(new Event("change", { bubbles: true }));
              }
              return;
            }
          }
        }
        updateTotals();
      });
    });

    /* The page's own block follows the size picker, the sticky bar's picker
     (syncVariant, which fires no event) and the live count. */
    if (!containerEl) {
      setRitualRefresh(updateTotals);
      stockListeners.push(updateTotals);
      qsa('.pdp-details .pdp-variant-group input[type="radio"]').forEach(function (radio) {
        radio.addEventListener("change", updateTotals);
      });
    }

    if (addBtn) {
      addBtn.addEventListener("click", function () {
        var itemsToAdd = [];
        var pMap = getProductMap();
        checkboxes.forEach(function (cb) {
          if (cb.checked) {
            var itemLabel = cb.closest(".pdp-ritual-item");
            var prodId = itemLabel ? itemLabel.getAttribute("data-product-id") : null;
            if (!prodId && cb.hasAttribute("data-product-id")) {
              prodId = cb.getAttribute("data-product-id");
            }
            var product = pMap ? pMap.get(prodId) : null;
            if (
              !product &&
              window.YL_SEARCH_INDEX &&
              Array.isArray(window.YL_SEARCH_INDEX.products)
            ) {
              product = window.YL_SEARCH_INDEX.products.find(function (p) {
                return p && p.id === prodId;
              });
            }
            if (
              product &&
              !product.comingSoon &&
              product.inStock !== false &&
              product.stock !== 0
            ) {
              itemsToAdd.push(ritualCartLine(product, section, qs));
            }
          }
        });

        if (itemsToAdd.length) {
          if (window.YLCart && typeof window.YLCart.addItems === "function") {
            window.YLCart.addItems(itemsToAdd);
          } else if (window.YLCart && typeof window.YLCart.addItem === "function") {
            itemsToAdd.forEach(function (item) {
              window.YLCart.addItem(item);
            });
          }
        }
      });
    }

    updateTotals();
  }

  var api = { init: init, ritualCartLine: ritualCartLine };
  root.YL_PDP_RITUAL = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
