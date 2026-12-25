/* global module */
/**
 * @fileoverview Shared storefront utility helpers for Y'allternative Living.
 *
 * Consolidates catalog, pricing, date, gift card, formatting, and escaping
 * helpers shared across main.js, cart.js, gift-card.js, markdown.js,
 * thank-you.js, and modules/ugc-feed.js. Loaded with `defer` before all
 * consumer scripts in the browser (publishing `window.YL_UTILS`), and
 * `require()`d in Node with zero DOM side effects on load.
 */
(function (root) {
  "use strict";

  var DEFAULT_VOLUME_PRICING = [
    {
      id: "salves-2oz",
      name: "2 oz Salve Multi-Buy",
      category: "salves",
      qualifyingVariant: "2 oz",
      minQuantity: 2,
      unitPrice: 15,
      label: "2+ for $15 each",
      enabled: true
    }
  ];

  function resolveGlobal(name) {
    if (typeof window !== "undefined" && window && window[name]) return window[name];
    if (root && root[name]) return root[name];
    if (typeof globalThis !== "undefined" && globalThis) {
      if (globalThis.window && globalThis.window[name]) return globalThis.window[name];
      if (globalThis[name]) return globalThis[name];
    }
    return null;
  }

  /* ---------- Catalog & pricing helpers ---------- */

  var productMapCache = null;
  var productMapProductsRef = null;
  var productMapBundlesRef = null;

  function resetProductMapCache() {
    productMapCache = null;
    productMapProductsRef = null;
    productMapBundlesRef = null;
  }

  function getProductMap(catalog) {
    var cat = catalog || resolveGlobal("YL_PRODUCTS");
    var products = (cat && cat.products) || [];
    var bundles = (cat && cat.bundles) || [];
    var expectedCount = products.length + bundles.length * 2;
    if (
      !productMapCache ||
      productMapProductsRef !== products ||
      productMapBundlesRef !== bundles ||
      productMapCache.size !== expectedCount
    ) {
      productMapCache = new Map();
      productMapProductsRef = products;
      productMapBundlesRef = bundles;
      products.forEach(function (p) {
        if (p && p.id) {
          productMapCache.set(p.id, p);
        }
      });
      bundles.forEach(function (b) {
        if (b && b.id) {
          productMapCache.set(b.id, b);
          productMapCache.set("bundle-" + b.id, b);
        }
      });
    }
    return productMapCache;
  }

  function todayInEastern() {
    try {
      var parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/New_York",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).formatToParts(new Date());
      var map = {};
      parts.forEach(function (pt) {
        map[pt.type] = pt.value;
      });
      if (map.year && map.month && map.day) {
        return map.year + "-" + map.month + "-" + map.day;
      }
    } catch {
      /* fallback below */
    }
    return new Date().toISOString().slice(0, 10);
  }

  function getVolumePricingRules(catalog) {
    var cat = catalog || resolveGlobal("YL_PRODUCTS");
    if (cat && Array.isArray(cat.volumePricing)) {
      return cat.volumePricing.filter(function (r) {
        return r && r.enabled !== false;
      });
    }
    if (cat && cat.shop && Array.isArray(cat.shop.volumePricing)) {
      return cat.shop.volumePricing.filter(function (r) {
        return r && r.enabled !== false;
      });
    }
    return DEFAULT_VOLUME_PRICING;
  }

  function bundlePriceFor(bundle, baseSum, deltaSum) {
    var deltas = Number(deltaSum) || 0;
    var fixed = bundle && bundle.price;
    if (typeof fixed === "number" && isFinite(fixed) && fixed > 0) {
      return Math.round((fixed + deltas) * 100) / 100;
    }
    var pct = (bundle && bundle.discountPercent) || 0;
    return Math.round(((Number(baseSum) || 0) + deltas) * (1 - pct / 100) * 100) / 100;
  }

  function bundleMembersAvailable(bundle, pMap) {
    if (!bundle || !Array.isArray(bundle.productIds)) return true;
    var map = pMap === undefined ? getProductMap() : pMap;
    return bundle.productIds.every(function (id) {
      var p = map && typeof map.get === "function" ? map.get(id) : null;
      return !p || !(p.comingSoon === true || p.stock === 0 || p.inStock === false);
    });
  }

  function rootAbsImage(src) {
    var s = String(src || "").trim();
    if (!s) return "";
    if (/^(?:[a-z]+:)?\/\//i.test(s) || s.charAt(0) === "/" || s.indexOf("data:") === 0) return s;
    return "/" + s.replace(/^(?:\.\.\/)+/, "").replace(/^\.\//, "");
  }

  function getLoyaltyConfig(content) {
    var src = content || resolveGlobal("YL_CONTENT");
    var site = (src && src.site) || {};
    return {
      name: site.loyaltyPointsName || "Alt-Points",
      singular: site.loyaltyPointsSingular || "Alt-Point",
      rate: Number(site.loyaltyPointsPerDollar) > 0 ? Number(site.loyaltyPointsPerDollar) : 1,
      emoji: site.loyaltyBadgeEmoji || "★",
      enabled: site.enableLoyaltyPoints !== false
    };
  }

  /* ---------- Formatting, parsing & safety helpers ---------- */

  function escapeHtml(str) {
    if (str == null) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;")
      .replace(/`/g, "&#96;");
  }

  function safeLinkUrl(url) {
    if (!url) return "";
    var raw = String(url);
    var cleaned = "";
    for (var i = 0; i < raw.length; i++) {
      var code = raw.charCodeAt(i);
      if (code > 32 && code !== 127) cleaned += raw.charAt(i);
    }
    if (!cleaned) return "";
    var scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(cleaned);
    if (scheme) {
      var name = scheme[1].toLowerCase();
      if (name !== "http" && name !== "https" && name !== "mailto") return "";
      return cleaned;
    }
    return cleaned;
  }

  function normalizeGiftCardCode(code) {
    var raw = String(code == null ? "" : code)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "");
    if (!raw) return "";
    if (raw.indexOf("YALL") !== 0) return raw;
    var body = raw.slice(4);
    if (!body) return raw;
    if (body.length === 12) {
      return "YALL-" + body.slice(0, 4) + "-" + body.slice(4, 8) + "-" + body.slice(8);
    }
    return "YALL-" + body;
  }

  function readJsonSafely(res) {
    if (!res || typeof res.json !== "function") return Promise.resolve(null);
    var parsed;
    try {
      parsed = res.json();
    } catch {
      return Promise.resolve(null);
    }
    return Promise.resolve(parsed).then(
      function (data) {
        return data;
      },
      function () {
        return null;
      }
    );
  }

  function money(n) {
    var cents = Math.round((Number(n) || 0) * 100);
    return cents % 100 === 0 ? "$" + cents / 100 : "$" + (cents / 100).toFixed(2);
  }

  var api = {
    DEFAULT_VOLUME_PRICING: DEFAULT_VOLUME_PRICING,
    resetProductMapCache: resetProductMapCache,
    getProductMap: getProductMap,
    todayInEastern: todayInEastern,
    getVolumePricingRules: getVolumePricingRules,
    bundlePriceFor: bundlePriceFor,
    bundleMembersAvailable: bundleMembersAvailable,
    rootAbsImage: rootAbsImage,
    getLoyaltyConfig: getLoyaltyConfig,
    escapeHtml: escapeHtml,
    safeLinkUrl: safeLinkUrl,
    normalizeGiftCardCode: normalizeGiftCardCode,
    readJsonSafely: readJsonSafely,
    money: money
  };

  if (root) root.YL_UTILS = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : this);
