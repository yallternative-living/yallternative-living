/* global module, require */
/**
 * @fileoverview Shared product-card state and allergen label helpers.
 * Extracted from assets/js/storefront-utils.js so the core 2.5 KB utility
 * budget stays intact (scripts/perf-budget-check.js), matching
 * assets/js/workshop-utils.js.
 *
 * Loaded via deferred <script> right after storefront-utils.js on pages that
 * render product cards or CMS previews (index.html, shop.html, 404.html,
 * PDPs, journal pages, and admin/index.html). Publishes window.YL_CARD_UTILS
 * (and attaches onto window.YL_UTILS when present). In Node, consumers
 * import it with require("./product-card-utils.js").
 */
(function (root) {
  "use strict";

  var isArr = Array.isArray;
  var isNum = (v) => typeof v === "number";
  var isObj = (v) => !!(v && typeof v === "object");
  var finLe0 = (v) => isNum(v) && Number.isFinite(v) && v <= 0;
  var mkFlag = (type, label) => ({ type, className: "card-flag card-flag-" + type, label });
  var optsOf = (p) => (isArr(p?.variants?.options) ? p.variants.options.filter(isObj) : []);
  var safeUrl = (u) => {
    var fn =
      root?.YL_UTILS?.safeLinkUrl ||
      (typeof module !== "undefined" && module.exports && typeof require === "function"
        ? require("./storefront-utils.js").safeLinkUrl
        : null);
    return typeof fn === "function" ? fn(u) : "";
  };

  var ALLERGEN_MAP = {
    "tree-nuts": "Tree Nuts",
    beeswax: "Beeswax",
    "baking-soda": "Baking Soda",
    "essential-oils": "Essential Oils",
    lanolin: "Lanolin",
    soy: "Soy",
    fragrance: "Fragrance",
    sls: "Sodium Lauryl Sulfate (SLS)"
  };

  var cardApi = {
    ALLERGEN_MAP,

    isOptionSoldOut: (o) => isObj(o) && (o.soldOut === true || finLe0(o.stock)),

    isSoldOutProduct(p) {
      if (!isObj(p)) return false;
      var o = optsOf(p);
      return (
        p.inStock === false || finLe0(p.stock) || (o.length > 0 && o.every(cardApi.isOptionSoldOut))
      );
    },

    getCardFlag(p, saleLabel) {
      if (!isObj(p)) return null;
      if (p.comingSoon) return mkFlag("soon", "Coming Soon");
      if (cardApi.isSoldOutProduct(p)) return mkFlag("sold-out", "Sold out");
      var sl = typeof saleLabel === "string" && saleLabel ? saleLabel : p.sale?.label;
      if (typeof sl === "string" && sl) return mkFlag("sale", sl);
      return p.bestseller === true || (isArr(p.tags) && p.tags.includes("bestseller"))
        ? mkFlag("bestseller", "Bestseller")
        : null;
    },

    cardHasPicker: (p) =>
      isObj(p) &&
      p.id !== "yallternative-gift-card" &&
      !p.comingSoon &&
      !cardApi.isSoldOutProduct(p) &&
      optsOf(p).length > 0,

    cardDefaultOptionIndex(p) {
      return cardApi.cardHasPicker(p)
        ? p.variants.options.findIndex((o) => isObj(o) && !cardApi.isOptionSoldOut(o))
        : -1;
    },

    cardDefaultOption(p) {
      var i = cardApi.cardDefaultOptionIndex(p);
      return i < 0 ? null : p.variants.options[i];
    },

    instagramPermalink: (url) =>
      /^https:\/\/(www\.)?instagram\.com\/(p|reel|tv)\/[\w-]+\/?([?#].*)?$/i.test(
        (url = safeUrl(url))
      )
        ? url
        : ""
  };

  if (root) {
    root.YL_CARD_UTILS = cardApi;
    if (root.YL_UTILS && typeof root.YL_UTILS === "object") {
      Object.assign(root.YL_UTILS, cardApi);
    }
  }
  if (typeof module !== "undefined" && module.exports) module.exports = cardApi;
})(globalThis.window || globalThis.self || globalThis);
