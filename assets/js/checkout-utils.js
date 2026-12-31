/* global module */
/** @fileoverview Lazy checkout helpers: Stripe.js loader & checkout session storage (window.YL_CHECKOUT_UTILS / Node CJS). */
(function (root) {
  "use strict";

  var G = globalThis,
    P = Promise,
    assign = Object.assign,
    err = (m) => new Error(m),
    isFn = (v) => typeof v == "function",
    isNum = (v) => typeof v == "number",
    posNum = (v) => ((v = +v) > 0 && isFinite(v) ? v : 0),
    resolveGlobal = (n) => G.window?.[n] || root?.[n] || G[n],
    resolveFn = (n) => (isFn((n = resolveGlobal(n))) ? n : 0),
    once = (el, ev, fn) => el.addEventListener?.(ev, fn, { once: true }),
    ts = (n) => (n?.getTime ? +n : isNum(n) ? n : Date.now());

  var STRIPE_JS_URL = "https://js.stripe.com/v3/",
    CHECKOUT_SESSIONS_KEY = "yl-checkout-sessions",
    stripeJsPromise;

  var isSessId = (id) => typeof id == "string" && /^(cs|pi)_\w{6,255}$/.test(id),
    getStore = (s) => (s !== undefined ? s : resolveGlobal("localStorage"));

  var api = {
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
    }
  };

  if (root) root.YL_CHECKOUT_UTILS = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis.window || globalThis.self || globalThis);
