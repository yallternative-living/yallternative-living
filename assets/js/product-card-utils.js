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
  var isObj = (v) => !!(v && typeof v === "object");
  var fin = Number.isFinite;
  var finNum = (v) => typeof v === "number" && fin(v);
  var norm = (s) =>
    String(s ?? "")
      .toLowerCase()
      .replace(/\s+/g, "");
  var outStock = (v) => finNum(v) && v <= 0;
  var mkFlag = (type, label) => ({ type, className: "card-flag card-flag-" + type, label });
  var optsOf = (p) => (isArr(p?.variants?.options) ? p.variants.options.filter(isObj) : []);
  var safeUrl = (u) =>
    (
      root?.YL_UTILS ||
      (typeof module !== "undefined" && module.exports && typeof require === "function"
        ? require("./storefront-utils.js")
        : null)
    )?.safeLinkUrl?.(u) || "";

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

  var isSoldOutOpt = (o) => isObj(o) && (o.soldOut === true || outStock(o.stock));
  var isSoldOutProd = (p) => {
    if (!isObj(p)) return false;
    var o = optsOf(p);
    return p.inStock === false || outStock(p.stock) || (o.length > 0 && o.every(isSoldOutOpt));
  };
  var hasPicker = (p) =>
    isObj(p) &&
    p.id !== "yallternative-gift-card" &&
    !p.comingSoon &&
    !isSoldOutProd(p) &&
    optsOf(p).length > 0;
  var defOptIdx = (p) =>
    hasPicker(p) ? p.variants.options.findIndex((o) => isObj(o) && !isSoldOutOpt(o)) : -1;
  var qualVol = (p, rule, selectedLabel) => {
    if (!isObj(p) || !isObj(rule)) return false;
    if (p.id === "miracle-balm") return false;
    if (p.id === "sleep-salve") return true;
    var q = norm(rule.qualifyingVariant),
      o = optsOf(p);
    return o.length
      ? selectedLabel != null
        ? norm(selectedLabel) === q
        : o.some((x) => norm(x.label) === q)
      : norm((p.name || "") + (p.blurb || "") + (p.description || "")).includes(q);
  };
  var parseUnit = (s, isSoak) => {
    var m = norm(s).match(/^(?:(\d+(?:\.\d+)?)oz|singlesoak|(\d+)-?pack)$/),
      c = m && +(m[1] || m[2] || 1);
    return c > 0 ? { c, u: m[1] ? "oz" : m[2] && !isSoak ? "each" : "soak" } : null;
  };

  var cardApi = {
    ALLERGEN_MAP,
    isOptionSoldOut: isSoldOutOpt,
    isSoldOutProduct: isSoldOutProd,

    getCardFlag(p, saleLabel) {
      if (!isObj(p)) return null;
      if (p.comingSoon) return mkFlag("soon", "Coming Soon");
      if (isSoldOutProd(p)) return mkFlag("sold-out", "Sold out");
      var sl = (typeof saleLabel === "string" && saleLabel) || p.sale?.label;
      return typeof sl === "string" && sl
        ? mkFlag("sale", sl)
        : p.bestseller === true || (isArr(p.tags) && p.tags.includes("bestseller"))
          ? mkFlag("bestseller", "Bestseller")
          : null;
    },

    cardHasPicker: hasPicker,
    cardDefaultOptionIndex: defOptIdx,

    cardDefaultOption(p) {
      var i = defOptIdx(p);
      return i < 0 ? null : p.variants.options[i];
    },

    normalizeVariantLabel: norm,

    getUnitPricing(label, price, options, basePrice) {
      var isSoak = isArr(options) && options.some((o) => /soak/.test(norm(o?.label)));
      var u = parseUnit(label, isSoak);
      if (!u || !finNum(price) || price <= 0) return null;
      var perUnit = price / u.c,
        minC = 1 / 0,
        minP = 0,
        savingsPct = 0;
      if (isArr(options) && finNum(basePrice)) {
        options.forEach((o) => {
          var ou = !isSoldOutOpt(o) && parseUnit(o?.label, isSoak);
          if (!ou || ou.u !== u.u) return;
          var op = basePrice + (fin(+o.priceDelta) ? +o.priceDelta : 0);
          if (op > 0 && ou.c < minC) {
            minC = ou.c;
            minP = op / ou.c;
          }
        });
        if (u.c > minC && minP > perUnit) savingsPct = Math.round((1 - perUnit / minP) * 100);
      }
      return { count: u.c, unit: u.u, perUnit, savingsPct };
    },

    resolveVariantSalePricing(basePrice, originalPrice, priceDelta, activeSale) {
      var base = finNum(basePrice) && basePrice > 0 ? basePrice : 0;
      var d = fin(+priceDelta) ? +priceDelta : 0;
      var price = Math.max(0, base + d);
      var showStrike = !!(activeSale && !d && finNum(originalPrice) && originalPrice > price);
      return { price, delta: d, showStrike, originalPrice: showStrike ? originalPrice : null };
    },

    productQualifiesForVolumeRule: qualVol,

    getMatchingVolumeRule: (p, rules, selectedLabel) =>
      isObj(p) && p.category && isArr(rules)
        ? rules.find((r) => {
            if (!isObj(r) || r.enabled === false || r.category !== p.category) return false;
            var up = +r.unitPrice;
            return (
              !(finNum(p.price) && fin(up) && up >= p.price) &&
              (!r.qualifyingVariant || qualVol(p, r, selectedLabel))
            );
          }) || null
        : null,

    optionDelta(p, label) {
      var o = label && optsOf(p).find((x) => !x.soldOut && x.stock !== 0 && x.label === label);
      return finNum(o?.priceDelta) ? o.priceDelta : 0;
    },

    discPrice: (sum, pct) => Math.round(sum * (1 - (+pct || 0) / 100) * 100) / 100,

    prodImg: (p, i = p?.images?.[0]) =>
      p?.image || (typeof i == "string" ? i : i?.photo || "").trim(),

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
