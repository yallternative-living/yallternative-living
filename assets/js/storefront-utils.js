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

  function isFn(x) {
    return typeof x === "function";
  }

  function resolveGlobal(name) {
    return (
      (typeof window !== "undefined" && window && window[name]) ||
      (root && root[name]) ||
      (typeof globalThis !== "undefined" && globalThis[name]) ||
      null
    );
  }

  /* ---------- Catalog & pricing helpers ---------- */

  var mapCache = null;

  function resetProductMapCache() {
    mapCache = null;
  }

  function getProductMap(catalog) {
    var cat = catalog || resolveGlobal("YL_PRODUCTS");
    var products = (cat && cat.products) || [];
    var bundles = (cat && cat.bundles) || [];
    if (
      !mapCache ||
      mapCache.p !== products ||
      mapCache.b !== bundles ||
      mapCache.m.size !== products.length + bundles.length * 2
    ) {
      var m = new Map();
      products.forEach((p) => p && p.id && m.set(p.id, p));
      bundles.forEach((b) => {
        if (b && b.id) {
          m.set(b.id, b);
          m.set("bundle-" + b.id, b);
        }
      });
      mapCache = { p: products, b: bundles, m: m };
    }
    return mapCache.m;
  }

  function todayInEastern() {
    var d = new Date();
    try {
      var s = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(d);
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    } catch {
      /* fallback below */
    }
    return d.toISOString().slice(0, 10);
  }

  function getVolumePricingRules(catalog) {
    var cat = catalog || resolveGlobal("YL_PRODUCTS");
    var list = cat && (cat.volumePricing || (cat.shop && cat.shop.volumePricing));
    return Array.isArray(list)
      ? list.filter((r) => r && r.enabled !== false)
      : DEFAULT_VOLUME_PRICING;
  }

  function bundlePriceFor(bundle, baseSum, deltaSum) {
    var d = Number(deltaSum) || 0;
    var f = bundle && bundle.price;
    var raw =
      typeof f === "number" && isFinite(f) && f > 0
        ? f + d
        : ((Number(baseSum) || 0) + d) * (1 - ((bundle && bundle.discountPercent) || 0) / 100);
    return Math.round(raw * 100) / 100;
  }

  function bundleMembersAvailable(bundle, pMap) {
    if (!bundle || !Array.isArray(bundle.productIds)) return true;
    var map = pMap === undefined ? getProductMap() : pMap;
    return bundle.productIds.every((id) => {
      var p = map && isFn(map.get) ? map.get(id) : null;
      return !p || (p.comingSoon !== true && p.stock !== 0 && p.inStock !== false);
    });
  }

  function rootAbsImage(src) {
    var s = String(src || "").trim();
    return !s || /^(?:[a-z]+:\/\/|\/|data:)/i.test(s) ? s : "/" + s.replace(/^(?:\.\.?\/)+/, "");
  }

  function getLoyaltyConfig(content) {
    var src = content || resolveGlobal("YL_CONTENT");
    var site = (src && src.site) || {};
    var rate = Number(site.loyaltyPointsPerDollar);
    return {
      name: site.loyaltyPointsName || "Alt-Points",
      singular: site.loyaltyPointsSingular || "Alt-Point",
      rate: rate > 0 ? rate : 1,
      emoji: site.loyaltyBadgeEmoji || "★",
      enabled: site.enableLoyaltyPoints !== false
    };
  }

  /* ---------- Formatting, parsing & safety helpers ---------- */

  var HTML_ESC = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
    "`": "&#96;"
  };

  function escapeHtml(str) {
    return str == null ? "" : String(str).replace(/[&<>"'`]/g, (c) => HTML_ESC[c]);
  }

  function safeLinkUrl(url) {
    // eslint-disable-next-line no-control-regex
    var cleaned = url ? String(url).replace(/[\x00-\x20\x7f]/g, "") : "";
    var scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(cleaned);
    return !cleaned || (scheme && !/^(?:https?|mailto)$/i.test(scheme[1])) ? "" : cleaned;
  }

  function normalizeGiftCardCode(code) {
    var raw = String(code == null ? "" : code)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "");
    if (!raw || raw.indexOf("YALL") !== 0) return raw;
    var body = raw.slice(4);
    return body ? "YALL-" + (body.length === 12 ? body.replace(/(.{4})(?=.)/g, "$1-") : body) : raw;
  }

  var DEFAULT_TIMEOUT_MS = 15000;

  /**
   * Safely parses a Fetch Response body as JSON without throwing, reporting
   * whether the body was actually valid JSON (`isJson: true`) so callers can
   * reject HTTP 200 HTML proxy/captive-portal responses.
   */
  function readJsonWithFlag(res) {
    var bad = () => ({ isJson: false, data: null });
    var ok = (data) => ({ isJson: true, data });
    try {
      if (res && isFn(res.json)) return Promise.resolve(res.json()).then(ok, bad);
      if (res && isFn(res.text)) {
        return Promise.resolve(res.text())
          .then((raw) => (typeof raw === "string" && raw.trim() ? ok(JSON.parse(raw)) : bad()))
          .catch(bad);
      }
    } catch {
      /* fall through */
    }
    return Promise.resolve(bad());
  }

  function fetchWithTimeoutJson(url, options, timeoutMs) {
    var srcOpts = options && typeof options === "object" ? options : {};
    var host =
      (typeof window !== "undefined" && window && isFn(window.fetch) && window) ||
      (root && isFn(root.fetch) && root);
    var fetchFn = isFn(srcOpts.fetch)
      ? srcOpts.fetch
      : host
        ? host.fetch.bind(host)
        : resolveGlobal("fetch");
    if (!isFn(fetchFn)) return Promise.reject(new Error("fetch unavailable"));

    var rawMs = timeoutMs > 0 && isFinite(timeoutMs) ? timeoutMs : srcOpts.timeoutMs;
    var ms = rawMs > 0 && isFinite(rawMs) ? +rawMs : DEFAULT_TIMEOUT_MS;

    var init = Object.assign({}, srcOpts);
    delete init.timeoutMs;
    delete init.fetch;

    var AbortCtrl = resolveGlobal("AbortController");
    var ctrl = isFn(AbortCtrl) ? new AbortCtrl() : null;
    var sig = init.signal;
    var onAbort = null;

    if (ctrl) {
      init.signal = ctrl.signal;
      if (sig) {
        if (sig.aborted) ctrl.abort();
        else if (isFn(sig.addEventListener)) {
          onAbort = () => ctrl.abort();
          sig.addEventListener("abort", onAbort, { once: true });
        }
      }
    }

    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = null;
      var setT = resolveGlobal("setTimeout");
      var clrT = resolveGlobal("clearTimeout");

      function done(fn, val) {
        if (settled) return;
        settled = true;
        if (timer !== null && isFn(clrT)) clrT(timer);
        if (sig && onAbort && isFn(sig.removeEventListener)) {
          sig.removeEventListener("abort", onAbort);
        }
        fn(val);
      }

      if (isFn(setT)) {
        timer = setT(function () {
          try {
            if (ctrl) ctrl.abort();
          } catch {
            /* ignore */
          }
          done(
            reject,
            Object.assign(new Error("Request timed out after " + ms + "ms"), {
              name: "AbortError",
              isTimeout: true
            })
          );
        }, ms);
      }

      try {
        Promise.resolve(fetchFn(url, init)).then(
          (res) =>
            readJsonWithFlag(res).then((parsed) =>
              done(resolve, {
                res,
                ok: !!(res && res.ok),
                status: res && typeof res.status === "number" ? res.status : 0,
                data: parsed.data,
                isJson: parsed.isJson
              })
            ),
          (err) => done(reject, err)
        );
      } catch (err) {
        done(reject, err);
      }
    });
  }

  function readJsonSafely(res) {
    return readJsonWithFlag(res).then((p) => (p.isJson ? p.data : null));
  }

  function money(n) {
    var cents = Math.round((Number(n) || 0) * 100);
    return cents % 100 === 0 ? "$" + cents / 100 : "$" + (cents / 100).toFixed(2);
  }

  function workshopSpotsGiven(v) {
    return typeof v === "number" || (typeof v === "string" && v.trim() !== "");
  }

  function workshopSellsOnSite(w) {
    if (!w || typeof w !== "object" || (typeof w.ticketUrl === "string" && w.ticketUrl.trim())) {
      return false;
    }
    var p = +w.price;
    var s = +w.spots;
    return workshopSpotsGiven(w.spots) && isFinite(p) && p > 0 && Number.isInteger(s) && s >= 0;
  }

  function classifyWorkshopTicket(ev, opts) {
    var e = ev || {};
    var o = opts || {};
    var p = +e.price;
    var ok = isFinite(p) && p > 0;
    var onSite = o.requireId
      ? Boolean(e.ticketId && ok && workshopSpotsGiven(e.spots))
      : workshopSellsOnSite(e);
    var s = +e.spots;
    var intS = Number.isInteger(s) ? s : null;
    var left = onSite
      ? typeof e.liveSpots === "number"
        ? e.liveSpots
        : s === 0
          ? 0
          : o.useCms
            ? intS
            : null
      : null;
    var url = !onSite && e.ticketUrl ? (o.safeUrl || safeLinkUrl)(e.ticketUrl) : "";
    return {
      state: onSite
        ? left === 0
          ? "sold-out"
          : left !== null && left <= (o.lowStock > 0 ? o.lowStock : 5)
            ? "low-stock"
            : "available"
        : url
          ? "external"
          : "coming-soon",
      price: p,
      priceText: ok ? money(p) : "",
      left,
      maxQty: onSite ? (left !== null ? left : intS) : null,
      ticketUrl: url || ""
    };
  }

  var fetchJsonApi = {
    DEFAULT_TIMEOUT_MS,
    fetchWithTimeoutJson,
    readJsonSafely: readJsonWithFlag
  };

  var api = {
    DEFAULT_VOLUME_PRICING,
    DEFAULT_TIMEOUT_MS,
    resetProductMapCache,
    getProductMap,
    todayInEastern,
    getVolumePricingRules,
    bundlePriceFor,
    bundleMembersAvailable,
    rootAbsImage,
    getLoyaltyConfig,
    escapeHtml,
    safeLinkUrl,
    normalizeGiftCardCode,
    readJsonSafely,
    readJsonWithFlag,
    fetchWithTimeoutJson,
    money,
    workshopSpotsGiven,
    workshopSellsOnSite,
    classifyWorkshopTicket,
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
