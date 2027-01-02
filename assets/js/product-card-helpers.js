/* global module, require */
/**
 * @fileoverview Product card HTML builders, live inventory helpers, pricing
 * formatters, and variant selector markup.
 *
 * Extracted from assets/js/main.js so non-catalog pages skip downloading card
 * markup and live-inventory helpers on initial load. Loaded via deferred
 * <script> on catalog routes (index.html, shop.html, 404.html, events.html,
 * journal.html, and products/*.html) and lazy-loaded on demand via
 * ensureCardHelpers() on non-catalog routes.
 *
 * Publishes window.YL_CARD_HELPERS (and window.YL_REFRESH_STOCK). In Node,
 * consumers import it with require("./product-card-helpers.js").
 */
(function (root) {
  "use strict";

  var cjsReq =
    typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require
      : null;
  var utils = (root && root.YL_UTILS) || (cjsReq ? cjsReq("./storefront-utils.js") : {});
  var cardUtils = (root && root.YL_CARD_UTILS) || (cjsReq ? cjsReq("./product-card-utils.js") : {});

  var attrEsc = utils.escapeHtml;
  var formatMoney = utils.money;
  var rootAbsImage = utils.rootAbsImage;
  var isSoldOutProduct =
    cardUtils.isSoldOutProduct ||
    function () {
      return false;
    };
  var getCardFlag =
    cardUtils.getCardFlag ||
    function () {
      return null;
    };
  var cardDefaultOption =
    cardUtils.cardDefaultOption ||
    function () {
      return null;
    };
  var resolveVariantSalePricing = cardUtils.resolveVariantSalePricing;

  function byId(id) {
    return typeof document !== "undefined" ? document.getElementById(id) : null;
  }

  function i18nVarsAttr(vars) {
    return attrEsc(JSON.stringify(vars));
  }

  /**
   * Generates responsive <picture> HTML using AVIF/WebP variants from image manifest.
   * @param {!Object} p Product catalog item.
   * @param {Object=} opts Options for sizing, loading, alt text, or alternate imagePath.
   * @return {string} HTML markup string for <picture> or <img>.
   */
  function pictureHTML(p, opts) {
    opts = opts || {};
    var imagePath = opts.imagePath || p.image;
    var normalizedPath = (imagePath || "").replace(/^\/+/, "");
    var manifest = root && root.YL_IMAGES && root.YL_IMAGES[normalizedPath];
    var alt = attrEsc(opts.alt !== undefined ? opts.alt : p.imageAlt || p.name);
    var imgAttrs =
      ' alt="' +
      alt +
      '"' +
      ' width="' +
      (opts.width || 600) +
      '"' +
      ' height="' +
      (opts.height || 510) +
      '"' +
      ' loading="' +
      (opts.loading || "lazy") +
      '"' +
      ' decoding="' +
      (opts.decoding || "async") +
      '"' +
      (opts.fetchpriority ? ' fetchpriority="' + opts.fetchpriority + '"' : "");

    var avifVariants = manifest && manifest.variants && manifest.variants.avif;
    var webpVariants = manifest && manifest.variants && manifest.variants.webp;
    if (!avifVariants && !webpVariants) {
      return '<img src="' + attrEsc(rootAbsImage(imagePath)) + '"' + imgAttrs + ">";
    }

    if (opts.single) {
      var sources = "";
      if (avifVariants && avifVariants.length)
        sources +=
          '<source type="image/avif" srcset="' + attrEsc(rootAbsImage(avifVariants[0].file)) + '">';
      if (webpVariants && webpVariants.length)
        sources +=
          '<source type="image/webp" srcset="' + attrEsc(rootAbsImage(webpVariants[0].file)) + '">';
      return (
        "<picture>" +
        sources +
        '<img src="' +
        attrEsc(rootAbsImage(imagePath)) +
        '"' +
        imgAttrs +
        "></picture>"
      );
    }

    var sizes = opts.sizes || "(max-width: 600px) 100vw, (max-width: 980px) 50vw, 33vw";
    var sourcesFull = "";
    if (avifVariants && avifVariants.length) {
      var avifSrcset = avifVariants
        .map((v) => attrEsc(rootAbsImage(v.file)) + " " + v.width + "w")
        .join(", ");
      sourcesFull +=
        '<source type="image/avif" srcset="' + avifSrcset + '" sizes="' + attrEsc(sizes) + '">';
    }
    if (webpVariants && webpVariants.length) {
      var webpSrcset = webpVariants
        .map((v) => attrEsc(rootAbsImage(v.file)) + " " + v.width + "w")
        .join(", ");
      sourcesFull +=
        '<source type="image/webp" srcset="' + webpSrcset + '" sizes="' + attrEsc(sizes) + '">';
    }
    return (
      "<picture>" +
      sourcesFull +
      '<img src="' +
      attrEsc(rootAbsImage(imagePath)) +
      '"' +
      imgAttrs +
      "></picture>"
    );
  }

  function imgItemSrc(x) {
    return typeof x === "string" ? x : (x && x.photo) || "";
  }
  function imgItemAlt(x) {
    return x && typeof x === "object" && typeof x.alt === "string" ? x.alt.trim() : "";
  }

  /**
   * Finds a variant option object by its exact label.
   * @param {!Object} p Product catalog item object.
   * @param {string=} variantLabel Variant label to match.
   * @return {?Object} Matching option object or null.
   */
  function findVariantOption(p, variantLabel) {
    if (!p || !variantLabel || !p.variants || !Array.isArray(p.variants.options)) return null;
    for (var i = 0; i < p.variants.options.length; i++) {
      var o = p.variants.options[i];
      if (o && o.label === variantLabel) return o;
    }
    return null;
  }

  /**
   * Generates the "Add to Cart" button markup with data-item-* attributes.
   * @param {!Object} p Product catalog item object.
   * @param {string=} extraClass Optional additional CSS class names for the button.
   * @param {{notifyOnly: (boolean|undefined), variantLabel: (string|undefined)}=} opts Optional rendering flags.
   * @return {string} HTML markup string for the button or link.
   */
  function addToCartHTML(p, extraClass, opts) {
    var notifyOnly = !!(opts && opts.notifyOnly);
    var requestedVariant =
      opts && typeof opts.variantLabel === "string" ? opts.variantLabel.trim() : "";
    if (p.id === "yallternative-gift-card") {
      return (
        '<a href="' +
        (byId("giftCardModal")
          ? "#gift-cards"
          : typeof window !== "undefined" &&
              window.location &&
              /^\/(?:products|journal)\//.test(window.location.pathname || "")
            ? "/shop.html#gift-cards"
            : "shop.html#gift-cards") +
        '" class="btn btn-outline btn-sm' +
        (extraClass ? " " + extraClass : "") +
        '">Configure Card</a>'
      );
    }

    var variantAttrs = "";
    var availableOptions =
      p.variants && Array.isArray(p.variants.options)
        ? p.variants.options.filter((o) => !o.soldOut)
        : [];
    var requestedOpt = requestedVariant ? findVariantOption(p, requestedVariant) : null;
    var selectedOpt =
      requestedOpt && !requestedOpt.soldOut
        ? requestedOpt
        : availableOptions.length
          ? availableOptions[0]
          : null;
    if (availableOptions.length && selectedOpt) {
      var optionsStr = availableOptions
        .map((o) => {
          var delta = o.priceDelta || 0;
          var sign = delta < 0 ? "-" : "+";
          return attrEsc(o.label) + "[" + sign + Math.abs(delta).toFixed(2) + "]";
        })
        .join("|");
      variantAttrs =
        ' data-item-custom1-name="' +
        attrEsc(p.variants.name) +
        '"' +
        ' data-item-custom1-options="' +
        optionsStr +
        '"' +
        ' data-item-custom1-value="' +
        attrEsc(selectedOpt.label) +
        '"';
    }

    var siteCfg = (root && root.YL_CONTENT && root.YL_CONTENT.site) || {};
    var enableAlerts = siteCfg.enableRestockAlerts !== false;
    var notifyBtn;

    if (p.comingSoon) {
      notifyBtn = enableAlerts
        ? '<button type="button" class="btn btn-ghost btn-sm yl-notify-toggle" data-notify-for="' +
          attrEsc(p.id) +
          '" aria-expanded="false">Notify Me When in Stock</button>'
        : "";
      if (notifyOnly && notifyBtn) return notifyBtn;
      return (
        '<button type="button" class="btn btn-outline btn-sm' +
        (extraClass ? " " + extraClass : "") +
        '" disabled aria-disabled="true">Coming Soon</button>' +
        notifyBtn
      );
    }

    var everyVariantSoldOut =
      p.variants &&
      Array.isArray(p.variants.options) &&
      p.variants.options.length > 0 &&
      !availableOptions.length;
    var requestedVariantSoldOut = !!(requestedOpt && requestedOpt.soldOut);

    if (p.stock === 0 || p.inStock === false || everyVariantSoldOut || requestedVariantSoldOut) {
      notifyBtn = enableAlerts
        ? '<button type="button" class="btn btn-ghost btn-sm yl-notify-toggle" data-notify-for="' +
          attrEsc(p.id) +
          '"' +
          (requestedVariantSoldOut
            ? ' data-notify-variant="' + attrEsc(requestedOpt.label) + '"'
            : "") +
          ' aria-expanded="false">Notify Me When in Stock</button>'
        : "";
      if (notifyOnly && notifyBtn) return notifyBtn;
      return (
        '<button type="button" class="btn btn-outline btn-sm' +
        (extraClass ? " " + extraClass : "") +
        '" disabled aria-disabled="true">Sold Out</button>' +
        notifyBtn
      );
    }

    var capLeft = sizeStockLeft(p, selectedOpt ? selectedOpt.label : null);
    var stockAttrs =
      typeof capLeft === "number" && capLeft > 0 ? ' data-item-max-quantity="' + capLeft + '"' : "";

    return (
      '<button type="button" class="btn btn-primary btn-sm yl-add-item' +
      (extraClass ? " " + extraClass : "") +
      '"' +
      ' data-item-id="' +
      attrEsc(p.id) +
      '"' +
      ' data-item-name="' +
      attrEsc(p.name) +
      '"' +
      ' data-item-price="' +
      p.price.toFixed(2) +
      '"' +
      ' data-item-description="' +
      attrEsc(p.blurb) +
      '"' +
      ' data-item-image="' +
      attrEsc(p.image) +
      '"' +
      ' data-item-categories="' +
      attrEsc(p.category) +
      '"' +
      variantAttrs +
      stockAttrs +
      ">" +
      "Add to Cart" +
      "</button>"
    );
  }

  var LOW_STOCK_THRESHOLD = 5;

  function cardFlagHTML(p) {
    var flag = getCardFlag(p);
    return flag ? '<span class="' + flag.className + '">' + attrEsc(flag.label) + "</span>" : "";
  }

  function stockBadgeHTML(p) {
    if (p.comingSoon) {
      return p.estimatedBatchDate && typeof p.estimatedBatchDate === "string"
        ? '<span class="stock-badge badge-batch-date">Batch: ' +
            attrEsc(p.estimatedBatchDate) +
            "</span>"
        : "";
    }
    if (typeof p.stock !== "number" || isSoldOutProduct(p)) return "";
    if (p.stockByOption === true) {
      return '<span class="card-size-stock">' + sizeStockBadgeHTML(p, null) + "</span>";
    }
    if (p.stock <= LOW_STOCK_THRESHOLD) return lowStockBadgeHTML(p.stock);
    return "";
  }

  function sizeStockLeft(p, label) {
    if (!p || p.stockByOption !== true || !p.variants) return p ? p.stock : undefined;
    var options = Array.isArray(p.variants.options) ? p.variants.options : [];
    var chosen = null;
    var firstOpen = null;
    options.forEach((o) => {
      if (!o) return;
      if (label !== null && label !== undefined && o.label === label) chosen = o;
      if (!firstOpen && !o.soldOut) firstOpen = o;
    });
    var opt = chosen && !chosen.soldOut ? chosen : firstOpen;
    return opt && typeof opt.stock === "number" ? opt.stock : 0;
  }

  function sizeStockBadgeHTML(p, label) {
    var left = sizeStockLeft(p, label);
    return typeof left === "number" && left > 0 && left <= LOW_STOCK_THRESHOLD
      ? lowStockBadgeHTML(left)
      : "";
  }

  function lowStockBadgeHTML(n) {
    return (
      '<span class="stock-badge low-stock" data-i18n-tpl="tpl.onlyLeft" data-i18n-vars="' +
      i18nVarsAttr({ count: n }) +
      '">Only ' +
      n +
      " left</span>"
    );
  }

  function setTpl(el, english, key, vars) {
    el.textContent = english;
    if (key) {
      el.setAttribute("data-i18n-tpl", key);
      el.setAttribute("data-i18n-vars", JSON.stringify(vars));
    } else {
      el.removeAttribute("data-i18n-tpl");
    }
    el.__ylOriginalText = undefined;
    var tx = root && root.YL_TRANSLATOR;
    if (key && tx && typeof tx.translateNode === "function") {
      tx.translateNode(el, tx.getCurrentLanguage());
    }
  }

  /* ---------- Live stock (GET /api/inventory) ---------- */
  var LIVE_INVENTORY_URL = "/api/inventory";
  var LIVE_INVENTORY_RETRY_MS = 1500;

  function applyLiveInventory(payload, products) {
    var live = payload && payload.products;
    var changed = [];
    if (!live || typeof live !== "object" || !Array.isArray(products)) return changed;
    products.forEach((p) => {
      if (!p || !p.id || typeof p.stock !== "number") return;
      var row = live[p.id];
      if (!row || row.tracked !== true) return;
      if (typeof row.available !== "number" || !isFinite(row.available) || row.available < 0)
        return;
      var moved = applyLiveOptionCounts(p, row.options);
      var n = Math.floor(row.available);
      if (p.stock !== n) {
        p.stock = n;
        moved = true;
      }
      if (moved) changed.push(p.id);
    });
    return changed;
  }

  function applyLiveOptionCounts(p, liveOptions) {
    if (!p || p.stockByOption !== true || !liveOptions || typeof liveOptions !== "object") {
      return false;
    }
    var options = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
    var moved = false;
    options.forEach((o) => {
      if (!o || typeof o.stock !== "number") return;
      var v = liveOptions[o.label];
      if (typeof v !== "number" || !isFinite(v) || v < 0) return;
      var n = Math.floor(v);
      if (o.stock !== n) {
        o.stock = n;
        moved = true;
      }
      if (n <= 0 && !o.soldOut) {
        o.soldOut = true;
        o.countSoldOut = true;
        moved = true;
      } else if (n > 0 && o.countSoldOut === true) {
        o.soldOut = false;
        o.countSoldOut = false;
        moved = true;
      }
    });
    return moved;
  }

  function isVariantElSoldOut(el) {
    if (!el) return false;
    var lbl = el.closest && el.closest("label.pdp-variant-option");
    return (
      Boolean(el.disabled || el.soldOut) ||
      (el.getAttribute && el.getAttribute("data-sold-out") === "true") ||
      Boolean(lbl && lbl.classList.contains("is-sold-out"))
    );
  }

  function markOptionSoldOut(radio, sold, lock) {
    var label = radio.closest?.("label");
    var small = label?.querySelector("small");
    if (sold) {
      radio.setAttribute("data-sold-out", "true");
      if (lock) {
        radio.disabled = true;
        radio.setAttribute("aria-disabled", "true");
      }
      if (!label) return;
      label.classList.add("is-sold-out");
      if (!small) {
        small = document.createElement("small");
        label.querySelector("span")?.append?.(document.createTextNode(" "), small);
      }
      small.className = "";
      small.textContent = "sold out";
    } else if (radio.getAttribute("data-sold-out")) {
      radio.removeAttribute("data-sold-out");
      if (lock) {
        radio.disabled = false;
        radio.removeAttribute("aria-disabled");
      }
      label?.classList.remove("is-sold-out");
      if (small?.textContent?.trim() === "sold out") small.remove();
    }
  }

  function liveStockEnabled() {
    var siteCfg = (root && root.YL_CONTENT && root.YL_CONTENT.site) || {};
    if (siteCfg.showLiveStock === false) return false;
    if (root && root.location && root.location.protocol === "file:") return false;
    return true;
  }

  var LIVE_SNAPSHOT_KEY = "yl_live_stock";
  var LIVE_SNAPSHOT_MS = 10 * 60 * 1000;
  var LIVE_RECHECK_MS = 60 * 1000;

  function readLiveSnapshot() {
    try {
      var snap = JSON.parse(localStorage.getItem(LIVE_SNAPSHOT_KEY));
      var age = Date.now() - snap.at;
      return age >= 0 && age < LIVE_SNAPSHOT_MS ? snap : null;
    } catch {
      return null;
    }
  }

  function writeLiveSnapshot(payload) {
    try {
      localStorage.setItem(
        LIVE_SNAPSHOT_KEY,
        JSON.stringify({ at: Date.now(), products: payload.products })
      );
    } catch {
      /* storage blocked: this page still has the live counts */
    }
  }

  function getCatalogProducts() {
    return (root && root.YL_PRODUCTS && root.YL_PRODUCTS.products) || [];
  }

  var stockListeners = (root && root.__ylStockListeners) || [];
  if (root) root.__ylStockListeners = stockListeners;
  var liveReadPending = false;

  function tellStockChanged(ids) {
    stockListeners.forEach((listener) => {
      listener(ids);
    });
    if (root && root.YLCart && typeof root.YLCart.refreshStock === "function") {
      root.YLCart.refreshStock();
    }
  }

  var rememberedStock = [];
  function applyRememberedStock() {
    if (!liveStockEnabled()) return rememberedStock;
    var prods = getCatalogProducts();
    if (!prods.length) return rememberedStock;
    var changed = applyLiveInventory(readLiveSnapshot(), prods);
    if (changed.length) {
      rememberedStock = changed;
      tellStockChanged(changed);
    }
    return rememberedStock;
  }
  applyRememberedStock();

  function refreshStock() {
    var snap = readLiveSnapshot();
    if (liveReadPending || (snap && Date.now() - snap.at < LIVE_RECHECK_MS)) return;
    fetchLiveInventory(getCatalogProducts());
  }
  if (root) root.YL_REFRESH_STOCK = refreshStock;

  function fetchLiveInventory(products, onChanged) {
    if (!liveStockEnabled()) return;
    if (typeof onChanged === "function") {
      stockListeners.push(onChanged);
      if (rememberedStock.length) setTimeout(onChanged, 0, rememberedStock);
    }
    liveReadPending = true;
    var read = function (attempt) {
      fetch(LIVE_INVENTORY_URL, { headers: { Accept: "application/json" }, cache: "no-store" })
        .then((res) => {
          if (res && res.ok) return res.json();
          if (attempt === 0 && res && res.status !== 429) throw new Error("retry");
          return null;
        })
        .then((payload) => {
          liveReadPending = false;
          if (!payload) return;
          var changed = applyLiveInventory(payload, products);
          if (payload.products) writeLiveSnapshot(payload);
          if (changed.length) tellStockChanged(changed);
        })
        .catch(() => {
          if (attempt === 0) setTimeout(read, LIVE_INVENTORY_RETRY_MS, 1);
          else liveReadPending = false;
        });
    };
    read(0);
  }

  function lowestBuyablePrice(p) {
    if (!p || typeof p.price !== "number") return null;
    var opts = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
    var open = opts.filter((o) => o && !o.soldOut);
    var pool = open.length ? open : opts;
    if (!pool.length) return p.price;
    return Math.min(...pool.map((o) => p.price + (Number(o.priceDelta) || 0)));
  }

  function pricePrefixFrom(p) {
    var low = lowestBuyablePrice(p);
    return typeof low === "number" && low < p.price - 0.001 ? low : null;
  }

  function priceFromHTML(amount) {
    var price = formatMoney(amount);
    return (
      '<span data-i18n-tpl="tpl.priceFrom" data-i18n-vars="' +
      i18nVarsAttr({ price: price }) +
      '">From ' +
      price +
      "</span>"
    );
  }

  function priceHTML(p) {
    if (p.id === "yallternative-gift-card") {
      return '<span class="price">' + priceFromHTML(p.price) + "</span>";
    }
    var from = pricePrefixFrom(p);
    var html =
      '<span class="price">' + (from === null ? formatMoney(p.price) : priceFromHTML(from));
    if (p.sale && typeof p.originalPrice === "number" && p.originalPrice > p.price) {
      html += ' <s class="original-price">' + formatMoney(p.originalPrice) + "</s>";
    }
    return html + "</span>";
  }

  function cardDisplayPrice(p) {
    var opt = cardDefaultOption(p);
    if (opt) return p.price + (Number(opt.priceDelta) || 0);
    var from = pricePrefixFrom(p);
    return from === null ? p.price : from;
  }

  function cardPriceHTML(p, variantLabel) {
    var opt = (variantLabel ? findVariantOption(p, variantLabel) : null) || cardDefaultOption(p);
    if (!opt) return priceHTML(p);
    var vp = resolveVariantSalePricing
      ? resolveVariantSalePricing(p.price, p.originalPrice, opt.priceDelta, !!p.sale)
      : {
          price: p.price + (Number(opt.priceDelta) || 0),
          showStrike:
            !(Number(opt.priceDelta) || 0) &&
            !!p.sale &&
            typeof p.originalPrice === "number" &&
            p.originalPrice > p.price,
          originalPrice: p.originalPrice
        };
    var html = '<span class="price">' + formatMoney(vp.price);
    if (vp.showStrike) {
      html += ' <s class="original-price">' + formatMoney(vp.originalPrice) + "</s>";
    }
    return html + "</span>";
  }

  function variantSelectHTML(p, namePrefix) {
    if (p.id === "yallternative-gift-card") return "";
    if (!p.variants || !Array.isArray(p.variants.options) || !p.variants.options.length) return "";
    var firstAvailableSelected = false;
    var basePrice = typeof p.price === "number" ? p.price : 0;
    var pricesDiffer = p.variants.options.some((o) => o && Number(o.priceDelta));
    var radioName = attrEsc((namePrefix || "variant-") + p.id);
    var options = p.variants.options
      .map((o) => {
        var delta = Number(o.priceDelta) || 0;
        var stateAttrs = "";
        var suffixHtml = "";
        if (o.soldOut) {
          stateAttrs = ' disabled aria-disabled="true" data-sold-out="true"';
          suffixHtml = " <small>sold out</small>";
        } else {
          if (pricesDiffer && typeof p.price === "number") {
            suffixHtml =
              ' <small class="pdp-variant-price">&middot; ' +
              formatMoney(basePrice + delta) +
              "</small>";
          }
          if (!firstAvailableSelected) {
            firstAvailableSelected = true;
            stateAttrs = " checked";
          }
        }
        return (
          '<label class="pdp-variant-option' +
          (o.soldOut ? " is-sold-out" : "") +
          '">' +
          '<input type="radio" class="variant-pill-input" name="' +
          radioName +
          '" value="' +
          attrEsc(o.label) +
          '" data-delta="' +
          delta +
          '"' +
          stateAttrs +
          ">" +
          "<span>" +
          attrEsc(o.label) +
          suffixHtml +
          "</span>" +
          "</label>"
        );
      })
      .join("");
    return (
      '<fieldset class="variant-pill-group pdp-variant-group" data-base-price="' +
      p.price +
      '" data-product-id="' +
      attrEsc(p.id) +
      '" data-i18n-tpl-aria-label="tpl.variantFor" data-i18n-vars="' +
      i18nVarsAttr({ variant: p.variants.name, product: p.name }) +
      '" aria-label="' +
      attrEsc(p.variants.name) +
      " for " +
      attrEsc(p.name) +
      '">' +
      '<legend class="variant-select-label">' +
      attrEsc(p.variants.name) +
      "</legend>" +
      options +
      "</fieldset>"
    );
  }

  var api = {
    LOW_STOCK_THRESHOLD,
    LIVE_INVENTORY_URL,
    stockListeners,
    refreshStock,
    pictureHTML,
    imgItemSrc,
    imgItemAlt,
    findVariantOption,
    addToCartHTML,
    cardFlagHTML,
    stockBadgeHTML,
    sizeStockLeft,
    sizeStockBadgeHTML,
    lowStockBadgeHTML,
    setTpl,
    applyLiveInventory,
    applyLiveOptionCounts,
    isVariantElSoldOut,
    markOptionSoldOut,
    liveStockEnabled,
    readLiveSnapshot,
    writeLiveSnapshot,
    tellStockChanged,
    applyRememberedStock,
    fetchLiveInventory,
    lowestBuyablePrice,
    pricePrefixFrom,
    priceFromHTML,
    priceHTML,
    cardDisplayPrice,
    cardPriceHTML,
    variantSelectHTML
  };

  if (root) root.YL_CARD_HELPERS = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis.window || globalThis.self || globalThis);
