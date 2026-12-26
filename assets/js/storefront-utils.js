/* global module */
/**
 * @fileoverview Shared storefront utility helpers for Y'allternative Living.
 *
 * Consolidates catalog, pricing, date, gift card, formatting, escaping,
 * timeout-fetch, Stripe.js loader, and checkout session helpers shared across
 * storefront scripts. Loaded with `defer` before all consumer scripts in the
 * browser (publishing `window.YL_UTILS` and `window.YL_FETCH_JSON`), and
 * `require()`d in Node with zero DOM side effects on load.
 */
(function (root) {
  "use strict";

  var G = globalThis;
  var isArr = Array.isArray;
  var assign = Object.assign;
  var isFn = (v) => typeof v === "function";
  var isNum = (v) => typeof v === "number";
  var posNum = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  var resolveGlobal = (n) => G.window?.[n] || root?.[n] || G[n] || null;
  var resolveFn = (n) => {
    var f = resolveGlobal(n);
    return isFn(f) ? f : null;
  };
  var once = (el, ev, fn) => el.addEventListener?.(ev, fn, { once: true });
  var ts = (n) => (isNum(n) ? n : Date.now());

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

  var DEFAULT_TIMEOUT_MS = 15000;
  var STRIPE_JS_URL = "https://js.stripe.com/v3/";
  var CHECKOUT_SESSIONS_KEY = "yl-checkout-sessions";
  var CHECKOUT_SESSION_MAX_TTL_MS = 864e5;
  var ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" };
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

  var pMap, pRef, bRef, stripeJsPromise;

  var isSessId = (id) => typeof id === "string" && /^(cs|pi)_[A-Za-z0-9_]{6,255}$/.test(id);
  var getStore = (s) => (s !== undefined ? s : resolveGlobal("localStorage"));
  var isObj = (v) => !!(v && typeof v === "object");
  var finLe0 = (v) => isNum(v) && Number.isFinite(v) && v <= 0;
  var mkFlag = (type, label) => ({ type, className: "card-flag card-flag-" + type, label });
  var optsOf = (p) => (isArr(p?.variants?.options) ? p.variants.options.filter(isObj) : []);

  var api = {
    DEFAULT_VOLUME_PRICING,
    DEFAULT_TIMEOUT_MS,
    ALLERGEN_MAP,

    isOptionSoldOut: (o) => isObj(o) && (o.soldOut === true || finLe0(o.stock)),

    isSoldOutProduct(p) {
      if (!isObj(p)) return false;
      var o = optsOf(p);
      return (
        p.inStock === false || finLe0(p.stock) || (o.length > 0 && o.every(api.isOptionSoldOut))
      );
    },

    getCardFlag(p, saleLabel) {
      if (!isObj(p)) return null;
      if (p.comingSoon) return mkFlag("soon", "Coming Soon");
      if (api.isSoldOutProduct(p)) return mkFlag("sold-out", "Sold out");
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
      !api.isSoldOutProduct(p) &&
      optsOf(p).length > 0,

    cardDefaultOptionIndex(p) {
      return api.cardHasPicker(p)
        ? p.variants.options.findIndex((o) => isObj(o) && !api.isOptionSoldOut(o))
        : -1;
    },

    cardDefaultOption(p) {
      var i = api.cardDefaultOptionIndex(p);
      return i < 0 ? null : p.variants.options[i];
    },

    resetProductMapCache() {
      pMap = pRef = bRef = null;
    },

    getProductMap(catalog) {
      var cat = catalog || resolveGlobal("YL_PRODUCTS");
      var ps = cat?.products || [];
      var bs = cat?.bundles || [];
      if (!pMap || pRef !== ps || bRef !== bs || pMap.size !== ps.length + bs.length * 2) {
        pMap = new Map();
        pRef = ps;
        bRef = bs;
        for (var p of ps) if (p?.id) pMap.set(p.id, p);
        for (var b of bs) if (b?.id) pMap.set(b.id, b).set("bundle-" + b.id, b);
      }
      return pMap;
    },

    todayInEastern() {
      var d = new Date();
      try {
        var s = d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
        if (s.length === 10 && s[4] === "-") return s;
      } catch {
        /* fallback below */
      }
      return d.toISOString().slice(0, 10);
    },

    getVolumePricingRules(catalog) {
      var c = catalog || resolveGlobal("YL_PRODUCTS");
      var r = isArr(c?.volumePricing)
        ? c.volumePricing
        : isArr(c?.shop?.volumePricing)
          ? c.shop.volumePricing
          : null;
      return r ? r.filter((x) => x && x.enabled !== false) : DEFAULT_VOLUME_PRICING;
    },

    bundlePriceFor(b, base, delta) {
      var d = +delta || 0;
      var f = posNum(b?.price);
      return (
        Math.round((f ? f + d : ((+base || 0) + d) * (1 - (b?.discountPercent || 0) / 100)) * 100) /
        100
      );
    },

    bundleMembersAvailable(b, map = api.getProductMap()) {
      return (
        !isArr(b?.productIds) ||
        b.productIds.every((id) => {
          var p = map?.get?.(id);
          return !p || !(p.comingSoon === true || p.stock === 0 || p.inStock === false);
        })
      );
    },

    rootAbsImage(src) {
      var s = String(src || "").trim();
      return !s || /^([a-z]+:)?\/\/|^\/|^data:/i.test(s) ? s : "/" + s.replace(/^(\.\.?\/)+/, "");
    },

    getLoyaltyConfig(content) {
      var s = (content || resolveGlobal("YL_CONTENT"))?.site || {};
      return {
        name: s.loyaltyPointsName || "Alt-Points",
        singular: s.loyaltyPointsSingular || "Alt-Point",
        rate: posNum(+s.loyaltyPointsPerDollar) || 1,
        emoji: s.loyaltyBadgeEmoji || "★",
        enabled: s.enableLoyaltyPoints !== false
      };
    },

    escapeHtml: (str) => (str == null ? "" : String(str).replace(/[&<>"'`]/g, (c) => ESC[c])),

    safeLinkUrl(url) {
      // eslint-disable-next-line no-control-regex
      var s = url ? String(url).replace(/[\u0000-\u0020\u007f]+/g, "") : "";
      var m = /^([a-z][a-z0-9+.-]*):/i.exec(s);
      return !s || (m && !/^(https?|mailto)$/i.test(m[1])) ? "" : s;
    },

    normalizeGiftCardCode(code) {
      var r = String(code ?? "")
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "");
      if (!r.startsWith("YALL") || r.length < 5) return r;
      var b = r.slice(4);
      return "YALL-" + (b.length === 12 ? b.replace(/(.{4})(?=.)/g, "$1-") : b);
    },

    async readJsonWithFlag(res) {
      try {
        if (isFn(res?.json)) return { isJson: true, data: await res.json() };
        var raw = isFn(res?.text) && (await res.text());
        if (typeof raw === "string" && raw.trim()) return { isJson: true, data: JSON.parse(raw) };
      } catch {
        /* ignore parse errors */
      }
      return { isJson: false, data: null };
    },

    readJsonSafely: (res) => api.readJsonWithFlag(res).then((p) => (p.isJson ? p.data : null)),

    fetchWithTimeoutJson(url, options, timeoutMs) {
      var { timeoutMs: optMs, fetch: optFetch, ...init } = options || {};
      var h = isFn(G.window?.fetch) ? G.window : isFn(root?.fetch) ? root : null;
      var fetchFn = isFn(optFetch)
        ? optFetch
        : h
          ? h.fetch.bind(h)
          : isFn(G.fetch)
            ? G.fetch
            : null;
      if (!fetchFn) return Promise.reject(new Error("fetch unavailable"));

      var ms = posNum(timeoutMs) || posNum(optMs) || DEFAULT_TIMEOUT_MS;
      var AC = resolveFn("AbortController");
      var ctrl = AC ? new AC() : null;
      var extSig = init.signal;
      var onAbort = () => ctrl?.abort();

      if (ctrl) {
        init.signal = ctrl.signal;
        if (extSig) extSig.aborted ? onAbort() : once(extSig, "abort", onAbort);
      }

      return new Promise((resolve, reject) => {
        var done;
        var timer = G.setTimeout?.(() => {
          try {
            onAbort();
          } catch {
            /* ignore */
          }
          finish(
            reject,
            assign(new Error("Request timed out after " + ms + "ms"), {
              name: "AbortError",
              isTimeout: true
            })
          );
        }, ms);
        var finish = (fn, val) => {
          if (done) return;
          done = 1;
          G.clearTimeout?.(timer);
          extSig?.removeEventListener?.("abort", onAbort);
          fn(val);
        };

        try {
          Promise.resolve(fetchFn(url, init)).then(
            (res) =>
              api
                .readJsonWithFlag(res)
                .then((p) =>
                  finish(
                    resolve,
                    assign({ res, ok: !!res?.ok, status: isNum(res?.status) ? res.status : 0 }, p)
                  )
                ),
            (err) => finish(reject, err)
          );
        } catch (e) {
          finish(reject, e);
        }
      });
    },

    money(n) {
      var c = Math.round((+n || 0) * 100);
      return "$" + (c % 100 ? (c / 100).toFixed(2) : c / 100);
    },

    loadStripeJs() {
      var ctor = resolveFn("Stripe");
      if (ctor) return Promise.resolve(ctor);
      if (stripeJsPromise) return stripeJsPromise;
      var doc = G.document;
      if (!isFn(doc?.createElement)) {
        return Promise.reject(new Error("Stripe.js requires a browser document"));
      }
      return (stripeJsPromise = new Promise((resolve, reject) => {
        var fail = (msg) => {
          stripeJsPromise = null;
          reject(new Error(msg));
        };
        var ex = doc.querySelector?.('script[src="' + STRIPE_JS_URL + '"]');
        var el = ex || assign(doc.createElement("script"), { src: STRIPE_JS_URL, async: true });
        once(el, "load", () => {
          var fn = resolveFn("Stripe");
          fn ? resolve(fn) : fail("Stripe.js loaded without Stripe global");
        });
        once(el, "error", () => fail("Failed to load Stripe.js"));
        if (!ex) (doc.head || doc.body || doc.documentElement).appendChild(el);
      }));
    },

    readCheckoutSessions(ttlMs, now, storage) {
      var ttl = posNum(ttlMs) || CHECKOUT_SESSION_MAX_TTL_MS;
      var at = ts(now);
      try {
        var list = JSON.parse(getStore(storage)?.getItem?.(CHECKOUT_SESSIONS_KEY) || "[]");
        return isArr(list)
          ? list.filter((e) => e && isSessId(e.id) && isNum(e.at) && at - e.at < ttl).slice(-3)
          : [];
      } catch {
        return [];
      }
    },

    rememberCheckoutSession(id, storage, now) {
      if (!isSessId(id)) return;
      try {
        var s = getStore(storage);
        var at = ts(now);
        s?.setItem?.(
          CHECKOUT_SESSIONS_KEY,
          JSON.stringify(
            api
              .readCheckoutSessions(CHECKOUT_SESSION_MAX_TTL_MS, at, s)
              .filter((e) => e.id !== id)
              .concat({ id, at })
              .slice(-3)
          )
        );
      } catch {
        /* ignore private-mode storage failures */
      }
    }
  };

  var fetchJsonApi = {
    DEFAULT_TIMEOUT_MS,
    fetchWithTimeoutJson: api.fetchWithTimeoutJson,
    readJsonSafely: api.readJsonWithFlag
  };
  api.YL_FETCH_JSON = fetchJsonApi;

  if (root) assign(root, { YL_UTILS: api, YL_FETCH_JSON: fetchJsonApi });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis.window || globalThis.self || globalThis);
