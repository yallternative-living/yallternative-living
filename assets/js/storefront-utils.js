/* global module, require */
/** @fileoverview Shared storefront helpers (window.YL_UTILS / YL_FETCH_JSON / Node CJS). */
(function (root) {
  "use strict";

  var G = globalThis,
    P = Promise,
    isArr = Array.isArray,
    assign = Object.assign,
    err = (m) => new Error(m),
    str = (v) => String(v ?? ""),
    strTrim = (v) => (typeof v == "string" ? v.trim() : ""),
    isFn = (v) => typeof v == "function",
    isNum = (v) => typeof v == "number",
    posNum = (v) => ((v = +v) > 0 && isFinite(v) ? v : 0),
    cents = (n) => (isFinite((n = +n)) ? Math.round(n * 100) : 0),
    resolveGlobal = (n) => G.window?.[n] || root?.[n] || G[n],
    resolveFn = (n) => (isFn((n = resolveGlobal(n))) ? n : 0),
    once = (el, ev, fn) => el.addEventListener?.(ev, fn, { once: true }),
    ts = (n) => (n?.getTime ? +n : isNum(n) ? n : Date.now());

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

  var DEFAULT_TIMEOUT_MS = 15000,
    STRIPE_JS_URL = "https://js.stripe.com/v3/",
    CHECKOUT_SESSIONS_KEY = "yl-checkout-sessions";

  var pMap,
    pRef,
    bRef,
    pOnlyMap,
    pOnlyRef,
    stripeJsPromise,
    modLoads = Object.create(null);

  var isSessId = (id) => typeof id == "string" && /^(cs|pi)_\w{6,255}$/.test(id),
    getStore = (s) => (s !== undefined ? s : resolveGlobal("localStorage"));

  var api = {
    DEFAULT_VOLUME_PRICING,
    DEFAULT_TIMEOUT_MS,

    resetProductMapCache() {
      pMap = pRef = bRef = pOnlyMap = pOnlyRef = 0;
    },

    getProductMap(cat = resolveGlobal("YL_PRODUCTS")) {
      var ps = cat?.products || [],
        bs = cat?.bundles || [];
      if (!pMap || pRef !== ps || bRef !== bs || pMap.size !== ps.length + bs.length * 2) {
        pMap = new Map();
        pRef = ps;
        bRef = bs;
        ps.forEach((p) => p?.id && pMap.set(p.id, p));
        bs.forEach((b) => b?.id && pMap.set(b.id, b).set("bundle-" + b.id, b));
      }
      return pMap;
    },

    getIndividualProductMap(cat = resolveGlobal("YL_PRODUCTS")) {
      var ps = cat?.products || [];
      if (!pOnlyMap || pOnlyRef !== ps || pOnlyMap.size !== ps.length) {
        pOnlyMap = new Map();
        pOnlyRef = ps;
        ps.forEach((p) => p?.id && pOnlyMap.set(p.id, p));
      }
      return pOnlyMap;
    },

    todayInEastern(now) {
      var t = ts(now),
        u = Date.UTC,
        y = +new Date(t).toISOString().slice(0, 4),
        d = new Date(u(y, 2, 7)).getUTCDay();
      return new Date(t - (t >= u(y, 2, 14 - d, 7) && t < u(y, 10, 7 - d, 6) ? 4 : 5) * 36e5)
        .toISOString()
        .slice(0, 10);
    },

    getVolumePricingRules(c) {
      c = c || resolveGlobal("YL_PRODUCTS");
      var r = isArr(c?.volumePricing) ? c.volumePricing : c?.shop?.volumePricing;
      return isArr(r) ? r.filter((x) => x?.enabled !== false) : DEFAULT_VOLUME_PRICING;
    },

    bundlePriceFor: (b, base, d = 0) => (
      (d = +d || 0),
      cents(
        posNum(b?.price)
          ? posNum(b.price) + d
          : ((+base || 0) + d) * (1 - (b?.discountPercent || 0) / 100)
      ) / 100
    ),

    bundleMembersAvailable(b, map = api.getProductMap()) {
      return (
        !isArr(b?.productIds) ||
        b.productIds.every((id) => {
          var p = map?.get?.(id);
          return !p || (!p.comingSoon && p.stock !== 0 && p.inStock !== false);
        })
      );
    },

    rootAbsImage(src) {
      var s = str(src).trim();
      return !s || /^(\/|([a-z]+:)?\/\/|data:)/i.test(s) ? s : "/" + s.replace(/^(\.\.?\/)+/, "");
    },

    getLoyaltyConfig(c) {
      var s = c?.site || resolveGlobal("YL_CONTENT")?.site || {},
        n = "Alt-Point";
      return {
        name: strTrim(s.loyaltyPointsName) || n + "s",
        singular: strTrim(s.loyaltyPointsSingular) || n,
        rate: posNum(s.loyaltyPointsPerDollar) || 1,
        emoji: strTrim(s.loyaltyBadgeEmoji) || "★",
        enabled: s.enableLoyaltyPoints !== false
      };
    },

    loyaltyPointsForPrice: (p, q = 1, c = api.getLoyaltyConfig()) =>
      c.enabled
        ? Math.floor(Math.floor((cents(posNum(p)) * posNum(q)) / 100) * (posNum(c.rate) || 1))
        : 0,

    loyaltyPointsForCents: (n, c) => api.loyaltyPointsForPrice(posNum(n) / 100, 1, c),

    formatLoyaltyBadgeText(price, c = api.getLoyaltyConfig()) {
      var pts = api.loyaltyPointsForPrice(price, 1, c);
      var unit = pts === 1 && c.singular ? c.singular : c.name;
      return {
        points: pts,
        unit: unit,
        text: c.emoji + " Earn " + pts + " " + unit
      };
    },

    promoCodePromptFor: (s) => strTrim(s?.promoCodePrompt) || "Add promo code",

    tr(key, vars, fb) {
      if (fb === undefined) {
        fb = vars;
        vars = 0;
      }
      var t = resolveFn("YL_T");
      if (!t) return fb;
      try {
        var out = t(key, vars || {});
        return typeof out == "string" && out && out !== key ? out : fb;
      } catch {
        return fb;
      }
    },

    escapeHtml: (s) =>
      str(s).replace(
        /[&<>"'`]/g,
        (c) =>
          "&" + { "&": "amp", "<": "lt", ">": "gt", '"': "quot", "'": "#39", "`": "#96" }[c] + ";"
      ),

    safeLinkUrl: (u) =>
      (u = str(u).replace(/[\0- \x7f]+/g, "")) && !/^(?!https?:|mailto:)[a-z][a-z0-9+.-]*:/i.test(u)
        ? u
        : "",

    normalizeGiftCardCode(code) {
      var r = str(code)
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, ""),
        b = r.slice(4);
      return r.startsWith("YALL") && b
        ? "YALL-" + (b.length === 12 ? b.replace(/.{4}(?=.)/g, "$&-") : b)
        : r;
    },

    async readJsonWithFlag(res) {
      try {
        if (isFn(res?.json)) return { isJson: true, data: await res.json() };
        var raw = isFn(res?.text) && (await res.text());
        if (raw?.trim?.()) return { isJson: true, data: JSON.parse(raw) };
      } catch {
        /* ignore parse errors */
      }
      return { isJson: false, data: null };
    },

    readJsonSafely: (res) => api.readJsonWithFlag(res).then((p) => p.data),

    fetchWithTimeoutJson(url, opts, timeoutMs) {
      var { timeoutMs: optMs, fetch: optFetch, ...init } = opts || {};
      var h = [G.window, root, G].find((x) => isFn(x?.fetch));
      var fetchFn = isFn(optFetch) ? optFetch : h?.fetch.bind(h);
      if (!fetchFn) return P.reject(err("fetch unavailable"));

      var ms = posNum(timeoutMs) || posNum(optMs) || DEFAULT_TIMEOUT_MS,
        AC = resolveFn("AbortController"),
        ctrl = AC && new AC(),
        extSig = init.signal,
        onAbort = () => {
          try {
            ctrl?.abort();
          } catch {
            /* ignore abort errors */
          }
        };

      if (ctrl) {
        init.signal = ctrl.signal;
        if (extSig) extSig.aborted ? onAbort() : once(extSig, "abort", onAbort);
      }

      return new P((res, rej) => {
        var done,
          finish = (fn, v) => {
            if (done) return;
            done = 1;
            G.clearTimeout?.(timer);
            extSig?.removeEventListener?.("abort", onAbort);
            fn(v);
          },
          timer = G.setTimeout?.(() => {
            onAbort();
            finish(
              rej,
              assign(err("Request timed out after " + ms + "ms"), {
                name: "AbortError",
                isTimeout: true
              })
            );
          }, ms);

        try {
          P.resolve(fetchFn(url, init)).then(
            (r) =>
              api.readJsonWithFlag(r).then((p) =>
                finish(res, {
                  ...p,
                  res: r,
                  ok: !!r?.ok,
                  status: isNum(r?.status) ? r.status : 0
                })
              ),
            (e) => finish(rej, e)
          );
        } catch (e) {
          finish(rej, e);
        }
      });
    },

    money(n) {
      var c = cents(n);
      return "$" + (c % 100 ? (c / 100).toFixed(2) : c / 100);
    },

    pickupLabelFor: (evt) =>
      evt
        ? (evt.name || "Pop-up Market") +
          " \u2014 " +
          (evt.dateLabel || "") +
          " (" +
          (evt.location || "Landrum, SC") +
          ")"
        : "",

    siteFlagEnabled: (name) => (resolveGlobal("YL_CONTENT")?.site || {})[name] !== false,

    deltaForLabel(optionsStr, label) {
      if (!optionsStr || !label) return 0;
      for (var p of String(optionsStr).split("|")) {
        var m = p.match(/^(.*)\[([+-])([0-9.]+)\]$/);
        if (m && m[1] === label) {
          var v = parseFloat(m[3]) || 0;
          return m[2] === "-" ? -v : v;
        }
      }
      return 0;
    },

    loadStripeJs() {
      var ctor = resolveFn("Stripe");
      if (ctor) return P.resolve(ctor);
      if (stripeJsPromise) return stripeJsPromise;
      var doc = G.document;
      if (!isFn(doc?.createElement)) return P.reject(err("Stripe.js requires a browser document"));
      return (stripeJsPromise = new P((res, rej) => {
        var fail = (m) => {
            stripeJsPromise = 0;
            rej(err(m));
          },
          ex = doc.querySelector?.('script[src="' + STRIPE_JS_URL + '"]'),
          el = ex || assign(doc.createElement("script"), { src: STRIPE_JS_URL, async: true });
        once(el, "load", () =>
          resolveFn("Stripe")
            ? res(resolveFn("Stripe"))
            : fail("Stripe.js loaded without Stripe global")
        );
        once(el, "error", () => fail("Failed to load Stripe.js"));
        ex || (doc.head || doc.body || doc.documentElement).appendChild(el);
      }));
    },

    loadModule(name, globalName, opts) {
      var m = resolveGlobal(globalName);
      if (m) return P.resolve(m);
      if (!opts?.script && typeof module != "undefined" && module.exports && isFn(require)) {
        try {
          m = require("./" + name + ".js");
          if (m) return P.resolve(m);
        } catch {
          /* fall through to browser script loader */
        }
      }
      var doc = G.document,
        par = doc && (doc.head || doc.body || doc.documentElement);
      if (!isFn(doc?.createElement) || !par) return P.reject(err("Unavailable"));
      var src = "/assets/js/" + name + ".js" + (opts?.v ? "?v=" + opts.v : "");
      return (modLoads[src] =
        modLoads[src] ||
        new P((res, rej) => {
          var s = assign(doc.createElement("script"), { src, async: true }),
            fail = (e) => {
              modLoads[src] = 0;
              s.parentNode?.removeChild?.(s);
              rej(e || err("Unavailable"));
            };
          s.onload = () => {
            var v = resolveGlobal(globalName);
            if (v) {
              modLoads[src] = 0;
              res(v);
            } else fail();
          };
          s.onerror = fail;
          par.appendChild(s);
        }));
    },

    readCheckoutSessions(ttlMs, now, st) {
      var at = ts(now),
        ttl = posNum(ttlMs) || 864e5;
      try {
        return JSON.parse(getStore(st)?.getItem?.(CHECKOUT_SESSIONS_KEY) || "[]")
          .filter((e) => isSessId(e?.id) && isNum(e.at) && at - e.at < ttl)
          .slice(-3);
      } catch {
        return [];
      }
    },

    readCheckoutSessionTokens(ttlMs, now, st) {
      var out = {},
        any = false;
      api.readCheckoutSessions(ttlMs, now, st).forEach((e) => {
        if (typeof e?.token == "string" && /^[0-9a-f]{64}$/i.test(e.token)) {
          out[e.id] = e.token;
          any = true;
        }
      });
      return any ? out : null;
    },

    rememberCheckoutSession(id, st, now, token) {
      if (!isSessId(id)) return;
      try {
        var s = getStore(st),
          at = ts(now),
          entry = { id, at };
        if (typeof token == "string" && /^[0-9a-f]{64}$/i.test(token)) entry.token = token;
        s?.setItem?.(
          CHECKOUT_SESSIONS_KEY,
          JSON.stringify(
            [...api.readCheckoutSessions(0, at, s).filter((e) => e.id !== id), entry].slice(-3)
          )
        );
      } catch {
        /* ignore private-mode storage failures */
      }
    },

    getGiftWrapConfig(shop) {
      var gw = shop?.giftWrap,
        p,
        c;
      if (
        !gw ||
        typeof gw != "object" ||
        isArr(gw) ||
        gw.enabled !== true ||
        (!isNum(gw.price) && typeof gw.price != "string") ||
        (p = posNum(gw.price)) < 0.01 ||
        p > 100 ||
        !(c = cents(p))
      )
        return null;
      return {
        enabled: true,
        label: str(gw.label || "").trim() || "Add gift wrapping",
        description: str(gw.description || "").trim(),
        price: c / 100,
        priceCents: c
      };
    },

    renderGiftOptionRow: (id, name, chk, title, desc, price) =>
      `<label class="yl-gift-opt" for="${id}"><input type="checkbox" id="${id}" name="${name}"${chk ? " checked" : ""}><span>${price ? `<span><b>${title}</b><em>${price}</em></span>` : `<b>${title}</b>`}${desc ? `<small>${desc}</small>` : ""}</span></label>`,

    isValidGiftEmail(raw) {
      var v = String(raw || "").trim();
      return !v || (v.length <= 254 && /^[^\s@,;<>]+@[^\s@,;<>.]+(?:\.[^\s@,;<>.]+)+$/.test(v));
    },

    giftRecipientHtml(email, key, idx, lbl, err) {
      var v = String(email || "").trim(),
        e = api.escapeHtml,
        c = "yl-cart-deliver",
        id = "yl-r-" + idx;
      return (
        `<div class="yl-cart-recipient-edit${err ? " is-invalid" : ""}"><label class="${c}-label" for="${id}">${e(lbl)}</label>` +
        `<div class="${c}-row"><input type="email" id="${id}" class="${c}-input" data-cart-action="recipient-email" data-key="${e(key)}" value="${e(v)}" autocomplete="email"${err ? ` aria-invalid="true" aria-describedby="${id}e"` : ""}></div>` +
        (err ? `<p class="${c}-alert" id="${id}e" role="alert">${e(err)}</p>` : "") +
        "</div>"
      );
    },

    hydrateDialog(dialog) {
      if (!dialog || dialog._ylHydrated) return false;
      var tpl = dialog.querySelector?.("template");
      if (!tpl || !tpl.content) {
        dialog._ylHydrated = true;
        return false;
      }
      dialog.appendChild(tpl.content.cloneNode(true));
      tpl.remove();
      dialog._ylHydrated = true;
      var tx = resolveGlobal("YL_TRANSLATOR"),
        lang = tx?.getCurrentLanguage?.();
      if (lang && lang !== "en") tx.translateTree?.(dialog, lang);
      return true;
    }
  };

  api.YL_FETCH_JSON = {
    DEFAULT_TIMEOUT_MS,
    fetchWithTimeoutJson: api.fetchWithTimeoutJson,
    readJsonSafely: api.readJsonWithFlag
  };

  if (root) assign(root, { YL_UTILS: api, YL_FETCH_JSON: api.YL_FETCH_JSON });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis.window || globalThis.self || globalThis);
