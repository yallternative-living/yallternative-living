/* global module */
/**
 * @fileoverview Shared gift-set bundle card predicates, pricing, option sync,
 * and interaction handlers shared across shop.html (shop-bundles.js,
 * shop-filters.js) and generated product detail pages (pdp-engine.js).
 *
 * Loaded via deferred <script> before page engines so core bundles
 * (storefront-utils.js, main.js) stay within their global page-weight budgets.
 * Publishes window.YL_BUNDLE_UTILS in browsers and exports via module.exports
 * in Node.
 */
(function (root) {
  "use strict";

  function isOptionAvailable(o) {
    return !!(
      o &&
      o.soldOut !== true &&
      !(typeof o.stock === "number" && Number.isFinite(o.stock) && o.stock <= 0)
    );
  }

  function isProductBuyable(p) {
    return (
      !p ||
      (!p.comingSoon &&
        p.inStock !== false &&
        !(typeof p.stock === "number" && Number.isFinite(p.stock) && p.stock <= 0) &&
        (!p.variants?.options?.length || p.variants.options.some(isOptionAvailable)))
    );
  }

  function isBundleAvailable(b, pMap, deps) {
    return !!(
      b &&
      deps?.bundleMembersAvailable?.(b, pMap) &&
      deps?.bundleVariantMembers?.(b, pMap).every((m) => m.options.some(isOptionAvailable))
    );
  }

  /* Read every option picker on one gift-set card: what has been chosen,
     what is still missing, and what the choices add to the full price. */
  function bundleCardSelection(card) {
    var groups = card.querySelectorAll(".bundle-variant-field[data-product-id]");
    var chosen = {};
    var missing = null;
    var missingFields = [];
    var deltaSum = 0;
    [...groups].forEach((grp) => {
      var checked = grp.querySelector('input[type="radio"]:checked');
      if (!checked || !checked.value || checked.disabled) {
        if (!missing) missing = grp;
        missingFields.push(grp);
        return;
      }
      chosen[grp.getAttribute("data-product-id")] = checked.value;
      deltaSum += Number(checked.getAttribute("data-delta")) || 0;
    });
    return {
      chosen: chosen,
      missing: missing,
      missingFields: missingFields,
      deltaSum: deltaSum,
      total: groups.length
    };
  }

  /* Upgrading a member (e.g., the 24 oz soak) genuinely costs more, so the
     set's price moves with the choice instead of selling an $8 upgrade for
     nothing. resolveBundlePriceDollars() in workers/checkout.js does the
     identical arithmetic and is what actually charges. */
  function refreshBundleCardPrice(card, deps) {
    var btn = card.querySelector(".bundle-add-btn");
    if (!btn) return null;
    var baseFull = parseFloat(btn.getAttribute("data-bundle-full-price")) || 0;
    var discount = Number(btn.getAttribute("data-bundle-discount")) || 0;
    var setPrice = parseFloat(btn.getAttribute("data-bundle-price"));
    var sel = bundleCardSelection(card);
    var full = Math.round((baseFull + sel.deltaSum) * 100) / 100;
    var now = deps.bundlePriceFor(
      { price: isFinite(setPrice) ? setPrice : undefined, discountPercent: discount },
      baseFull,
      sel.deltaSum
    );
    var nowEl = card.querySelector(".bundle-price-now");
    var fullEl = card.querySelector(".bundle-full-price");
    if (nowEl) nowEl.textContent = deps.formatMoney(now);
    if (fullEl) fullEl.textContent = deps.formatMoney(full);
    btn.setAttribute("data-item-price", now.toFixed(2));
    return sel;
  }

  function syncBundleCardOptions(card, pMap, deps) {
    var displaced;
    card.querySelectorAll(".bundle-variant-radio").forEach((radio) => {
      var opt = pMap
        .get(radio.getAttribute("data-product-id"))
        ?.variants?.options?.find((o) => o && o.label === radio.value);
      if (!opt) return;
      if (opt.soldOut && radio.checked) displaced = !(radio.checked = false);
      deps.markOptionSoldOut(radio, !!opt.soldOut, true);
    });
    if (displaced) {
      if (typeof deps.refreshBundleCardPrice === "function") {
        deps.refreshBundleCardPrice(card);
      } else {
        refreshBundleCardPrice(card, deps);
      }
    }
  }

  function formatBundleMissingError(option, i18nTr) {
    var opt = option || "an option";
    if (typeof i18nTr === "function") {
      return i18nTr(
        "tpl.bundleMissingOption",
        { option: opt },
        "Choose " + opt + " before adding this set."
      );
    }
    return "Choose " + opt + " before adding this set.";
  }

  function bindBundleCardInteractions(container, deps) {
    if (!container || typeof document === "undefined") return;
    deps = deps || {};
    var checkAvailable =
      typeof deps.isBundleAvailable === "function"
        ? deps.isBundleAvailable
        : (b, pMap) => isBundleAvailable(b, pMap, deps);
    var syncOptions =
      typeof deps.syncBundleCardOptions === "function"
        ? deps.syncBundleCardOptions
        : (card, pMap) => syncBundleCardOptions(card, pMap, deps);
    var refreshPrice =
      typeof deps.refreshBundleCardPrice === "function"
        ? deps.refreshBundleCardPrice
        : (card) => refreshBundleCardPrice(card, deps);

    container.addEventListener("change", (e) => {
      var radio = e.target?.closest?.(".bundle-variant-radio");
      if (!radio) return;
      var field = radio.closest(".bundle-variant-field");
      if (field) field.classList.remove("is-missing");
      var card = radio.closest(".bundle-card");
      if (!card) return;
      var sel = refreshPrice(card);
      var err = card.querySelector(".bundle-variant-error");
      if (err && sel && !sel.missing) {
        err.textContent = "";
        err.hidden = true;
      }
    });

    document.addEventListener("yl-language-changed", () => {
      container
        .querySelectorAll(".bundle-card .bundle-variant-error:not([hidden])")
        .forEach((err) => {
          var missing = err
            .closest(".bundle-card")
            ?.querySelector(".bundle-variant-field.is-missing");
          if (!missing) return;
          var label = missing.querySelector(".bundle-variant-label");
          err.textContent = formatBundleMissingError(
            label ? label.textContent : "an option",
            deps.i18nTr
          );
        });
    });

    container.addEventListener("click", (e) => {
      var btn = e.target?.closest?.(".bundle-add-btn");
      if (!btn) return;
      var card = btn.closest(".bundle-card");
      if (!card) return;
      e.preventDefault();
      var pMap = deps.getProductMap();
      var bundle = pMap.get(
        card.getAttribute("data-bundle-id") || btn.getAttribute("data-item-id")
      );
      syncOptions(card, pMap);
      var err = card.querySelector(".bundle-variant-error");
      if (bundle && !checkAvailable(bundle, pMap)) {
        if (err) {
          err.textContent = "This gift set is currently sold out.";
          err.hidden = false;
        }
        return;
      }
      var sel = refreshPrice(card);
      if (!sel) return;
      if (sel.missing) {
        /* Refuse the add and say which choice is outstanding, rather than
           disabling a button with no explanation. role="alert" on the notice
           means a screen reader hears it without moving focus off the set. */
        card.querySelectorAll(".bundle-variant-field[data-product-id]").forEach((f) => {
          f.classList.toggle("is-missing", sel.missingFields.includes(f));
        });
        var label = sel.missing.querySelector(".bundle-variant-label");
        if (err) {
          err.textContent = formatBundleMissingError(
            label ? label.textContent : "an option",
            deps.i18nTr
          );
          err.hidden = false;
        }
        var firstRadio = sel.missing.querySelector('input[type="radio"]:not(:disabled)');
        if (firstRadio) firstRadio.focus();
        return;
      }
      if (err) {
        err.textContent = "";
        err.hidden = true;
      }
      var cart = typeof window !== "undefined" ? window.YLCart : root?.YLCart;
      if (!(cart && typeof cart.addItem === "function")) return;
      cart.addItem({
        id: btn.getAttribute("data-item-id"),
        name: btn.getAttribute("data-item-name"),
        price: parseFloat(btn.getAttribute("data-item-price")) || 0,
        image: btn.getAttribute("data-item-image") || "",
        category: btn.getAttribute("data-item-categories") || "bundle",
        bundleVariants: sel.chosen,
        qty: 1
      });
    });
  }

  function renderBoxOption(p, state, helpers) {
    var { attrEsc, formatMoney, pic, price, imgUrl, incAttr, qtyAttr, decAttr } = helpers;
    var { qty, canInc } = state;
    var id = attrEsc(p.id),
      name = attrEsc(p.name),
      cat = p.category ? p.category.toUpperCase() : "";
    return (
      '<li><div class="custom-box-option' +
      (qty ? " is-chosen" : !canInc ? " is-disabled" : "") +
      '" data-product-id="' +
      id +
      '"><div class="custom-box-option-img-wrap">' +
      (imgUrl
        ? pic(p, 48, imgUrl)
        : '<div class="custom-box-option-img-placeholder" aria-hidden="true"></div>') +
      '</div><div class="custom-box-option-body"><span class="custom-box-option-name">' +
      name +
      "</span>" +
      (cat ? '<span class="custom-box-option-cat">' + attrEsc(cat) + "</span>" : "") +
      '</div><div class="custom-box-option-meta"><span class="custom-box-option-price" data-product-id="' +
      id +
      '">' +
      formatMoney(price) +
      '</span><div class="custom-box-stepper" role="group"' +
      (qtyAttr || "") +
      ' aria-label="Quantity for ' +
      name +
      '"><button type="button" class="custom-box-step-btn custom-box-dec" data-action="dec" data-product-id="' +
      id +
      '"' +
      (decAttr || "") +
      ' aria-label="Decrease ' +
      name +
      '"' +
      (qty ? "" : " disabled") +
      '>\u2212</button><span class="custom-box-qty" data-product-id="' +
      id +
      '">' +
      qty +
      '</span><button type="button" class="custom-box-step-btn custom-box-inc" data-action="inc" data-product-id="' +
      id +
      '"' +
      incAttr +
      ' aria-label="Include ' +
      name +
      '"' +
      (canInc ? "" : " disabled") +
      ">+</button></div></div></div></li>"
    );
  }

  var bundleApi = {
    isProductBuyable: isProductBuyable,
    isBundleAvailable: isBundleAvailable,
    bundleCardSelection: bundleCardSelection,
    refreshBundleCardPrice: refreshBundleCardPrice,
    syncBundleCardOptions: syncBundleCardOptions,
    formatBundleMissingError: formatBundleMissingError,
    bindBundleCardInteractions: bindBundleCardInteractions,
    renderBoxOption: renderBoxOption
  };

  if (root) {
    root.YL_BUNDLE_UTILS = bundleApi;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = bundleApi;
  }
})(globalThis.window || globalThis.self || globalThis);
