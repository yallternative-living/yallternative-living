/* global module */
/**
 * @fileoverview PDP-only Customer Reviews lazy bootstrap.
 * Defers assets/js/reviews-engine.js on reviewed product pages until the
 * shopper approaches/interacts with #pdpReviewsGrid, jumps to #reviews /
 * #pdpReviews, or uses a non-English language.
 */
((root) => {
  "use strict";

  var makePdpReviewsBootstrap = (S) => {
    S = S || {};
    var engine = null;
    var pending = null;
    var obs = null;
    var cleanups = [];
    var win = () => (typeof window !== "undefined" ? window : root);

    var stop = () => {
      obs?.disconnect?.();
      obs = null;
      while (cleanups.length) cleanups.pop()();
    };

    var hydrate = () => {
      if (engine) return Promise.resolve(engine);
      if (pending) return pending;
      obs?.disconnect?.();
      obs = null;
      var existing = win()?.YL_REVIEWS_ENGINE;
      var p =
        typeof existing === "function"
          ? Promise.resolve(existing)
          : S.loadLazyModule?.("reviews-engine", "YL_REVIEWS_ENGINE") || Promise.resolve(null);
      return (pending = p
        .then((fn) => {
          if (!engine && typeof fn === "function") {
            engine = fn(S);
            stop();
            engine?.initReviewsEngine?.();
          } else if (!engine) {
            pending = null;
          }
          return engine;
        })
        .catch(() => {
          pending = null;
          return null;
        }));
    };

    var isReviewsHash = () => /^#(pdp)?reviews$/i.test(win()?.location?.hash || "");
    var isNonEnglish = () => {
      var lang = win()?.YL_TRANSLATOR?.getCurrentLanguage?.();
      return !!lang && lang !== "en";
    };

    var on = (el, ev, fn) => {
      if (!el?.addEventListener) return;
      el.addEventListener(ev, fn);
      if (el.removeEventListener) cleanups.push(() => el.removeEventListener(ev, fn));
    };

    var initPdpReviewsLazy = () => {
      var grid = S.byId?.("pdpReviewsGrid");
      if (!grid) return;
      if (isReviewsHash() || isNonEnglish()) return void hydrate();

      var sec = grid.closest?.("section") || grid.parentNode || grid;
      var w = win();
      on(sec, "pointerdown", hydrate);
      on(sec, "focusin", hydrate);
      if (typeof document !== "undefined") on(document, "yl-language-changed", hydrate);
      on(w, "hashchange", () => isReviewsHash() && hydrate());

      var IO = w?.IntersectionObserver;
      if (typeof IO === "function") {
        obs = new IO((entries) => entries.some((e) => e?.isIntersecting) && hydrate(), {
          rootMargin: "300px"
        });
        obs.observe?.(sec);
      } else if (typeof w?.requestIdleCallback === "function") {
        w.requestIdleCallback(hydrate);
      } else {
        setTimeout(hydrate, 1);
      }
    };

    return { initPdpReviewsLazy, hydrate };
  };

  if (typeof module !== "undefined" && module.exports) module.exports = makePdpReviewsBootstrap;
  if (root) root.YL_PDP_REVIEWS_BOOTSTRAP = makePdpReviewsBootstrap;
})(typeof window !== "undefined" ? window : globalThis);
