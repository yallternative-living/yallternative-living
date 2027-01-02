/**
 * @fileoverview Shared site behavior for Y'allternative Living.
 *
 * Provides zero-dependency vanilla JS client behaviors across the site,
 * including analytics scrubbing and dispatch, theme toggling, mobile nav,
 * scroll reveal, catalog filtering, search, reviews, and event rendering.
 */
/* global module, require */
(function () {
  "use strict";
  var _S = {
    a: 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"',
    b: 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"',
    pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"></path><circle cx="12" cy="10" r="3"></circle>',
    cart: '<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/>',
    bolt: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon>',
    search:
      '<circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line>',
    bag: '<path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/>',
    book: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
    help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/>'
  };
  function byId(id) {
    return document.getElementById(id);
  }
  function qs(s) {
    return document.querySelector(s);
  }
  function qsa(s) {
    return document.querySelectorAll(s);
  }
  function compareAscii(a, b) {
    var la = String(a || "").toLowerCase();
    var lb = String(b || "").toLowerCase();
    return la < lb ? -1 : la > lb ? 1 : 0;
  }

  var utils =
    (typeof window !== "undefined" && window.YL_UTILS) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./storefront-utils.js")
      : {});
  var cardUtils =
    (typeof window !== "undefined" && window.YL_CARD_UTILS) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./product-card-utils.js")
      : utils);
  var todayInEastern = utils.todayInEastern;
  var attrEsc = utils.escapeHtml;
  var formatMoney = utils.money;
  var tr = utils.tr;
  var safeLinkUrl = utils.safeLinkUrl;
  var instagramPermalink = utils.instagramPermalink || cardUtils.instagramPermalink;
  var rootAbsImage = utils.rootAbsImage;
  var getVolumePricingRules = utils.getVolumePricingRules;
  var getProductMap = utils.getProductMap;
  var getIndividualProductMap = utils.getIndividualProductMap;
  var bundlePriceFor = utils.bundlePriceFor;
  var bundleMembersAvailable = utils.bundleMembersAvailable;
  var getLoyaltyConfig = utils.getLoyaltyConfig;
  var loyaltyPointsForPrice = utils.loyaltyPointsForPrice;
  var siteFlagEnabled = utils.siteFlagEnabled;
  var isSoldOutProduct =
    cardUtils.isSoldOutProduct ||
    function () {
      return false;
    };
  var cardHasPicker =
    cardUtils.cardHasPicker ||
    function () {
      return false;
    };
  var cardDefaultOption =
    cardUtils.cardDefaultOption ||
    function () {
      return null;
    };
  var matchVolumeRule = cardUtils.getMatchingVolumeRule;
  var workshopUtils =
    (typeof window !== "undefined" && window.YL_WORKSHOP_UTILS) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./workshop-utils.js")
      : {});
  var classifyWorkshopTicket = workshopUtils.classifyWorkshopTicket;

  var eventTimeUtils =
    (typeof window !== "undefined" && window.YL_EVENT_TIME_UTILS) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./event-time-utils.js")
      : {});
  var labelStartClock = eventTimeUtils.labelStartClock;
  var labelEndClock = eventTimeUtils.labelEndClock;
  var getEasternOffsetForDate = eventTimeUtils.getEasternOffsetForDate;
  var eventStartMs = eventTimeUtils.eventStartMs;
  var eventEndMs = eventTimeUtils.eventEndMs;
  var eventIsOver = eventTimeUtils.eventIsOver;
  var eventDateLabelWithTime = eventTimeUtils.eventDateLabelWithTime;
  if (typeof window !== "undefined") window.YL_EVENT_OVER = eventIsOver;

  var a11y =
    (typeof window !== "undefined" && window.YL_A11y) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./modules/a11y-focus-live.js")
      : null);

  function focusElementFallback(candidates, allowProgrammatic) {
    return a11y?.focusFallback
      ? a11y.focusFallback(candidates, { allowProgrammatic: !!allowProgrammatic })
      : false;
  }

  /* First three cards load eagerly when the grid is showing its default,
     unfiltered order (state.filter === "all" in buildFilters, or the plain
     renderCards(shopGrid, data.products) call with no filter UI at all);
     fetchpriority="high" stays restricted to card 1 so cards 2..3 do not
     compete with the primary LCP image. */
  var EAGER_CARD_COUNT = 3;

  var cjsReq =
    typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require
      : null;
  var SPANISH_SEARCH_ALIASES = {};
  var productDetailsLoadPromise = null;
  function loadLazyModule(name, globalName, opts) {
    return utils.loadModule(name, globalName, Object.assign({ v: "2.0" }, opts));
  }
  function ensureProductsDataLoaded() {
    if (typeof window !== "undefined" && window.YL_PRODUCTS) {
      return Promise.resolve(window.YL_PRODUCTS);
    }
    return typeof utils.ensureProductsDataLoaded === "function"
      ? utils.ensureProductsDataLoaded()
      : loadLazyModule("products-data", "YL_PRODUCTS", { script: 1 });
  }
  function loadA11yModal() {
    return loadLazyModule("modules/a11y-modal", "YL_A11yModal").catch(function () {
      return null;
    });
  }

  var ensureCssLoads = Object.create(null);
  function ensureCss(href, opts, cb) {
    if (typeof opts === "function") {
      cb = opts;
      opts = null;
    }
    var doc = typeof document !== "undefined" ? document : null;
    var head = doc?.head || doc?.getElementsByTagName?.("head")[0];
    if (!head || typeof doc.createElement !== "function") {
      cb?.();
      return Promise.resolve();
    }
    var id = opts?.id;
    var sel = 'link[rel="stylesheet"][href="' + href + '"]';
    var el =
      (id && doc.getElementById?.(id)) ||
      head.querySelector?.(sel) ||
      doc.querySelector?.(sel) ||
      null;
    var entry = ensureCssLoads[href];
    if (el && (entry?.st === 2 || el.sheet || el.dataset?.ylLoaded)) {
      ensureCssLoads[href] = { st: 2, cbs: [] };
      cb?.();
      return Promise.resolve();
    }
    if (!entry) entry = ensureCssLoads[href] = { st: 0, cbs: [] };
    if (typeof cb === "function") entry.cbs.push(cb);
    if (entry.st === 1 && el) return entry.p;
    entry.st = 1;
    var isNew = !el;
    if (isNew) {
      el = doc.createElement("link");
      if (id) el.id = id;
      el.rel = "stylesheet";
      el.href = href;
      if (typeof el.setAttribute === "function") {
        if (id) el.setAttribute("id", id);
        el.setAttribute("rel", "stylesheet");
        el.setAttribute("href", href);
      }
    }
    return (entry.p = new Promise((resolve) => {
      var done = (ok) => {
        entry.st = ok ? 2 : 0;
        if (ok) {
          if (el.dataset) el.dataset.ylLoaded = "true";
        } else {
          if (ensureCssLoads[href] === entry) delete ensureCssLoads[href];
          el.parentNode?.removeChild(el);
        }
        entry.cbs.splice(0).forEach((fn) => fn());
        resolve();
      };
      if (typeof el.addEventListener === "function") {
        el.addEventListener("load", () => done(true), { once: true });
        el.addEventListener("error", () => done(false), { once: true });
        if (isNew) head.appendChild(el);
      } else {
        if (isNew) head.appendChild(el);
        done(true);
      }
    }));
  }
  if (typeof window !== "undefined") {
    window.YL_ENSURE_CSS = ensureCss;
    window.YL_LOAD_LAZY_STYLESHEET = loadLazyStylesheet;
  }

  var lazyCssLoads = {};
  function loadLazyStylesheet(nameOrHref) {
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
      return Promise.resolve();
    }
    var isHref = nameOrHref[0] === "/";
    var href = isHref ? nameOrHref : "/assets/css/" + nameOrHref + ".css?v=2.0";
    if (isHref && document.querySelector) {
      if (
        document.querySelector('link[rel="stylesheet"][href="' + href + '"]') ||
        document.querySelector('link[rel="stylesheet"][href*="' + href.slice(1) + '"]')
      ) {
        return lazyCssLoads[href] || Promise.resolve();
      }
    }
    var parent = document.head || document.body || document.documentElement;
    if (!parent) return Promise.resolve();
    return (lazyCssLoads[href] =
      lazyCssLoads[href] ||
      new Promise((resolve, reject) => {
        var existing = document.querySelector?.('link[rel="stylesheet"][href="' + href + '"]');
        if (existing?.sheet) return resolve();
        var link = existing || document.createElement("link");
        link.onload = () => resolve();
        link.onerror = (e) => {
          lazyCssLoads[href] = null;
          link.parentNode?.removeChild(link);
          reject(e || new Error("Stylesheet load failed"));
        };
        if (!existing) {
          link.rel = "stylesheet";
          link.href = href;
          parent.appendChild(link);
        }
      }));
  }

  function notifyLazyLoadError(msg) {
    if (a11y && typeof a11y.announce === "function") a11y.announce(msg);
    utils.showLazyLoadAlert?.(msg);
  }

  function lazyLoadFail(what) {
    notifyLazyLoadError(
      "Couldn't " + what + " right now. Please check your connection and try again."
    );
  }

  function normalizeSearchDiacritics(raw) {
    var s = String(raw == null ? "" : raw);
    return typeof s.normalize === "function"
      ? s.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      : s;
  }

  /* ---------- Analytics: the URL/property scrubber ----------
     Umami reports the FULL page URL, query string included, and this shop puts
     things in query strings that must never reach a third-party dashboard:
     thank-you.html?session_id=cs_live_... is a Stripe Checkout Session id (the
     token /api/order-summary looks an order up with), welcome.html?email= can
     carry a subscriber's address, and safety.html?report=received&ref=... carries
     the reference number of an adverse-reaction report. The in-page
     history.replaceState() scrubs those pages already do are far too late to
     help: the tracker reads location.href when its own script evaluates, which
     is before any of our deferred files run (measured 2026-09-02 -- the raw
     session id and the raw email were both in the pageview payload).

     So the defence is two-layered and fails CLOSED:
       1. data-exclude-search="true" on the tracker tag makes the tracker itself
          drop the query string off both the URL and the referrer before this
          hook ever sees the payload. If main.js never loads, nothing leaks.
       2. this hook, named by data-before-send, puts back ONLY the parameters
          on the allow-list below, so Etsy/Instagram/market-QR attribution and
          the shop's own landing filters still work. Anything not on that list
          cannot come back.

     It also scrubs event properties, so a future call site that passes an email,
     an order reference or a gift message cannot quietly publish it. */
  /* An ALLOW-list, not a block-list, and it stays that way: a parameter that
     nobody has thought about must not reach a dashboard by default. Everything
     on it is here because a report reads it.

       utm_* .......... the five campaign tags. Umami's UTM and Attribution
                        reports parse these straight off the landing URL.
       category ....... which shop filter someone landed on (?category=apparel).
       concern ........ which shop concern they landed on (?concern=dry-skin).
                        Both are a fixed vocabulary from the shop's own nav, so
                        they cannot carry anything a shopper typed, and they are
                        the difference between "a lot of people land on /shop"
                        and "a lot of people land on /shop looking for dry skin".
       *clid / li_fat_id  the six ad-click ids Umami's Attribution report reads
                        automatically (confirmed in umami-software/umami
                        src/app/api/send/route.ts, which stores gclid and fbclid
                        in their own columns). Owner decision 2026-09-02: let
                        them through. They are NOT only an ads thing -- Facebook
                        and Instagram append fbclid to ordinary organic links,
                        so stripping it was throwing away the attribution for
                        the shop's single biggest referrer. They do not fragment
                        the Pages report: Umami stores url_path and url_query in
                        separate columns, so /shop.html stays one row.

     What they are NOT is harmless in the abstract -- a click id is unique to
     one click, so this is the one entry here that puts a per-visit random
     string in the record. It identifies a click, not a person, it is never
     joined to anything, and nothing on this site ever calls umami.identify().
     The privacy page says this in as many words; if that ever stops being
     true, this list is the thing to change first.

     Everything NOT on this list is dropped, including ?session_id= (a Stripe
     order-lookup token), ?email=, ?ref= (an adverse-reaction report number)
     and ?cart= (someone's basket). That is the part that must not regress. */
  var ANALYTICS_ALLOWED_PARAMS = [
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_content",
    "utm_term",
    "category",
    "concern",
    "gclid",
    "fbclid",
    "msclkid",
    "ttclid",
    "li_fat_id",
    "twclid"
  ];
  /* Property KEYS that may never be reported, whatever they hold. */
  var ANALYTICS_BLOCKED_KEY =
    /email|phone|address|zip|postal|message|note|code|token|session|order|customer|query|term|recipient|sender/i;
  /* ...and property VALUES that are personal no matter what they are called. */
  var ANALYTICS_EMAILISH = /[^\s@]+@[^\s@]+\.[^\s@]+/;
  /* Underscores are part of the id, not a boundary: a real Checkout Session is
     cs_live_a1b2c3..., so a pattern that stopped at the first underscore matched
     nothing at all (caught by scripts/analytics.test.js before it shipped). */
  var ANALYTICS_STRIPE_ISH = /\b(cs|pi|ch|cus|sub|seti|pm|price|prod)_[A-Za-z0-9_]{6,}/;
  var ANALYTICS_MAX_VALUE_LEN = 120;

  /* The query string as it was when the page loaded. Read once, here, because
     three separate features scrub window.location.search later on and the
     campaign parameters would be gone by the time the pageview is sent. */
  var analyticsInitialSearch = "";
  try {
    analyticsInitialSearch = (typeof window !== "undefined" && window.location.search) || "";
  } catch {
    analyticsInitialSearch = "";
  }

  /**
   * Rebuilds a query string holding only the allow-listed campaign params.
   * @param {?string} search Raw window.location.search query string.
   * @return {string} Reconstructed query string with only permitted parameters.
   */
  function analyticsAllowedQuery(search) {
    var kept = [];
    try {
      var params = new URLSearchParams(search || "");
      ANALYTICS_ALLOWED_PARAMS.forEach((key) => {
        var value = params.get(key);
        if (value) kept.push(encodeURIComponent(key) + "=" + encodeURIComponent(value));
      });
    } catch {
      return "";
    }
    return kept.length ? "?" + kept.join("&") : "";
  }

  /**
   * Checks whether a value is personal enough that it must not be reported.
   * @param {*} value Target property value.
   * @return {boolean} True if value looks like an email, token, or Stripe ID.
   */
  function analyticsValueIsPersonal(value) {
    if (typeof value !== "string") return false;
    return (
      value.length > ANALYTICS_MAX_VALUE_LEN ||
      ANALYTICS_EMAILISH.test(value) ||
      ANALYTICS_STRIPE_ISH.test(value)
    );
  }

  /**
   * Umami's data-before-send hook. Returns the payload to send, or null to
   * drop it. Every exit path is either a scrubbed payload or nothing at all --
   * a throw in here must never turn into an unscrubbed send.
   * @param {string} type Event type ('pageview' or 'custom').
   * @param {?Object} payload Umami tracking payload.
   * @return {?Object} Scrubbed payload, or null to drop the event.
   */
  function analyticsBeforeSend(type, payload) {
    try {
      /* This site injects Speculation Rules with eagerness "moderate", so the
         browser PRERENDERS a link after ~200ms of hover -- the whole page runs,
         tracker included, for a page the shopper may never actually open. Umami
         has no prerender awareness of its own (no reference to
         document.prerendering anywhere in cloud.umami.is/script.js), so every
         hovered product link would be reported as a visit: inflated traffic,
         a meaningless bounce rate, and, on the free Hobby tier's 100K
         events/month, quota spent on views nobody made. Drop anything sent
         while prerendering; analyticsWatchPrerender re-fires the pageview if
         and when the shopper actually activates the page. */
      if (typeof document !== "undefined" && document.prerendering) return null;
      if (!payload || typeof payload !== "object") return payload;
      if (typeof payload.url === "string") {
        var url = payload.url;
        var hashAt = url.indexOf("#");
        var hash = hashAt === -1 ? "" : url.slice(hashAt);
        var base = hashAt === -1 ? url : url.slice(0, hashAt);
        var queryAt = base.indexOf("?");
        if (queryAt !== -1) base = base.slice(0, queryAt);
        payload.url = base + analyticsAllowedQuery(analyticsInitialSearch) + hash;
      }
      if (typeof payload.referrer === "string") {
        /* A same-site referrer is the previous page's full URL -- including its
           query string, which is how a session id would leak sideways off
           thank-you.html. The tracker's exclude-search already cuts this; this
           is the belt to that pair of braces. */
        var ref = payload.referrer;
        var refQueryAt = ref.indexOf("?");
        if (refQueryAt !== -1) payload.referrer = ref.slice(0, refQueryAt);
      }
      if (payload.data && typeof payload.data === "object") {
        Object.keys(payload.data).forEach((key) => {
          if (ANALYTICS_BLOCKED_KEY.test(key) || analyticsValueIsPersonal(payload.data[key])) {
            delete payload.data[key];
          }
        });
      }
      return payload;
    } catch {
      return null;
    }
  }
  if (typeof window !== "undefined") {
    /* Named on the tracker tag as data-before-send="ylAnalyticsBeforeSend".
       Umami looks the function up on window at send time, not at load time, so
       it does not matter that this file runs after the tracker's own script. */
    window.ylAnalyticsBeforeSend = analyticsBeforeSend;
  }

  /** The other half of the prerender rule above: count the visit on activation. */
  function analyticsWatchPrerender() {
    if (typeof document === "undefined" || !document.prerendering) return;
    if (typeof document.addEventListener !== "function") return;
    document.addEventListener(
      "prerenderingchange",
      () => {
        try {
          window.umami?.track?.();
        } catch {
          /* best-effort */
        }
      },
      { once: true }
    );
  }
  analyticsWatchPrerender();

  /* ---------- Analytics event adapter ----------
     The site's conversion events (Add to Cart, Purchase, Newsletter Signup,
     Site Search) were written against Plausible's window.plausible(name, {props})
     API. Analytics now runs on Umami -- cookieless, free, no consent banner, and
     it supports these same custom events. Rather than rewrite every call site,
     this thin adapter keeps the window.plausible(...) signature and forwards to
     umami.track(). If a visitor blocks the tracker, window.umami never appears
     and the event is dropped -- it must never throw or block the actual
     add-to-cart / checkout / search.

     The queue is not decoration. On all 20 generated product pages the tracker
     tag used to be emitted AFTER main.js, so window.umami did not exist yet when
     the PDP fired "Product View" and the event was thrown away on every product
     page on the site (measured 2026-09-02: a PDP load produced a pageview and
     nothing else). The tag order is fixed too, but an event fired before the
     tracker is ready is a documented Umami footgun and this makes it survivable
     rather than silent. The queue is bounded and gives up after a few seconds,
     so a blocked tracker costs nothing but a handful of held strings.

     THE QUEUE IS NOW LOAD-BEARING RATHER THAN INSURANCE. Since 2026-09-02 the
     page no longer carries the tracker tag at all: it carries
     assets/js/porch-light.js, which injects the tracker itself -- the direct
     cloud.umami.is copy first, and the first-party /porch-light/ copy only if
     that one fails to load. A dynamically injected script is async, so
     window.umami is reliably NOT there when this file runs, and on the fallback
     path it arrives only after a failed request has errored out. Hence the
     larger retry budget below: 40 x 250ms is ten seconds, which covers a DNS
     failure or a blocker's refusal plus the second script's own fetch. It also
     means the flush works for whichever copy lands, because it polls for
     window.umami rather than assuming which one put it there. */
  var ANALYTICS_QUEUE_MAX = 10;
  var ANALYTICS_FLUSH_TRIES = 40;
  var ANALYTICS_FLUSH_MS = 250;
  var analyticsQueue = [];
  var analyticsFlushTimer = null;
  var analyticsFlushTries = 0;

  function analyticsTracker() {
    return typeof window !== "undefined" && window.umami && typeof window.umami.track === "function"
      ? window.umami
      : null;
  }

  function analyticsFlush() {
    var tracker = analyticsTracker();
    if (!tracker) return false;
    var queued = analyticsQueue;
    analyticsQueue = [];
    queued.forEach((entry) => {
      try {
        tracker.track(entry[0], entry[1]);
      } catch {
        /* best-effort */
      }
    });
    return true;
  }

  function analyticsScheduleFlush() {
    if (analyticsFlushTimer || typeof setTimeout !== "function") return;
    analyticsFlushTimer = setTimeout(function tick() {
      analyticsFlushTimer = null;
      analyticsFlushTries += 1;
      if (analyticsFlush()) return;
      if (analyticsFlushTries < ANALYTICS_FLUSH_TRIES && analyticsQueue.length) {
        analyticsFlushTimer = setTimeout(tick, ANALYTICS_FLUSH_MS);
        if (analyticsFlushTimer && typeof analyticsFlushTimer.unref === "function")
          analyticsFlushTimer.unref();
      } else {
        /* Gave up: the tracker is blocked or absent. Drop what is held rather
           than keeping a visitor's activity in memory for the whole session. */
        analyticsQueue = [];
      }
    }, ANALYTICS_FLUSH_MS);
    if (analyticsFlushTimer && typeof analyticsFlushTimer.unref === "function")
      analyticsFlushTimer.unref();
  }

  if (typeof window !== "undefined" && typeof window.plausible !== "function") {
    window.plausible = function (name, options) {
      try {
        var props = options && options.props ? options.props : undefined;
        var tracker = analyticsTracker();
        if (tracker) {
          analyticsFlush();
          tracker.track(name, props);
          return;
        }
        if (analyticsQueue.length < ANALYTICS_QUEUE_MAX) analyticsQueue.push([name, props]);
        analyticsScheduleFlush();
      } catch {
        /* analytics is best-effort -- swallow everything */
      }
    };
  }

  /* ---------- Theme toggle (dark/light, persisted with in-memory cache) ---------- */
  var root = document.documentElement;
  var toggle = byId("themeToggle");
  var cachedTheme = null;

  /**
   * Resolves the active theme preference (cached, stored, or system default).
   * @return {string} 'light' or 'dark'.
   */
  function currentTheme() {
    if (cachedTheme !== null) return cachedTheme;
    // Storage access can throw (Safari private browsing, "block all
    // cookies," a locked-down webview) -- this runs as the very first
    // statement in the whole file, so an uncaught throw here used to
    // kill every other feature on the page (nav, cart, wishlist, shop
    // rendering, everything). Falling back to matchMedia keeps the
    // theme correct and lets the rest of the script keep running.
    try {
      var saved = localStorage.getItem("yl-theme");
      if (saved === "dark" || saved === "light") {
        cachedTheme = saved;
        return saved;
      }
    } catch {
      /* storage unavailable -- fall through to the media-query default */
    }
    cachedTheme = window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    return cachedTheme;
  }

  /**
   * Applies the theme attribute to the root element and updates toggle state.
   * @param {string} theme 'light' or 'dark'.
   */
  function applyTheme(theme) {
    cachedTheme = theme;
    root.setAttribute("data-theme", theme);
    if (toggle) toggle.setAttribute("aria-checked", theme === "light" ? "true" : "false");
    var allToggles = qsa(".theme-toggle");
    if (allToggles && allToggles.length) {
      allToggles.forEach((btn) => {
        btn.setAttribute("aria-checked", theme === "light" ? "true" : "false");
      });
    }
  }

  applyTheme(currentTheme());

  if (toggle) {
    toggle.addEventListener("click", function () {
      var next = currentTheme() === "light" ? "dark" : "light";
      try {
        localStorage.setItem("yl-theme", next);
      } catch {
        /* can't persist -- still flip the theme for this page view */
      }
      applyTheme(next);
    });
  }

  /* ---------- Skip link target ---------- */
  /* "Skip to main content" points at #main-content, which is a plain <main>
     and therefore not focusable. Chromium happens to move the sequential
     focus start point to the fragment target, so Tab after the skip
     genuinely continues inside the page -- but that is a Chromium
     behaviour, not a guarantee: in the engines that do not implement it the
     link scrolls and focus stays on the link, so the next Tab walks straight
     back into the header the visitor just asked to skip. `tabindex="-1"`
     makes the target programmatically focusable and settles it everywhere.

     It is set here rather than in markup because #main-content is written by
     hand in 16 top-level pages AND generated into 24 more by
     scripts/build-site-data.js; one line at runtime covers all 40 without a
     40-file sweep. An author-supplied tabindex is left alone. */
  var skipTarget = byId("main-content");
  if (skipTarget && !skipTarget.hasAttribute("tabindex")) {
    skipTarget.setAttribute("tabindex", "-1");
  }

  /* ---------- Mobile nav (lazy-loaded assets/js/mobile-nav.js) ---------- */
  var syncOpenNavSheet = null;
  var hdrListeners = [];
  var hdrBottom = -1;
  var hdrRaf = 0;
  var hdrRO = null;
  var hdrHint = 0;
  var navToggle = qs(".nav-toggle");
  var navLinks = qs(".nav-links");
  if (navToggle && navLinks) {
    var navMQ = window.matchMedia("(max-width: 1024px)");
    var mobileNav = null;
    var syncNavInertLight = () => {
      if (navMQ.matches && !navLinks.classList.contains("open")) navLinks.setAttribute("inert", "");
      else navLinks.removeAttribute("inert");
    };
    syncNavInertLight();
    navMQ.addEventListener?.("change", syncNavInertLight);
    navToggle.addEventListener("click", () => {
      if (mobileNav) return mobileNav.toggle();
      Promise.all([loadLazyModule("mobile-nav", "YL_MOBILE_NAV"), loadA11yModal()])
        .then((res) => {
          var fn = res[0];
          if (!mobileNav && typeof fn === "function") {
            mobileNav = fn({
              navToggle,
              navLinks,
              navMQ,
              a11y,
              tr,
              svgAttrs: _S.a,
              currentTheme,
              applyTheme,
              rootAbsLink,
              trapDialogTabFocus
            });
            syncOpenNavSheet = mobileNav.syncOpenNavSheet;
          }
          mobileNav?.toggle();
        })
        .catch(() => lazyLoadFail("open the menu"));
    });
  }

  /* ---------- Scroll reveal (IntersectionObserver Singleton) ----------
     Shared by initial page load, shop grid, events page, and filter updates.
     Uses a module-level singleton IntersectionObserver instance (sharedRevealIO)
     to eliminate observer allocation churn on every re-render or search pass. */
  var sharedRevealIO = null;

  /**
   * Resolves the shared IntersectionObserver singleton for scroll reveals.
   * @return {?IntersectionObserver} Observer instance, or null if unsupported.
   */
  function getRevealObserver() {
    if (!sharedRevealIO && "IntersectionObserver" in window && !window.navigator.webdriver) {
      sharedRevealIO = new IntersectionObserver(
        function (entries) {
          entries.forEach((entry) => {
            if (entry.isIntersecting && revealIsDue(entry)) {
              /* Drop the armed class rather than relying on `.in` winning the
                 cascade. Both selectors have equal specificity, so today `.in`
                 wins only because it is written second -- reordering those two
                 nested rules would leave revealed content invisible, with
                 nothing to hint why. */
              entry.target.classList.remove("reveal-armed");
              entry.target.classList.add("in");
              if (sharedRevealIO) {
                sharedRevealIO.unobserve(entry.target);
              }
            }
          });
        },
        { threshold: [0, 0.05], rootMargin: "0px 0px 40px 0px" }
      );
    }
    return sharedRevealIO;
  }

  /* "5% of the element is in view" is a fine trigger for a card and a bad
     one for a wall of prose. privacy.html's first block is 2,865px tall, so
     even a modest fraction can stay off-screen on short phones. An element
     taller than REVEAL_TALL_PX reveals as soon as it crosses the margin. */
  var REVEAL_TALL_PX = 533;
  function revealIsDue(entry) {
    if (typeof entry.intersectionRatio !== "number") return true;
    if (entry.intersectionRatio >= 0.05) return true;
    var box = entry.boundingClientRect;
    return !!box && box.height > REVEAL_TALL_PX;
  }

  /* How old does a paint have to be before hiding what it put on screen
     counts as blinking content out from under the reader?

     This used to be a bare "has anything painted at all", and that question
     conflates two opposite situations. main.js is the eighth deferred script
     on these pages, behind ~150KB of catalogue data, so on a normal load it
     starts within a few milliseconds either side of the first paint. Whether
     it landed a moment before or a moment after decided, by coin flip,
     whether the entrance animation played at all -- and the reveal gate's
     "above-fold elements are armed" check flipped with it. Nobody has read
     anything in four milliseconds; that is the fast path, and arming is
     right. The failure this guard exists for is the slow load, where the
     script arrives seconds later over content the reader has been looking at
     the whole time.

     A budget separates them. 200ms is comfortably longer than the jitter
     between paint and script start on a warm load, and far shorter than the
     delay that makes a late arrival visible -- roughly the point at which a
     reader has registered what is on screen, and well under the 600ms the
     entrance transition itself takes. */
  var PAINT_PROTECTION_MS = 200;

  /* The paint buffer is also populated asynchronously by the compositor -- an
     empty array has been observed here more than 300ms after the paint it was
     supposed to report. So an empty buffer is not proof of a blank page; it is
     only usable as one while the page is still young. Past this point, believe
     the clock instead: a script that has not begun running a full second into
     the page is, by any measure, the late arrival this guard is for. */
  var ASSUME_PAINTED_AFTER_MS = 1000;

  /* Split out so the decision can be tested without a browser. `firstPaintTime`
     is null when the buffer reports no paint. An unusable timestamp is treated
     as stale, because leaving visible content alone is always the safe answer. */
  function paintIsStale(firstPaintTime, now) {
    if (!isFinite(now)) return true;
    if (firstPaintTime === null || firstPaintTime === undefined) {
      return now > ASSUME_PAINTED_AFTER_MS;
    }
    if (!isFinite(firstPaintTime)) return true;
    return now - firstPaintTime > PAINT_PROTECTION_MS;
  }

  function hasPainted() {
    try {
      /* An entry type the browser does not implement comes back as an empty
         array rather than throwing, so a bare length check cannot tell
         "nothing has painted yet" apart from "this browser never reports
         paints". Those want opposite handling, so ask first. When the answer
         is unknowable, treat the page as painted: that leaves whatever is on
         screen alone, at the cost of the entrance animation on browsers old
         enough to lack paint timing. Hiding content a reader can already see
         is the failure this whole guard exists to prevent -- losing an
         animation is not. */
      var supportsPaintTiming =
        typeof PerformanceObserver !== "undefined" &&
        PerformanceObserver.supportedEntryTypes &&
        PerformanceObserver.supportedEntryTypes.includes("paint");
      if (!supportsPaintTiming) return true;
      var entries = performance.getEntriesByType("paint");
      var firstPaintTime = null;
      for (var i = 0; i < entries.length; i++) {
        if (firstPaintTime === null || entries[i].startTime < firstPaintTime) {
          firstPaintTime = entries[i].startTime;
        }
      }
      return paintIsStale(firstPaintTime, performance.now());
    } catch (e) {
      return true;
    }
  }

  /* `serverRendered` marks the one call that runs over markup the browser
     parsed with the document, the only markup that can already be on screen
     when this runs. `.reveal` no longer carries the hidden state in CSS --
     this function arms it -- so once a paint has happened, anything visible
     must be left alone: hiding it would blink already-readable content out
     from under the reader. Dynamically injected nodes (shop grid, journal,
     filters) pass nothing: they are armed in the same task that inserts
     them, before any paint of those nodes, so they animate in as designed. */
  /**
   * Sets up scroll reveal animations for unrevealed elements within a root.
   * @param {(!Element|!Document)=} root Container to search for .reveal elements.
   * @param {boolean=} serverRendered True if inspecting server-rendered document markup.
   */
  function wireReveal(root, serverRendered) {
    root = root || document;
    var els = root.querySelectorAll(".reveal:not(.in)");
    if (!els.length) return;
    var reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var io =
      !reduceMotion && "IntersectionObserver" in window && !window.navigator.webdriver
        ? getRevealObserver()
        : null;
    if (!io) {
      els.forEach((el) => {
        el.classList.add("in");
      });
      return;
    }
    var protectVisible = !!serverRendered && hasPainted();
    // Measure first, mutate second: interleaving the two would force a
    // layout recalc per element.
    var fold = window.innerHeight || document.documentElement.clientHeight;
    var tops = [];
    if (protectVisible) {
      els.forEach((el) => {
        tops.push(el.getBoundingClientRect().top);
      });
    }
    els.forEach((el, i) => {
      el.style.setProperty("--i", i % 8);
      if (protectVisible && tops[i] < fold) {
        el.classList.add("in");
        return;
      }
      el.classList.add("reveal-armed");
      io.observe(el);
    });
  }
  wireReveal(document, true);

  /* ---------- Footer year ---------- */
  var yearEl = byId("year");
  if (yearEl) yearEl.textContent = new Date().getFullYear();

  /* ---------- Newsletter signup: honeypot guard + lazy handler ---------- */
  var WELCOME_DISMISS_KEY = "yl_welcome_pill_dismissed_at";
  var WELCOME_SUBSCRIBED_KEY = "yl_newsletter_subscribed";
  var WELCOME_DISMISS_TTL_MS = 30 * 24 * 60 * 60 * 1000;

  function isWelcomePillSuppressedPath(pathname) {
    var p = String(pathname || "").toLowerCase();
    return (
      p === "/welcome" ||
      p === "/welcome.html" ||
      p === "/thank-you" ||
      p === "/thank-you.html" ||
      p === "/orders" ||
      p === "/orders.html" ||
      p === "/admin" ||
      p.indexOf("/admin/") === 0 ||
      /(?:^|\/)(?:welcome|thank-you|orders)\.html$/.test(p)
    );
  }

  function isNewsletterSubscribed() {
    try {
      return Boolean(
        window.localStorage && window.localStorage.getItem(WELCOME_SUBSCRIBED_KEY) === "1"
      );
    } catch {
      return false;
    }
  }

  function isWelcomePillDismissed(nowMs) {
    try {
      var raw = window.localStorage && window.localStorage.getItem(WELCOME_DISMISS_KEY);
      if (!raw) return false;
      var ts = Number(raw);
      if (!isFinite(ts) || ts <= 0) return false;
      var now = typeof nowMs === "number" ? nowMs : Date.now();
      return now - ts < WELCOME_DISMISS_TTL_MS;
    } catch {
      return false;
    }
  }

  function hideWelcomePill() {
    var pill = byId("yl-welcome-pill");
    if (pill && pill.parentNode) pill.parentNode.removeChild(pill);
  }

  function markNewsletterSubscribed() {
    try {
      if (window.localStorage) window.localStorage.setItem(WELCOME_SUBSCRIBED_KEY, "1");
    } catch {
      /* ignore storage errors */
    }
    hideWelcomePill();
  }

  function dismissWelcomePill() {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(WELCOME_DISMISS_KEY, String(Date.now()));
      }
    } catch {
      /* ignore storage errors */
    }
    hideWelcomePill();
  }

  var newsletterSignup = null;
  function submitNewsletterForm(form, hp) {
    if (newsletterSignup) return newsletterSignup.handleSubmit(form, hp);
    loadLazyModule("newsletter-signup", "YL_NEWSLETTER_SIGNUP")
      .then((fn) => {
        if (!newsletterSignup && typeof fn === "function") {
          newsletterSignup = fn({
            tr,
            callFetchWithTimeoutJson,
            showFormFallback,
            focusConfirmation,
            onSubscribed: markNewsletterSubscribed
          });
        }
        newsletterSignup?.handleSubmit(form, hp);
      })
      .catch(() => lazyLoadFail("subscribe to the newsletter"));
  }

  qsa(".footer-signup-form").forEach((form) => {
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      var hp = form.querySelector('input[name="footer_website"]');
      if (hp && hp.value) return;
      submitNewsletterForm(form, hp);
    });
  });

  /* ---------- Newsletter signup: post-redirect confirmation ----------
     Fallback for the no-JS / native-POST path when Kit's "redirect after
     subscribing" setting returns a visitor with ?subscribed=1. Swaps the
     footer signup box to a thank-you state, then cleans the URL. */
  if (window.location.search.includes("subscribed=1")) {
    var signupBoxes = qsa(".footer-signup");
    signupBoxes.forEach((box) => {
      box.classList.add("is-subscribed");
    });
    markNewsletterSubscribed();
    if (window.plausible) {
      window.plausible("Newsletter Signup");
    }
    if (window.history && window.history.replaceState) {
      window.history.replaceState({}, "", window.location.pathname + window.location.hash);
    }
  }

  /* Submit waits for the Turnstile token instead of reading whatever exists
     at that instant: the widget only starts loading on the first focus in
     the form, so a quick or autofilled submit went out without one and the
     Worker answered "Bot check failed" (2026-12 audit). */
  /* The form that had focus is now display:none, so focus fell to <body>
     and a screen reader heard nothing (2026-12 audit). Move it onto the
     confirmation, the way safety.js and orders.js already do. */
  function focusConfirmation(el) {
    if (!el || typeof el.focus !== "function") return;
    el?.setAttribute?.("tabindex", "-1");
    try {
      el.focus({ preventScroll: true });
    } catch {
      el.focus();
    }
  }

  function waitForFormTurnstile(form) {
    var t = window.YL_TELEMETRY;
    if (t && typeof t.waitForTurnstileToken === "function") return t.waitForTurnstileToken(form);
    return Promise.resolve(getFormTurnstileToken(form));
  }

  function getFormTurnstileToken(form) {
    if (!form) return "";
    if (window.YL_TELEMETRY && typeof window.YL_TELEMETRY.getTurnstileToken === "function") {
      return window.YL_TELEMETRY.getTurnstileToken(form);
    }
    var field =
      typeof form.querySelector === "function"
        ? form.querySelector('input[name="cf-turnstile-response"]')
        : null;
    return field && typeof field.value === "string" ? field.value.trim() : "";
  }

  function resetFormTurnstile(form) {
    if (!form) return;
    if (window.YL_TELEMETRY && typeof window.YL_TELEMETRY.resetTurnstile === "function") {
      window.YL_TELEMETRY.resetTurnstile(form);
    }
  }

  /* ---------- Review form (extracted to assets/js/review-form.js) ----------
     Loaded only on reviews.html and product detail pages before main.js. */
  var MAX_REVIEW_PHOTOS = 3;

  var reviewForm = (function () {
    var make = window.YL_REVIEW_FORM;
    if (!make && typeof module !== "undefined" && module.exports && typeof require === "function") {
      make = require("./review-form.js");
    }
    if (typeof make !== "function") return null;
    return make({
      qsa: qsa,
      tr: tr,
      focusConfirmation: focusConfirmation,
      waitForFormTurnstile: waitForFormTurnstile,
      resetFormTurnstile: resetFormTurnstile,
      callFetchWithTimeoutJson: callFetchWithTimeoutJson,
      showFormFallback: showFormFallback,
      MAX_REVIEW_PHOTOS: MAX_REVIEW_PHOTOS
    });
  })();
  if (reviewForm) reviewForm.initReviewForms();

  /* Shared fetch-with-timeout + safe JSON helper (assets/js/storefront-utils.js). */
  function callFetchWithTimeoutJson(url, options) {
    return (window.YL_FETCH_JSON || utils.YL_FETCH_JSON).fetchWithTimeoutJson(url, options);
  }

  /* Inline "this form isn't hooked up yet" notice, used by the contact and
     newsletter handlers while their provider IDs are still placeholders.
     role="alert" so it's announced rather than silently appearing. Renders a
     real mailto link so the visitor still has a way to reach a human. */
  function showFormFallback(form, message, email) {
    var existing = form.querySelector(".form-fallback-note");
    if (!existing) {
      existing = document.createElement("p");
      existing.className = "form-fallback-note";
      existing.setAttribute("role", "alert");
      form.appendChild(existing);
    }
    var msgText = String(message || "");
    existing.textContent = msgText;
    if (email) {
      if (msgText && !/\s$/.test(msgText)) {
        existing.appendChild(document.createTextNode(" Need help? Email "));
      }
      var a = document.createElement("a");
      a.href = "mailto:" + email;
      a.textContent = email;
      existing.appendChild(a);
    }
    /* The submit button was disabled while the request ran, which drops
       focus to <body>; a keyboard user then had to Tab from the top of the
       page to try again. role="alert" reads the message either way. */
    var retryBtn = form.querySelector('button[type="submit"]');
    var active = document.activeElement;
    if (
      retryBtn &&
      !retryBtn.disabled &&
      retryBtn?.focus &&
      (!active || active === document.body)
    ) {
      retryBtn.focus({ preventScroll: true });
    }
  }

  /* ---------- Contact form (extracted to assets/js/contact-form.js) ----------
     Loaded only on contact.html before main.js. */
  var contactForm = (function () {
    var make = typeof window !== "undefined" ? window.YL_CONTACT_FORM : null;
    if (!make && cjsReq) make = cjsReq("./contact-form.js");
    if (typeof make !== "function") return null;
    return make({
      qsa: qsa,
      focusConfirmation: focusConfirmation,
      waitForFormTurnstile: waitForFormTurnstile,
      resetFormTurnstile: resetFormTurnstile,
      callFetchWithTimeoutJson: callFetchWithTimeoutJson,
      showFormFallback: showFormFallback
    });
  })();
  if (contactForm) contactForm.initContactForms();

  /* ---------- Wishlist / "Saved For Later" (localStorage, no backend) ----------
     A client-side save list that persists in the shopper's browser --
     nothing to sign in to, nothing server-side to build. Every saved
     item's real path to purchase is "Add to Cart" -> checkout, right here
     on the site (see addToCartHTML() above); this doesn't link out to
     Etsy or anywhere else. */
  var WISH_KEY = "yl-wishlist";
  var wishHeartSVG =
    '<svg class="yl-icon" width="16" height="16" ' +
    _S.b +
    ">" +
    '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>';

  /* ---------- shared: today's date in the shop's own timezone ----------
     Every pop-up date in events.json is a plain calendar date in Landrum,
     South Carolina. Comparing them against new Date().toISOString() compares
     them against UTC, so from 8pm Eastern (7pm on standard time) the site
     already believed it was tomorrow: today's market moved itself to "Past
     Events" while the countdown -- which reads local time -- still had it
     running. Same technique the dispatch badge already uses. */

  /* ---------- shared: read a CMS feature switch ----------
     window.YL_CONTENT is generated from assets/data/content.json, so it is
     the authority for every /admin toggle. Several switches shipped read by
     nothing at all (the order lookup, the countdown ticker, the quiz), which
     meant flipping one in the dashboard changed nothing in the browser.
     Absent means on: that is how each of these features shipped, and a page
     that loads without content-data.js must not silently lose them. */

  /* ---------- shared: CMS text into a CSS attribute selector ----------
     `input[name="' + name + '"]` throws a SyntaxError inside querySelector()
     the moment a quiz question name from content.json carries a `"` or `\`,
     and one bad question then disables the whole quiz.

     Every caller interpolates into a DOUBLE-QUOTED value, so this escapes
     for a CSS string token and nothing more. Four things can break one: the
     closing `"`, a `\` (it would start an escape), and a raw newline, CR or
     form feed, which end the string as a bad-string token -- querySelector()
     then throws exactly as it did for the quote. The first two take a
     backslash; the line breaks and NUL become hex escapes (`\a `, `\d `,
     `\c `, and `\fffd ` for NUL, which CSS reads as U+FFFD whatever is
     written). The trailing space ends each hex escape, so a following hex
     digit in the value is never swallowed into it.

     CSS.escape() would also give a matching selector -- escapes are decoded
     inside quoted strings too, so its "\31 oz" still matches `1oz` -- but it
     is written for identifiers, it is not in every test environment, and this
     keeps the mock-DOM tests and the browser running the very same code. */

  /**
   * Escapes a value for use inside a DOUBLE-QUOTED CSS attribute selector.
   * @param {?string} value Raw attribute value (CMS content, URL hash, data-id).
   * @return {string} Selector-safe string.
   */
  function cssAttrEsc(value) {
    return String(value == null ? "" : value)
      .replace(/["\\]/g, "\\$&")
      .replace(/\n/g, "\\a ")
      .replace(/\r/g, "\\d ")
      .replace(/\f/g, "\\c ")
      .replace(/\0/g, "\\fffd ");
  }

  /**
   * Escapes regex metacharacters so CMS text can be matched literally.
   * @param {?string} str Raw text.
   * @return {string} Pattern-safe string.
   */
  function escapeRegExp(str) {
    return String(str == null ? "" : str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  /**
   * Serializes variables for a data-i18n-vars attribute (see the "TEMPLATES"
   * section of translator.js's file header): JSON.stringify, then attrEsc so
   * the quotes JSON needs -- and anything in a product name, like the
   * apostrophe in "Y'all Means All" -- can't break out of the attribute.
   *
   * @param {!Object} vars Key-value substitutions for the translation template.
   * @return {string} HTML-escaped JSON string.
   */
  function i18nVarsAttr(vars) {
    return attrEsc(JSON.stringify(vars));
  }

  function i18nTplAttr(k, v, a) {
    return (
      " data-i18n-tpl" +
      (a === 1 ? "-aria-label" : a || "") +
      '="' +
      k +
      '"' +
      (v ? ' data-i18n-vars="' + i18nVarsAttr(v) + '"' : "")
    );
  }

  function i18nTr(k, v, fb) {
    var t = typeof window !== "undefined" ? window.YL_T : null;
    var r = t?.(k, v) || "";
    return r && r !== k ? r : fb;
  }

  function variantAttrs(p, noVal) {
    var v = p && p.variants;
    var open = Array.isArray(v && v.options)
      ? v.options.filter((o) => {
          return o && !o.soldOut;
        })
      : [];
    if (!open.length) return "";
    return (
      ' data-item-custom1-name="' +
      attrEsc(v.name || "Option") +
      '" data-item-custom1-options="' +
      attrEsc(
        open
          .map((o) => {
            var d = +o.priceDelta || 0;
            return o.label + "[" + (d < 0 ? "-" : "+") + Math.abs(d).toFixed(2) + "]";
          })
          .join("|")
      ) +
      (noVal ? '"' : '" data-item-custom1-value="' + attrEsc(open[0].label) + '"')
    );
  }

  /* ---------- shared: "$20" for whole dollars, "$21.60" only when there are cents ----------
     Every product is priced in whole dollars; cents only arise from percentage
     bundle/box discounts, custom gift-card amounts and the totals that include
     them. cart.js money(), gift-card.js and thank-you.js apply the same rule.
     Machine-facing values (data-item-price, the [+6.00] option tokens, JSON-LD)
     keep toFixed(2). */

  /* ---------- shared: only allow http(s)/relative links into href= ----------
     attrEsc() alone stops attribute-breakout but not a same-quote-safe
     `javascript:` URL, which still executes on click. Used for event/social
     post URLs that come from CMS-editable JSON (events.json, social feed). */

  /**
   * Sanitizes a URL, allowing only absolute HTTP/HTTPS or root-relative paths.
   * @param {?string} url Target URL.
   * @return {string} Sanitized URL or empty string if unsafe.
   */
  function safeUrl(url) {
    if (!url) return "";
    var trimmed = String(url).trim();
    if (/^(https?:)?\/\//i.test(trimmed) || /^\//.test(trimmed)) return trimmed;
    return "";
  }

  /* ---------- shared: a Behold feed permalink must point at Instagram ----------
     Canonical implementation lives in assets/js/storefront-utils.js
     (utils.instagramPermalink) so storefront, CMS validation, preview, and
     build scripts share one permalink rule. */

  /* ---------- shared: only allow an image path into src= ----------
     safeUrl() above is deliberately narrow -- absolute http(s), or a path
     that starts with "/" -- because it guards link hrefs. Images written in
     the CMS JSON are legitimately document-relative ("assets/img/x.jpg"), so
     that one extra shape is accepted here: a plain relative path of ordinary
     path characters, which cannot carry a scheme, a host, whitespace or a
     control character. Everything else -- javascript:, data:, vbscript:, a
     tab-obfuscated scheme -- comes back empty. */

  /**
   * Validates and sanitizes an image src path.
   * @param {?string} url Target image URL or document-relative path.
   * @return {string} Clean path or empty string if rejected.
   */
  function safeImageSrc(url) {
    var vetted = safeUrl(url);
    if (vetted) return vetted;
    var raw = String(url == null ? "" : url).trim();
    if (/^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9._-]+)*$/.test(raw)) return raw;
    return "";
  }

  /* ---------- shared: only allow safe schemes into a markdown link's href ----------
     safeUrl() above is deliberately narrow (absolute http(s), or a path that
     starts with "/") because it guards machine-supplied feed/event URLs. A
     link typed into a journal post also has to accept "mailto:" and ordinary
     relative paths like "shop.html#gift-cards", while still refusing anything
     that can execute.

     The whitespace/control-character strip is the load-bearing part: a browser
     removes tabs and newlines from a URL and trims leading control characters
     BEFORE it decides what the scheme is, so " javascript:alert(1)" and
     "java<TAB>script:alert(1)" both run. Strip first, then decide. */
  /* Search results render on every page, including /products/<id>.html, so a
     site-relative path like "products/x.html" or "faq.html#q" must be made
     root-absolute or it resolves to /products/products/x.html from a PDP. */

  /**
   * Sanitizes a URL and ensures relative paths are root-absolute.
   * @param {string} url Raw URL.
   * @return {string} Root-absolute or safe protocol URL.
   */
  function rootAbsLink(url) {
    var s = safeLinkUrl(url);
    if (!s) return "";
    if (/^(?:[a-z]+:|\/|#)/i.test(s)) return s;
    return "/" + s.replace(/^(?:\.\.\/)+/, "").replace(/^\.\//, "");
  }

  /* ---------- shared: Markdown renderer for journal post text ----------
     ONE implementation, in assets/js/markdown.js, shared with the build:
     scripts/build-site-data.js renders every post into its own static page
     at /journal/<slug>.html through the same file, so the two can never
     drift. journal.html loads it as a plain <script> before this one (it
     publishes window.YL_MARKDOWN); in Node (the unit tests) it is
     require()d. See that file for what the renderer does and does not
     support, and why it is not a vendored library. */

  /**
   * Resolves the singleton Markdown parsing module from window or CommonJS.
   * @return {?Object} Markdown module exporting renderMarkdown, or null.
   */
  function markdownModule() {
    if (window.YL_MARKDOWN) return window.YL_MARKDOWN;
    if (typeof module !== "undefined" && module.exports && typeof require === "function") {
      return require("./markdown.js");
    }
    return null;
  }

  /**
   * Renders Markdown text to HTML safely via markdown.js or paragraph fallback.
   * @param {?string} text Raw markdown input.
   * @return {string} HTML output.
   */
  function renderMarkdown(text) {
    var md = markdownModule();
    if (md) return md.renderMarkdown(text);
    /* A page that loads this file without markdown.js (only journal.html
       ships it) renders the post as the plain, escaped paragraphs every post
       was before the editor grew a formatting toolbar. Escaping is the part
       that must never be skipped; the formatting is the part that can be. */
    if (text == null) return "";
    return String(text)
      .replace(/\r\n?/g, "\n")
      .split("\n\n")
      .map((p) => {
        return "<p>" + attrEsc(p) + "</p>";
      })
      .join("");
  }

  /* ---------- shared: horizontal swipe gesture ----------
     Both the product lightbox and the events carousel wired up their own
     near-identical touchstart/touchend handlers with the same 50px
     threshold. Centralize it here so there's one implementation to reason
     about; each caller just supplies what a left/right swipe should do. */
  var SWIPE_THRESHOLD_PX = 50;
  function attachSwipe(el, onSwipeLeft, onSwipeRight) {
    if (!el) return;
    var startX = 0;
    el.addEventListener(
      "touchstart",
      (e) => {
        startX = e.changedTouches[0].screenX;
      },
      { passive: true }
    );
    el.addEventListener(
      "touchend",
      (e) => {
        var diff = e.changedTouches[0].screenX - startX;
        if (Math.abs(diff) <= SWIPE_THRESHOLD_PX) return;
        if (diff < 0) onSwipeLeft();
        else onSwipeRight();
      },
      { passive: true }
    );
  }

  /* ---------- Product Card & Live Inventory Helpers (assets/js/product-card-helpers.js) ---------- */
  var LOW_STOCK_THRESHOLD = 5;
  var LIVE_INVENTORY_URL = "/api/inventory";
  var stockListeners = (typeof window !== "undefined" && window.__ylStockListeners) || [];
  if (typeof window !== "undefined") window.__ylStockListeners = stockListeners;

  var cardHelpers = null;
  function getCardHelpers() {
    if (!cardHelpers) {
      cardHelpers =
        (typeof window !== "undefined" && window.YL_CARD_HELPERS) ||
        (cjsReq && cjsReq("./product-card-helpers.js")) ||
        null;
    }
    return cardHelpers;
  }
  function ensureCardHelpers() {
    var ch = getCardHelpers();
    if (ch) return Promise.resolve(ch);
    return loadLazyModule("product-card-helpers", "YL_CARD_HELPERS").then(function (mod) {
      cardHelpers = mod || (typeof window !== "undefined" && window.YL_CARD_HELPERS) || null;
      return cardHelpers;
    });
  }
  var chFn =
    (k) =>
    (...a) =>
      getCardHelpers()?.[k]?.(...a);

  var pictureHTML = chFn("pictureHTML");
  var imgItemSrc = chFn("imgItemSrc");
  var imgItemAlt = chFn("imgItemAlt");
  var findVariantOption = chFn("findVariantOption");
  var addToCartHTML = chFn("addToCartHTML");
  var cardFlagHTML = chFn("cardFlagHTML");
  var stockBadgeHTML = chFn("stockBadgeHTML");
  var sizeStockLeft = chFn("sizeStockLeft");
  var sizeStockBadgeHTML = chFn("sizeStockBadgeHTML");
  var lowStockBadgeHTML = chFn("lowStockBadgeHTML");
  function setTpl(el, english, key, vars) {
    el.textContent = english;
    if (key) {
      el.setAttribute("data-i18n-tpl", key);
      el.setAttribute("data-i18n-vars", JSON.stringify(vars));
    } else {
      el.removeAttribute("data-i18n-tpl");
    }
    el.__ylOriginalText = undefined;
    var tx = typeof window !== "undefined" && window.YL_TRANSLATOR;
    if (key && tx && typeof tx.translateNode === "function") {
      tx.translateNode(el, tx.getCurrentLanguage());
    }
  }
  var applyLiveInventory = chFn("applyLiveInventory");
  var applyLiveOptionCounts = chFn("applyLiveOptionCounts");
  var isVariantElSoldOut = chFn("isVariantElSoldOut");
  var markOptionSoldOut = chFn("markOptionSoldOut");
  var liveStockEnabled = chFn("liveStockEnabled");
  var readLiveSnapshot = chFn("readLiveSnapshot");
  var writeLiveSnapshot = chFn("writeLiveSnapshot");
  var tellStockChanged = chFn("tellStockChanged");
  var fetchLiveInventory = chFn("fetchLiveInventory");
  var lowestBuyablePrice = chFn("lowestBuyablePrice");
  var pricePrefixFrom = chFn("pricePrefixFrom");
  var priceFromHTML = chFn("priceFromHTML");
  var priceHTML = chFn("priceHTML");
  var cardDisplayPrice = chFn("cardDisplayPrice");
  var cardPriceHTML = chFn("cardPriceHTML");
  var variantSelectHTML = chFn("variantSelectHTML");

  /* On catalog pages product-card-helpers.js is deferred before products-data.js,
     so apply any remembered live-stock snapshot now that YL_PRODUCTS is ready.
     On non-catalog pages, lazy-load it when a snapshot exists or YL_REFRESH_STOCK runs. */
  if (typeof window !== "undefined") {
    var existingCardHelpers = getCardHelpers();
    if (existingCardHelpers) {
      if (typeof existingCardHelpers.applyRememberedStock === "function") {
        existingCardHelpers.applyRememberedStock();
      }
    } else {
      try {
        if (localStorage.getItem("yl_live_stock")) {
          ensureCardHelpers().catch(function () {});
        }
      } catch {
        /* storage unavailable */
      }
      if (!window.YL_REFRESH_STOCK) {
        window.YL_REFRESH_STOCK = function () {
          ensureCardHelpers()
            .then(function (ch) {
              if (ch && ch.refreshStock) ch.refreshStock();
            })
            .catch(function () {});
        };
      }
      if (!window.YL_APPLY_LIVE_SNAPSHOT) {
        window.YL_APPLY_LIVE_SNAPSHOT = function (data) {
          var ch = getCardHelpers();
          if (ch && typeof ch.applyRememberedStock === "function") {
            return ch.applyRememberedStock(data);
          }
          try {
            if (localStorage.getItem("yl_live_stock")) {
              ensureCardHelpers()
                .then(function (loaded) {
                  if (loaded && typeof loaded.applyRememberedStock === "function") {
                    loaded.applyRememberedStock(data);
                  }
                })
                .catch(function () {});
            }
          } catch {
            /* storage unavailable */
          }
          return [];
        };
      }
    }
  }

  /* ---------- Wishlist Shim (full engine lazy-loaded from assets/js/wishlist-core.js) ---------- */
  var wishlistCore = null;
  function readWishRaw() {
    try {
      var r = JSON.parse(localStorage.getItem(WISH_KEY) || "[]");
      return Array.isArray(r) ? r : [];
    } catch {
      return [];
    }
  }
  function syncWishBadgeShim(count) {
    var badge = byId("wishCount");
    if (badge) badge.textContent = count > 0 ? String(count) : "";
    var toggle = byId("wishToggle");
    if (toggle) {
      var base = toggle.getAttribute("data-base-aria-label") || "Open your saved items";
      toggle.setAttribute("aria-label", count > 0 ? base + ", " + count : base);
    }
  }
  function normWishListShim(raw) {
    return raw
      .map((x) =>
        typeof x === "string"
          ? { id: x.trim(), variantLabel: "" }
          : x && typeof x === "object" && typeof x.id === "string"
            ? { id: x.id.trim(), variantLabel: String(x.variantLabel || "").trim() }
            : null
      )
      .filter((x) => x && x.id);
  }
  function getWishlist() {
    return wishlistCore ? wishlistCore.getWishlist() : normWishListShim(readWishRaw());
  }
  function saveWishlist(list) {
    if (wishlistCore) return wishlistCore.saveWishlist(list);
    var norm = normWishListShim(Array.isArray(list) ? list : []);
    try {
      localStorage.setItem(WISH_KEY, JSON.stringify(norm));
    } catch {
      /* ignore */
    }
    syncWishBadgeShim(norm.length);
  }
  function isWished(id, v) {
    if (wishlistCore) return wishlistCore.isWished(id, v);
    var cv = String(v || "").trim();
    return getWishlist().some((e) => e.id === id && (e.variantLabel === cv || !e.variantLabel));
  }
  function addWish(id, v) {
    if (wishlistCore) return wishlistCore.addWish(id, v);
    var cid = String(id || "").trim();
    if (!cid) return false;
    var cv = String(v || "").trim();
    var list = getWishlist();
    if (list.some((e) => e.id === cid && e.variantLabel === cv)) return false;
    list.push({ id: cid, variantLabel: cv });
    saveWishlist(list);
    ensureWishlistDrawerLoaded().catch(function () {});
    return true;
  }
  function removeWish(id, v) {
    if (wishlistCore) return wishlistCore.removeWish(id, v);
    var cid = String(id || "").trim();
    if (!cid) return false;
    var cv = String(v || "").trim();
    var list = getWishlist();
    var next = list.filter((e) => !(e.id === cid && (!cv || e.variantLabel === cv)));
    if (next.length === list.length) return false;
    saveWishlist(next);
    ensureWishlistDrawerLoaded().catch(function () {});
    return true;
  }
  function toggleWish(id, v) {
    if (wishlistCore) return wishlistCore.toggleWish(id, v);
    ensureWishlistDrawerLoaded()
      .then(function () {
        if (wishlistCore) wishlistCore.toggleWish(id, v);
      })
      .catch(function () {
        lazyLoadFail("update your saved items");
      });
  }
  function syncWishButtons(id) {
    if (wishlistCore) wishlistCore.syncWishButtons(id);
  }
  function updateWishBadge() {
    if (wishlistCore) wishlistCore.updateWishBadge();
    else syncWishBadgeShim(readWishRaw().length);
  }
  function wishKey(id, v) {
    return wishlistCore
      ? wishlistCore.wishKey(id, v)
      : String(id || "") + "\u0000" + String(v || "");
  }
  function normalizeWishlist(list) {
    return wishlistCore ? wishlistCore.normalizeWishlist(list) : normWishListShim(list || []);
  }
  function getActiveVariantForWishBtn(btn) {
    return wishlistCore ? wishlistCore.getActiveVariantForWishBtn(btn) : "";
  }

  window.YL_WISHLIST = {
    getWishlist: getWishlist,
    isWished: isWished,
    add: addWish,
    remove: removeWish
  };

  /* Cross-tab state synchronization for Wishlist, Recently Viewed & Theme */
  window.addEventListener("storage", (e) => {
    if (e.key === WISH_KEY) {
      if (wishlistCore) {
        wishlistCore.onStorageChange();
      } else {
        var raw = readWishRaw();
        syncWishBadgeShim(raw.length);
        if (raw.length && qs(".wish-btn")) {
          ensureWishlistDrawerLoaded().catch(function () {});
        }
      }
    } else if (e.key === "yl-recently-viewed" && browsingExtras) {
      browsingExtras._reset();
      getRecentlyViewed();
      renderRecentlyViewedCarousel();
    } else if (e.key === "yl-theme" && (e.newValue === "dark" || e.newValue === "light")) {
      applyTheme(e.newValue);
    }
  });

  function initWishNavButton() {
    if (wishlistCore) return wishlistCore.initWishNavButton();
    var navCta = qs(".nav-cta");
    if (!navCta || byId("wishToggle")) return;
    var btn = document.createElement("button");
    btn.className = "wish-toggle";
    btn.id = "wishToggle";
    btn.type = "button";
    btn.setAttribute("aria-label", "Open your saved items");
    btn.setAttribute("data-base-aria-label", "Open your saved items");
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-controls", "wishDrawer");
    btn.innerHTML = wishHeartSVG + '<span class="badge" id="wishCount" aria-live="polite"></span>';
    navCta.insertBefore(btn, navCta.firstChild);
    btn.addEventListener("click", openWishDrawer);
    syncWishBadgeShim(readWishRaw().length);
  }
  var DIALOG_FOCUSABLE_SELECTOR =
    'button:not(:disabled), a[href], input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not(:disabled)';

  function trapDialogTabFocus(e, container, opts) {
    a11y?.trapDialogTabFocus?.(e, container, DIALOG_FOCUSABLE_SELECTOR, opts);
  }

  function bootMod(globalKey, cjsPath, deps) {
    var make = (typeof window !== "undefined" && window[globalKey]) || (cjsReq && cjsReq(cjsPath));
    return typeof make === "function" ? make(deps) : null;
  }

  var _sharedDeps = null;
  function getSharedDeps(extra) {
    if (!_sharedDeps) {
      _sharedDeps = {
        EAGER_CARD_COUNT,
        LIVE_INVENTORY_URL,
        LOW_STOCK_THRESHOLD,
        MAX_REVIEW_PHOTOS,
        SPANISH_SEARCH_ALIASES,
        _S,
        a11y,
        addToCartHTML,
        addWish,
        applyLiveInventory,
        applyLiveOptionCounts,
        attachSwipe,
        attrEsc,
        bundleMembersAvailable,
        bundlePriceFor,
        bundleVariantMembers,
        byId,
        callFetchWithTimeoutJson,
        cardDefaultOption,
        cardDisplayPrice,
        cardFlagHTML,
        cardHasPicker,
        cardPriceHTML,
        cardUtils,
        cjsReq,
        classifyWorkshopTicket,
        closeWishDrawer,
        compareAscii,
        cssAttrEsc,
        damerauLevenshtein,
        dismissWelcomePill,
        ensureCardHelpers,
        ensureCss,
        ensureGlobalSearchLoaded,
        ensureMedicalQueryRouterLoaded,
        ensureProductDetailsLoaded,
        ensureProductsDataLoaded,
        ensureSearchIndexLoaded,
        ensureShopSearchUiLoaded,
        escapeRegExp,
        eventDateLabelWithTime,
        eventEndMs,
        eventIsOver,
        eventStartMs,
        fetchLiveInventory,
        findVariantOption,
        focusElementFallback,
        formatMoney,
        getActiveVariantForWishBtn,
        getCompareIds,
        getDispatchBadgeHTML,
        getEasternOffsetForDate,
        getHdrBottom: function () {
          return hdrBottom;
        },
        getIndividualProductMap,
        getLoyaltyConfig,
        getProdFrom,
        getProductMap,
        getShopBundles,
        getShopFilters,
        getShopToolsDeps,
        getVolumePricingRules,
        getWishlist,
        hasMedicalQueryRouter: function () {
          return !!medicalQueryRouter;
        },
        hasProductCompare: function () {
          return !!productCompare;
        },
        i18nTplAttr,
        i18nTr,
        i18nVarsAttr,
        imgItemAlt,
        imgItemSrc,
        isInCompare,
        isNewsletterSubscribed,
        isSoldOutProduct,
        isVariantElSoldOut,
        isWelcomePillDismissed,
        isWelcomePillSuppressedPath,
        isWished,
        labelEndClock,
        labelStartClock,
        lazyLoadFail,
        liveStockEnabled,
        loadA11yModal,
        loadLazyModule,
        loadLazyStylesheet,
        loadScentAlts,
        lowStockBadgeHTML,
        lowestBuyablePrice,
        loyaltyPointsForPrice,
        markOptionSoldOut,
        markReveal,
        matchVolumeRule,
        medicalQueryRoute,
        medicalQueryTerms,
        normalizeSearchDiacritics,
        normalizeWishlist,
        notifyLazyLoadError,
        onLang: function (fn) {
          if (typeof document !== "undefined") document.addEventListener("yl-language-changed", fn);
        },
        onStockChange: function (listener) {
          stockListeners.push(listener);
        },
        pictureHTML,
        priceFromHTML,
        priceHTML,
        pricePrefixFrom,
        qs,
        qsa,
        quizVibeShopConcern,
        readLiveSnapshot,
        renderMedicalNote,
        replaceSpanishSearchPhrases,
        resetFormTurnstile,
        rootAbsImage,
        rootAbsLink,
        safeImageSrc,
        safeLinkUrl,
        safeUrl,
        saveWishlist,
        scheduleHeaderBottom,
        setMedicalNoindex,
        setTpl,
        showFormFallback,
        siteFlagEnabled,
        sizeStockBadgeHTML,
        sizeStockLeft,
        stockBadgeHTML,
        stockListeners,
        submitNewsletterForm,
        syncWishButtons,
        tellStockChanged,
        todayInEastern,
        toggleWish,
        tr,
        trapDialogTabFocus,
        updateAnnouncementCrowding,
        updateWishBadge,
        utils,
        variantAttrs,
        variantSelectHTML,
        waitForFormTurnstile,
        watchHeaderBottom,
        wireReveal,
        wishHeartSVG,
        wishKey,
        writeLiveSnapshot
      };
    }
    return extra ? Object.assign({}, _sharedDeps, extra) : _sharedDeps;
  }

  /* ---------- Wishlist core + drawer (lazy-loaded wishlist-core.js & wishlist-drawer.js) ---------- */
  var wishlistDrawer = null;
  function ensureWishlistCoreInstance(fn) {
    if (!wishlistCore && typeof fn === "function") {
      wishlistCore = fn({
        WISH_KEY,
        wishHeartSVG,
        byId,
        qs,
        qsa,
        cssAttrEsc,
        getProductMap,
        cardDefaultOption,
        openWishDrawer,
        renderWishDrawer,
        clearWishUndoState: function () {
          if (wishlistDrawer) wishlistDrawer.clearWishUndoState();
        }
      });
      wishlistCore.updateWishBadge();
      wishlistCore.syncWishButtons();
    }
    return wishlistCore;
  }
  function ensureWishlistDrawerInstance(fn) {
    if (!wishlistDrawer && typeof fn === "function") {
      wishlistDrawer = fn(getSharedDeps());
    }
    return wishlistDrawer;
  }
  if (typeof window !== "undefined" && window.YL_WISHLIST_CORE) {
    ensureWishlistCoreInstance(window.YL_WISHLIST_CORE);
  } else if (cjsReq) {
    ensureWishlistCoreInstance(cjsReq("./wishlist-core.js"));
  }
  if (typeof window !== "undefined" && window.YL_WISHLIST_DRAWER) {
    ensureWishlistDrawerInstance(window.YL_WISHLIST_DRAWER);
  } else if (cjsReq) {
    ensureWishlistDrawerInstance(cjsReq("./wishlist-drawer.js"));
  }
  function ensureWishlistDrawerLoaded() {
    if (wishlistDrawer && wishlistCore) {
      return ensureProductsDataLoaded()
        .catch(function () {
          return null;
        })
        .then(function () {
          return wishlistDrawer;
        });
    }
    return Promise.all([
      loadLazyModule("wishlist-core", "YL_WISHLIST_CORE"),
      loadLazyModule("wishlist-drawer", "YL_WISHLIST_DRAWER"),
      loadA11yModal(),
      loadLazyStylesheet("wishlist-drawer"),
      ensureCardHelpers(),
      ensureProductsDataLoaded().catch(function () {
        return null;
      })
    ]).then(function (res) {
      ensureWishlistCoreInstance(res[0]);
      return ensureWishlistDrawerInstance(res[1]);
    });
  }
  function hydrateSharedWishlist() {
    if (wishlistDrawer) return wishlistDrawer.hydrateSharedWishlist();
    var s = typeof window !== "undefined" && window.location && window.location.search;
    if (!s || !s.includes("wishlist=")) return false;
    try {
      if (!new URLSearchParams(s).get("wishlist")) return false;
    } catch {
      return false;
    }
    ensureWishlistDrawerLoaded()
      .then(function (mod) {
        if (mod) mod.hydrateSharedWishlist();
      })
      .catch(function () {
        lazyLoadFail("open the shared wishlist");
      });
    return true;
  }
  var pendingWishOpenId = 0;
  function openWishDrawer(onOpened) {
    if (wishlistDrawer && wishlistCore) {
      wishlistDrawer.openWishDrawer();
      if (typeof onOpened === "function") onOpened();
      return;
    }
    var reqId = ++pendingWishOpenId;
    ensureWishlistDrawerLoaded()
      .then(function (mod) {
        if (!mod || reqId !== pendingWishOpenId) return;
        mod.openWishDrawer();
        if (typeof onOpened === "function") onOpened();
      })
      .catch(function () {
        if (reqId !== pendingWishOpenId) return;
        lazyLoadFail("open your saved items");
      });
  }
  function closeWishDrawer() {
    pendingWishOpenId++;
    if (wishlistDrawer) wishlistDrawer.closeWishDrawer();
  }
  function renderWishDrawer() {
    if (wishlistDrawer) wishlistDrawer.renderWishDrawer();
  }

  document.addEventListener("click", (e) => {
    var navBtn = e.target.closest(".wish-nav-btn");
    if (navBtn) {
      e.preventDefault();
      openWishDrawer();
      return;
    }
    var btn = e.target.closest(".wish-btn");
    if (btn) {
      e.preventDefault();
      if (wishlistCore) {
        wishlistCore.toggleWish(
          btn.getAttribute("data-id"),
          wishlistCore.getActiveVariantForWishBtn(btn)
        );
      } else {
        ensureWishlistDrawerLoaded()
          .then(function () {
            if (wishlistCore) {
              wishlistCore.toggleWish(
                btn.getAttribute("data-id"),
                wishlistCore.getActiveVariantForWishBtn(btn)
              );
            }
          })
          .catch(function () {
            lazyLoadFail("update your saved items");
          });
      }
    }
  });
  initWishNavButton();
  if (wishlistCore) {
    syncWishButtons();
  } else if (readWishRaw().length && qs(".wish-btn")) {
    ensureWishlistDrawerLoaded().catch(function () {});
  }
  hydrateSharedWishlist();

  /* ---------- Photo Lightbox Modal (lazy-loaded from assets/js/lightbox.js) ---------- */
  var lightboxCtrl = null;
  var lightboxOpenSeq = 0;
  window.openLightbox = function (images, startSrc, productId, alts, dialogLabel) {
    if (!images || !images.length) return;
    var opener = document.activeElement;
    var openSeq = ++lightboxOpenSeq;
    var cssReady = loadLazyStylesheet("lightbox").catch(function () {});
    if (lightboxCtrl) {
      cssReady.then(function () {
        if (openSeq === lightboxOpenSeq) {
          lightboxCtrl.open(images, startSrc, productId, alts, dialogLabel, opener);
        }
      });
      return;
    }
    var cardHelpersReady = window.YL_IMAGES
      ? ensureCardHelpers().catch(function () {
          return null;
        })
      : Promise.resolve(null);
    Promise.all([
      loadLazyModule("lightbox", "YL_LIGHTBOX"),
      loadA11yModal(),
      cssReady,
      cardHelpersReady
    ])
      .then(function (res) {
        var fn = res[0];
        if (!lightboxCtrl && typeof fn === "function") {
          lightboxCtrl = fn(
            getSharedDeps({
              pictureHTML: getCardHelpers() ? pictureHTML : null,
              onClose: function () {
                lightboxOpenSeq++;
              }
            })
          );
        }
        if (lightboxCtrl && openSeq === lightboxOpenSeq) {
          lightboxCtrl.open(images, startSrc, productId, alts, dialogLabel, opener);
        }
      })
      .catch(function () {
        if (openSeq === lightboxOpenSeq) lazyLoadFail("open photo viewer");
      });
  };

  /* The box builder is in assets/js/shop-tools.js (lazy-loaded on shop.html via
     assets/js/shop-tools-bootstrap.js); the Apothecary Quiz bootstrap is in
     assets/js/shop-quiz-bootstrap.js (shop.html). */
  var shopToolsDeps = null;
  function getShopToolsDeps() {
    if (!shopToolsDeps) {
      shopToolsDeps = getSharedDeps({
        quizParamName: function (q, idx) {
          return shopQuizBootstrap
            ? shopQuizBootstrap.quizParamName(q, idx)
            : (q && q.name) || "quiz-" + ((q && q.id) || "step" + (idx + 1));
        }
      });
    }
    return shopToolsDeps;
  }
  var shopToolsBootstrap = bootMod(
    "YL_SHOP_TOOLS_BOOTSTRAP",
    "./shop-tools-bootstrap.js",
    getSharedDeps()
  );
  if (shopToolsBootstrap) shopToolsBootstrap.initCustomBoxLazy();

  function loadScentAlts() {
    return Promise.all([
      loadLazyModule("scent-alternatives", "YL_SCENT_ALTS"),
      ensureProductDetailsLoaded().catch(function () {
        return null;
      })
    ]).then(function (res) {
      return res[0] || null;
    });
  }

  /* ---------- Restock / Launch Alert Modal (lazy-loaded assets/js/restock-modal.js) ---------- */
  var restockModal = null;
  var pendingRestockReqId = 0;
  if (byId("restock-alert-modal")) {
    document.addEventListener("click", function (e) {
      var toggle = e.target?.closest?.(".yl-notify-toggle");
      if (!toggle) return;
      e.preventDefault();
      var productId = toggle.getAttribute("data-notify-for");
      if (!productId) return;
      var variant = toggle.getAttribute("data-notify-variant") || "";
      var fallback = {
        name: toggle.getAttribute("data-notify-name") || "",
        image: toggle.getAttribute("data-notify-image") || ""
      };
      var opener = document.activeElement || toggle;
      if (restockModal) {
        restockModal.open(productId, variant, fallback, opener);
        return;
      }
      var reqId = ++pendingRestockReqId;
      Promise.all([
        loadLazyModule("restock-modal", "YL_RESTOCK_MODAL"),
        loadA11yModal(),
        loadLazyStylesheet("restock-modal").catch(function () {})
      ])
        .then(function (res) {
          var fn = res[0];
          if (!restockModal && typeof fn === "function") {
            restockModal = fn(getSharedDeps());
          }
          if (restockModal && reqId === pendingRestockReqId) {
            restockModal.open(productId, variant, fallback, opener);
          }
        })
        .catch(function () {
          if (reqId === pendingRestockReqId) lazyLoadFail("open restock alerts");
        });
    });
  }

  /* ---------- Conversion tracking (custom events) ----------
     Analytics only sees pageviews out of the box -- with no event
     tracking, there's no way to tell "people are visiting" from "people
     actually want to buy something." This fires a lightweight custom
     event on every Add to Cart click with the product name as a prop,
     so the real, once-deployed dashboard can show which products people
     are actually trying to buy, not just which pages get looked at.
     window.plausible here is the analytics adapter defined at the top of
     this file (it forwards to Umami's umami.track); it always exists, and
     guarded here since it won't exist at all when testing locally over
     file:// (no network) or for anyone running an ad/tracker blocker --
     either way this must never throw or block the actual add-to-cart. */
  document.addEventListener("click", function (e) {
    var btn = e.target.closest(".yl-add-item");
    if (!btn || typeof window.plausible !== "function") return;
    window.plausible("Add to Cart", {
      props: {
        product: btn.getAttribute("data-item-name") || btn.getAttribute("data-item-id") || "unknown"
      }
    });
  });
  /* ---------- Outbound clicks, installs and dead links ----------
     Three things the shop had no visibility into at all. Each one is a single
     delegated listener or a single browser event, each carries at most one
     property, and each is guarded the same way every other call site here is.
     (Property count matters: Umami Cloud's free tier bills every stored event
     property as an event against the 100K/month allowance.) */

  /* Where people go when they leave. The label is looked up in a fixed map, so
     an outbound link to somewhere unexpected reports "other" rather than
     publishing a URL nobody vetted. */
  var OUTBOUND_DESTINATIONS = {
    "etsy.com": "etsy",
    "www.etsy.com": "etsy",
    "instagram.com": "instagram",
    "www.instagram.com": "instagram",
    "tiktok.com": "tiktok",
    "www.tiktok.com": "tiktok",
    "facebook.com": "facebook",
    "www.facebook.com": "facebook"
  };

  function outboundDestination(href) {
    try {
      var url = new URL(href, window.location.href);
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      if (url.hostname === window.location.hostname) return null;
      return OUTBOUND_DESTINATIONS[url.hostname] || "other";
    } catch {
      return null;
    }
  }

  document.addEventListener("click", function (e) {
    var link = e.target.closest ? e.target.closest("a[href]") : null;
    if (!link || typeof window.plausible !== "function") return;
    var destination = outboundDestination(link.getAttribute("href") || "");
    if (!destination) return;
    window.plausible("Outbound Click", { props: { destination: destination } });
  });

  /* Fired by the browser after the shopper installs the PWA. Nothing prompts
     for the install today; this counts the ones who do it from the browser's
     own menu, which is the only way to find out whether it is worth prompting. */
  if (typeof window.addEventListener === "function") {
    window.addEventListener("appinstalled", () => {
      if (window.plausible) window.plausible("PWA Installed");
    });
  }

  /* A 404 is already a pageview, but a pageview does not say "this was a dead
     link" -- you would have to know 404.html's title to spot one. As its own
     event it can be a Goal, and the path plus the referrer Umami records
     alongside it is exactly what is needed to find the broken link. The path
     only: the query string is scrubbed before anything is sent. */
  if (document.body && document.body.getAttribute("data-yl-page") === "404") {
    if (window.plausible) {
      window.plausible("404", { props: { path: window.location.pathname } });
    }
  }

  /* The one event that actually matters more than "added to cart" is
     "Purchase". That fires from assets/js/thank-you.js (loaded by
     thank-you.html, Stripe's success_url) rather than from here --
     unlike Snipcart's in-page cart.confirmed event, Stripe Checkout is a
     full-page navigation away and back, so there's no in-page event to
     listen for. */

  /* ==================== MEDICAL-QUERY ROUTER (lazy-loaded assets/js/medical-query-router.js) ==================== */
  var medicalQueryRouter = null;
  function ensureMedicalQueryRouterInstance(fn) {
    if (!medicalQueryRouter && typeof fn === "function") {
      medicalQueryRouter = fn({ byId: byId, rootAbsLink: rootAbsLink });
    }
    return medicalQueryRouter;
  }
  if (typeof window !== "undefined" && window.YL_MEDICAL_QUERY_ROUTER) {
    ensureMedicalQueryRouterInstance(window.YL_MEDICAL_QUERY_ROUTER);
  } else if (cjsReq) {
    ensureMedicalQueryRouterInstance(cjsReq("./medical-query-router.js"));
  }
  function ensureMedicalQueryRouterLoaded() {
    if (medicalQueryRouter) return Promise.resolve(medicalQueryRouter);
    return Promise.all([
      loadLazyModule("medical-query-router", "YL_MEDICAL_QUERY_ROUTER"),
      loadLazyStylesheet("medical-note").catch(function () {})
    ])
      .then(function (res) {
        return ensureMedicalQueryRouterInstance(res[0]);
      })
      .catch(function (err) {
        lazyLoadFail("load search helpers");
        throw err;
      });
  }
  function medicalQueryTerms() {
    return medicalQueryRouter ? medicalQueryRouter.medicalQueryTerms() : [];
  }
  function medicalQueryRoute(rawQuery) {
    return medicalQueryRouter ? medicalQueryRouter.medicalQueryRoute(rawQuery) : null;
  }
  function medicalNoteHtml(route) {
    return medicalQueryRouter ? medicalQueryRouter.medicalNoteHtml(route) : "";
  }
  function renderMedicalNote(anchorEl, route, id) {
    return medicalQueryRouter ? medicalQueryRouter.renderMedicalNote(anchorEl, route, id) : null;
  }
  function setMedicalNoindex(source, wanted) {
    if (medicalQueryRouter) medicalQueryRouter.setMedicalNoindex(source, wanted);
  }

  /* ---------- Product-card grid engine (extracted to assets/js/product-card-grid.js) ---------- */
  var productCardGrid = null;
  function getProductCardGrid() {
    if (!productCardGrid) {
      productCardGrid = bootMod("YL_PRODUCT_CARD_GRID", "./product-card-grid.js", getSharedDeps());
    }
    return productCardGrid;
  }
  var pgBoot = getProductCardGrid();
  if (pgBoot) pgBoot.initGrids();

  /* ---------- Bundles / gift sets (shop.html only) ----------
     Real component products at a computed discount -- see products-data.js
     "bundles" array for the full rationale. Each bundle checks out as its
     own single cart line item (id "bundle-<id>"), priced by
     scripts/build-site-data.js from the same real product prices the
     bundle renderer reads, so the on-page math and the checkout price can
     never disagree. */
  /* ---------- Gift-set option pickers (live audit C1) ----------
     A gift set is a single cart line, but its members are real products and
     some of them are sold in sizes, scents or blends. The set used to check
     out with no variant field at all: $45 was taken for a Pride Set and the
     shop never learned the tee size or the oil scent. The members that need
     a choice are derived from the bundle's productIds at RENDER time -- the
     bundle records in products.json still only list ids -- and the same
     derivation runs server-side in workers/checkout.js, which rejects an
     unknown or sold-out choice before Stripe is ever called. */
  function getProdFrom(id, src, pMap) {
    return src?.get ? src.get(id) : src?.[id] || pMap.get(id);
  }

  function bundleVariantMembers(bundle, productsById) {
    if (!Array.isArray(bundle?.productIds)) return [];
    var pMap = getProductMap();
    return bundle.productIds.reduce(function (members, id) {
      var p = getProdFrom(id, productsById, pMap);
      if (p?.variants?.options?.length) {
        members.push({
          productId: id,
          product: p,
          variantName: p.variants.name || "Option",
          options: p.variants.options
        });
      }
      return members;
    }, []);
  }

  /* ---------- Shop bundles engine (extracted to assets/js/shop-bundles.js) ---------- */
  var shopBundles;
  function getShopBundles() {
    if (!shopBundles) {
      shopBundles = bootMod("YL_SHOP_BUNDLES", "./shop-bundles.js", getSharedDeps());
      if (shopBundles) shopBundles.initShopBundles();
    }
    return shopBundles;
  }
  getShopBundles();

  function getDispatchBadgeHTML(p) {
    var site = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
    if (site.enableDispatchCountdown === false) return "";
    if (p.id === "yallternative-gift-card" || p.comingSoon) return "";

    /* The same answer the cart drawer gives (assets/js/dispatch.js). */
    var dispatch = window.YL_DISPATCH;
    if (!dispatch && typeof module !== "undefined" && module.exports) {
      dispatch = require("./dispatch.js");
    }
    if (!dispatch) return "";
    var status = dispatch.status();
    var zapIcon = '<svg class="yl-icon" width="13" height="13" ' + _S.a + ">" + _S.bolt + "</svg>";
    var text = status.shipsToday
      ? "Order within " + status.hoursRemaining + "h " + status.minutesRemaining + "m to ship today"
      : "Ships " +
        status.nextDispatchDayLabel.replace("Tomorrow", "tomorrow") +
        " · Order by " +
        status.cutoffLabel;

    return (
      '<div class="dispatch-badge-wrap">' +
      '<span class="dispatch-badge">' +
      zapIcon +
      " " +
      attrEsc(text) +
      "</span>" +
      "</div>"
    );
  }

  /* ---------- Customer Reviews Engine (extracted to assets/js/reviews-engine.js) ---------- */
  document.addEventListener("click", function (e) {
    var btn =
      e.target && typeof e.target.closest === "function"
        ? e.target.closest(".review-photo-btn")
        : null;
    if (!btn || typeof window.openLightbox !== "function") return;
    var group = btn.closest(".review-photos");
    if (!group) return;
    var btns = group.querySelectorAll(".review-photo-btn");
    var srcs = [];
    var alts = [];
    for (var i = 0; i < btns.length; i++) {
      var src = btns[i].getAttribute("data-photo-src");
      if (src) {
        srcs.push(src);
        var img = btns[i].querySelector("img");
        alts.push((img && img.getAttribute("alt")) || btns[i].getAttribute("aria-label") || "");
      }
    }
    var startSrc = btn.getAttribute("data-photo-src") || srcs[0];
    if (srcs.length) {
      window.openLightbox(srcs, startSrc, null, alts, "Customer review photo viewer");
    }
  });

  var reviewsEngine = bootMod("YL_REVIEWS_ENGINE", "./reviews-engine.js", getSharedDeps());
  if (reviewsEngine) reviewsEngine.initReviewsEngine();
  else {
    var pdpReviewsBootstrap = bootMod(
      "YL_PDP_REVIEWS_BOOTSTRAP",
      "./pdp-reviews-bootstrap.js",
      getSharedDeps()
    );
    if (pdpReviewsBootstrap) pdpReviewsBootstrap.initPdpReviewsLazy();
  }

  /* ---------- Milestone 6: Dedicated Order Status Page Controller ----------
     Extracted to assets/js/order-status.js (loaded only by orders.html). */
  var orderStatus = bootMod("YL_ORDER_STATUS", "./order-status.js", getSharedDeps());
  if (orderStatus) orderStatus.initOrderStatusPage();

  /* ---------- Events & workshops engine (extracted to assets/js/events-engine.js) ---------- */
  var eventsEngine = bootMod("YL_EVENTS_ENGINE", "./events-engine.js", getSharedDeps());
  if (eventsEngine) eventsEngine.initEventsPage();
  function markReveal(container) {
    wireReveal(container);
  }

  /**
   * Maps a `?vibe=` value that is one of the quiz's FIRST question's answer
   * keys (gothic-calm, ritual-rest, ...) onto the shop concern that answer
   * names in `shopConcern`. Only the first question: it is the one the CMS
   * offers the field on, and a later question's answer key must never
   * redirect a link it happens to share a spelling with.
   * @param {?string} vibe The raw `vibe` query parameter.
   * @param {?Object} quiz window.YL_CONTENT.quiz.
   * @return {string} The concern id, or "" when the value is not such an
   *     answer or the answer names no shelf.
   */
  function quizVibeShopConcern(vibe, quiz) {
    if (!vibe || !quiz || !Array.isArray(quiz.questions)) return "";
    var first = quiz.questions[0];
    var opts = first && Array.isArray(first.options) ? first.options : [];
    for (var i = 0; i < opts.length; i++) {
      if (opts[i] && opts[i].value === vibe) {
        return typeof opts[i].shopConcern === "string" ? opts[i].shopConcern : "";
      }
    }
    return "";
  }

  /* ---------- Shop filters & market pickup deep link (extracted to assets/js/shop-filters.js) ---------- */
  var shopFilters = null;
  function getShopFilters() {
    if (shopFilters) return shopFilters;
    var sb = getShopBundles();
    var pg = getProductCardGrid();
    shopFilters = bootMod(
      "YL_SHOP_FILTERS",
      "./shop-filters.js",
      getSharedDeps({
        bundleBasePrice: sb ? sb.bundleBasePrice : undefined,
        bundlesHTML: sb ? sb.bundlesHTML : undefined,
        canHydrateStaticCards: pg ? pg.canHydrateStaticCards : undefined,
        cardHTML: pg ? pg.cardHTML : undefined,
        directStaticCards: pg ? pg.directStaticCards : undefined,
        ensureShopSearchEngineLoaded: ensureShopSearchEngineLoaded,
        getShopSearchEngine: function () {
          if (!shopSearchEngine && typeof window !== "undefined" && window.YL_SHOP_SEARCH_ENGINE) {
            ensureShopSearchEngineInstance(window.YL_SHOP_SEARCH_ENGINE);
          }
          return shopSearchEngine;
        },
        filterBundlesList: sb ? sb.filterBundlesList : undefined,
        getShopSearchUi: function () {
          return searchBootstrap ? searchBootstrap.getShopSearchUi() : null;
        },
        hasGlobalSearch: function () {
          return !!(searchBootstrap && searchBootstrap.getGlobalSearch());
        },
        hydrateStaticCards: pg ? pg.hydrateStaticCards : undefined,
        matchList: sb ? sb.matchList : undefined,
        productMatchesPrice: sb ? sb.productMatchesPrice : undefined,
        renderBundles: sb ? sb.renderBundles : undefined,
        renderCards: pg ? pg.renderCards : undefined,
        sortProducts: pg ? pg.sortProducts : undefined
      })
    );
    return shopFilters;
  }

  /* A Snipcart-specific "checkout script failed to load" fallback used to
     live here (watching for window.Snipcart, showing an Etsy-link bar if
     it never appeared). Removed as part of the Stripe migration: cart.js
     is a same-origin, first-party script bundled with the rest of the
     site rather than a lazy-loaded third-party CDN script, so that
     specific failure mode no longer applies. Checkout-request failures
     (e.g. the /api/checkout Worker being unreachable) are instead handled
     inline by cart.js's own checkout() -- see its catch block. */

  /* ---------- Announcement bar: CMS announcement & free shipping ---------- */
  /* The ≤1100px CSS rule (see .announcement-bar in styles.css) hides the
     folded-in free-shipping segment based on the COUNTDOWN STRING's measured
     width alone. But the event name and location in that string are CMS
     data -- Savanna can type "Spartanburg Punk Flea Market (Spartanburg,
     SC)" as easily as "Faire" -- so a name/location long enough wraps the
     bar to two lines anywhere from 1101px up to however wide that string
     runs (measured well past 1300px for a long one). No fixed breakpoint can
     guess every future event name, so this measures the ACTUAL rendered bar
     instead: after every countdown update() (and on resize, debounced) it
     compares the bar's full height against `.announcement-content`'s own
     (the badge+timer alone, which does not change when its siblings wrap),
     and adds `is-crowded` -- which hides the same two elements the ≤1100px
     rule does -- the moment the segment would push the bar past one line,
     at ANY width. The ≤1100px rule stays as the floor for browsers without
     JS or before this first runs. */
  function onRaf(fn) {
    return window.requestAnimationFrame ? window.requestAnimationFrame(fn) : (fn(), 0);
  }
  function entryH(entries, el) {
    var e = entries && entries[0];
    var b = e && e.borderBoxSize;
    b = Array.isArray(b) ? b[0] : b;
    var h =
      (b && b.blockSize) ||
      (e && e.contentRect && e.contentRect.height) ||
      (el && el.offsetHeight) ||
      0;
    return h > 0 ? Math.round(h) : 0;
  }

  var crowdingRaf = 0;
  var lastCrowdingKey = "";
  var cachedSegW = 0;
  var cachedSegN = 0;

  function skipCrowding(bar) {
    return (
      !bar ||
      (bar.classList && bar.classList.contains("is-alternating")) ||
      (window.matchMedia
        ? window.matchMedia("(max-width: 1100px)").matches
        : window.innerWidth <= 1100)
    );
  }

  function updateAnnouncementCrowding() {
    var bar = byId("yl-countdown-ticker");
    if (skipCrowding(bar) || crowdingRaf) return;
    var keyOf = function () {
      return (window.innerWidth || 0) + "|" + (bar.textContent || "");
    };
    if (keyOf() === lastCrowdingKey) return;
    crowdingRaf = onRaf(function () {
      crowdingRaf = 0;
      if (skipCrowding(bar)) return;
      var segs = bar.querySelectorAll(".announcement-segment");
      var contentEl = segs.length && bar.querySelector(".announcement-content");
      var curKey = keyOf();
      if (!contentEl || curKey === lastCrowdingKey) return;
      var cs = window.getComputedStyle && window.getComputedStyle(bar);
      var avail =
        (bar.clientWidth || (bar.getBoundingClientRect && bar.getBoundingClientRect().width) || 0) -
        (cs ? (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0) : 0);
      if (avail <= 0) return;
      lastCrowdingKey = curKey;
      var gap = cs ? parseFloat(cs.columnGap) || parseFloat(cs.gap) || 0 : 0;
      var wasCrowded = bar.classList.contains("is-crowded");
      var cRect = contentEl.getBoundingClientRect();
      var segW = 0;
      var segN = segs.length;
      var wrapped = false;
      if (!wasCrowded) {
        for (var i = 0; i < segN; i++) {
          var r = segs[i].getBoundingClientRect();
          segW += r.width;
          if (r.width > 0 && Math.abs(r.top - cRect.top) > 4) wrapped = true;
        }
        if (segW > 0) {
          cachedSegW = segW;
          cachedSegN = segN;
        }
      } else if (cachedSegW > 0 && cachedSegN === segN) {
        segW = cachedSegW;
      }
      var crowded = wrapped || cRect.width + segW + gap * segN > avail - 4;
      if (crowded !== wasCrowded) bar.classList.toggle("is-crowded", crowded);
    });
  }
  (function () {
    var resizeTimer = null;
    window.addEventListener(
      "resize",
      () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(updateAnnouncementCrowding, 150);
      },
      { passive: true }
    );
  })();

  function flushHeaderBottom() {
    hdrRaf = 0;
    var header = qs(".site-header");
    if (!header) return;
    var cs = window.getComputedStyle && window.getComputedStyle(header);
    var bottom = 0;
    if (!cs) {
      bottom = header.getBoundingClientRect
        ? Math.max(0, Math.round(header.getBoundingClientRect().bottom))
        : 0;
    } else if (cs.position === "sticky" || cs.position === "fixed") {
      var h =
        hdrHint ||
        header.offsetHeight ||
        (header.getBoundingClientRect && header.getBoundingClientRect().height) ||
        0;
      bottom = Math.max(0, Math.round((parseFloat(cs.top) || 0) + h));
    }
    hdrHint = 0;
    if (bottom === hdrBottom) return;
    hdrBottom = bottom;
    hdrListeners.forEach((fn) => {
      fn(bottom);
    });
  }

  function scheduleHeaderBottom(hHint) {
    if (hHint > 0) hdrHint = hHint;
    if (hdrListeners.length && !hdrRaf) hdrRaf = onRaf(flushHeaderBottom);
  }

  function watchHeaderBottom(fn) {
    hdrListeners.push(fn);
    if (hdrBottom >= 0) fn(hdrBottom);
    var header = qs(".site-header");
    if (!header || hdrRO) return;
    if ("ResizeObserver" in window) {
      hdrRO = new ResizeObserver(function (entries) {
        scheduleHeaderBottom(entryH(entries, header));
      });
      hdrRO.observe(header);
    } else {
      scheduleHeaderBottom();
    }
    window.addEventListener("resize", scheduleHeaderBottom, { passive: true });
  }

  var lastAnnH = -1;
  function applyAnnouncementHeight(h) {
    var root = document.documentElement;
    if (!h || h === lastAnnH || !root || !root.style || !root.style.setProperty) return;
    lastAnnH = h;
    root.style.setProperty("--announcement-h", h + "px");
    if (syncOpenNavSheet) syncOpenNavSheet();
    scheduleHeaderBottom();
  }
  function watchAnnouncementHeight(bar) {
    if (!bar) return;
    var sync = function (entries) {
      applyAnnouncementHeight(entryH(entries, bar));
    };
    if ("ResizeObserver" in window) {
      new ResizeObserver(sync).observe(bar);
    } else {
      onRaf(sync);
      window.addEventListener("resize", sync, { passive: true });
    }
  }

  function announcementBar() {
    var siteCfg = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
    var announcement = siteCfg.announcement;
    var seasonal = siteCfg.seasonalNotice;
    var welcomeOffer = siteCfg.welcomeOffer;
    var welcomeAnnouncementLabel = "";
    if (welcomeOffer && welcomeOffer.enabled === true) {
      welcomeAnnouncementLabel =
        typeof welcomeOffer.announcementLabel === "string"
          ? welcomeOffer.announcementLabel.trim()
          : "Get 10% Off";
    }
    var createWelcomeTriggerBtn = function (label) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "announcement-welcome-btn";
      btn.setAttribute("data-welcome-trigger", "announcement");
      btn.setAttribute("aria-haspopup", "dialog");
      btn.textContent = label;
      return btn;
    };

    var seasonalActive = Boolean(
      seasonal &&
      seasonal.enabled &&
      seasonal.showInHeader &&
      seasonal.text &&
      String(seasonal.text).trim()
    );
    var seasonalMessage = seasonalActive ? String(seasonal.text).trim() : "";
    /* Both links are CMS text. rootAbsLink() refuses javascript:/data: and
       friends and returns "", which every branch below renders as plain text
       instead of an anchor. Sanitized once here so the fold-into-ticker path
       and the create-a-bar path cannot drift apart again. */
    var seasonalLink =
      seasonalActive && seasonal.link ? rootAbsLink(String(seasonal.link).trim()) : "";

    var message = "";
    var accent = "default";
    var link = "";

    if (announcement && typeof announcement === "object") {
      if (announcement.enabled === false) {
        if (!seasonalActive) return;
      } else {
        message = (announcement.text && String(announcement.text).trim()) || "";
        accent = (announcement.accent && String(announcement.accent).trim()) || "default";
        link = rootAbsLink((announcement.link && String(announcement.link).trim()) || "");
      }
    }

    if (!message && !seasonalActive) {
      var data = window.YL_PRODUCTS;
      var threshold =
        data && data.shop && data.shop.freeShippingThreshold != null
          ? data.shop.freeShippingThreshold
          : window.YL_CONTENT &&
            window.YL_CONTENT.site &&
            window.YL_CONTENT.site.freeShippingThreshold;
      if (!threshold || threshold <= 0) return;
      /* "or more", not "over": workers/checkout.js waives shipping at
         >= the threshold, so a cart of exactly $40.00 ships free while the
         old wording left that case undefined (audit C, finding L11). */
      message = "Free shipping on orders of " + formatMoney(threshold) + " or more";
    }

    if (!message && !seasonalActive) return;

    var accentClass = accent && accent !== "default" ? " announcement-accent-" + accent : "";

    /* index.html already ships a sticky announcement bar (the #yl-countdown-
       ticker pop-up countdown). When that bar is present, fold this message into
       it as an extra segment instead of creating a rival bar. */
    var existing = byId("yl-countdown-ticker");
    if (existing) {
      if (accent && accent !== "default") {
        existing.classList.add("announcement-accent-" + accent);
      }
      if (seasonalActive) {
        var sSep = document.createElement("span");
        sSep.className = "announcement-sep";
        sSep.setAttribute("aria-hidden", "true");
        var sSeg = document.createElement("span");
        sSeg.className = "announcement-segment announcement-segment-seasonal";
        if (seasonalLink) {
          var sLinkEl = document.createElement("a");
          sLinkEl.href = seasonalLink;
          sLinkEl.textContent = seasonalMessage;
          sSeg.appendChild(sLinkEl);
        } else {
          sSeg.textContent = seasonalMessage;
        }
        if (sSeg.insertBefore) sSeg.insertBefore(sSep, sSeg.firstChild);
        else existing.appendChild(sSep);
        existing.appendChild(sSeg);
      }
      if (message) {
        var sep = document.createElement("span");
        sep.className = "announcement-sep";
        sep.setAttribute("aria-hidden", "true");
        var seg = document.createElement("span");
        seg.className = "announcement-segment";
        if (link) {
          var linkEl = document.createElement("a");
          linkEl.href = link;
          linkEl.textContent = message;
          seg.appendChild(linkEl);
        } else {
          seg.textContent = message;
        }
        /* The separator travels with its segment so a wrap never strands it; a
           minimal test DOM may lack insertBefore, so fall back to the old order. */
        if (seg.insertBefore) seg.insertBefore(sep, seg.firstChild);
        else existing.appendChild(sep);
        existing.appendChild(seg);
      }
      if (welcomeAnnouncementLabel) {
        var wSep = document.createElement("span");
        wSep.className = "announcement-sep";
        wSep.setAttribute("aria-hidden", "true");
        var wSeg = document.createElement("span");
        wSeg.className = "announcement-segment announcement-segment-welcome";
        wSeg.appendChild(createWelcomeTriggerBtn(welcomeAnnouncementLabel));
        if (wSeg.insertBefore) wSeg.insertBefore(wSep, wSeg.firstChild);
        else existing.appendChild(wSep);
        existing.appendChild(wSeg);
      }
      updateAnnouncementCrowding();
      return;
    }

    var bar = document.createElement("div");
    bar.className = "announcement-bar" + accentClass;
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "Site announcement");

    if (seasonalActive && message) {
      var sSpan = document.createElement("span");
      sSpan.className = "announcement-segment announcement-segment-seasonal";
      if (seasonalLink) {
        var sA = document.createElement("a");
        sA.href = seasonalLink;
        sA.textContent = seasonalMessage;
        sSpan.appendChild(sA);
      } else {
        sSpan.textContent = seasonalMessage;
      }
      var sepSpan = document.createElement("span");
      sepSpan.className = "announcement-sep";
      sepSpan.setAttribute("aria-hidden", "true");
      var mSpan = document.createElement("span");
      mSpan.className = "announcement-segment";
      if (link) {
        var mA = document.createElement("a");
        mA.href = link;
        mA.textContent = message;
        mSpan.appendChild(mA);
      } else {
        mSpan.textContent = message;
      }
      bar.appendChild(sSpan);
      bar.appendChild(sepSpan);
      bar.appendChild(mSpan);
    } else if (seasonalActive) {
      bar.classList.add("announcement-seasonal");
      if (seasonalLink) {
        var sLink = document.createElement("a");
        sLink.href = seasonalLink;
        sLink.textContent = seasonalMessage;
        bar.appendChild(sLink);
      } else {
        bar.textContent = seasonalMessage;
      }
    } else if (link) {
      var barLink = document.createElement("a");
      barLink.href = link;
      barLink.textContent = message;
      bar.appendChild(barLink);
    } else {
      bar.textContent = message;
    }

    if (welcomeAnnouncementLabel) {
      var wWrap = document.createElement("span");
      wWrap.className = "announcement-welcome-wrap";
      wWrap.appendChild(createWelcomeTriggerBtn(welcomeAnnouncementLabel));
      bar.appendChild(wWrap);
    }

    var header = qs(".site-header");
    var skip = qs(".skip-link");
    if (header) {
      header.parentNode.insertBefore(bar, header);
    } else if (skip && skip.nextSibling) {
      document.body.insertBefore(bar, skip.nextSibling);
    } else {
      document.body.insertBefore(bar, document.body.firstChild);
    }
  }
  announcementBar();
  watchAnnouncementHeight(qs(".announcement-bar"));

  /* ---------- Welcome 10% Off Floating Teaser Pill + Lazy Modal (assets/js/welcome-pill.js) ---------- */
  var welcomePill = null;
  function ensureWelcomePillInstance(fn) {
    if (!welcomePill && typeof fn === "function") {
      welcomePill = fn(getSharedDeps());
    }
    return welcomePill;
  }
  if (typeof window !== "undefined" && window.YL_WELCOME_PILL) {
    ensureWelcomePillInstance(window.YL_WELCOME_PILL);
  } else if (cjsReq) {
    ensureWelcomePillInstance(cjsReq("./welcome-pill.js"));
  }
  function loadWelcomePill() {
    if (welcomePill) return Promise.resolve(welcomePill);
    return loadLazyModule("welcome-pill", "YL_WELCOME_PILL").then(ensureWelcomePillInstance);
  }
  function initWelcomeOfferPill() {
    if (welcomePill) return welcomePill.initWelcomeOfferPill();
    var welcomeOffer =
      window.YL_CONTENT && window.YL_CONTENT.site && window.YL_CONTENT.site.welcomeOffer;
    if (!welcomeOffer || welcomeOffer.enabled !== true) return null;
    if (isWelcomePillSuppressedPath(window.location && window.location.pathname)) return null;
    if (isNewsletterSubscribed() || isWelcomePillDismissed()) return null;
    var boot = function () {
      Promise.all([loadWelcomePill(), loadLazyStylesheet("welcome-pill").catch(function () {})])
        .then(function (res) {
          if (res[0]) res[0].initWelcomeOfferPill();
        })
        .catch(function () {});
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(boot);
    else setTimeout(boot, 0);
    return null;
  }
  document.addEventListener("click", function (e) {
    var trigger = e.target?.closest?.("[data-welcome-trigger]");
    if (!trigger) return;
    e.preventDefault();
    loadWelcomePill()
      .then(function (mod) {
        if (mod) mod.openWelcomeModal(trigger);
      })
      .catch(function () {
        lazyLoadFail("open the welcome offer");
      });
  });
  initWelcomeOfferPill();

  /* A Snipcart-specific cart-drawer enhancement (injecting a shipping-
     progress bar and a cross-sell suggestion into Snipcart's own DOM via
     a MutationObserver on window.Snipcart.store) used to live here.
     Removed as part of the Stripe migration: assets/js/cart.js now owns
     the entire drawer and implements both of these natively (see its
     its milestone shipping meter (getShippingMilestones / calculateMilestoneStatus) and upsellHTML()), so
     there's no external cart DOM left to observe or inject into. */
  if ("serviceWorker" in navigator) {
    // Show a non-disruptive toast when a new SW version is ready,
    // instead of force-reloading mid-session (which can clear form
    // state and break the visitor's flow).
    //
    // controllerchange also fires on a *first* install: sw.js calls
    // skipWaiting() then clients.claim(), which takes control of the page
    // that just registered it, moving navigator.serviceWorker.controller
    // from null to the new worker. Without this guard every brand-new
    // visitor (and anyone who cleared site data) was told "A new version is
    // available!" seconds after landing, on the version they had just
    // loaded. Only a change away from an existing controller is an update.
    var SW_TOAST_DISMISSED_KEY = "yl_sw_toast_dismissed";
    var hadController = !!navigator.serviceWorker.controller;
    function swToastToken() {
      return (
        (navigator.serviceWorker.controller && navigator.serviceWorker.controller.scriptURL) || "1"
      );
    }
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController) {
        hadController = true;
        return;
      }
      try {
        if (
          window.sessionStorage &&
          window.sessionStorage.getItem(SW_TOAST_DISMISSED_KEY) === swToastToken()
        ) {
          return;
        }
      } catch {
        /* sessionStorage unavailable */
      }
      if (byId("sw-update-toast")) return;
      Promise.resolve(loadLazyStylesheet("sw-toast"))
        .catch(function () {})
        .then(function () {
          var toast = byId("sw-update-toast");
          if (!toast) {
            toast = document.createElement("div");
            toast.id = "sw-update-toast";
            toast.className = "sw-update-toast";
            toast.setAttribute("role", "status");
            toast.setAttribute("aria-live", "polite");
            /* Both buttons used to carry inline click attributes, which the CSP
               blocks outright -- so the only way to dismiss this toast, or to act
               on it, was to reload the page by hand. Wired as listeners now. */
            var toastText = document.createElement("span");
            toastText.textContent = "A new version is available!";
            toast.appendChild(toastText);

            var actions = document.createElement("div");
            actions.className = "sw-update-toast-actions";

            var updateBtn = document.createElement("button");
            updateBtn.type = "button";
            updateBtn.className = "btn btn-sm btn-primary";
            updateBtn.textContent = "Update now";
            updateBtn.addEventListener("click", function () {
              try {
                if (window.sessionStorage) window.sessionStorage.removeItem(SW_TOAST_DISMISSED_KEY);
              } catch {
                /* sessionStorage unavailable */
              }
              /* Umami sends with keepalive:true, so this survives the reload that
                 follows on the very next line -- and the reload is not waiting on
                 it either way. */
              if (window.plausible) window.plausible("App Updated");
              window.location.reload();
            });
            actions.appendChild(updateBtn);

            function dismissSwToast() {
              try {
                if (window.sessionStorage) {
                  window.sessionStorage.setItem(SW_TOAST_DISMISSED_KEY, swToastToken());
                }
              } catch {
                /* sessionStorage unavailable */
              }
              if (toast && toast.parentNode) toast.parentNode.removeChild(toast);
            }

            var dismissBtn = document.createElement("button");
            dismissBtn.type = "button";
            dismissBtn.className = "btn btn-sm btn-outline sw-update-toast-dismiss";
            dismissBtn.setAttribute("aria-label", "Dismiss");
            dismissBtn.innerHTML =
              '<svg class="yl-icon" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12"/></svg>';
            dismissBtn.addEventListener("click", dismissSwToast);
            actions.appendChild(dismissBtn);

            toast.addEventListener("keydown", function (ev) {
              if (ev.key === "Escape") dismissSwToast();
            });
            toast.appendChild(actions);

            /* Inside the main landmark when there is one: axe's "region" rule flags
               page content outside landmarks, and the toast is fixed-position so
               its place in the DOM does not matter visually. */
            (qs("main") || document.body).appendChild(toast);
            // Animate in
            requestAnimationFrame(function () {
              requestAnimationFrame(function () {
                toast.classList.add("visible");
              });
            });
          }
        });
    });

    function registerSW() {
      navigator.serviceWorker.register("/sw.js").catch((err) => {
        console.error("Service Worker registration failed:", err.toString());
      });
    }
    if (document.readyState === "complete") {
      registerSW();
    } else {
      window.addEventListener("load", () => {
        registerSW();
      });
    }
  }

  /* ---------- Deep-linking & Popularity Features ---------- */

  // 1. Deep-linking to open product lightbox on load
  if (window.location.hash) {
    var possibleProdId = window.location.hash.replace("#", "");
    var matchedItem = getProductMap().get(possibleProdId);
    if (matchedItem) {
      /* Bring the card itself into view first. Every generated product page
         redirects here, so this is how a shared product link lands -- and it
         used to land at the top of the shop with the card thousands of
         pixels down, so closing the lightbox left the shopper nowhere. */
      var landTries = 0;
      (function landOnCard() {
        var card = qs('.card[data-id="' + cssAttrEsc(possibleProdId) + '"]');
        if (!card) {
          if (landTries++ < 20) setTimeout(landOnCard, 100);
          return;
        }
        try {
          card.scrollIntoView({ block: "start" });
        } catch {
          /* older engines: no smooth options, fall through */
        }
        card.classList.add("is-deep-linked");
        setTimeout(function () {
          card.classList.remove("is-deep-linked");
        }, 4000);
      })();
      setTimeout(function () {
        if (typeof window.openLightbox === "function") {
          // Same shape as the gallery: p.image is the primary, p.images are
          // the extra photos only -- concat so the deep-linked lightbox
          // opens on the primary instead of falling back to slide 0.
          window.openLightbox(
            [matchedItem.image].concat((matchedItem.images || []).map(imgItemSrc)).filter(Boolean),
            matchedItem.image
          );
        }
      }, 400);
    }
  }

  // 2. Render Social Feed (UGC Community Gallery) if enabled
  var enableSocialFeed =
    window.YL_CONTENT &&
    window.YL_CONTENT.site &&
    window.YL_CONTENT.site.enableSocialFeed !== undefined
      ? window.YL_CONTENT.site.enableSocialFeed
      : /*YL:site.enableSocialFeed*/ false; /*/YL:site.enableSocialFeed*/
  var instagramFeedId =
    window.YL_CONTENT && window.YL_CONTENT.site && window.YL_CONTENT.site.instagramFeedId
      ? String(window.YL_CONTENT.site.instagramFeedId).trim()
      : "";
  /* Read the live flag the same way enableSocialFeed above does. The
     build injects the `YL:site` markers into HTML pages only -- never into
     this file -- so the baked-in literal is a stale second source of truth
     that content.json cannot correct. Flipping enableJournal in /admin
     updated the nav link, the sitemap and robots tag while this constant
     stayed put, leaving the Journal half-on. YL_CONTENT is generated from
     content.json, so it is the authority; the literal is only the fallback
     for a page that loads without content-data.js. */
  var enableJournal =
    window.YL_CONTENT &&
    window.YL_CONTENT.site &&
    window.YL_CONTENT.site.enableJournal !== undefined
      ? window.YL_CONTENT.site.enableJournal
      : /*YL:site.enableJournal*/ false; /*/YL:site.enableJournal*/

  /* ---------- UGC Social Feed (extracted to assets/js/ugc-feed.js) ---------- */
  var ugcFeed = (function () {
    var make = typeof window !== "undefined" ? window.YL_UGC_FEED : null;
    if (!make && typeof module !== "undefined" && module.exports && typeof require === "function") {
      make = require("./ugc-feed.js");
    }
    if (typeof make !== "function") return null;
    return make({
      _S,
      attrEsc,
      byId,
      enableSocialFeed,
      i18nVarsAttr,
      instagramFeedId,
      instagramPermalink,
      pictureHTML,
      safeImageSrc,
      wireReveal
    });
  })();
  if (ugcFeed) ugcFeed.initUgcFeed();

  /* ---------- Journal Engine (extracted to assets/js/journal-engine.js) ---------- */
  var journalEngine = (function () {
    var make = typeof window !== "undefined" ? window.YL_JOURNAL_ENGINE : null;
    if (!make && typeof module !== "undefined" && module.exports && typeof require === "function") {
      make = require("./journal-engine.js");
    }
    if (typeof make !== "function") return {};
    return make({
      byId: byId,
      attrEsc: attrEsc,
      rootAbsImage: rootAbsImage,
      formatMoney: formatMoney,
      renderMarkdown: renderMarkdown,
      wireReveal: wireReveal,
      enableJournal: enableJournal
    });
  })();
  if (journalEngine.initJournalEngine) journalEngine.initJournalEngine();
  if (!byId("journalApp") && typeof document !== "undefined" && document.querySelectorAll) {
    var syncStaticJournalDates = () => {
      var nodes = document.querySelectorAll("[data-post-date]");
      if (!nodes.length) return;
      var tx = window?.YL_TRANSLATOR;
      var lang = tx?.getCurrentLanguage?.() || "en";
      var loc = lang === "es" ? "es" : "en-US";
      nodes.forEach((el) => {
        var iso = el.getAttribute("data-post-date");
        var d = iso && new Date(iso + (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? "T00:00:00Z" : ""));
        if (!d || isNaN(d.getTime())) return;
        el.setAttribute(
          "data-i18n-vars",
          JSON.stringify({
            date: d.toLocaleDateString(loc, {
              month: "long",
              day: "numeric",
              year: "numeric",
              timeZone: "UTC"
            })
          })
        );
        tx?.translateNode?.(el, lang);
      });
    };
    syncStaticJournalDates();
    document.addEventListener("yl-language-changed", syncStaticJournalDates);
  }

  /* ---------- Speculation Rules (instant navigations) ----------
     Browser-level speculative prerender/prefetch based on user intent.
     Injected from JS (not hard-coded in every page's <head>) so it lives
     in one cached file and applies everywhere automatically.

     Eagerness is "moderate": the browser prerenders a link only after the
     user hovers/focuses it for ~200ms -- a strong signal of intent, which
     keeps wasted speculations low on a small catalog. (The report this was
     drawn from said "conservative" fires on hover; that's wrong --
     "conservative" only fires on pointerdown. "moderate" is the hover one.)

     Feature-detected so nothing breaks on browsers without support, and it
     honors Save-Data / reduced-data users by skipping speculation for them.
     CSP note: inline speculation-rules scripts are allowed via the
     'inline-speculation-rules' source in script-src (see
     scripts/build-security-headers.js) -- they do NOT open up general
     inline script execution. */
  (function () {
    try {
      if (
        typeof HTMLScriptElement === "undefined" ||
        typeof HTMLScriptElement.supports !== "function" ||
        !HTMLScriptElement.supports("speculationrules")
      ) {
        return;
      }
      // Respect users who've asked the browser to conserve data.
      var conn = navigator.connection;
      if (conn && (conn.saveData === true || /(^|-)2g$/.test(conn.effectiveType || ""))) {
        return;
      }
      var rules = {
        prerender: [
          {
            source: "document",
            where: {
              and: [
                { href_matches: "/*" },
                // Don't prerender cart/checkout, external links, or the
                // language-translation proxy -- only informational pages.
                { not: { href_matches: "/*\\?*" } },
                { not: { selector_matches: "[data-item-add-to-cart]" } },
                { not: { selector_matches: ".cart-toggle" } },
                { not: { selector_matches: '[rel~="nofollow"]' } }
              ]
            },
            eagerness: "moderate"
          }
        ],
        prefetch: [
          {
            source: "document",
            where: { href_matches: "/*" },
            eagerness: "moderate"
          }
        ]
      };
      var s = document.createElement("script");
      s.type = "speculationrules";
      s.textContent = JSON.stringify(rules);
      document.body.appendChild(s);
    } catch {
      /* speculation is a progressive enhancement -- never let it break the page */
    }
  })();

  /* ---------- R1: Live Market Event Countdown Ticker ---------- */

  /* Picks the pop-up the hero ticker and the events-page banner should point
     at, given today's date as a YYYY-MM-DD string. Returns
     { event, startTime } or null when there's nothing left on the calendar.
     Split out of initCountdownTicker so it can be unit-tested without a DOM
     (scripts/main.test.js). */
  /* When an event starts, as epoch ms -- what the countdown counts down to.
     A full ISO stamp in `date` (with its own UTC offset) is used as written.
     The CMS date field stores the day only, so for those the start comes
     from the first clock time in dateLabel ("November 6, 2026 · Friday,
     6:30pm" -> 6:30pm, "Sat & Sun, 11am–7pm" -> 11am) -- the hours the
     event card already shows. It used to be a flat 9am in the visitor's own
     zone, so an evening event read "in progress today" from breakfast on.
     The time is Eastern, where the markets are, not the visitor's zone; a
     label with no time keeps 9am. */
  /* The opening clock time in a dateLabel, as {hour, minute} in 24h, or null.
     The FIRST time in the label wins, whichever way it is written:
       "6:30pm", "6:30 p.m.", "11am", "6p", "9a"   -- its own am/pm
       "6:30–9pm", "6–9pm", "6:30 til 9pm",
       "6:30/9pm", "6 to 9pm", "8–noon"            -- a range: the start takes
                                                      the end's half of the day
       "noon–4pm", "midnight"                      -- the words
       "18:30", "08:00"                            -- 24-hour
       "Doors 5:30, class 6–9pm"                   -- a bare H:MM borrows from
                                                      the next time in the label
     A range start borrows from its END, converted to 24h first: the start is
     the pm reading unless that would land at or after the end, in which case
     it is the morning. So "11–2pm" opens at 11am, "10–12pm" at 10am (12pm is
     noon, the EARLIEST pm hour -- the old rule treated 12 as the latest and
     read 22:00), "8–noon" at 8am and "6–9pm" at 6pm. A bare "H:MM" is
     24-hour only when the hour is 13+ or zero-padded; otherwise it borrows
     the same way from the next time after it ("Doors 5:30" before a 6pm
     class is 5:30pm) and is read as written only when nothing follows. A
     bare hour with no am/pm ("Oct 17", "Table 4") is never a time on its own
     -- only as the start of a range. Red team, 2026-10-08 and 2026-10-09.
     No lookbehind: the file still has to parse in older Safari, so group 1
     carries the character before each token instead. */
  /* Event clock parsing, Eastern DST offsets, and closing cutoffs live in
     assets/js/event-time-utils.js (loaded above as eventTimeUtils). */

  /* ---------- Market countdown ticker (extracted to assets/js/countdown-ticker.js) ---------- */
  var countdownTicker = bootMod("YL_COUNTDOWN_TICKER", "./countdown-ticker.js", getSharedDeps());
  if (siteFlagEnabled("enableCountdownTicker") && countdownTicker) {
    countdownTicker.initCountdownTicker();
  }

  /* ---------- R4: Apothecary Quiz bootstrap (shop.html only: assets/js/shop-quiz-bootstrap.js) ---------- */
  var shopQuizBootstrap = bootMod(
    "YL_SHOP_QUIZ_BOOTSTRAP",
    "./shop-quiz-bootstrap.js",
    getSharedDeps()
  );
  if (shopQuizBootstrap) shopQuizBootstrap.initApothecaryQuizLazy();

  /* ==================== GLOBAL SEARCH SUITE (lazy-loaded assets/js/global-search-bootstrap.js) ==================== */
  function ensureProductDetailsLoaded() {
    if (typeof window !== "undefined" && window.YL_PRODUCT_DETAILS) {
      return Promise.resolve(window.YL_PRODUCT_DETAILS);
    }
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
      return Promise.resolve(null);
    }
    if (productDetailsLoadPromise) return productDetailsLoadPromise;
    productDetailsLoadPromise = new Promise(function (resolve) {
      var existing =
        typeof document.querySelector === "function"
          ? qs('script[src*="products-details-data.js"]')
          : null;
      var finish = function () {
        resolve((typeof window !== "undefined" && window.YL_PRODUCT_DETAILS) || null);
      };
      if (existing) {
        existing.addEventListener("load", finish, { once: true });
        existing.addEventListener("error", finish, { once: true });
        return;
      }
      var parent = document.head || document.body || document.documentElement;
      if (!parent || typeof parent.appendChild !== "function") {
        productDetailsLoadPromise = null;
        return resolve(null);
      }
      var s = document.createElement("script");
      s.src = "/assets/js/products-details-data.js?v=2.0";
      s.async = true;
      s.addEventListener("load", finish, { once: true });
      s.addEventListener(
        "error",
        function () {
          if (s.parentNode) s.parentNode.removeChild(s);
          productDetailsLoadPromise = null;
          resolve(null);
        },
        { once: true }
      );
      parent.appendChild(s);
    });
    return productDetailsLoadPromise;
  }

  var searchBootstrap = null;
  function ensureSearchBootstrapInstance(fn) {
    if (!searchBootstrap && typeof fn === "function") {
      searchBootstrap = fn(getSharedDeps());
    }
    return searchBootstrap;
  }
  if (typeof window !== "undefined" && window.YL_GLOBAL_SEARCH_BOOTSTRAP) {
    ensureSearchBootstrapInstance(window.YL_GLOBAL_SEARCH_BOOTSTRAP);
  } else if (cjsReq) {
    ensureSearchBootstrapInstance(cjsReq("./global-search-bootstrap.js"));
  }
  function ensureSearchBootstrapLoaded() {
    if (searchBootstrap) return Promise.resolve(searchBootstrap);
    return Promise.all([
      loadLazyModule("global-search-bootstrap", "YL_GLOBAL_SEARCH_BOOTSTRAP"),
      loadA11yModal()
    ]).then(function (res) {
      return ensureSearchBootstrapInstance(res[0]);
    });
  }
  function ensureSearchIndexLoaded() {
    if (searchBootstrap) return searchBootstrap.ensureSearchIndexLoaded();
    return ensureSearchBootstrapLoaded().then(function (b) {
      return b ? b.ensureSearchIndexLoaded() : getSearchIndex();
    });
  }
  function ensureGlobalSearchLoaded() {
    var productsReady = ensureProductsDataLoaded().catch(function () {
      return null;
    });
    var searchReady = searchBootstrap
      ? searchBootstrap.ensureGlobalSearchLoaded()
      : ensureSearchBootstrapLoaded().then(function (b) {
          return b ? b.ensureGlobalSearchLoaded() : null;
        });
    return Promise.all([searchReady, productsReady]).then(function (res) {
      return res[0];
    });
  }
  function ensureShopSearchUiLoaded() {
    if (searchBootstrap) return searchBootstrap.ensureShopSearchUiLoaded();
    return ensureSearchBootstrapLoaded().then(function (b) {
      return b ? b.ensureShopSearchUiLoaded() : null;
    });
  }

  var shopSearchEngine = null;
  function ensureShopSearchEngineInstance(fn) {
    if (!shopSearchEngine && typeof fn === "function") {
      shopSearchEngine = fn({
        SPANISH_SEARCH_ALIASES: SPANISH_SEARCH_ALIASES,
        damerauLevenshtein: damerauLevenshtein,
        medicalQueryRoute: medicalQueryRoute,
        normalizeSearchDiacritics: normalizeSearchDiacritics,
        replaceSpanishSearchPhrases: replaceSpanishSearchPhrases
      });
    }
    return shopSearchEngine;
  }
  if (typeof window !== "undefined" && window.YL_SHOP_SEARCH_ENGINE) {
    ensureShopSearchEngineInstance(window.YL_SHOP_SEARCH_ENGINE);
  } else if (cjsReq) {
    ensureShopSearchEngineInstance(cjsReq("./shop-search-engine.js"));
  }
  function ensureShopSearchEngineLoaded() {
    if (shopSearchEngine) return Promise.resolve(shopSearchEngine);
    return loadLazyModule("shop-search-engine", "YL_SHOP_SEARCH_ENGINE").then(function (fn) {
      return ensureShopSearchEngineInstance(fn);
    });
  }

  function replaceSpanishSearchPhrases(tokens) {
    if (searchBootstrap) return searchBootstrap.replaceSpanishSearchPhrases(tokens);
    return { tokens: Array.isArray(tokens) ? tokens.slice() : [], changed: false };
  }
  function damerauLevenshtein(a, b, maxDist) {
    return searchBootstrap ? searchBootstrap.damerauLevenshtein(a, b, maxDist) : (maxDist || 0) + 1;
  }
  function getSearchIndex() {
    if (searchBootstrap) return searchBootstrap.getSearchIndex();
    var yp = typeof window !== "undefined" ? window.YL_PRODUCTS : null;
    return {
      version: "fallback",
      products: Array.isArray(yp) ? yp : Array.isArray(yp && yp.products) ? yp.products : [],
      journal: [],
      events: [],
      faq: [],
      synonyms: {}
    };
  }
  function initGlobalSearchModal() {
    if (searchBootstrap) searchBootstrap.initGlobalSearchModal();
  }

  /* Minimal delegated trigger hook: loads global-search-bootstrap.js on first
     click, focus, Cmd+K/Ctrl+K, or `/` shortcut. */
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    var pendingSearchReq = null;
    var dispatchSearch = function (action) {
      if (action && action.open) {
        var m = byId("global-search-modal");
        if (m && window.YL_UTILS && typeof window.YL_UTILS.hydrateDialog === "function") {
          window.YL_UTILS.hydrateDialog(m);
        }
      }
      if (searchBootstrap) {
        pendingSearchReq = null;
        searchBootstrap.triggerLazySearch(action);
        return;
      }
      pendingSearchReq = action;
      ensureSearchBootstrapLoaded()
        .then(function (b) {
          var act = pendingSearchReq;
          pendingSearchReq = null;
          if (b && act) b.triggerLazySearch(act);
        })
        .catch(function () {
          pendingSearchReq = null;
          lazyLoadFail("load search");
        });
    };
    var searchNotReady = function () {
      return !(searchBootstrap && searchBootstrap.isModalReady()) && !!byId("global-search-modal");
    };

    document.addEventListener("click", function (e) {
      if (!searchNotReady() || !e.target?.closest) return;
      var trigger = e.target.closest("#globalSearchTrigger, [data-action='open-global-search']");
      if (trigger) {
        e.preventDefault();
        dispatchSearch({ open: true, focusEl: document.activeElement, recordChip: false });
        return;
      }
      var chip = e.target.closest(".search-chip");
      if (chip && !chip.closest("[data-shop-search-scope]")) {
        e.preventDefault();
        dispatchSearch({
          open: true,
          query: chip.getAttribute("data-search-query") || chip.textContent.trim(),
          focusEl: document.activeElement,
          recordChip: true
        });
      }
    });

    document.addEventListener("focusin", function (e) {
      if (!searchNotReady() || !e.target?.closest) return;
      if (e.target.closest("#globalSearchTrigger, [data-action='open-global-search']")) {
        ensureSearchBootstrapLoaded().catch(function () {});
      }
    });

    document.addEventListener("keydown", function (e) {
      if (!searchNotReady()) return;
      if (e.key === "Escape") {
        pendingSearchReq = null;
        if (searchBootstrap) searchBootstrap.cancelPending();
        return;
      }
      var isMac =
        typeof navigator !== "undefined" && /(Mac|iPhone|iPod|iPad)/i.test(navigator.platform);
      var isCmdK = (isMac ? e.metaKey : e.ctrlKey) && (e.key === "k" || e.key === "K");
      if (isCmdK) {
        e.preventDefault();
        var cur = pendingSearchReq || (searchBootstrap && searchBootstrap.getPending());
        var wantOpen = cur ? !cur.open : true;
        var focusEl = (cur && cur.focusEl) || document.activeElement;
        dispatchSearch({ open: wantOpen, focusEl: focusEl, recordChip: false });
      }
    });
  }

  /* ---------- Speculative hover prefetch & Recently Viewed (assets/js/browsing-extras.js) ---------- */
  var browsingExtras = null;
  function ensureBrowsingExtras(fn) {
    if (!browsingExtras && typeof fn === "function") {
      browsingExtras = fn(getSharedDeps());
    }
    return browsingExtras;
  }
  stockListeners.push(function (ids) {
    if (browsingExtras && typeof browsingExtras.refreshForStock === "function") {
      browsingExtras.refreshForStock(ids);
    }
  });
  if (typeof window !== "undefined" && window.YL_BROWSING_EXTRAS) {
    ensureBrowsingExtras(window.YL_BROWSING_EXTRAS);
  } else if (typeof module !== "undefined" && module.exports && typeof require === "function") {
    ensureBrowsingExtras(require("./browsing-extras.js"));
  }
  function getRecentlyViewed() {
    return browsingExtras ? browsingExtras.getRecentlyViewed() : [];
  }
  function recordRecentlyViewed(product) {
    return browsingExtras ? browsingExtras.recordRecentlyViewed(product) : [];
  }
  function renderRecentlyViewedCarousel() {
    if (browsingExtras) browsingExtras.renderRecentlyViewedCarousel();
  }
  function initHoverPrefetch() {
    if (browsingExtras) return browsingExtras.initHoverPrefetch();
    return {
      prefetchUrl: function () {
        return false;
      },
      getPrefetchedUrls: function () {
        return [];
      },
      isPrefetched: function () {
        return false;
      },
      clearPrefetchCache: function () {},
      _canPrefetch: function () {
        return false;
      },
      _getCleanCandidateUrl: function () {
        return null;
      }
    };
  }
  function initRecentlyViewed() {
    if (typeof document === "undefined") return;
    var isPdp =
      (document.body && document.body.classList.contains("pdp-page")) || !!qs(".pdp-layout");
    if (
      isPdp &&
      typeof window !== "undefined" &&
      window.location &&
      typeof window.location.pathname === "string"
    ) {
      var pathId = window.location.pathname
        .split("/")
        .pop()
        .replace(".html", "")
        .replace(/^[#/]/, "");
      if (pathId && typeof window.plausible === "function") {
        window.plausible("Product View", { props: { product: pathId } });
      }
    }
    if (browsingExtras) {
      browsingExtras.initRecentlyViewed();
      return;
    }
    if (!qs("script[data-yl-browsing-extras]")) {
      var needsCardHelpers = Boolean(
        byId("recently-viewed-section") || byId("pdpRecentlyViewedSection")
      );
      var chReady = needsCardHelpers
        ? ensureCardHelpers().catch(function () {
            return null;
          })
        : Promise.resolve(null);
      var s = document.createElement("script");
      s.src = "/assets/js/browsing-extras.js?v=2.0";
      s.async = true;
      s.setAttribute("data-yl-browsing-extras", "1");
      s.onload = function () {
        chReady.then(function () {
          if (ensureBrowsingExtras(window.YL_BROWSING_EXTRAS)) {
            browsingExtras.initRecentlyViewed();
            browsingExtras.initHoverPrefetch();
          }
        });
      };
      s.onerror = function () {
        if (s.parentNode) s.parentNode.removeChild(s);
      };
      (document.head || document.body || document.documentElement).appendChild(s);
    }
  }

  /**
   * Keeps the third-party Tawk.to chat launcher clear of the mobile PDP sticky
   * bar and hides it whenever a site modal or drawer is open.
   */
  function initLiveChatPlacement() {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    window.Tawk_API = window.Tawk_API || {};
    var stickyPdpBar = byId("pdpStickyBar");
    var hasStickyPdpBar = Boolean(stickyPdpBar);
    var prevStyle = window.Tawk_API.customStyle || {};
    var prevVis = prevStyle.visibility || {};
    window.Tawk_API.customStyle = Object.assign({}, prevStyle, {
      visibility: Object.assign({}, prevVis, {
        desktop: { position: "br", xOffset: 20, yOffset: 20 },
        /* Clear of the bar once it activates after scrolling past the primary
           buy button (the bar stays rendered with visibility:hidden on mobile,
           so offsetHeight reflects wrapped layouts or safe-area insets). */
        mobile: {
          position: "br",
          xOffset: 14,
          yOffset: hasStickyPdpBar ? Math.max(82, (stickyPdpBar.offsetHeight || 0) + 16) : 16
        }
      })
    });

    function hasOpenOverlay() {
      if (qs(".nav-links.open, .wish-drawer.open, dialog[open]")) return true;
      if (qs('.yl-cart-drawer[data-open="true"]')) return true;
      try {
        if (qs(".yl-cart-drawer:popover-open")) return true;
      } catch (e) {
        void e;
      }
      return false;
    }

    function syncTawkOverlayVisibility() {
      var api = window.Tawk_API;
      if (!api || typeof api.hideWidget !== "function" || typeof api.showWidget !== "function") {
        return;
      }
      if (hasOpenOverlay()) api.hideWidget();
      else api.showWidget();
    }

    var prevOnLoad = typeof window.Tawk_API.onLoad === "function" ? window.Tawk_API.onLoad : null;
    window.Tawk_API.onLoad = function () {
      if (prevOnLoad) prevOnLoad.apply(this, arguments);
      syncTawkOverlayVisibility();
    };

    var scheduleSync = function () {
      setTimeout(syncTawkOverlayVisibility, 0);
    };
    document.addEventListener("click", scheduleSync);
    document.addEventListener("keyup", scheduleSync);
  }

  /* ---------- Product Comparison Tray & Modal (extracted to assets/js/product-compare.js) ---------- */
  var productCompare = bootMod(
    "YL_PRODUCT_COMPARE",
    "./product-compare.js",
    getSharedDeps({
      unitPrice: function (p, v) {
        var pg = getProductCardGrid();
        return pg ? pg.unitPriceHTML(p, v) : "";
      }
    })
  );
  function getCompareIds() {
    return productCompare ? productCompare.getCompareIds() : [];
  }
  function isInCompare(id) {
    return productCompare ? productCompare.isInCompare(id) : false;
  }
  function initProductCompare() {
    if (productCompare && productCompare.initProductCompare) productCompare.initProductCompare();
  }

  /* ---------- Shared-Element View Transition Trigger ---------- */
  var activeTransitionImg = null;

  function initViewTransitionTrigger() {
    if (typeof document === "undefined") return;
    document.addEventListener("click", function (e) {
      var link = e.target?.closest?.(".card-title-link, .card-media a");
      if (!link) return;
      var card = link?.closest?.(".card") ?? null;
      var cardImg =
        card && typeof card.querySelector === "function"
          ? card.querySelector(".card-media img")
          : null;
      if (!cardImg || !cardImg.style) return;
      if (activeTransitionImg && activeTransitionImg !== cardImg && activeTransitionImg.style) {
        activeTransitionImg.style.viewTransitionName = "";
      }
      cardImg.style.viewTransitionName = "yl-product-hero";
      activeTransitionImg = cardImg;
    });
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("pageshow", function () {
        if (activeTransitionImg && activeTransitionImg.style) {
          activeTransitionImg.style.viewTransitionName = "";
          activeTransitionImg = null;
        }
      });
    }
  }

  /* ---------- Product Detail Page runtime (extracted to assets/js/pdp-engine.js) ---------- */
  var pdpEngine = bootMod("YL_PDP_ENGINE", "./pdp-engine.js", getSharedDeps());
  if (pdpEngine) {
    pdpEngine.initPdpPage();
    pdpEngine.initPdpLiveStock();
  }

  initRecentlyViewed();
  if (pdpEngine) {
    pdpEngine.initPdpRitualSection();
    pdpEngine.initPdpStickyBar();
    pdpEngine.initPdpVariantDeepLink();
  }
  initProductCompare();
  initViewTransitionTrigger();
  initLiveChatPlacement();
  initHoverPrefetch();

  /* ---------- Load translator & locales ----------
     ORDER MATTERS, AND `defer` DOES NOT BUY IT. A script element created
     with document.createElement is async BY DEFAULT: the HTML spec makes
     "force-async" true for such elements, `defer` is ignored entirely, and the
     two files execute in network-completion order. locales-data.js was 71KB
     and translator.js 28KB, so translator.js won that race 10 cold loads out
     of 10 (audit 2026-09-02 S4). When it wins, translator.js builds its lookup
     index against an empty window.YL_LOCALES and translates nothing, while
     still flipping the header badge to "ES" -- a visitor arriving on a shared
     /?lang=es link got an English page claiming to be Spanish, and nothing
     ever re-ran.

     locales-data.js is now the small core -- glossary and manifest, no phrase
     data -- and non-English dictionaries (Spanish today) are fetched on demand
     by translator.js itself (assets/js/locales/<code>.js). That removes most of
     the size half of the race, but the ordering still matters: the core
     creates window.YL_LOCALES and carries the protected terms, and
     translator.js reads both.

     ENGLISH IS NOT ON DEMAND, and this is the one that bites. en.js is not
     merely the index the matcher looks strings up in -- it is where the
     `tpl.*` TEMPLATES live, and cart.js and main.js render those on an
     English page: t("tpl.milestoneFirst", ...) with no dictionary loaded
     returns the KEY, so an English shopper saw the literal text
     "tpl.milestoneFirst" in the cart drawer (caught during the 2026-09-04
     browser audit before it shipped). So en.js loads here, in order, always.
     The core plus en.js load up front (against the old single all-locales
     bundle), and non-English dictionaries only load for visitors who actually
     read the shop in that language.

     Setting .async = false is the documented way to opt a dynamically inserted
     script back into ordered execution: the two are appended in dependency
     order below (dictionaries first, engine second) and now execute in that
     order. translator.js additionally re-runs init() if YL_LOCALES turns up
     late, so a page that loads these some other way still recovers. */
  (function () {
    if (typeof document === "undefined") return;
    if (!qs('script[src*="/locales/en.js"]')) {
      var sEn = document.createElement("script");
      sEn.src = "/assets/js/locales/en.js?v=2.0";
      sEn.async = false;
      sEn.defer = true;
      document.body.appendChild(sEn);
    }
    if (!window.YL_TRANSLATOR && !qs('script[src*="translator.js"]')) {
      var s = document.createElement("script");
      s.src = "/assets/js/translator.js?v=2.0";
      s.async = false;
      s.defer = true;
      document.body.appendChild(s);
    }
  })();

  /* ---------- Feature-gated WebMCP loader ----------
     Only WebMCP-enabled agent browsers expose modelContext.registerTool on
     document or navigator (matching getModelContext() in webmcp-tools.js).
     Standard browsers skip downloading webmcp-tools.js entirely. */
  function ensureWebMcpLoaded(env) {
    var doc = (env && env.document) || (typeof document !== "undefined" ? document : null);
    var nav = (env && env.navigator) || (typeof navigator !== "undefined" ? navigator : null);
    var win = (env && env.window) || (typeof window !== "undefined" ? window : null);
    var mc = (doc && doc.modelContext) || (nav && nav.modelContext);
    if (!mc || typeof mc.registerTool !== "function" || (win && win.YL_WEBMCP)) return false;
    if (
      !doc ||
      typeof doc.createElement !== "function" ||
      (typeof doc.querySelector === "function" &&
        doc.querySelector('script[src*="webmcp-tools.js"]'))
    ) {
      return false;
    }
    var parent = doc.head || doc.body || doc.documentElement;
    if (!parent || typeof parent.appendChild !== "function") return false;
    var s = doc.createElement("script");
    s.src = "/assets/js/webmcp-tools.js?v=2.0";
    s.async = true;
    if (typeof s.addEventListener === "function") {
      s.addEventListener(
        "load",
        function () {
          ensureGlobalSearchLoaded().catch(function () {
            return null;
          });
          ensureSearchIndexLoaded().catch(function () {
            return null;
          });
        },
        { once: true }
      );
    }
    parent.appendChild(s);
    ensureProductsDataLoaded().catch(function () {
      return null;
    });
    ensureProductDetailsLoaded().catch(function () {
      return null;
    });
    return true;
  }
  ensureWebMcpLoaded();

  /* page.html#section in Spanish: the browser scrolls to the anchor, THEN the
     translator swaps the words, the page above the target changes height and
     the section the link was for ends up hundreds of pixels away (faq.html
     #faq-12 landed 981px down a 667px screen). Put it back -- but only while
     the visitor has not touched the page, so choosing a language by hand
     never moves them. */
  (function keepLinkedSectionAfterTranslation() {
    if (
      typeof document === "undefined" ||
      typeof document.addEventListener !== "function" ||
      typeof window === "undefined" ||
      typeof window.addEventListener !== "function"
    ) {
      return;
    }
    var touched = false;
    ["wheel", "touchstart", "pointerdown", "keydown"].forEach(function (type) {
      window.addEventListener(
        type,
        () => {
          touched = true;
        },
        { passive: true }
      );
    });
    document.addEventListener("yl-language-changed", function () {
      if (touched) return;
      var hash = window.location && window.location.hash ? window.location.hash.slice(1) : "";
      if (!hash) return;
      var id;
      try {
        id = decodeURIComponent(hash);
      } catch {
        return;
      }
      var target = byId(id);
      if (!target || typeof target.scrollIntoView !== "function") return;
      var settle =
        typeof window.requestAnimationFrame === "function"
          ? window.requestAnimationFrame
          : function (fn) {
              return setTimeout(fn, 0);
            };
      settle(function () {
        if (!touched) target.scrollIntoView({ block: "start" });
      });
    });
  })();

  if (typeof window !== "undefined") {
    window.__ylEventClock = {
      safeUrl: safeUrl,
      labelStartClock: labelStartClock,
      labelEndClock: labelEndClock,
      eventStartMs: eventStartMs,
      eventEndMs: eventEndMs
    };
  }

  /* ---------- Node.js / Unit Test Export ---------- */
  if (typeof module !== "undefined" && module.exports) {
    var sfExport = getShopFilters();
    var pgExport = getProductCardGrid();
    var gsExport = searchBootstrap ? searchBootstrap.getGlobalSearch() : null;
    module.exports = {
      formatPostDate: journalEngine.formatPostDate,
      bundlePriceFor,
      bundleMembersAvailable,
      getWishlist: getWishlist,
      saveWishlist: saveWishlist,
      attrEsc: attrEsc,
      cssAttrEsc: cssAttrEsc,
      syncVariantSelection: pgExport.syncVariantSelection,
      quizVibeShopConcern: quizVibeShopConcern,
      quizParamName: shopQuizBootstrap.quizParamName,
      rankQuizItems: shopQuizBootstrap.rankQuizItems,
      formatMoney: formatMoney,
      safeUrl: safeUrl,
      paintIsStale: paintIsStale,
      PAINT_PROTECTION_MS: PAINT_PROTECTION_MS,
      ASSUME_PAINTED_AFTER_MS: ASSUME_PAINTED_AFTER_MS,
      safeImageSrc: safeImageSrc,
      safeLinkUrl: safeLinkUrl,
      renderMarkdown: renderMarkdown,
      addToCartHTML: addToCartHTML,
      variantSelectHTML: variantSelectHTML,
      stockBadgeHTML: stockBadgeHTML,
      cardFlagHTML: cardFlagHTML,
      cardDisplayPrice: cardDisplayPrice,
      cardPriceHTML: cardPriceHTML,
      cardGalleryHTML: pgExport.cardGalleryHTML,
      cardHTML: pgExport.cardHTML,
      sortProducts: pgExport.sortProducts,
      lowStockBadgeHTML: lowStockBadgeHTML,
      applyLiveInventory: applyLiveInventory,
      tellStockChanged: tellStockChanged,
      LIVE_INVENTORY_URL: LIVE_INVENTORY_URL,
      getMatchingVolumeRule: pgExport.getMatchingVolumeRule,
      priceHTML: priceHTML,
      applyTheme: applyTheme,
      pickFeatured: pgExport.pickFeatured,
      pickNextEvent: countdownTicker.pickNextEvent,
      eventEndMs: eventEndMs,
      labelStartClock: labelStartClock,
      toggleWish: toggleWish,
      isWished: isWished,
      generateShareWishlistUrl: wishlistDrawer ? wishlistDrawer.generateShareWishlistUrl : null,
      parseSharedWishlistParam: wishlistDrawer ? wishlistDrawer.parseSharedWishlistParam : null,
      hydrateSharedWishlist: hydrateSharedWishlist,
      saveAllSharedWishlist: wishlistDrawer ? wishlistDrawer.saveAllSharedWishlist : null,
      undoSaveAllSharedWishlist: wishlistDrawer ? wishlistDrawer.undoSaveAllSharedWishlist : null,
      dismissSharedWishlist: wishlistDrawer ? wishlistDrawer.dismissSharedWishlist : null,
      saveOneSharedWishlistItem: wishlistDrawer ? wishlistDrawer.saveOneSharedWishlistItem : null,
      currentTheme: currentTheme,
      renderWishDrawer: renderWishDrawer,
      buildWishlistCartLines: wishlistDrawer ? wishlistDrawer.buildWishlistCartLines : null,
      addAllWishlistToCart: wishlistDrawer ? wishlistDrawer.addAllWishlistToCart : null,
      trapDialogTabFocus: trapDialogTabFocus,
      getEventDateParts: eventsEngine.getEventDateParts,
      getNextDayStr: eventsEngine.getNextDayStr,
      getCalendarDates: eventsEngine.getCalendarDates,
      getCalendarTimes: eventsEngine.getCalendarTimes,
      generateGoogleCalendarUrl: eventsEngine.generateGoogleCalendarUrl,
      escapeIcsText: eventsEngine.escapeIcsText,
      foldIcsLine: eventsEngine.foldIcsLine,
      todayInEastern: todayInEastern,
      generateIcsContent: eventsEngine.generateIcsContent,
      generateIcsDataUri: eventsEngine.generateIcsDataUri,
      getEventIcsFilename: eventsEngine.getEventIcsFilename,
      formatEventMapDestination: eventsEngine.formatEventMapDestination,
      generateGoogleMapsDirUrl: eventsEngine.generateGoogleMapsDirUrl,
      generateAppleMapsDirUrl: eventsEngine.generateAppleMapsDirUrl,
      getEventStreetAddress: eventsEngine.getEventStreetAddress,
      getEasternOffsetForDate: getEasternOffsetForDate,
      buildEventDateTimeISO: eventsEngine.buildEventDateTimeISO,
      buildEventJsonLdLocation: eventsEngine.buildEventJsonLdLocation,
      buildEventJsonLd: eventsEngine.buildEventJsonLd,
      workshopOfferAvailability: eventsEngine.workshopOfferAvailability,
      buildEventsJsonLd: eventsEngine.buildEventsJsonLd,
      countdownParts: countdownTicker.countdownParts,
      countdownHeroHtml: countdownTicker.countdownHeroHtml,
      countdownBannerTime: countdownTicker.countdownBannerTime,
      injectEventJsonLd: eventsEngine.injectEventJsonLd,
      eventInviteOrganizerHTML: eventsEngine.eventInviteOrganizerHTML,
      eventEmailCaptureHTML: eventsEngine.eventEmailCaptureHTML,
      initMarketAlertForm: eventsEngine.initMarketAlertForm,
      MARKET_ALERT_CONSENT: eventsEngine.MARKET_ALERT_CONSENT,
      parsePickupMarketParam: sfExport.parsePickupMarketParam,
      handlePickupMarketDeepLink: sfExport.handlePickupMarketDeepLink,
      eventCardHTML: eventsEngine.eventCardHTML,
      shareEvent: eventsEngine.shareEvent,
      getReadingTime: journalEngine.getReadingTime,
      renderClockIconSvg: journalEngine.renderClockIconSvg,
      renderJournalTagsHtml: journalEngine.renderJournalTagsHtml,
      renderJournalCardHtml: journalEngine.renderJournalCardHtml,
      renderJournalListHtml: journalEngine.renderJournalListHtml,
      findFeaturedProduct: journalEngine.findFeaturedProduct,
      renderFeaturedProductCardHtml: journalEngine.renderFeaturedProductCardHtml,
      formatReviewDate: reviewsEngine.formatReviewDate,
      filterReviews: reviewsEngine.filterReviews,
      renderReviewCardHtml: reviewsEngine.renderReviewCardHtml,
      reviewDistributionHTML: reviewsEngine.reviewDistributionHTML,
      ratingHTML: pgExport.ratingHTML,
      initOrderStatusPage: orderStatus.initOrderStatusPage,
      orderStatusFallbackHTML: orderStatus.orderStatusFallbackHTML,
      ORDER_STATUS_ENDPOINT: orderStatus.ORDER_STATUS_ENDPOINT,
      isStripeSessionId: orderStatus.isStripeSessionId,
      isOrderReceiptId: orderStatus.isOrderReceiptId,
      isLookupEmail: orderStatus.isLookupEmail,
      validateOrderLookup: orderStatus.validateOrderLookup,
      orderStatusPlainWords: orderStatus.orderStatusPlainWords,
      orderStatusNextStep: orderStatus.orderStatusNextStep,
      formatOrderAmount: orderStatus.formatOrderAmount,
      formatOrderPlacedAt: orderStatus.formatOrderPlacedAt,
      renderOrderStatusResult: orderStatus.renderOrderStatusResult,
      orderStatusLookupRequest: orderStatus.orderStatusLookupRequest,
      runOrderStatusLookup: orderStatus.runOrderStatusLookup,
      siteFlagEnabled: siteFlagEnabled,
      searchGlobal: gsExport ? gsExport.searchGlobal : null,
      medicalQueryRoute: medicalQueryRoute,
      medicalNoteHtml: medicalNoteHtml,
      MEDICAL_NOTE_LEDE: medicalQueryRouter ? medicalQueryRouter.MEDICAL_NOTE_LEDE : "",
      tokenizeQuery: gsExport ? gsExport.tokenizeQuery : null,
      normalizeSearchDiacritics: normalizeSearchDiacritics,
      damerauLevenshtein: damerauLevenshtein,
      SPANISH_SEARCH_ALIASES: gsExport ? gsExport.SPANISH_SEARCH_ALIASES : {},
      SPANISH_SEARCH_PHRASES: gsExport ? gsExport.SPANISH_SEARCH_PHRASES : {},
      replaceSpanishSearchPhrases: replaceSpanishSearchPhrases,
      ensureSearchIndexLoaded: ensureSearchIndexLoaded,
      ensureCss: ensureCss,
      loadLazyStylesheet: loadLazyStylesheet,
      openGiftModal: (opener, targetModal) =>
        cjsReq("./gift-card.js").openGiftModal(opener, targetModal, loadLazyStylesheet),
      ensureWebMcpLoaded: ensureWebMcpLoaded,
      getRecentSearches: gsExport ? gsExport.getRecentSearches : null,
      recordRecentSearch: gsExport ? gsExport.recordRecentSearch : null,
      clearRecentSearches: gsExport ? gsExport.clearRecentSearches : null,
      expandTokensWithSynonyms: gsExport ? gsExport.expandTokensWithSynonyms : null,
      getSearchIndex: getSearchIndex,
      matchVariantOption: pdpEngine.matchVariantOption,
      syncPdpVariantUrl: pdpEngine.syncPdpVariantUrl,
      initPdpVariantDeepLink: pdpEngine.initPdpVariantDeepLink,
      sanitizeOrderRef: contactForm ? contactForm.sanitizeOrderRef : null,
      prefillContactOrderRef: contactForm ? contactForm.prefillContactOrderRef : null,
      normalizeContactTopic: contactForm ? contactForm.normalizeContactTopic : null,
      syncContactTopic: contactForm ? contactForm.syncContactTopic : null,
      getContactFallbackEmail: contactForm ? contactForm.getContactFallbackEmail : null,
      getCompareIds: productCompare ? productCompare.getCompareIds : getCompareIds,
      toggleCompareId: productCompare ? productCompare.toggleCompareId : null,
      clearCompareIds: productCompare ? productCompare.clearCompareIds : null,
      renderCompareTableHtml: productCompare ? productCompare.renderCompareTableHtml : null,
      formatVariantChipLabel: gsExport ? gsExport.formatVariantChipLabel : null,
      renderVariantChipsHtml: gsExport ? gsExport.renderVariantChipsHtml : null,
      renderNoResultsHtml: gsExport ? gsExport.renderNoResultsHtml : null,
      getSearchChips: gsExport ? gsExport.getSearchChips : null,
      renderSearchChipsHtml: gsExport ? gsExport.renderSearchChipsHtml : null,
      SEARCH_CHIP_ICONS: gsExport ? gsExport.SEARCH_CHIP_ICONS : {},
      DEFAULT_SEARCH_CHIPS: gsExport ? gsExport.DEFAULT_SEARCH_CHIPS : [],
      initGlobalSearchModal: initGlobalSearchModal,
      initHoverPrefetch: initHoverPrefetch,
      getRecentlyViewed: getRecentlyViewed,
      recordRecentlyViewed: recordRecentlyViewed,
      renderRecentlyViewedCarousel: renderRecentlyViewedCarousel,
      initRecentlyViewed: initRecentlyViewed,
      initPdpRitualSection: pdpEngine.initPdpRitualSection,
      initPdpStickyBar: pdpEngine.initPdpStickyBar,
      announcementBar: announcementBar,
      initWelcomeOfferPill: initWelcomeOfferPill,
      isWelcomePillSuppressedPath: isWelcomePillSuppressedPath,
      isWelcomePillDismissed: isWelcomePillDismissed,
      isNewsletterSubscribed: isNewsletterSubscribed,
      dismissWelcomePill: dismissWelcomePill,
      markNewsletterSubscribed: markNewsletterSubscribed,
      instagramPermalink: instagramPermalink,
      shouldFetchLiveSocialFeed: ugcFeed.shouldFetchLiveSocialFeed,
      renderUgcFeed: ugcFeed.renderUgcFeed,
      initApothecaryQuiz: shopQuizBootstrap.initApothecaryQuiz,
      analyticsBeforeSend: analyticsBeforeSend,
      analyticsAllowedQuery: analyticsAllowedQuery,
      setupPastEventsRotation: eventsEngine.setupPastEventsRotation,
      renderPastEventsCarousel: eventsEngine.renderPastEventsCarousel,
      validateReviewPhotos: reviewForm.validateReviewPhotos,
      formatReviewPhotoSize: reviewForm.formatReviewPhotoSize,
      mergeReviewPhotos: reviewForm.mergeReviewPhotos,
      buildReviewFormData: reviewForm.buildReviewFormData,
      renderReviewPhotosHtml: reviewsEngine.renderReviewPhotosHtml,
      pickNotFoundPopular: pgExport.pickNotFoundPopular,
      renderNotFoundPopular: pgExport.renderNotFoundPopular,
      _resetState: function () {
        if (wishlistCore && wishlistCore._reset) wishlistCore._reset();
        if (wishlistDrawer && wishlistDrawer._reset) wishlistDrawer._reset();
        cachedTheme = null;
        ensureCssLoads = Object.create(null);
        lazyCssLoads = {};
        utils?.resetProductMapCache?.();
        if (searchBootstrap && searchBootstrap._reset) searchBootstrap._reset();
        if (browsingExtras && browsingExtras._reset) browsingExtras._reset();
        if (eventsEngine && eventsEngine._resetState) eventsEngine._resetState();
      }
    };
  }
})();
