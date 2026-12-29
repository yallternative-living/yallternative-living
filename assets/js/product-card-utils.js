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
  var fin = Number.isFinite;
  var finNum = (v) => isNum(v) && fin(v);
  var str = (v) => (typeof v === "string" ? v.trim() : "");
  var hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  var baseOf = (p, b) => (finNum(b) ? b : isObj(p) && finNum(p.price) ? p.price : null);
  var norm = (s) =>
    String(s ?? "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "");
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

  var cardApi = {
    ALLERGEN_MAP,

    isOptionSoldOut: (o) => isObj(o) && (o.soldOut === true || (finNum(o.stock) && o.stock <= 0)),

    isSoldOutProduct(p) {
      if (!isObj(p)) return false;
      var o = optsOf(p);
      return (
        p.inStock === false ||
        (finNum(p.stock) && p.stock <= 0) ||
        (o.length > 0 && o.every(cardApi.isOptionSoldOut))
      );
    },

    getCardFlag(p, saleLabel) {
      if (!isObj(p)) return null;
      if (p.comingSoon) return mkFlag("soon", "Coming Soon");
      if (cardApi.isSoldOutProduct(p)) return mkFlag("sold-out", "Sold out");
      var sl = typeof saleLabel === "string" ? saleLabel : p.sale?.label;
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

    cardDefaultOptionIndex: (p) =>
      cardApi.cardHasPicker(p)
        ? p.variants.options.findIndex((o) => isObj(o) && !cardApi.isOptionSoldOut(o))
        : -1,

    cardDefaultOption(p) {
      var i = cardApi.cardDefaultOptionIndex(p);
      return i < 0 ? null : p.variants.options[i];
    },

    firstInStockOption: (p) => optsOf(p).find((o) => !cardApi.isOptionSoldOut(o)) || null,

    resolveProductSale(p, salesByCategory) {
      var base = Number(p?.price);
      if (!fin(base) || base < 0) base = 0;
      var raw = isObj(p?.sale) ? p.sale : null;
      var sp =
        raw && raw.price !== null && raw.price !== "" && typeof raw.price !== "boolean"
          ? Number(raw.price)
          : NaN;
      if (fin(sp) && sp > 0) {
        return {
          active: true,
          price: sp,
          originalPrice: base,
          label: str(raw.label) || "Sale",
          fromCategory: false
        };
      }
      var cat = str(p?.category);
      var cs =
        cat && isObj(salesByCategory) && hasOwn(salesByCategory, cat) ? salesByCategory[cat] : null;
      var pct = Number(cs?.percentOff);
      if (fin(pct) && pct > 0 && pct < 100) {
        return {
          active: true,
          price: Math.max(0, Math.round(base * (1 - pct / 100) * 100) / 100),
          originalPrice: base,
          label: str(cs.label) || "Sale",
          fromCategory: true
        };
      }
      return { active: false, price: base, originalPrice: NaN, label: "", fromCategory: false };
    },

    lowestBuyablePrice(p, baseOverride) {
      var base = baseOf(p, baseOverride);
      if (base === null) return null;
      var opts = optsOf(p);
      var open = opts.filter((o) => !cardApi.isOptionSoldOut(o));
      var pool = open.length ? open : opts;
      return pool.length
        ? Math.min.apply(
            null,
            pool.map((o) => Math.max(0, base + (Number(o.priceDelta) || 0)))
          )
        : base;
    },

    pricePrefixFrom(p, baseOverride) {
      var base = baseOf(p, baseOverride);
      var low = base === null ? null : cardApi.lowestBuyablePrice(p, base);
      return finNum(low) && low < base - 0.001 ? low : null;
    },

    resolveUnavailableAction(p, opts) {
      if (!isObj(p)) return null;
      var o = isObj(opts) ? opts : {};
      var reason = p.comingSoon
        ? "coming-soon"
        : cardApi.isSoldOutProduct(p) || o.optionSoldOut
          ? "sold-out"
          : "";
      if (!reason) return null;
      var fb = reason === "coming-soon" ? "Coming Soon" : "Sold Out";
      return o.enableRestockAlerts !== false
        ? {
            type: "notify",
            reason,
            label: "Notify Me When in Stock",
            fallbackLabel: fb,
            className: "btn btn-ghost btn-sm yl-notify-toggle",
            disabled: false
          }
        : {
            type: reason,
            reason,
            label: fb,
            fallbackLabel: fb,
            className: "btn btn-outline btn-sm",
            disabled: true
          };
    },

    cardShowsIngredients: (p, site) =>
      isObj(p) &&
      isArr(p.ingredients) &&
      p.ingredients.length > 0 &&
      site?.enableIngredientsModal !== false,

    normalizeVariantLabel: norm,

    resolveVariantSalePricing(basePrice, originalPrice, priceDelta, activeSale) {
      var base = finNum(basePrice) && basePrice > 0 ? basePrice : 0;
      var d = Number(priceDelta);
      if (!fin(d)) d = 0;
      var price = Math.max(0, base + d);
      var showStrike = !!(activeSale && !d && finNum(originalPrice) && originalPrice > price);
      return { price, delta: d, showStrike, originalPrice: showStrike ? originalPrice : null };
    },

    productQualifiesForVolumeRule(p, rule, selectedLabel) {
      if (!isObj(p) || !isObj(rule)) return false;
      var q = norm(rule.qualifyingVariant);
      var id = String(p.id || "");
      if (id === "miracle-balm") return false;
      if (id === "sleep-salve") return true;
      var o = optsOf(p);
      if (o.length) {
        return selectedLabel != null
          ? norm(selectedLabel) === q
          : o.some((x) => norm(x.label) === q);
      }
      return norm((p.name || "") + " " + (p.blurb || "") + " " + (p.description || "")).includes(q);
    },

    getMatchingVolumeRule: (p, rules, selectedLabel) =>
      isObj(p) && p.category && isArr(rules)
        ? rules.find((r) => {
            if (!isObj(r) || r.enabled === false || r.category !== p.category) return false;
            var up = Number(r.unitPrice);
            return (
              !(isNum(p.price) && fin(up) && up >= p.price) &&
              (!r.qualifyingVariant || cardApi.productQualifiesForVolumeRule(p, r, selectedLabel))
            );
          }) || null
        : null,

    instagramPermalink: (url) =>
      /^https:\/\/(www\.)?instagram\.com\/(p|reel|tv)\/[\w-]+\/?([?#].*)?$/i.test(
        (url = safeUrl(url))
      )
        ? url
        : "",

    observeNear(el, fn, margin) {
      if (!el) return null;
      if (typeof IntersectionObserver !== "function") {
        if (typeof document !== "undefined" && document.readyState === "loading") {
          document.addEventListener("DOMContentLoaded", fn, { once: true });
        } else {
          fn();
        }
        return null;
      }
      var io = new IntersectionObserver(
        (es) => {
          if (es.some((e) => e.isIntersecting)) {
            io.disconnect();
            fn();
          }
        },
        { rootMargin: margin || "600px 0px" }
      );
      io.observe(el);
      return io;
    }
  };

  if (root) {
    root.YL_CARD_UTILS = cardApi;
    if (root.YL_UTILS && typeof root.YL_UTILS === "object") {
      Object.assign(root.YL_UTILS, cardApi);
    }
  }
  if (typeof module !== "undefined" && module.exports) module.exports = cardApi;
})(globalThis.window || globalThis.self || globalThis);
