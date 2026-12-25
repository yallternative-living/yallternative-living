/* global module */
/**
 * @fileoverview Shared storefront utility helpers for Y'allternative Living.
 *
 * Consolidates catalog, pricing, date, gift card, formatting, and escaping
 * helpers shared across main.js, cart.js, gift-card.js, markdown.js,
 * thank-you.js. Loaded with `defer` before all consumer scripts in the browser
 * (publishing `window.YL_UTILS` and `window.YL_FETCH_JSON`), and `require()`d
 * in Node with zero DOM side effects on load.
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

  var DEFAULT_TIMEOUT_MS = 15000;

  /**
   * Safely parses a Fetch Response body as JSON without throwing, reporting
   * whether the body was actually valid JSON (`isJson: true`) so callers can
   * reject HTTP 200 HTML proxy/captive-portal responses.
   */
  function readJsonWithFlag(res) {
    if (!res) return Promise.resolve({ isJson: false, data: null });
    if (typeof res.json === "function") {
      var parsed;
      try {
        parsed = res.json();
      } catch {
        return Promise.resolve({ isJson: false, data: null });
      }
      return Promise.resolve(parsed).then(
        function (data) {
          return { isJson: true, data: data };
        },
        function () {
          return { isJson: false, data: null };
        }
      );
    }
    if (typeof res.text === "function") {
      var textPromise;
      try {
        textPromise = res.text();
      } catch {
        return Promise.resolve({ isJson: false, data: null });
      }
      return Promise.resolve(textPromise).then(
        function (raw) {
          if (typeof raw !== "string" || !raw.trim()) {
            return { isJson: false, data: null };
          }
          try {
            return { isJson: true, data: JSON.parse(raw) };
          } catch {
            return { isJson: false, data: null };
          }
        },
        function () {
          return { isJson: false, data: null };
        }
      );
    }
    return Promise.resolve({ isJson: false, data: null });
  }

  function resolveFetch(opts) {
    if (opts && typeof opts.fetch === "function") return opts.fetch;
    if (typeof window !== "undefined" && window && typeof window.fetch === "function") {
      return window.fetch.bind(window);
    }
    if (root && typeof root.fetch === "function") return root.fetch.bind(root);
    if (typeof fetch === "function") return fetch;
    return null;
  }

  function resolveAbortController() {
    if (typeof window !== "undefined" && window && typeof window.AbortController === "function") {
      return window.AbortController;
    }
    if (root && typeof root.AbortController === "function") return root.AbortController;
    if (typeof AbortController === "function") return AbortController;
    return null;
  }

  function fetchWithTimeoutJson(url, options, timeoutMs) {
    var srcOpts = options && typeof options === "object" ? options : {};
    var fetchFn = resolveFetch(srcOpts);
    if (!fetchFn) {
      return Promise.reject(new Error("fetch unavailable"));
    }

    var ms =
      typeof timeoutMs === "number" && isFinite(timeoutMs) && timeoutMs > 0
        ? timeoutMs
        : typeof srcOpts.timeoutMs === "number" &&
            isFinite(srcOpts.timeoutMs) &&
            srcOpts.timeoutMs > 0
          ? srcOpts.timeoutMs
          : DEFAULT_TIMEOUT_MS;

    var init = {};
    var keys = Object.keys(srcOpts);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k !== "timeoutMs" && k !== "fetch") {
        init[k] = srcOpts[k];
      }
    }

    var AbortCtrl = resolveAbortController();
    var controller = AbortCtrl ? new AbortCtrl() : null;
    var externalSignal = init.signal;
    var onExternalAbort = null;

    if (controller) {
      init.signal = controller.signal;
      if (externalSignal) {
        if (externalSignal.aborted) {
          controller.abort();
        } else if (typeof externalSignal.addEventListener === "function") {
          onExternalAbort = function () {
            controller.abort();
          };
          externalSignal.addEventListener("abort", onExternalAbort, { once: true });
        }
      }
    }

    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = null;

      function cleanup() {
        if (timer !== null && typeof clearTimeout === "function") {
          clearTimeout(timer);
          timer = null;
        }
        if (
          externalSignal &&
          onExternalAbort &&
          typeof externalSignal.removeEventListener === "function"
        ) {
          externalSignal.removeEventListener("abort", onExternalAbort);
          onExternalAbort = null;
        }
      }

      function finishResolve(val) {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      }

      function finishReject(err) {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      }

      if (typeof setTimeout === "function") {
        timer = setTimeout(function () {
          if (controller) {
            try {
              controller.abort();
            } catch {
              // ignore abort errors from custom controllers
            }
          }
          var timeoutErr = new Error("Request timed out after " + ms + "ms");
          timeoutErr.name = "AbortError";
          timeoutErr.isTimeout = true;
          finishReject(timeoutErr);
        }, ms);
      }

      var req;
      try {
        req = fetchFn(url, init);
      } catch (syncErr) {
        finishReject(syncErr);
        return;
      }

      Promise.resolve(req).then(
        function (res) {
          return readJsonWithFlag(res).then(function (parsed) {
            finishResolve({
              res: res,
              ok: !!(res && res.ok),
              status: res && typeof res.status === "number" ? res.status : 0,
              data: parsed.data,
              isJson: parsed.isJson
            });
          });
        },
        function (err) {
          finishReject(err);
        }
      );
    });
  }

  function readJsonSafely(res) {
    return readJsonWithFlag(res).then(function (parsed) {
      return parsed.isJson ? parsed.data : null;
    });
  }

  function money(n) {
    var cents = Math.round((Number(n) || 0) * 100);
    return cents % 100 === 0 ? "$" + cents / 100 : "$" + (cents / 100).toFixed(2);
  }

  var fetchJsonApi = {
    DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
    fetchWithTimeoutJson: fetchWithTimeoutJson,
    readJsonSafely: readJsonWithFlag
  };

  var api = {
    DEFAULT_VOLUME_PRICING: DEFAULT_VOLUME_PRICING,
    DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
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
    readJsonWithFlag: readJsonWithFlag,
    fetchWithTimeoutJson: fetchWithTimeoutJson,
    money: money,
    YL_FETCH_JSON: fetchJsonApi
  };

  if (root) {
    root.YL_UTILS = api;
    root.YL_FETCH_JSON = fetchJsonApi;
  }
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(
  typeof window !== "undefined"
    ? window
    : typeof self !== "undefined"
      ? self
      : typeof globalThis !== "undefined"
        ? globalThis
        : this
);
