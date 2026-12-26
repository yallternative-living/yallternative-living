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
(function (G) {
  "use strict";

  var root = G.window || G.self || G;
  var P = Promise;
  var D = Date;
  var isArr = Array.isArray;
  var assign = Object.assign;
  var err = (m) => new Error(m);
  var str = (v) => String(v ?? "");
  var isFn = (v) => typeof v === "function";
  var isNum = (v) => typeof v === "number";
  var posNum = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  var cents = (n) => Math.round((+n || 0) * 100);
  var resolveGlobal = (n) => G.window?.[n] || root?.[n] || G[n];
  var resolveFn = (n) => (isFn((n = resolveGlobal(n))) ? n : 0);
  var once = (el, ev, fn) => el.addEventListener?.(ev, fn, { once: true });
  var ts = (n) => (n?.getTime ? +n : isNum(n) ? n : D.now());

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

  var pMap, pRef, bRef, stripeJsPromise;

  var isSessId = (id) => typeof id === "string" && /^(cs|pi)_\w{6,255}$/.test(id);
  var getStore = (s) => (s !== undefined ? s : resolveGlobal("localStorage"));

  var api = {
    DEFAULT_VOLUME_PRICING,
    DEFAULT_TIMEOUT_MS,

    resetProductMapCache() {
      pMap = pRef = bRef = 0;
    },

    getProductMap(catalog) {
      var cat = catalog || resolveGlobal("YL_PRODUCTS");
      var ps = cat?.products || [];
      var bs = cat?.bundles || [];
      if (!pMap || pRef !== ps || bRef !== bs || pMap.size !== ps.length + bs.length * 2) {
        pMap = new Map();
        pRef = ps;
        bRef = bs;
        for (var p of ps) p?.id && pMap.set(p.id, p);
        for (var b of bs) b?.id && pMap.set(b.id, b).set("bundle-" + b.id, b);
      }
      return pMap;
    },

    todayInEastern(now) {
      var t = ts(now);
      var u = D.UTC;
      var y = +new D(t).toISOString().slice(0, 4);
      var d = new D(u(y, 2, 7)).getUTCDay();
      return new D(t - (t >= u(y, 2, 14 - d, 7) && t < u(y, 10, 7 - d, 6) ? 4 : 5) * 36e5)
        .toISOString()
        .slice(0, 10);
    },

    getVolumePricingRules(catalog) {
      var c = catalog || resolveGlobal("YL_PRODUCTS");
      var r = isArr(c?.volumePricing) ? c.volumePricing : c?.shop?.volumePricing;
      return isArr(r) ? r.filter((x) => x && x.enabled !== false) : DEFAULT_VOLUME_PRICING;
    },

    bundlePriceFor(b, base, delta) {
      var d = +delta || 0;
      var f = posNum(b?.price);
      return cents(f ? f + d : ((+base || 0) + d) * (1 - (b?.discountPercent || 0) / 100)) / 100;
    },

    bundleMembersAvailable(b, map = api.getProductMap()) {
      return (
        !isArr(b?.productIds) ||
        b.productIds.every((id) => {
          var p = map?.get?.(id);
          return !p || (p.comingSoon !== true && p.stock !== 0 && p.inStock !== false);
        })
      );
    },

    rootAbsImage(src) {
      var s = str(src || "").trim();
      return !s || /^(\/|([a-z]+:)?\/\/|data:)/i.test(s) ? s : "/" + s.replace(/^(\.\.?\/)+/, "");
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

    escapeHtml: (s) =>
      str(s).replace(
        /[&<>"'`]/g,
        (c) =>
          "&" + { "&": "amp", "<": "lt", ">": "gt", '"': "quot", "'": "#39", "`": "#96" }[c] + ";"
      ),

    safeLinkUrl(url) {
      var s = url ? str(url).replace(/[\0- \x7f]+/g, "") : "";
      return s && !/^(?!https?:|mailto:)[a-z][a-z0-9+.-]*:/i.test(s) ? s : "";
    },

    instagramPermalink(url) {
      return /^https:\/\/(www\.)?instagram\.com\/(p|reel|tv)\/[\w-]+\/?([?#].*)?$/i.test(
        (url = api.safeLinkUrl(url))
      )
        ? url
        : "";
    },

    normalizeGiftCardCode(code) {
      return str(code)
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "")
        .replace(
          /^YALL(.+)/,
          (_, b) => "YALL-" + (b.length === 12 ? b.replace(/.{4}(?=.)/g, "$&-") : b)
        );
    },

    async readJsonWithFlag(res) {
      try {
        var raw;
        if (isFn(res?.json) || (raw = isFn(res?.text) && (await res.text()))?.trim?.())
          return { isJson: true, data: raw ? JSON.parse(raw) : await res.json() };
      } catch {
        /* ignore parse errors */
      }
      return { isJson: false, data: null };
    },

    readJsonSafely: (res) => api.readJsonWithFlag(res).then((p) => p.data),

    fetchWithTimeoutJson(url, options, timeoutMs) {
      var { timeoutMs: optMs, fetch: optFetch, ...init } = options || {};
      var h = [G.window, root, G].find((x) => isFn(x?.fetch));
      var fetchFn = isFn(optFetch) ? optFetch : h?.fetch.bind(h);
      if (!fetchFn) return P.reject(err("fetch unavailable"));

      var ms = posNum(timeoutMs) || posNum(optMs) || DEFAULT_TIMEOUT_MS;
      var AC = resolveFn("AbortController");
      var ctrl = AC && new AC();
      var extSig = init.signal;
      var onAbort = () => {
        try {
          ctrl?.abort();
        } catch {
          /* ignore */
        }
      };

      if (ctrl) {
        init.signal = ctrl.signal;
        if (extSig) extSig.aborted ? onAbort() : once(extSig, "abort", onAbort);
      }

      return new P((resolve, reject) => {
        var done;
        var timer = G.setTimeout?.(() => {
          onAbort();
          finish(
            reject,
            assign(err("Request timed out after " + ms + "ms"), {
              name: "AbortError",
              isTimeout: true
            })
          );
        }, ms);
        var finish = (fn, val) => {
          if (!done) {
            done = 1;
            G.clearTimeout?.(timer);
            extSig?.removeEventListener?.("abort", onAbort);
            fn(val);
          }
        };

        try {
          P.resolve(fetchFn(url, init)).then(
            (res) =>
              api
                .readJsonWithFlag(res)
                .then((p) =>
                  finish(
                    resolve,
                    assign({ res, ok: !!res?.ok, status: isNum(res?.status) ? res.status : 0 }, p)
                  )
                ),
            (e) => finish(reject, e)
          );
        } catch (e) {
          finish(reject, e);
        }
      });
    },

    money(n) {
      var c = cents(n);
      return "$" + (c % 100 ? (c / 100).toFixed(2) : c / 100);
    },

    loadStripeJs() {
      var ctor = resolveFn("Stripe");
      if (ctor) return P.resolve(ctor);
      if (stripeJsPromise) return stripeJsPromise;
      var doc = G.document;
      if (!isFn(doc?.createElement)) return P.reject(err("Stripe.js requires a browser document"));
      return (stripeJsPromise = new P((resolve, reject) => {
        var fail = (msg) => {
          stripeJsPromise = 0;
          reject(err(msg));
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
      var ttl = posNum(ttlMs) || 864e5;
      var at = ts(now);
      try {
        var list = JSON.parse(getStore(storage)?.getItem?.(CHECKOUT_SESSIONS_KEY));
        return isArr(list)
          ? list.filter((e) => isSessId(e?.id) && isNum(e.at) && at - e.at < ttl).slice(-3)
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
            [...api.readCheckoutSessions(0, at, s).filter((e) => e.id !== id), { id, at }].slice(-3)
          )
        );
      } catch {
        /* ignore private-mode storage failures */
      }
    }
  };

  api.YL_FETCH_JSON = {
    DEFAULT_TIMEOUT_MS,
    fetchWithTimeoutJson: api.fetchWithTimeoutJson,
    readJsonSafely: api.readJsonWithFlag
  };

  if (root) assign(root, { YL_UTILS: api, YL_FETCH_JSON: api.YL_FETCH_JSON });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
