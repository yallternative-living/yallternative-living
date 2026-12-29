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
  var escapeSearchHtml = attrEsc;
  var formatMoney = utils.money;
  var tr = utils.tr;
  var safeLinkUrl = utils.safeLinkUrl;
  var instagramPermalink = utils.instagramPermalink || cardUtils.instagramPermalink;
  var rootAbsImage = utils.rootAbsImage;
  var getVolumePricingRules = utils.getVolumePricingRules;
  var getProductMap = utils.getProductMap;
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
  var getCardFlag =
    cardUtils.getCardFlag ||
    function () {
      return null;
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
  var resolveVariantSalePricing = cardUtils.resolveVariantSalePricing;
  var matchVolumeRule = cardUtils.getMatchingVolumeRule;
  var workshopUtils =
    (typeof window !== "undefined" && window.YL_WORKSHOP_UTILS) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./workshop-utils.js")
      : {});
  var classifyWorkshopTicket = workshopUtils.classifyWorkshopTicket;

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

  /* Bilingual Spanish -> English apothecary search aliases (normalized via NFD
     diacritic stripping in tokenizeQuery). Runs strictly AFTER medicalQueryRoute
     strips any regulated disease/pest terms. Up here because a ?q= link
     searches while this file is still running: declared any lower, the map
     is undefined then and the shop page stops. */
  var SPANISH_SEARCH_ALIASES = {
    dormir: "sleep",
    pomada: "salve balm",
    unguento: "salve balm",
    balsamo: "salve balm",
    bano: "bath soak",
    sales: "bath soak",
    lavanda: "lavender",
    desodorante: "deodorant",
    exfoliante: "scrub",
    manteca: "butter",
    crema: "butter",
    insectos: "bug spray",
    repelente: "bug",
    barba: "beard",
    camiseta: "tshirt shirt",
    playera: "tshirt shirt",
    regalo: "gift card",
    tarjeta: "gift card",
    eventos: "events",
    mercado: "events",
    envio: "shipping",
    devolucion: "returns",
    devoluciones: "returns",
    incienso: "frankincense",
    proteccion: "protection",
    botella: "spell bottle",
    hechizo: "spell bottle",
    aceite: "shimmer oil",
    brillo: "shimmer oil",
    te: "tea",
    spray: "spray",
    rocio: "spray",
    piel: "skin",
    seca: "dry",
    sueno: "sleep",
    pies: "feet salve",
    labios: "lips balm",
    manos: "hand",
    hidratacion: "moisturizer",
    hidratante: "moisturizer",
    jabon: "scrub",
    vegano: "vegan",
    vegana: "vegan",
    llavero: "keychain",
    llaveros: "keychain"
  };

  /* Multi-word Spanish -> English phrases replaced before token scoring so
     negated or compound phrases like "sin aroma" become "unscented" without
     letting "aroma" match scented items. Runs strictly AFTER medicalQueryRoute. */
  var SPANISH_SEARCH_PHRASES = {
    "sin aroma": "unscented",
    "dolor muscular": "sore muscles"
  };

  var SPANISH_SEARCH_PHRASE_ENTRIES = Object.keys(SPANISH_SEARCH_PHRASES)
    .map((phrase) => {
      return {
        source: phrase.split(/\s+/).filter(Boolean),
        target: SPANISH_SEARCH_PHRASES[phrase].split(/\s+/).filter(Boolean)
      };
    })
    .sort(function (a, b) {
      return b.source.length - a.source.length;
    });

  function replaceSpanishSearchPhrases(tokens) {
    if (!Array.isArray(tokens) || !tokens.length) return { tokens: [], changed: false };
    var out = [];
    var changed = false;
    var i = 0;
    while (i < tokens.length) {
      var matched = null;
      for (var p = 0; p < SPANISH_SEARCH_PHRASE_ENTRIES.length; p++) {
        var entry = SPANISH_SEARCH_PHRASE_ENTRIES[p];
        var len = entry.source.length;
        if (i + len > tokens.length) continue;
        var hit = true;
        for (var j = 0; j < len; j++) {
          if (tokens[i + j] !== entry.source[j]) {
            hit = false;
            break;
          }
        }
        if (hit) {
          matched = entry;
          break;
        }
      }
      if (matched) {
        for (var k = 0; k < matched.target.length; k++) {
          out.push(matched.target[k]);
        }
        i += matched.source.length;
        changed = true;
      } else {
        out.push(tokens[i]);
        i += 1;
      }
    }
    return { tokens: out, changed: changed };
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
      } else {
        /* Gave up: the tracker is blocked or absent. Drop what is held rather
           than keeping a visitor's activity in memory for the whole session. */
        analyticsQueue = [];
      }
    }, ANALYTICS_FLUSH_MS);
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

  /* ---------- Mobile nav ---------- */
  var syncOpenNavSheet = null;
  var hdrListeners = [];
  var hdrBottom = -1;
  var hdrRaf = 0;
  var hdrRO = null;
  var hdrHint = 0;
  var navToggle = qs(".nav-toggle");
  var navLinks = qs(".nav-links");
  if (navToggle && navLinks) {
    /* Below 880px, .nav-links is visually hidden (opacity/transform)
       when closed, but it's still `position:fixed` and covers most of
       the viewport, and being visually hidden doesn't remove its links
       from the tab order or a screen reader's accessibility tree. A
       keyboard user tabbing past the hamburger would land on invisible
       links, and a mobile screen-reader user swiping through the page
       would hit them too. `inert` removes closed-panel links from both
       until the panel is actually open. Above 1024px the panel is always
       visible inline, so it should never be inert there. */
    var navMQ = window.matchMedia("(max-width: 1024px)");
    function syncNavInert() {
      var open = navLinks.classList.contains("open");
      var isModal = !!(navMQ.matches && open);
      if (navMQ.matches && !open) {
        navLinks.setAttribute("inert", "");
      } else {
        navLinks.removeAttribute("inert");
      }
      if (isModal) {
        navLinks.setAttribute("data-i18n-aria-label", "nav.mainNavigation");
        navLinks.setAttribute("aria-label", tr("nav.mainNavigation", null, "Main Navigation"));
        navLinks.__ylOriginalAriaLabel = "Main Navigation";
      } else {
        navLinks.removeAttribute("aria-label");
        navLinks.removeAttribute("data-i18n-aria-label");
        delete navLinks.__ylOriginalAriaLabel;
      }
      /* The open panel overlays a scroll-locked page: Tab and assistive tech
         must stay inside the drawer and its toggle button. Ancestor-aware
         inert marks both non-header body children and sibling header controls
         (.brand and non-toggle .nav-cta buttons) inert while coordinating
         managed data-*-inert claims with cart, wishlist, and search modals. */
      var header = navLinks?.closest?.("header") ?? null;
      a11y?.setSiblingsInert?.(isModal, [navLinks, navToggle], "data-nav-inert", {
        ancestorAware: true
      });
      syncNavSheet(isModal, header);
    }

    /* The comment above has always said "scroll-locked page", and nothing
       locked it: two swipes on the open drawer moved the page behind it from
       scrollY 895 to 1491 (rendered-page audit, 2026-12-11), with the hero
       sliding past under the translucent header. `html.nav-open` (styles.css)
       is the lock.

       The drawer's height was a calc from a 66px header literal, which left
       it 2px short of the bottom at 375px and wrong wherever the header is
       not 66px tall. While it is open it is sized from the header's real
       bottom edge instead; the calc stays as the no-measurement fallback. */
    function syncNavSheet(isOpen, header) {
      var root = document.documentElement;
      if (root && root.classList && typeof root.classList.toggle === "function") {
        root.classList.toggle("nav-open", !!isOpen);
      }
      if (!navLinks.style) return;
      if (!isOpen || !header || typeof header.getBoundingClientRect !== "function") {
        navLinks.style.minHeight = "";
        navLinks.style.maxHeight = "";
        return;
      }
      var headerRect = header.getBoundingClientRect();
      if (root && root.style && root.style.setProperty && headerRect.height > 0) {
        root.style.setProperty("--header-h", Math.round(headerRect.height) + "px");
      }
      var viewportH =
        (window.visualViewport && window.visualViewport.height) ||
        window.innerHeight ||
        (root && root.clientHeight) ||
        0;
      /* The drawer hangs from the header's padding box (top: 100%), which
         ends above its 1px bottom border; measuring to the border box left
         the drawer 1px short of the screen's bottom edge. */
      var headerBorder = 0;
      if (typeof window.getComputedStyle === "function") {
        headerBorder = parseFloat(window.getComputedStyle(header).borderBottomWidth) || 0;
      }
      var room = Math.round(viewportH - headerRect.bottom + headerBorder);
      if (room > 120) {
        navLinks.style.minHeight = room + "px";
        navLinks.style.maxHeight = room + "px";
      }
    }
    syncOpenNavSheet = function () {
      if (!navLinks.classList.contains("open")) return;
      var header = navLinks?.closest?.("header") ?? null;
      syncNavSheet(navMQ.matches, header);
    };
    if (typeof window.addEventListener === "function") {
      window.addEventListener(
        "resize",
        () => {
          if (navLinks.classList.contains("open")) syncNavInert();
        },
        { passive: true }
      );
    }
    if (window.visualViewport && typeof window.visualViewport.addEventListener === "function") {
      window.visualViewport.addEventListener(
        "resize",
        () => {
          if (navLinks.classList.contains("open")) syncNavInert();
        },
        { passive: true }
      );
    }
    if (typeof navMQ.addEventListener === "function") {
      navMQ.addEventListener("change", () => {
        if (!navMQ.matches && navLinks.classList.contains("open")) {
          closeNav(false);
          return;
        }
        syncNavInert();
      });
    }
    syncNavInert();
    var menuIconSVG =
      '<svg class="yl-icon" width="20" height="20" ' +
      _S.a +
      '><line x1="3" y1="12" x2="21" y2="12"></line><line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="18" x2="21" y2="18"></line></svg>';
    var closeIconSVG =
      '<svg class="yl-icon" width="20" height="20" ' +
      _S.a +
      '><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';

    function closeNav(restoreFocus) {
      navLinks.classList.remove("open");
      navToggle.setAttribute("aria-expanded", "false");
      navToggle.setAttribute("aria-label", "Open menu");
      navToggle.innerHTML = menuIconSVG;
      syncNavInert();
      if (restoreFocus === true) {
        if (a11y && a11y.restoreOpener) a11y.restoreOpener(navToggle);
        else navToggle.focus();
      }
    }

    navToggle.addEventListener("click", () => {
      if (navLinks.classList.contains("open")) {
        closeNav(true);
        return;
      }
      navLinks.classList.add("open");
      navToggle.setAttribute("aria-expanded", "true");
      navToggle.setAttribute("aria-label", "Close menu");
      navToggle.innerHTML = closeIconSVG;
      syncNavInert();
      /* nav-toggle sits after nav-links in the DOM (it lives inside
         nav-cta), so a keyboard user who just opened the menu and hits
         Tab would move into page content, not into the menu they just
         opened -- there's nothing later in tab order pointing back at
         it. Moving focus straight into the first link sidesteps the
         whole DOM-order problem instead of fighting it. */
      var firstLink = navLinks.querySelector("a");
      /* preventScroll: focus() honours scroll-padding-top, and each open
         walked the page behind the menu up by 16px (900, 884, 868...). */
      if (firstLink) {
        if (a11y && a11y.focusQuietly) {
          a11y.focusQuietly(firstLink);
        } else {
          try {
            firstLink.focus({ preventScroll: true });
          } catch {
            firstLink.focus();
          }
        }
      }
    });
    /* The drawer was five links and then roughly 900px of nothing, and it
       omitted FAQ, Reviews and Policies entirely -- they existed only in the
       footer, which is a long scroll away on a phone (live audit L5). These
       are appended rather than written into all 17 pages' markup because the
       same <ul> is the desktop bar, where eight links would not fit; CSS
       hides .nav-secondary above the drawer breakpoint. No-JS visitors lose
       nothing: the footer still carries all three. */
    (function addSecondaryNavLinks() {
      if (navLinks.querySelector(".nav-secondary")) return;
      var extras = [
        { href: "/faq.html", label: "FAQ" },
        { href: "/reviews.html", label: "Reviews" },
        { href: "/policies.html", label: "Policies" }
      ];
      /* The drawer's only way into the catalogue was "Shop", which lands on
         all 22 goods. These are the same category names shop.html's own
         filter pills use, as one-tap shortcuts under it. */
      var shopLink = navLinks.querySelector('a[href$="shop.html"]');
      var shopLi = shopLink && shopLink.parentNode;
      if (shopLi && shopLi.parentNode === navLinks) {
        var catsLi = document.createElement("li");
        catsLi.className = "nav-secondary nav-shop-cats";
        [
          { hash: "salves", label: "Salves & Balms" },
          { hash: "body", label: "Body & Skin" },
          { hash: "soaks", label: "Soaks" },
          { hash: "gift-sets", label: "Gift Sets" },
          { hash: "apparel", label: "Apparel" }
        ].forEach((cat) => {
          var chip = document.createElement("a");
          chip.href = rootAbsLink("shop.html#" + cat.hash);
          chip.textContent = cat.label;
          catsLi.appendChild(chip);
        });
        navLinks.insertBefore(catsLi, shopLi.nextSibling);
      }

      var heading = document.createElement("li");
      heading.className = "nav-secondary nav-secondary-heading";
      heading.setAttribute("aria-hidden", "true");
      heading.textContent = "More";
      navLinks.appendChild(heading);
      extras.forEach((item) => {
        var li = document.createElement("li");
        li.className = "nav-secondary";
        var a = document.createElement("a");
        a.href = item.href;
        a.textContent = item.label;
        li.appendChild(a);
        navLinks.appendChild(li);
      });

      var prefHeading = document.createElement("li");
      prefHeading.className = "nav-secondary nav-secondary-heading";
      prefHeading.setAttribute("aria-hidden", "true");
      prefHeading.textContent = "Preferences";
      navLinks.appendChild(prefHeading);

      var prefsLi = document.createElement("li");
      prefsLi.className = "nav-secondary nav-mobile-prefs";

      var themeRow = document.createElement("div");
      themeRow.className = "nav-mobile-pref-row";
      var themeLabel = document.createElement("span");
      themeLabel.className = "nav-mobile-pref-label";
      themeLabel.textContent = "Appearance";
      var mobileThemeBtn = document.createElement("button");
      mobileThemeBtn.type = "button";
      mobileThemeBtn.className = "theme-toggle nav-mobile-theme-toggle";
      mobileThemeBtn.id = "mobileThemeToggle";
      mobileThemeBtn.setAttribute("role", "switch");
      mobileThemeBtn.setAttribute("aria-checked", currentTheme() === "light" ? "true" : "false");
      mobileThemeBtn.setAttribute("aria-label", "Toggle dark and light mode");
      mobileThemeBtn.innerHTML =
        '<span class="knob" aria-hidden="true">' +
        '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon-moon"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>' +
        '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon-sun"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>' +
        "</span>";
      mobileThemeBtn.addEventListener("click", () => {
        var next = currentTheme() === "light" ? "dark" : "light";
        try {
          localStorage.setItem("yl-theme", next);
        } catch {
          /* ignore */
        }
        applyTheme(next);
      });
      themeRow.appendChild(themeLabel);
      themeRow.appendChild(mobileThemeBtn);
      prefsLi.appendChild(themeRow);

      var langRow = document.createElement("div");
      langRow.className = "nav-mobile-pref-row";
      var langLabel = document.createElement("label");
      langLabel.className = "nav-mobile-pref-label";
      langLabel.setAttribute("for", "mobileLangSelect");
      langLabel.textContent = "Language";
      var langSelect = document.createElement("select");
      langSelect.id = "mobileLangSelect";
      langSelect.name = "mobile_language";
      langSelect.className = "nav-mobile-lang-select";
      /* Each option is the language's own name for itself ("Deutsch", "日本語"),
         so it must never be translated -- the desktop selector is skipped for
         the same reason -- and each carries its own lang so a screen reader
         reads "Deutsch" in German, not in the page's language (WCAG 2.1 SC
         3.1.2). */
      langSelect.setAttribute("translate", "no");

      var langs = (window.YL_TRANSLATOR && window.YL_TRANSLATOR.LANGUAGES) || [
        { code: "en", name: "English" },
        { code: "es", name: "Español" }
      ];
      var activeLang =
        (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.getCurrentLanguage === "function"
          ? window.YL_TRANSLATOR.getCurrentLanguage()
          : (function () {
              try {
                return localStorage.getItem("yl-lang") || "en";
              } catch {
                return "en";
              }
            })()) || "en";
      langs.forEach((l) => {
        var opt = document.createElement("option");
        opt.value = l.code;
        opt.textContent = l.name;
        opt.setAttribute("lang", l.code);
        if (l.code === activeLang) opt.selected = true;
        langSelect.appendChild(opt);
      });
      /* setLanguage() resolves to the language actually IN EFFECT, which is
         not always the one asked for: when a dictionary cannot load
         (offline, a 404 after a bad deploy) it keeps the page as it is and
         fires no yl-language-changed. The select used to ignore that answer,
         so it sat on 日本語 over an English page -- and picking 日本語 again
         fired no change event at all (red team, 2026-10-09). Follow the
         answer. `langRequest` drops a stale answer when the shopper has
         already picked again. */
      var langRequest = 0;
      langSelect.addEventListener("change", function () {
        var select = this;
        if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.setLanguage === "function") {
          var mine = ++langRequest;
          var settle = function (lang) {
            if (mine !== langRequest) return;
            var current =
              typeof window.YL_TRANSLATOR.getCurrentLanguage === "function"
                ? window.YL_TRANSLATOR.getCurrentLanguage()
                : null;
            var resolved = typeof lang === "string" && lang ? lang : current;
            if (resolved && select.value !== resolved) select.value = resolved;
          };
          var result;
          try {
            result = window.YL_TRANSLATOR.setLanguage(select.value);
          } catch {
            result = null;
          }
          Promise.resolve(result).then(settle, function () {
            settle(null);
          });
        } else {
          try {
            localStorage.setItem("yl-lang", this.value);
          } catch {
            /* ignore */
          }
        }
      });
      document.addEventListener("yl-language-changed", (e) => {
        if (e.detail && e.detail.lang) {
          langSelect.value = e.detail.lang;
        }
        if (navMQ.matches && navLinks.classList.contains("open")) {
          navLinks.setAttribute("aria-label", tr("nav.mainNavigation", null, "Main Navigation"));
        }
      });
      langRow.appendChild(langLabel);
      langRow.appendChild(langSelect);
      prefsLi.appendChild(langRow);

      navLinks.appendChild(prefsLi);
    })();

    navLinks.querySelectorAll("a").forEach((a) => {
      a.addEventListener("click", () => closeNav(false));
    });

    /* Tab cycles strictly between the open drawer's focusable controls and
       .nav-toggle via the shared YL_A11y dialog trap, while ancestor-aware
       inert keeps sibling .nav-cta buttons out of the tab order and AT tree. */
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Tab") return;
      if (!navMQ.matches || !navLinks.classList.contains("open")) return;
      trapDialogTabFocus(e, navLinks, { extraStops: [navToggle] });
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && navMQ.matches && navLinks.classList.contains("open")) {
        closeNav(true);
      }
    });
    document.addEventListener("click", (e) => {
      if (
        navLinks.classList.contains("open") &&
        !navLinks.contains(e.target) &&
        !navToggle.contains(e.target)
      ) {
        closeNav(false);
      }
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
        { threshold: [0, 0.15], rootMargin: "0px 0px -40px 0px" }
      );
    }
    return sharedRevealIO;
  }

  /* "15% of the element is in view" is a fine trigger for a card and a bad
     one for a wall of prose. privacy.html's first block is 2,865px tall, so
     15% of it is 430px: on a 667px phone the block could fill two thirds of
     the screen and still be invisible (rendered-page audit, 2026-12-11).
     An element too tall for the 15% rule to mean "just arrived" is revealed
     the moment it crosses the observer's 40px margin instead. 533px is the
     height at which 15% reaches 80px. An entry without a ratio (an older
     engine, a test double) keeps the old meaning of isIntersecting. */
  var REVEAL_TALL_PX = 533;
  function revealIsDue(entry) {
    if (typeof entry.intersectionRatio !== "number") return true;
    if (entry.intersectionRatio >= 0.15) return true;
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
    var io =
      "IntersectionObserver" in window && !window.navigator.webdriver ? getRevealObserver() : null;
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

  /* ---------- Newsletter signup: honeypot guard ----------
     The hidden "leave this field blank" input in the footer signup
     form is invisible and untabbable for real visitors, but simple
     spam bots often fill in every field they find. If it's non-empty
     on submit we quietly drop that one submission instead of sending
     it on -- no account, backend, or paid service needed for this.
     This degrades safely: with JS off, the field just stays blank
     (real people can't see it to fill it in) and the form still posts
     normally straight to the email provider. */
  var signupForms = qsa(".footer-signup-form");
  signupForms.forEach(function (form) {
    form.addEventListener("submit", function (e) {
      var hp = form.querySelector('input[name="footer_website"]');
      if (hp && hp.value) {
        e.preventDefault();
        return;
      }

      /* Guard for an unconfigured placeholder action URL: never show the
         subscribed-confirmation state when no request was actually sent. */
      if (form.action.includes("YOUR_KIT_FORM_ACTION_URL")) {
        e.preventDefault();
        showFormFallback(
          form,
          "Our newsletter isn't connected yet, so you haven't been subscribed. Email us to be added: ",
          "hello@yallternativeliving.com"
        );
        return;
      }

      /* Submit via AJAX so the page never navigates away to Kit.

         This used to pass mode:"no-cors", which makes the response opaque:
         status is always 0, res.ok is always false, and the promise resolves
         no matter what the server said. The old .then() therefore showed
         "You're on the list, y'all!" for every outcome, including a rejected
         or misrouted submission -- telling someone they had subscribed when
         they had not, so they would never think to try again. Kit answers
         preflight with `access-control-allow-origin: *` and permits POST plus
         the accept header, so a normal CORS request works and the response can
         actually be read. */
      e.preventDefault();
      var button = form.querySelector('button[type="submit"]');
      var buttonLabel = button ? button.textContent : "";
      if (button) {
        button.disabled = true;
        button.textContent = "Joining...";
      }

      var restoreButton = function () {
        if (!button) return;
        button.disabled = false;
        button.textContent = buttonLabel;
      };

      var emailInput = form.querySelector('input[name="email_address"], input[type="email"]');
      var payload = {
        email_address: emailInput ? emailInput.value.trim() : "",
        footer_website: hp ? hp.value : ""
      };

      callFetchWithTimeoutJson(form.getAttribute("action") || "/api/newsletter-signup", {
        method: "POST",
        body: JSON.stringify(payload),
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json"
        }
      })
        .then(function (result) {
          var data = result.data;
          var isObj = !!data && typeof data === "object" && !Array.isArray(data);
          var hasError =
            !isObj ||
            Boolean(data.error) ||
            (Array.isArray(data.errors) ? data.errors.length > 0 : Boolean(data.errors)) ||
            data.ok === false ||
            data.success === false ||
            data.status === "error";
          if (!result.ok || !result.isJson || hasError) {
            restoreButton();
            var code = isObj && typeof data.code === "string" ? data.code : "";
            var serverError = isObj && typeof data.error === "string" ? data.error.trim() : "";
            var fbMsg, fbMail;
            if (code === "invalid_email") {
              fbMsg = tr(
                "footer.signupInvalidEmail",
                {},
                serverError || "Please enter a valid email address."
              );
            } else if (code === "rate_limited" || result.status === 429) {
              fbMsg = tr(
                "footer.signupRateLimited",
                {},
                serverError || "Too many tries in a row. Please wait a minute and try again."
              );
            } else if (
              code !== "service_unavailable" &&
              result.status >= 400 &&
              result.status < 500
            ) {
              fbMsg =
                serverError ||
                tr("footer.signupInvalidEmail", {}, "Please enter a valid email address.");
            } else {
              fbMsg =
                tr(
                  "footer.signupUnavailable",
                  {},
                  "Newsletter signup is temporarily unavailable. Email us and we'll add you:"
                ) + " ";
              fbMail = HELLO_EMAIL;
            }
            showFormFallback(form, fbMsg, fbMail);
            return;
          }
          var oldFallback = form.querySelector(".form-fallback-note");
          if (oldFallback) oldFallback.remove();
          var box = form.closest(".footer-signup");
          if (box) {
            box.classList.add("is-subscribed");
            var confirmEl = box.querySelector(".footer-signup-confirm");
            if (confirmEl && data.welcomeDelivery === "queued") {
              var queuedText = tr(
                "footer.signupQueued",
                {},
                "You're on the list, y'all! Your welcome code email is queued and on its way."
              );
              var glyph =
                typeof confirmEl.querySelector === "function"
                  ? confirmEl.querySelector(".glyph")
                  : null;
              confirmEl.textContent = "";
              if (glyph && typeof confirmEl.appendChild === "function") {
                confirmEl.appendChild(glyph);
                confirmEl.appendChild(document.createTextNode(" " + queuedText));
              } else {
                confirmEl.textContent = queuedText;
              }
            }
            focusConfirmation(confirmEl);
          }
        })
        .catch(() => {
          /* Deliberately not falling back to form.submit() here. That fired a
             real full-page POST, dumping the visitor on Kit's own site with no
             way back. Say plainly that it did not go through and hand over a
             mailbox that does, matching the contact and restock handlers. */
          restoreButton();
          showFormFallback(
            form,
            tr(
              "footer.signupNetworkError",
              {},
              "We couldn't reach the server, so you haven't been subscribed. Email us and we'll add you:"
            ) + " ",
            "hello@yallternativeliving.com"
          );
        });
    });
  });

  /* ---------- Welcome page: show the subscriber discount code ----------
     welcome.html is where Kit's "after confirming redirect to" sends people
     once they click the confirmation link. The code itself lives in
     content.json under site.welcomeCode (editable at /admin), never hardcoded
     in the markup, so it can be rotated without a code change.

     Both blocks start hidden. If no real code is configured we reveal the
     "it's coming by email" copy instead of printing the placeholder --
     showing a code that fails at checkout is worse than showing none, and
     matches how the contact, review and newsletter handlers refuse to fake
     a result they cannot deliver. */
  var welcomeCodeEl = byId("welcomeCode");
  if (welcomeCodeEl) {
    var welcomeSite = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
    var welcomeCode = welcomeSite.welcomeCode;
    var codeIsReal = !!welcomeCode && welcomeCode !== "YOUR_WELCOME_CODE";
    var codeCard = byId("welcomeCodeCard");
    var noCode = byId("welcomeNoCode");

    if (codeIsReal) {
      welcomeCodeEl.textContent = welcomeCode;
      if (codeCard) codeCard.hidden = false;
    } else if (noCode) {
      noCode.hidden = false;
    }
  }

  /* ---------- Newsletter signup: post-redirect confirmation ----------
     Fallback for the no-JS / native-POST path when Kit's "redirect after
     subscribing" setting returns a visitor with ?subscribed=1. Swaps the
     footer signup box to a thank-you state, then cleans the URL. */
  if (window.location.search.includes("subscribed=1")) {
    var signupBoxes = qsa(".footer-signup");
    signupBoxes.forEach((box) => {
      box.classList.add("is-subscribed");
    });
    if (window.plausible) {
      window.plausible("Newsletter Signup");
    }
    if (window.history && window.history.replaceState) {
      window.history.replaceState({}, "", window.location.pathname + window.location.hash);
    }
  }

  // Gift Card Modal controller (Native Dialog Pattern)
  var giftModal = byId("giftCardModal");
  if (giftModal) {
    function openGiftModal(opener) {
      window.YL_UTILS?.hydrateDialog?.(giftModal);
      window.YL_INIT_GIFT_CARD?.();
      giftModal._ylOpener = opener;
      giftModal._ylCartHandoff = false;
      giftModal.showModal();
    }

    // 1. Open modal via CTA buttons or by clicking the gift card product card itself
    document.addEventListener("click", function (e) {
      var target = e.target.closest('a[href="#gift-cards"]');
      if (!target) {
        var card = e.target.closest('.card[data-id="yallternative-gift-card"]');
        if (card && !e.target.closest(".wish-btn") && !e.target.closest(".card-gallery-dot")) {
          target = card;
        }
      }
      if (target) {
        e.preventDefault();
        openGiftModal(
          document.activeElement &&
            document.activeElement !== document.body &&
            document.activeElement !== document.documentElement
            ? document.activeElement
            : target
        );
        /* Focus the first amount preset, not the email field two-thirds of
           the way down: focusing the field scrolled the dialog so its title,
           close button and amount preview opened off-screen on phones. */
        setTimeout(function () {
          var first = giftModal.querySelector("[data-amount]") || byId("closeGiftModalBtn");
          /* preventScroll, then back to the top: the presets sit under a
             tall preview on a 667px phone, so focusing one still scrolled
             the dialog past its own title (audit, 2026-12-11). The focus
             ring is on screen the moment the shopper scrolls to it. */
          if (first) {
            try {
              first.focus({ preventScroll: true });
            } catch {
              first.focus();
            }
          }
          giftModal.scrollTop = 0;
          var scroller = giftModal.querySelector(".gift-modal-content, .gift-modal-body");
          if (scroller) scroller.scrollTop = 0;
        }, 50);
      }
    });

    // 2. Close modal via close button (delegated so it works after lazy template hydration)
    giftModal.addEventListener("click", (e) => {
      if (e.target?.closest?.("#closeGiftModalBtn")) {
        giftModal.close();
      }
    });

    // 3. Fallback light-dismiss for older browsers that lack native closedby support
    if (typeof HTMLDialogElement !== "undefined" && !("closedBy" in HTMLDialogElement.prototype)) {
      giftModal.addEventListener("click", (event) => {
        if (event.target !== giftModal) return;
        var rect = giftModal.getBoundingClientRect();
        var isDialogContent =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        if (!isDialogContent) {
          giftModal.close();
        }
      });
    }

    // 4. Restore opener focus on close (unless handing off to the Cart Drawer)
    giftModal.addEventListener("close", () => {
      if (!giftModal._ylCartHandoff && a11y && typeof a11y.restoreFocus === "function") {
        a11y.restoreFocus(giftModal._ylOpener, {
          fallback: ['a[href="#gift-cards"]', ".cart-toggle"]
        });
      }
      giftModal._ylCartHandoff = false;
    });

    // 5. Automatically open if hash matches on load
    if (window.location.hash === "#gift-cards") {
      openGiftModal(null);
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

  /* ---------- Contact form submit handler (first-party /api/contact -> Resend) ---------- */
  var ORDER_REF_RE = /^[A-Za-z0-9_-]{3,40}$/;

  function sanitizeOrderRef(raw) {
    if (typeof raw !== "string") return "";
    var trimmed = raw.trim();
    return ORDER_REF_RE.test(trimmed) ? trimmed : "";
  }

  function prefillContactOrderRef(forms, searchStr) {
    if (!forms || !forms.length) return "";
    var search =
      searchStr !== undefined
        ? searchStr
        : typeof window !== "undefined" && window.location
          ? window.location.search
          : "";
    if (!search) return "";
    var orderRef = "";
    try {
      orderRef = sanitizeOrderRef(new URLSearchParams(search).get("order"));
    } catch {
      orderRef = "";
    }
    if (!orderRef) return "";
    [...forms].forEach(function (form) {
      if (!form || typeof form.querySelector !== "function") return;
      var orderInput = form.querySelector('input[name="order"], input[name="order_ref"], #order');
      if (orderInput && !String(orderInput.value || "").trim()) {
        orderInput.value = orderRef;
        return;
      }
      var msgField = form.querySelector('textarea[name="message"], #message');
      if (msgField && !String(msgField.value || "").trim()) {
        msgField.value = "Order reference: " + orderRef + "\n\n";
      }
    });
    return orderRef;
  }

  var WHOLESALE_EMAIL = "wholesale@yallternativeliving.com";
  var HELLO_EMAIL = "hello@yallternativeliving.com";

  var normalizeContactTopic = (raw) => {
    var v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    return /^(wholesale|stockist|retail)$/.test(v)
      ? "wholesale"
      : /^(custom|bulk|event)$/.test(v)
        ? "custom"
        : "general";
  };
  var isWholesaleTopic = (t) => t === "wholesale" || t === "custom";
  var getContactFallbackEmail = (form) => {
    var sel = form?.querySelector?.('select[name="topic"], #topic');
    return sel && isWholesaleTopic(normalizeContactTopic(sel.value))
      ? WHOLESALE_EMAIL
      : HELLO_EMAIL;
  };
  function syncContactTopic(form, searchStr) {
    var sel = form?.querySelector?.('select[name="topic"], #topic');
    if (!form?.querySelector) return "general";
    if (searchStr) {
      try {
        var rt = new URLSearchParams(searchStr).get("topic");
        if (rt && sel) sel.value = normalizeContactTopic(rt);
      } catch {
        // Ignore malformed query string
      }
    }
    var active = sel ? normalizeContactTopic(sel.value) : "general";
    var showBulk = isWholesaleTopic(active);
    var bulk = form.querySelector("#contactBulkFields, .contact-bulk-fields");
    if (bulk) {
      bulk.hidden = !showBulk;
      bulk.querySelectorAll?.("input, textarea, select").forEach((el) => {
        el.disabled = !showBulk;
      });
    }
    return active;
  }

  var contactForms = qsa(".contact-form");
  if (window.location.search.includes("sent=1")) {
    contactForms.forEach((form) => {
      var col = form.closest(".contact-form-col");
      if (col) col.classList.add("is-submitted");
    });
    if (window.history && window.history.replaceState) {
      window.history.replaceState({}, "", window.location.pathname + window.location.hash);
    }
  }
  prefillContactOrderRef(contactForms, window.location.search);
  contactForms.forEach(function (form) {
    syncContactTopic(form, window.location.search);
    var topicSel = form.querySelector('select[name="topic"], #topic');
    if (topicSel) {
      topicSel.addEventListener("change", () => {
        syncContactTopic(form);
      });
    }
    form.addEventListener("submit", function (e) {
      var col = form.closest(".contact-form-col");
      var fallbackEmail = getContactFallbackEmail(form);
      if (form.action.includes("YOUR_FORM_ID")) {
        e.preventDefault();
        showFormFallback(
          form,
          "This form isn't connected yet, so your message wasn't sent. Please email us directly at ",
          fallbackEmail
        );
        return;
      }
      if (!window.fetch) return;
      e.preventDefault();
      var submitBtn = form.querySelector('button[type="submit"]');
      var submitLabel = submitBtn ? submitBtn.textContent : "";
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = "Sending…";
      }
      var restoreBtn = function () {
        if (!submitBtn) return;
        submitBtn.disabled = false;
        submitBtn.textContent = submitLabel;
      };
      waitForFormTurnstile(form)
        .then(() => {
          return callFetchWithTimeoutJson(form.action, {
            method: "POST",
            body: new FormData(form),
            headers: { Accept: "application/json" }
          });
        })
        .then(function (result) {
          var body = result.isJson ? result.data : null;
          /* Success is the Worker SAYING so ({ ok: true, sent: true }), not
             merely a 200: a proxy or edge page that answers 200 with
             HTML used to wipe the form and thank the shopper for a
             message that went nowhere. */
          if (result.ok && body && body.sent === true) {
            var oldFallback = form.querySelector(".form-fallback-note");
            if (oldFallback) oldFallback.remove();
            if (col) {
              col.classList.add("is-submitted");
              if (typeof col.scrollIntoView === "function") {
                col.scrollIntoView({ behavior: "smooth", block: "start" });
              }
              focusConfirmation(col.querySelector(".contact-form-confirm"));
            }
            form.reset();
            syncContactTopic(form);
            resetFormTurnstile(form);
            restoreBtn();
          } else {
            resetFormTurnstile(form);
            restoreBtn();
            showFormFallback(
              form,
              (body && body.error) ||
                "Could not send your message right now. Please email us directly at ",
              fallbackEmail
            );
          }
        })
        .catch(() => {
          resetFormTurnstile(form);
          restoreBtn();
          showFormFallback(
            form,
            "Could not send your message right now. Please email us directly at ",
            fallbackEmail
          );
        });
    });
  });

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

  /* Builds a <picture> element from assets/js/image-manifest.js (generated
     by scripts/optimize-images.js), serving AVIF first (smallest, ~2026-
     universal browser support), WebP second for the rare AVIF holdout,
     and the original JPG last as a fallback for anything that supports
     neither -- <picture> always uses the first <source> whose type the
     browser understands, so listing them in that order is what makes the
     preference order work. If a photo hasn't been run through the
     optimizer yet (e.g. brand new, script not re-run), this just falls
     back to a plain <img> -- nothing breaks. */
  /* Product pages live under /products/, so a document-relative
     "assets/img/x.jpg" resolves to /products/assets/... there and 404s.
     Every image path this file renders goes through this: root-absolute is
     correct from any page of the site. */
  /**
   * Generates responsive <picture> HTML using AVIF/WebP variants from image manifest.
   * @param {!Object} p Product catalog item.
   * @param {Object=} opts Options for sizing, loading, alt text, or alternate imagePath.
   * @return {string} HTML markup string for <picture> or <img>.
   */
  function pictureHTML(p, opts) {
    opts = opts || {};
    // imagePath lets a caller render a photo OTHER than the product's
    // primary p.image -- used by cardGalleryHTML() below to render each
    // additional gallery photo through the same responsive <picture>
    // markup/manifest lookup as the hero shot.
    var imagePath = opts.imagePath || p.image;
    var normalizedPath = (imagePath || "").replace(/^\/+/, "");
    var manifest = window.YL_IMAGES && window.YL_IMAGES[normalizedPath];
    /* An explicit alt="" is a real answer, not a missing one: the ritual
       thumbnails sit right next to the product name, so the image is
       decorative there. `opts.alt || p.name` swallowed that and printed the
       name twice to a screen reader. */
    var alt = attrEsc(opts.alt !== undefined ? opts.alt : p.imageAlt || p.name);
    var imgAttrs =
      ' alt="' +
      alt +
      '"' +
      ' width="' +
      (opts.width || 600) +
      '"' +
      ' height="' +
      (opts.height || 510) +
      '"' +
      ' loading="' +
      (opts.loading || "lazy") +
      '"' +
      ' decoding="' +
      (opts.decoding || "async") +
      '"' +
      (opts.fetchpriority ? ' fetchpriority="' + opts.fetchpriority + '"' : "");

    var avifVariants = manifest && manifest.variants && manifest.variants.avif;
    var webpVariants = manifest && manifest.variants && manifest.variants.webp;
    if (!avifVariants && !webpVariants) {
      return '<img src="' + attrEsc(rootAbsImage(imagePath)) + '"' + imgAttrs + ">";
    }

    if (opts.single) {
      // Fixed small size everywhere (wishlist thumbnail) -- one source
      // per format is enough, no need for a full responsive srcset.
      var sources = "";
      if (avifVariants && avifVariants.length)
        sources +=
          '<source type="image/avif" srcset="' + attrEsc(rootAbsImage(avifVariants[0].file)) + '">';
      if (webpVariants && webpVariants.length)
        sources +=
          '<source type="image/webp" srcset="' + attrEsc(rootAbsImage(webpVariants[0].file)) + '">';
      return (
        "<picture>" +
        sources +
        '<img src="' +
        attrEsc(rootAbsImage(imagePath)) +
        '"' +
        imgAttrs +
        "></picture>"
      );
    }

    var sizes = opts.sizes || "(max-width: 600px) 100vw, (max-width: 980px) 50vw, 33vw";
    var sourcesFull = "";
    if (avifVariants && avifVariants.length) {
      var avifSrcset = avifVariants
        .map((v) => {
          return attrEsc(rootAbsImage(v.file)) + " " + v.width + "w";
        })
        .join(", ");
      sourcesFull +=
        '<source type="image/avif" srcset="' + avifSrcset + '" sizes="' + attrEsc(sizes) + '">';
    }
    if (webpVariants && webpVariants.length) {
      var webpSrcset = webpVariants
        .map((v) => {
          return attrEsc(rootAbsImage(v.file)) + " " + v.width + "w";
        })
        .join(", ");
      sourcesFull +=
        '<source type="image/webp" srcset="' + webpSrcset + '" sizes="' + attrEsc(sizes) + '">';
    }
    return (
      "<picture>" +
      sourcesFull +
      '<img src="' +
      attrEsc(rootAbsImage(imagePath)) +
      '"' +
      imgAttrs +
      "></picture>"
    );
  }

  /* ---------- Shop-card photo gallery ----------
     Most products now have a couple of extra real Etsy listing photos
     in p.images (in addition to the primary p.image). Products with no
     extras just render the single <picture> as before -- this only
     kicks in once there's more than one photo to show. Dots are real
     <button>s (native keyboard/AT support) sized to a 24x24 hit target
     per WCAG 2.2's target-size guidance, even though the visible dot
     itself stays small.

     Only the first (active) slide gets real <picture>/<img> markup up
     front. The rest are left as empty placeholders carrying the image
     path in data-image, hydrated into real markup on first interaction
     (see hydrateGallerySlide below). This matters because these six
     "extra photo" products are also the homepage's featured picks --
     native loading="lazy" fires off viewport PROXIMITY, not CSS
     visibility, so eagerly rendering every alt photo's <img> would
     silently download 3-4x the bytes for every featured card the
     moment the homepage loads, even though most visitors never click
     a dot. */
  /* How wide a card's photo really is: two columns on a phone since the
     2026-12 shop audit (it was one, at 100vw), two on a tablet, three above. */
  var CARD_IMAGE_SIZES = "(max-width: 980px) 50vw, 33vw";

  /**
   * Generates the multi-image gallery HTML markup for a product card.
   * @param {!Object} p Product data object.
   * @param {Object=} opts Display options such as eager loading.
   * @return {string} HTML markup string for the card photo gallery.
   */
  function imgItemSrc(x) {
    return typeof x === "string" ? x : (x && x.photo) || "";
  }
  function imgItemAlt(x) {
    return x && typeof x === "object" && typeof x.alt === "string" ? x.alt.trim() : "";
  }

  function cardGalleryHTML(p, opts) {
    opts = opts || {};
    // eager: true is passed for the first three above-the-fold cards on an
    // initial, unfiltered load (see renderCards); highPriority: true is passed
    // only for the first card so only the primary LCP candidate gets
    // fetchpriority="high".
    var firstSlideOpts = opts.eager
      ? {
          width: 600,
          height: 510,
          loading: "eager",
          fetchpriority: opts.highPriority ? "high" : undefined
        }
      : { width: 600, height: 510 };
    firstSlideOpts.sizes = CARD_IMAGE_SIZES;
    var extra = Array.isArray(p.images) ? p.images : [];
    var allImages = [{ photo: p.image, alt: p.imageAlt || "" }].concat(
      extra
        .map((it) => {
          return { photo: imgItemSrc(it), alt: imgItemAlt(it) };
        })
        .filter((it) => {
          return Boolean(it.photo);
        })
    );
    /* The photo is a link to the product's own page (2026-12 shop audit:
       a tap on the photo opened a lightbox, and the only way to the product
       was an 18px-tall title). It is the SAME destination as the title link
       right below it, so it is kept out of the tab order and hidden from
       assistive tech: one tab stop and one announced link per product, the
       title, whose text is the product's name. A mouse or a finger gets the
       whole photo; the lightbox lives on the product page's own gallery. */
    var linkOpen =
      '<a class="card-media-link" href="/products/' +
      attrEsc(p.id) +
      '.html" tabindex="-1" aria-hidden="true">';
    if (allImages.length <= 1) {
      return linkOpen + pictureHTML(p, firstSlideOpts) + "</a>";
    }
    var slides = allImages
      .map((item, i) => {
        if (i === 0) {
          var o = Object.assign({}, firstSlideOpts, { imagePath: item.photo });
          return (
            '<div class="card-gallery-slide active" data-idx="0">' + pictureHTML(p, o) + "</div>"
          );
        }
        return (
          '<div class="card-gallery-slide" data-idx="' +
          i +
          '" data-image="' +
          attrEsc(item.photo) +
          '"' +
          (item.alt ? ' data-alt="' + attrEsc(item.alt) + '"' : "") +
          "></div>"
        );
      })
      .join("");
    /* One tab stop for the whole strip (roving tabindex: the pressed dot is
       the one in the tab order, Left/Right move between them -- see the
       keydown listener by the dot click handler). Four dots per card used to
       be four stops on every one of 22 cards. */
    var dots = allImages
      .map((_, i) => {
        return (
          '<button type="button" class="card-gallery-dot' +
          (i === 0 ? " active" : "") +
          '"' +
          ' data-idx="' +
          i +
          '"' +
          ' tabindex="' +
          (i === 0 ? "0" : "-1") +
          '"' +
          ' data-i18n-tpl-aria-label="tpl.viewPhotoOf" data-i18n-vars="' +
          i18nVarsAttr({ n: i + 1, total: allImages.length, product: p.name }) +
          '"' +
          ' aria-label="View photo ' +
          (i + 1) +
          " of " +
          allImages.length +
          " for " +
          attrEsc(p.name) +
          '"' +
          ' aria-pressed="' +
          (i === 0 ? "true" : "false") +
          '"></button>'
        );
      })
      .join("");
    return (
      '<div class="card-gallery" data-count="' +
      allImages.length +
      '" data-product-id="' +
      attrEsc(p.id) +
      '">' +
      linkOpen +
      slides +
      "</a>" +
      '<div class="card-gallery-dots">' +
      dots +
      "</div>" +
      "</div>"
    );
  }

  /* ---------- "Add to Cart" button builder ----------
     Emits the data-item-* attributes assets/js/cart.js reads at click time
     (id, name, price, image, and -- for products with a size/scent/blend
     choice -- data-item-custom1-name/-options/-value). The cart itself
     re-validates every price server-side against products.json before
     Stripe Checkout is ever created (see workers/checkout.js), so nothing
     here needs to be trusted, just read. */
  /**
   * Finds a variant option object by its exact label.
   * @param {!Object} p Product catalog item object.
   * @param {string=} variantLabel Variant label to match.
   * @return {?Object} Matching option object or null.
   */
  function findVariantOption(p, variantLabel) {
    if (!p || !variantLabel || !p.variants || !Array.isArray(p.variants.options)) return null;
    for (var i = 0; i < p.variants.options.length; i++) {
      var o = p.variants.options[i];
      if (o && o.label === variantLabel) return o;
    }
    return null;
  }

  /**
   * Generates the "Add to Cart" button markup with data-item-* attributes.
   * @param {!Object} p Product catalog item object.
   * @param {string=} extraClass Optional additional CSS class names for the button.
   * @param {{notifyOnly: (boolean|undefined), variantLabel: (string|undefined)}=} opts Optional rendering flags.
   * @return {string} HTML markup string for the button or link.
   */
  function addToCartHTML(p, extraClass, opts) {
    /* opts.notifyOnly (product cards): when the product cannot be bought and
       restock alerts are on, the alert signup IS the action -- the inert
       "Coming Soon" / "Sold Out" button above it said what the flag on the
       photo already says and made the unbuyable cards the tallest in the
       grid (2026-12 shop audit). With alerts off the inert button stays, so
       the row is never empty. */
    var notifyOnly = !!(opts && opts.notifyOnly);
    var requestedVariant =
      opts && typeof opts.variantLabel === "string" ? opts.variantLabel.trim() : "";
    if (p.id === "yallternative-gift-card") {
      return (
        /* btn-outline, not btn-secondary: there is no .btn-secondary rule in
           styles.css, and bare .btn carries no background and a transparent
           border, so the gift card's "Configure Card" rendered as unstyled
           inherited text in a row of solid buttons. btn-outline is this
           design system's secondary variant (what the old class name was
           reaching for) and keeps it visibly distinct from Add to Cart. */
        /* The configurator dialog (#giftCardModal) only exists on shop.html.
           Anywhere else, "#gift-cards" was a dead link that just rewrote the
           URL; send those clicks to the shop, which opens the dialog on that
           hash at load. */
        '<a href="' +
        (byId("giftCardModal")
          ? "#gift-cards"
          : typeof window !== "undefined" &&
              window.location &&
              /^\/(?:products|journal)\//.test(window.location.pathname || "")
            ? "/shop.html#gift-cards"
            : "shop.html#gift-cards") +
        '" class="btn btn-outline btn-sm' +
        (extraClass ? " " + extraClass : "") +
        '">Configure Card</a>'
      );
    }

    // Real Etsy listings for some products sell more than one size/scent/
    // blend under a single listing (see p.variants, sourced from actual
    // listing research). The data-item-customN-* attribute convention
    // (a holdover naming scheme from this cart's Snipcart-era predecessor,
    // kept because it already threads through every button and both cart.js
    // and the checkout Worker read it) declares every choice and its price
    // delta: data-item-customN-options lists them, data-item-customN-value
    // is the one currently selected. variantSelectHTML()'s change handler
    // keeps -value (and the base data-item-price for delta'd variants) in
    // sync with whatever the shopper picks before they click this button.
    // Sold-out options are left out of the cart attributes entirely: the
    // picker (variantSelectHTML) shows them disabled for honesty, but the
    // cart should never be able to resolve one. The checkout Worker
    // re-rejects them server-side too (resolveUnitAmountCents), so a
    // tampered button can't order a sold-out size either.
    var variantAttrs = "";
    var availableOptions =
      p.variants && Array.isArray(p.variants.options)
        ? p.variants.options.filter((o) => {
            return !o.soldOut;
          })
        : [];
    var requestedOpt = requestedVariant ? findVariantOption(p, requestedVariant) : null;
    var selectedOpt =
      requestedOpt && !requestedOpt.soldOut
        ? requestedOpt
        : availableOptions.length
          ? availableOptions[0]
          : null;
    if (availableOptions.length && selectedOpt) {
      var optionsStr = availableOptions
        .map((o) => {
          var delta = o.priceDelta || 0;
          var sign = delta < 0 ? "-" : "+";
          return attrEsc(o.label) + "[" + sign + Math.abs(delta).toFixed(2) + "]";
        })
        .join("|");
      variantAttrs =
        ' data-item-custom1-name="' +
        attrEsc(p.variants.name) +
        '"' +
        ' data-item-custom1-options="' +
        optionsStr +
        '"' +
        ' data-item-custom1-value="' +
        attrEsc(selectedOpt.label) +
        '"';
    }

    // Real, honest sold-out state: p.stock is a manually-maintained field
    // in products-data.js (never fabricated -- undefined/null means "not
    // tracked," not "unlimited," and the site never invents a number).
    // When Savanna sets it to 0, the button becomes inert instead of
    // silently accepting an order she can't fulfill.
    var siteCfg = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
    var enableAlerts = siteCfg.enableRestockAlerts !== false;
    var notifyBtn;

    if (p.comingSoon) {
      notifyBtn = enableAlerts
        ? '<button type="button" class="btn btn-ghost btn-sm yl-notify-toggle" data-notify-for="' +
          attrEsc(p.id) +
          '" aria-expanded="false">Notify Me When in Stock</button>'
        : "";
      if (notifyOnly && notifyBtn) return notifyBtn;
      return (
        '<button type="button" class="btn btn-outline btn-sm' +
        (extraClass ? " " + extraClass : "") +
        '" disabled aria-disabled="true">Coming Soon</button>' +
        notifyBtn
      );
    }

    // Every size/scent option sold out counts as the product being sold out:
    // there is nothing left to order, so render the same honest inert button
    // (with its restock-alert signup) instead of an Add to Cart that could
    // only ever produce an unfulfillable order.
    var everyVariantSoldOut =
      p.variants &&
      Array.isArray(p.variants.options) &&
      p.variants.options.length > 0 &&
      !availableOptions.length;
    var requestedVariantSoldOut = !!(requestedOpt && requestedOpt.soldOut);

    if (p.stock === 0 || p.inStock === false || everyVariantSoldOut || requestedVariantSoldOut) {
      notifyBtn = enableAlerts
        ? '<button type="button" class="btn btn-ghost btn-sm yl-notify-toggle" data-notify-for="' +
          attrEsc(p.id) +
          '"' +
          (requestedVariantSoldOut
            ? ' data-notify-variant="' + attrEsc(requestedOpt.label) + '"'
            : "") +
          ' aria-expanded="false">Notify Me When in Stock</button>'
        : "";
      if (notifyOnly && notifyBtn) return notifyBtn;
      return (
        '<button type="button" class="btn btn-outline btn-sm' +
        (extraClass ? " " + extraClass : "") +
        '" disabled aria-disabled="true">Sold Out</button>' +
        notifyBtn
      );
    }

    // data-item-max-quantity is a real, HTML-only per-order cap read by
    // cart.js (which clamps to the lower of this and its own 99-unit hard
    // ceiling) -- unlike a live decrementing counter, it doesn't need a
    // backend to enforce. Only added when a real stock count exists.
    /* ...the PRESELECTED size's count where sizes are counted separately
       (syncVariantSelection moves it with the select), else the product's. */
    var capLeft = sizeStockLeft(p, selectedOpt ? selectedOpt.label : null);
    var stockAttrs =
      typeof capLeft === "number" && capLeft > 0 ? ' data-item-max-quantity="' + capLeft + '"' : "";

    return (
      '<button type="button" class="btn btn-primary btn-sm yl-add-item' +
      (extraClass ? " " + extraClass : "") +
      '"' +
      ' data-item-id="' +
      attrEsc(p.id) +
      '"' +
      ' data-item-name="' +
      attrEsc(p.name) +
      '"' +
      ' data-item-price="' +
      p.price.toFixed(2) +
      '"' +
      ' data-item-description="' +
      attrEsc(p.blurb) +
      '"' +
      ' data-item-image="' +
      attrEsc(p.image) +
      '"' +
      ' data-item-categories="' +
      attrEsc(p.category) +
      '"' +
      variantAttrs +
      stockAttrs +
      ">" +
      "Add to Cart" +
      "</button>"
    );
  }

  /* Honest low-stock/sold-out badge -- only ever rendered when Savanna has
     actually set a real p.stock number for that product. LOW_STOCK_THRESHOLD
     is a common, reasonable urgency-signal convention (roughly the point a
     shopper should worry it might sell out before they act), not a magic
     number tied to real analytics. */

  /* Volume-rule matching lives in assets/js/product-card-utils.js so the
     storefront, static build, and Sveltia CMS preview stay in step with
     itemMatchesRule() in assets/js/cart.js / workers/checkout.js. */
  function getMatchingVolumeRule(p, selectedVariantLabel) {
    return matchVolumeRule
      ? matchVolumeRule(p, getVolumePricingRules(), selectedVariantLabel)
      : null;
  }

  var LOW_STOCK_THRESHOLD = 5;

  /* The ONE badge a card wears on its photo, by priority: not for sale yet,
     sold out, on sale, bestseller. Priority resolution lives in
     storefront-utils.js (getCardFlag) so storefront cards and Sveltia CMS
     previews never drift. Low stock sits by the price (stockBadgeHTML). */
  function cardFlagHTML(p) {
    var flag = getCardFlag(p);
    return flag ? '<span class="' + flag.className + '">' + attrEsc(flag.label) + "</span>" : "";
  }

  /* The stock line beside a card's price: "Only N left" when a tracked count
     is low, and a coming-soon product's batch date when it has one. Small
     inline text, not a bar. Sold out and coming soon themselves are the photo
     flag's job (cardFlagHTML). */
  function stockBadgeHTML(p) {
    if (p.comingSoon) {
      return p.estimatedBatchDate && typeof p.estimatedBatchDate === "string"
        ? '<span class="stock-badge badge-batch-date">Batch: ' +
            attrEsc(p.estimatedBatchDate) +
            "</span>"
        : "";
    }
    if (typeof p.stock !== "number" || isSoldOutProduct(p)) return "";
    /* Sizes counted separately: "Only N left" is the preselected size's
       count, not the sum across sizes (the tank top's card said "Only 4
       left" for an L with 1). The wrapper is always there so
       syncVariantSelection can redraw it when another size is picked. */
    if (p.stockByOption === true) {
      return '<span class="card-size-stock">' + sizeStockBadgeHTML(p, null) + "</span>";
    }
    if (p.stock <= LOW_STOCK_THRESHOLD) return lowStockBadgeHTML(p.stock);
    return "";
  }

  /* What one size has left where sizes are counted separately (`label`, or
     the first size on sale when `label` is missing or sold out); the
     product's own count otherwise. The PDP (pdpStockLeft) and the shop card
     both read it. */
  function sizeStockLeft(p, label) {
    if (!p || p.stockByOption !== true || !p.variants) return p ? p.stock : undefined;
    var options = Array.isArray(p.variants.options) ? p.variants.options : [];
    var chosen = null;
    var firstOpen = null;
    options.forEach((o) => {
      if (!o) return;
      if (label !== null && label !== undefined && o.label === label) chosen = o;
      if (!firstOpen && !o.soldOut) firstOpen = o;
    });
    var opt = chosen && !chosen.soldOut ? chosen : firstOpen;
    return opt && typeof opt.stock === "number" ? opt.stock : 0;
  }

  function sizeStockBadgeHTML(p, label) {
    var left = sizeStockLeft(p, label);
    return typeof left === "number" && left > 0 && left <= LOW_STOCK_THRESHOLD
      ? lowStockBadgeHTML(left)
      : "";
  }

  function lowStockBadgeHTML(n) {
    return (
      '<span class="stock-badge low-stock" data-i18n-tpl="tpl.onlyLeft" data-i18n-vars="' +
      i18nVarsAttr({ count: n }) +
      '">Only ' +
      n +
      " left</span>"
    );
  }

  /* English into an element that outlives the write, with the template that
     says it in the shopper's language. The translator's cached original is
     cleared so it re-reads this text rather than restoring the last. */
  function setTpl(el, english, key, vars) {
    el.textContent = english;
    if (key) {
      el.setAttribute("data-i18n-tpl", key);
      el.setAttribute("data-i18n-vars", JSON.stringify(vars));
    } else {
      el.removeAttribute("data-i18n-tpl");
    }
    el.__ylOriginalText = undefined;
    var tx = window.YL_TRANSLATOR;
    if (key && tx && typeof tx.translateNode === "function") {
      tx.translateNode(el, tx.getCurrentLanguage());
    }
  }

  /* ---------- Live stock (GET /api/inventory) ----------
     The CMS "Stock count" is where Savanna SETS a count; the checkout Worker
     counts it down as orders are paid (workers/state/inventory.js) and
     answers the live number here, for tracked products only. The static
     catalog renders first and stays as it is when this fetch fails, is
     switched off in the CMS (Site settings -> Shop -> Show live stock), or
     the page is opened off disk -- a live number can only ever replace a
     count the CMS already tracks, never invent one. */
  var LIVE_INVENTORY_URL = "/api/inventory";
  var LIVE_INVENTORY_RETRY_MS = 1500;

  /**
   * Patches the live `available` counts over the static `stock` of every
   * tracked product in `products` (in place, so every later render reads the
   * live number). Returns the ids whose count actually changed.
   */
  function applyLiveInventory(payload, products) {
    var live = payload && payload.products;
    var changed = [];
    if (!live || typeof live !== "object" || !Array.isArray(products)) return changed;
    products.forEach((p) => {
      if (!p || !p.id || typeof p.stock !== "number") return;
      var row = live[p.id];
      if (!row || row.tracked !== true) return;
      /* Only a NUMBER is a count. Number(null) is 0, and 0 means "Sold out":
         a broken answer must leave the static stock alone, never stop sales. */
      if (typeof row.available !== "number" || !isFinite(row.available) || row.available < 0)
        return;
      var moved = applyLiveOptionCounts(p, row.options);
      var n = Math.floor(row.available);
      if (p.stock !== n) {
        p.stock = n;
        moved = true;
      }
      if (moved) changed.push(p.id);
    });
    return changed;
  }

  /* Sizes counted separately (stockByOption, baked by build-site-data.js):
     the live answer carries each size's own count under `options`, keyed by
     the size's label. A size that reaches 0 is switched off exactly as the
     build switches off one the CMS says is at 0 (`countSoldOut` marks that
     the count did it), and comes back on when its count does; a size the
     owner switched off by hand is never switched back on from here. Returns
     true when anything moved. */
  function applyLiveOptionCounts(p, liveOptions) {
    if (!p || p.stockByOption !== true || !liveOptions || typeof liveOptions !== "object") {
      return false;
    }
    var options = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
    var moved = false;
    options.forEach((o) => {
      if (!o || typeof o.stock !== "number") return;
      var v = liveOptions[o.label];
      if (typeof v !== "number" || !isFinite(v) || v < 0) return;
      var n = Math.floor(v);
      if (o.stock !== n) {
        o.stock = n;
        moved = true;
      }
      if (n <= 0 && !o.soldOut) {
        o.soldOut = true;
        o.countSoldOut = true;
        moved = true;
      } else if (n > 0 && o.countSoldOut === true) {
        o.soldOut = false;
        o.countSoldOut = false;
        moved = true;
      }
    });
    return moved;
  }

  function isVariantElSoldOut(el) {
    if (!el) return false;
    var lbl = el.closest && el.closest("label.pdp-variant-option");
    return (
      Boolean(el.disabled || el.soldOut) ||
      (el.getAttribute && el.getAttribute("data-sold-out") === "true") ||
      Boolean(lbl && lbl.classList.contains("is-sold-out"))
    );
  }

  /* The product page of a product whose sizes are counted separately: a size
     the live count has just sold out is marked sold out like one the page was
     built with (remaining selectable for restock alerts), and if it was the
     size selected, the first size still on sale takes its place (firing
     `change`, so the price, the add buttons and the sticky bar follow as they
     do for a tap). */
  function markOptionSoldOut(radio, sold, lock) {
    var label = radio.closest?.("label");
    var small = label?.querySelector("small");
    if (sold) {
      radio.setAttribute("data-sold-out", "true");
      if (lock) {
        radio.disabled = true;
        radio.setAttribute("aria-disabled", "true");
      }
      if (!label) return;
      label.classList.add("is-sold-out");
      if (!small) {
        small = document.createElement("small");
        label.querySelector("span")?.append?.(document.createTextNode(" "), small);
      }
      small.className = "";
      small.textContent = "sold out";
    } else if (radio.getAttribute("data-sold-out")) {
      radio.removeAttribute("data-sold-out");
      if (lock) {
        radio.disabled = false;
        radio.removeAttribute("aria-disabled");
      }
      label?.classList.remove("is-sold-out");
      if (small?.textContent?.trim() === "sold out") small.remove();
    }
  }

  function liveStockEnabled() {
    var siteCfg = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
    if (siteCfg.showLiveStock === false) return false;
    if (window.location && window.location.protocol === "file:") return false;
    return true;
  }

  /* The last live answer, kept for the next page. Only the shop, home and
     product pages read /api/inventory on load; everywhere else the cart and
     search fell back to the build's counts, so a sold-out deodorant was on
     offer again one click away, and a line capped at 3 went to 4 (live audit
     2026-12-11). Applied here, before anything on the page is drawn. */
  var LIVE_SNAPSHOT_KEY = "yl_live_stock";
  var LIVE_SNAPSHOT_MS = 10 * 60 * 1000;
  var LIVE_RECHECK_MS = 60 * 1000;

  function readLiveSnapshot() {
    try {
      var snap = JSON.parse(localStorage.getItem(LIVE_SNAPSHOT_KEY));
      var age = Date.now() - snap.at;
      return age >= 0 && age < LIVE_SNAPSHOT_MS ? snap : null;
    } catch {
      return null;
    }
  }

  function writeLiveSnapshot(payload) {
    try {
      localStorage.setItem(
        LIVE_SNAPSHOT_KEY,
        JSON.stringify({ at: Date.now(), products: payload.products })
      );
    } catch {
      /* storage blocked: this page still has the live counts */
    }
  }

  var catalogProducts = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
  var rememberedStock = liveStockEnabled()
    ? applyLiveInventory(readLiveSnapshot(), catalogProducts)
    : [];
  var stockListeners = [];
  var liveReadPending = false;

  function tellStockChanged(ids) {
    stockListeners.forEach((listener) => {
      listener(ids);
    });
    if (window.YLCart && typeof window.YLCart.refreshStock === "function") {
      window.YLCart.refreshStock();
    }
  }

  /* The cart drawer and search ask for this as they open: a fresh count,
     unless one was read in the last minute. */
  window.YL_REFRESH_STOCK = function () {
    var snap = readLiveSnapshot();
    if (liveReadPending || (snap && Date.now() - snap.at < LIVE_RECHECK_MS)) return;
    fetchLiveInventory(catalogProducts);
  };

  /** One fetch per page load; `onChanged(ids)` only when a count moved. */
  function fetchLiveInventory(products, onChanged) {
    if (!liveStockEnabled()) return;
    if (typeof onChanged === "function") {
      stockListeners.push(onChanged);
      /* A product page's markup still shows the build's count. */
      if (rememberedStock.length) setTimeout(onChanged, 0, rememberedStock);
    }
    liveReadPending = true;
    /* One retry. A single failed read used to leave the page on its
       build-time counts for the whole visit, which is how a product the
       ledger had sold out showed "Only 5 left" with a live Add to Cart
       (live audit 2026-12-09: about one read in fourteen answered 503).
       A 429 is the rate limiter and is not retried. */
    var read = function (attempt) {
      fetch(LIVE_INVENTORY_URL, { headers: { Accept: "application/json" }, cache: "no-store" })
        .then((res) => {
          if (res && res.ok) return res.json();
          if (attempt === 0 && res && res.status !== 429) throw new Error("retry");
          return null;
        })
        .then((payload) => {
          liveReadPending = false;
          if (!payload) return;
          var changed = applyLiveInventory(payload, products);
          if (payload.products) writeLiveSnapshot(payload);
          if (changed.length) tellStockChanged(changed);
        })
        .catch(() => {
          /* Second failure: the static catalog stands. */
          if (attempt === 0) setTimeout(read, LIVE_INVENTORY_RETRY_MS, 1);
          else liveReadPending = false;
        });
    };
    read(0);
  }

  /* Re-renders just the cards whose count moved, in place, so filters,
     sort and scroll position are untouched. A card already revealed keeps
     its `in` class, so nothing painted is hidden again (the reveal gate's
     one rule). */
  function refreshLiveCards(ids) {
    var map = getProductMap();
    ids.forEach(function (id) {
      var p = map.get(id);
      if (!p) return;
      var cards = qsa('article.card[data-id="' + cssAttrEsc(id) + '"]');
      [...cards].forEach(function (old) {
        var holder = document.createElement("div");
        holder.innerHTML = cardHTML(p, { eager: true });
        var fresh = holder.firstElementChild;
        if (!fresh || !old.parentNode) return;
        if (old.classList.contains("in")) fresh.classList.add("in");
        /* A keyboard user may be ON this card when the live count lands;
           replacing the node dropped focus to <body>. Re-find the same
           control in the fresh card by its classes and put focus back. */
        var active = document.activeElement;
        var refocus = null;
        if (active && old.contains(active)) {
          var classes = String(active.className || "")
            .trim()
            .split(/\s+/)
            .filter(Boolean);
          refocus = active.tagName.toLowerCase() + (classes.length ? "." + classes.join(".") : "");
        }
        old.parentNode.replaceChild(fresh, old);
        if (refocus) {
          var again;
          try {
            again = fresh.querySelector(refocus);
          } catch {
            again = null;
          }
          again?.focus?.({ preventScroll: true });
        }
      });
    });
  }

  /* Price with an honest markdown: when a category sale is active
     (p.sale + p.originalPrice, both baked by build-site-data.js), show the
     sale price with the pre-sale price struck through -- the exact pattern
     bundlesHTML() already uses for a bundle's full price. No sale, no extra
     markup: renders the same bytes it always did. */
  /* The cheapest option a shopper can actually buy. Almost every variant
     product here has priceDelta >= 0 from a base that IS the cheapest, so
     this just returns p.price -- but frankincense-salve's 1oz option is
     -$6.00, which made its card advertise $19.99 while its own AggregateOffer
     floors at $13.99, so Google could surface "from $13.99" against a page
     saying $19.99 (audit C, finding L8). Sold-out options are excluded unless
     they are all sold out, matching variantPriceRange() in
     scripts/build-site-data.js so the card and the JSON-LD agree. */
  function lowestBuyablePrice(p) {
    if (!p || typeof p.price !== "number") return null;
    var opts = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
    var open = opts.filter((o) => {
      return o && !o.soldOut;
    });
    var pool = open.length ? open : opts;
    if (!pool.length) return p.price;
    return Math.min(
      ...pool.map((o) => {
        return p.price + (Number(o.priceDelta) || 0);
      })
    );
  }

  /* The floor price when the headline number would otherwise be the CEILING,
     else null. Anything card-shaped runs through this before printing. */
  function pricePrefixFrom(p) {
    var low = lowestBuyablePrice(p);
    return typeof low === "number" && low < p.price - 0.001 ? low : null;
  }

  /* "From $14" as a template, so the translator can say "Desde $14": a
     sentence with the price baked in never matched any dictionary phrase,
     so every "From" price stayed English on the Spanish site (2026-12 audit). */
  function priceFromHTML(amount) {
    var price = formatMoney(amount);
    return (
      '<span data-i18n-tpl="tpl.priceFrom" data-i18n-vars="' +
      i18nVarsAttr({ price: price }) +
      '">From ' +
      price +
      "</span>"
    );
  }

  function priceHTML(p) {
    if (p.id === "yallternative-gift-card") {
      return '<span class="price">' + priceFromHTML(p.price) + "</span>";
    }
    var from = pricePrefixFrom(p);
    var html =
      '<span class="price">' + (from === null ? formatMoney(p.price) : priceFromHTML(from));
    if (p.sale && typeof p.originalPrice === "number" && p.originalPrice > p.price) {
      html += ' <s class="original-price">' + formatMoney(p.originalPrice) + "</s>";
    }
    return html + "</span>";
  }

  /* ---------- What a product CARD shows as its price ----------
     Picker visibility (cardHasPicker) and default in-stock option selection
     (cardDefaultOption) are shared from storefront-utils.js so storefront
     cards and CMS previews agree. */

  /* The number a card prints, which is also the number the shop sorts on. */
  function cardDisplayPrice(p) {
    var opt = cardDefaultOption(p);
    if (opt) return p.price + (Number(opt.priceDelta) || 0);
    var from = pricePrefixFrom(p);
    return from === null ? p.price : from;
  }

  function cardPriceHTML(p, variantLabel) {
    var opt = (variantLabel ? findVariantOption(p, variantLabel) : null) || cardDefaultOption(p);
    if (!opt) return priceHTML(p);
    var vp = resolveVariantSalePricing
      ? resolveVariantSalePricing(p.price, p.originalPrice, opt.priceDelta, !!p.sale)
      : {
          price: p.price + (Number(opt.priceDelta) || 0),
          showStrike:
            !(Number(opt.priceDelta) || 0) &&
            !!p.sale &&
            typeof p.originalPrice === "number" &&
            p.originalPrice > p.price,
          originalPrice: p.originalPrice
        };
    var html = '<span class="price">' + formatMoney(vp.price);
    if (vp.showStrike) {
      html += ' <s class="original-price">' + formatMoney(vp.originalPrice) + "</s>";
    }
    return html + "</span>";
  }

  /* ---------- Size/scent/blend picker (only for products that have one) ----------
     The <option> value doubles as the exact label the button's
     data-item-custom1-value must match (see addToCartHTML() and cart.js's
     deltaForLabel()); data-delta feeds the price-update math in the
     change handler below. Real <select> means full keyboard/AT support
     for free -- no custom listbox widget needed for something this simple. */
  function variantSelectHTML(p, namePrefix) {
    if (p.id === "yallternative-gift-card") return "";
    if (!p.variants || !Array.isArray(p.variants.options) || !p.variants.options.length) return "";
    var firstAvailableSelected = false;
    var basePrice = typeof p.price === "number" ? p.price : 0;
    var pricesDiffer = p.variants.options.some((o) => {
      return o && Number(o.priceDelta);
    });
    var radioName = attrEsc((namePrefix || "variant-") + p.id);
    var options = p.variants.options
      .map((o) => {
        var delta = Number(o.priceDelta) || 0;
        var stateAttrs = "";
        var suffixHtml = "";
        if (o.soldOut) {
          stateAttrs = ' disabled aria-disabled="true" data-sold-out="true"';
          suffixHtml = " <small>sold out</small>";
        } else {
          if (pricesDiffer && typeof p.price === "number") {
            suffixHtml =
              ' <small class="pdp-variant-price">&middot; ' +
              formatMoney(basePrice + delta) +
              "</small>";
          }
          if (!firstAvailableSelected) {
            firstAvailableSelected = true;
            stateAttrs = " checked";
          }
        }
        return (
          '<label class="pdp-variant-option' +
          (o.soldOut ? " is-sold-out" : "") +
          '">' +
          '<input type="radio" class="variant-pill-input" name="' +
          radioName +
          '" value="' +
          attrEsc(o.label) +
          '" data-delta="' +
          delta +
          '"' +
          stateAttrs +
          ">" +
          "<span>" +
          attrEsc(o.label) +
          suffixHtml +
          "</span>" +
          "</label>"
        );
      })
      .join("");
    return (
      '<fieldset class="variant-pill-group pdp-variant-group" data-base-price="' +
      p.price +
      '" data-product-id="' +
      attrEsc(p.id) +
      '" data-i18n-tpl-aria-label="tpl.variantFor" data-i18n-vars="' +
      i18nVarsAttr({ variant: p.variants.name, product: p.name }) +
      '" aria-label="' +
      attrEsc(p.variants.name) +
      " for " +
      attrEsc(p.name) +
      '">' +
      '<legend class="variant-select-label">' +
      attrEsc(p.variants.name) +
      "</legend>" +
      options +
      "</fieldset>"
    );
  }

  /* ---------- Wishlist / "Saved For Later" (localStorage + in-memory cache) ---------- */
  var wishCache = null;
  var wishSet = null;
  var sharedWishlist = [];
  var sharedWishlistMeta = null;
  var wishUndoState = null;
  var wishStatusMessage = "";
  var MAX_SHARED_WISHLIST_ITEMS = 50;

  function wishKey(id, variantLabel) {
    return String(id || "") + "\u0000" + String(variantLabel || "");
  }

  function normalizeWishEntry(item) {
    if (typeof item === "string") {
      var s = item.trim();
      return s ? { id: s, variantLabel: "" } : null;
    }
    if (item && typeof item === "object" && typeof item.id === "string") {
      var id = item.id.trim();
      if (!id) return null;
      var v = typeof item.variantLabel === "string" ? item.variantLabel.trim() : "";
      return { id: id, variantLabel: v };
    }
    return null;
  }

  function normalizeWishlist(list) {
    if (!Array.isArray(list)) return [];
    var seen = new Set();
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var entry = normalizeWishEntry(list[i]);
      if (!entry) continue;
      var key = wishKey(entry.id, entry.variantLabel);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(entry);
    }
    return out;
  }

  function buildWishSet(entries) {
    var set = new Set();
    for (var i = 0; i < entries.length; i++) {
      set.add(wishKey(entries[i].id, entries[i].variantLabel));
    }
    return set;
  }

  function getActiveVariantForWishBtn(btn) {
    if (!btn) return "";
    if (typeof btn.closest === "function") {
      var card = btn.closest(".card");
      if (card && typeof card.querySelector === "function") {
        var pill = card.querySelector('.variant-pill-group input[type="radio"]:checked');
        if (pill && typeof pill.value === "string") return pill.value.trim();
        var sel = card.querySelector(".variant-select");
        if (sel && typeof sel.value === "string") return sel.value.trim();
      }
      var isPdp =
        (btn.classList && btn.classList.contains("pdp-wish-btn")) || !!btn.closest(".pdp-details");
      if (
        isPdp &&
        typeof document !== "undefined" &&
        typeof document.querySelector === "function"
      ) {
        var checked =
          document.querySelector('.pdp-details input[name="pdpVariant"]:checked') ||
          document.querySelector('input[name="pdpVariant"]:checked');
        if (checked && typeof checked.value === "string") return checked.value.trim();
        var pdpSel = document.querySelector(".pdp-details .variant-select");
        if (pdpSel && typeof pdpSel.value === "string") return pdpSel.value.trim();
      }
    }
    var attr = btn?.getAttribute?.("data-variant") ?? "";
    return attr ? attr.trim() : "";
  }

  /**
   * Retrieves the current wishlist array from in-memory cache / localStorage.
   * Migrates legacy bare string IDs into { id, variantLabel } objects on read.
   *
   * @return {!Array<{id: string, variantLabel: string}>} Normalized wishlist entries.
   */
  function getWishlist() {
    if (wishCache === null) {
      var hadLegacyStrings = false;
      try {
        var raw = localStorage.getItem(WISH_KEY);
        var parsed = raw ? JSON.parse(raw) : [];
        if (Array.isArray(parsed)) {
          hadLegacyStrings = parsed.some((x) => {
            return typeof x === "string";
          });
          wishCache = normalizeWishlist(parsed);
        } else {
          wishCache = [];
        }
      } catch {
        wishCache = [];
      }
      wishSet = buildWishSet(wishCache);
      if (hadLegacyStrings) {
        try {
          localStorage.setItem(WISH_KEY, JSON.stringify(wishCache));
        } catch {
          /* ignore storage restrictions */
        }
      }
    }
    return wishCache;
  }

  /**
   * Saves the current wishlist array to localStorage and updates UI.
   *
   * @param {!Array<string|{id: string, variantLabel: (string|undefined)}>} list Wishlist entries.
   */
  function saveWishlist(list) {
    wishCache = normalizeWishlist(list);
    wishSet = buildWishSet(wishCache);
    try {
      localStorage.setItem(WISH_KEY, JSON.stringify(wishCache));
    } catch {
      /* storage unavailable -- badge/drawer below still reflect this
         session's in-memory state, it just won't persist on reload */
    }
    updateWishBadge();
    renderWishDrawer();
  }

  function isDefaultVariantOption(id, variantLabel) {
    if (!id || !variantLabel) return false;
    var p = getProductMap().get(id);
    var def = p ? cardDefaultOption(p) : null;
    return !!(def && def.label === variantLabel);
  }

  /**
   * Checks if a product (and optional variant) is currently in the wishlist via O(1) Set lookup.
   *
   * @param {string} id The product ID string.
   * @param {string=} variantLabel Optional variant label.
   * @return {boolean} True if the product/variant is in the wishlist, false otherwise.
   */
  function isWished(id, variantLabel) {
    if (wishSet === null) {
      getWishlist();
    }
    var v = typeof variantLabel === "string" ? variantLabel.trim() : "";
    if (wishSet.has(wishKey(id, v))) return true;
    return !!(v && wishSet.has(wishKey(id, "")) && isDefaultVariantOption(id, v));
  }

  function syncWishButtons(id) {
    var buttons = id
      ? qsa('.wish-btn[data-id="' + cssAttrEsc(id) + '"]')
      : qsa(".wish-btn[data-id]");

    buttons.forEach(function (btn) {
      var itemID = btn.getAttribute("data-id");
      var active = isWished(itemID, getActiveVariantForWishBtn(btn));
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      if (!btn.hasAttribute("aria-label")) return;

      var product = getProductMap().get(itemID);
      var name = product ? product.name : "";
      var tplKey = active ? "tpl.removeFromSaved" : "tpl.saveForLater";
      var englishLabel = active
        ? "Remove " + name + " from saved items"
        : "Save " + name + " for later";
      /* Recompute from scratch and hand the whole thing back to
         translator.js, instead of English string-replacing whatever is
         currently in the attribute. Once this label can actually be
         translated (tpl.saveForLater / tpl.removeFromSaved -- see
         translator.js's file-header comment on templates), the attribute
         holds Spanish/German/etc, not the literal words "Save "/"Remove ",
         and a plain .replace() would silently stop matching -- the toggle
         would freeze on whichever state it was first rendered in. Clearing
         the cached original forces translateNode() to recapture this fresh
         English text before translating it, exactly like a first render. */
      btn.setAttribute("aria-label", englishLabel);
      btn.setAttribute("data-i18n-tpl-aria-label", tplKey);
      /* Raw JSON here, not i18nVarsAttr(): that helper entity-escapes for an
         HTML string, and setAttribute() does no decoding -- the stored value
         was `{&quot;product&quot;:…}`, JSON.parse threw, and every card's
         save button read "Guardar {product} para más tarde" in five
         languages (live audit 2026-09-03). */
      btn.setAttribute("data-i18n-vars", JSON.stringify({ product: name }));
      btn.__ylOriginalAriaLabel = undefined;
      if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.translateNode === "function") {
        window.YL_TRANSLATOR.translateNode(btn, window.YL_TRANSLATOR.getCurrentLanguage());
      }
    });
  }

  /**
   * Toggles the presence of a product (and optional variant) in the wishlist and updates UI states.
   *
   * @param {string} id The product ID string.
   * @param {string=} variantLabel Optional variant label.
   */
  function toggleWish(id, variantLabel) {
    var cleanId = typeof id === "string" ? id.trim() : "";
    if (!cleanId) return;
    var cleanVariant = typeof variantLabel === "string" ? variantLabel.trim() : "";
    var list = getWishlist().slice();
    var idx = -1;
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === cleanId && list[i].variantLabel === cleanVariant) {
        idx = i;
        break;
      }
    }
    if (idx === -1 && cleanVariant && isDefaultVariantOption(cleanId, cleanVariant)) {
      for (var j = 0; j < list.length; j++) {
        if (list[j].id === cleanId && list[j].variantLabel === "") {
          idx = j;
          break;
        }
      }
    }
    var added = idx === -1;
    if (added) list.push({ id: cleanId, variantLabel: cleanVariant });
    else list.splice(idx, 1);
    wishUndoState = null;
    saveWishlist(list);
    syncWishButtons(cleanId);
    /* Only the add half. A wishlist save is the strongest "I want this but not
       today" signal the shop gets, and it is the natural companion to Product
       View in a "looked, saved, never bought" report. The product id only --
       no list contents, nothing that would describe this shopper. */
    if (added && cleanId && typeof window.plausible === "function") {
      window.plausible("Wishlist Add", { props: { product: cleanId } });
    }
  }

  function addWish(id, variantLabel) {
    var cleanId = typeof id === "string" ? id.trim() : "";
    if (!cleanId) return false;
    var cleanVariant = typeof variantLabel === "string" ? variantLabel.trim() : "";
    var list = getWishlist().slice();
    var exists = list.some((e) => {
      return (
        e.id === cleanId &&
        (e.variantLabel === cleanVariant ||
          (cleanVariant && e.variantLabel === "" && isDefaultVariantOption(cleanId, cleanVariant)))
      );
    });
    if (!exists) {
      list.push({ id: cleanId, variantLabel: cleanVariant });
      wishUndoState = null;
      saveWishlist(list);
      syncWishButtons(cleanId);
      if (window.plausible) {
        window.plausible("Wishlist Add", { props: { product: cleanId } });
      }
    } else {
      updateWishBadge();
      renderWishDrawer();
      syncWishButtons(cleanId);
    }
    return !exists;
  }

  window.YL_WISHLIST = {
    getWishlist: getWishlist,
    isWished: isWished,
    add: addWish
  };

  /**
   * Generates a stateless shareable link encoding saved wishlist items and variants.
   *
   * @param {!Array<string|{id: string, variantLabel: (string|undefined)}>=} items Optional list (defaults to current wishlist).
   * @return {string} Shareable URL or empty string when empty.
   */
  function generateShareWishlistUrl(items) {
    var entries = normalizeWishlist(items !== undefined ? items : getWishlist());
    if (!entries.length) return "";
    var compact = entries
      .map((it) => {
        return it.variantLabel ? it.id + ":" + it.variantLabel : it.id;
      })
      .join(",");
    var origin =
      typeof window !== "undefined" && window.location && window.location.origin
        ? window.location.origin
        : "";
    return origin + "/shop.html?wishlist=" + encodeURIComponent(compact);
  }

  function attachSharedWishlistMeta(arr, unavailableCount, defaultedVariantCount) {
    return Object.defineProperties(arr, {
      unavailableCount: { value: unavailableCount, configurable: true },
      defaultedVariantCount: { value: defaultedVariantCount, configurable: true }
    });
  }

  /**
   * Parses and validates a ?wishlist= query parameter against the product catalog.
   * Caps token count, rejects unknown IDs and prototype keys, and tracks unavailable
   * products and defaulted variant labels via non-enumerable metadata on the returned array.
   *
   * @param {string} wishlistStr Raw wishlist parameter value.
   * @param {(!Array<!Object>|!Object)=} catalog Optional catalog array or { products } object.
   * @return {!Array<{id: string, variantLabel: string}>} Validated wishlist entries.
   */
  function parseSharedWishlistParam(wishlistStr, catalog) {
    if (!wishlistStr || typeof wishlistStr !== "string") {
      return attachSharedWishlistMeta([], 0, 0);
    }
    var pMap;
    if (catalog) {
      var list = Array.isArray(catalog)
        ? catalog
        : Array.isArray(catalog.products)
          ? catalog.products
          : [];
      pMap = new Map();
      for (var c = 0; c < list.length; c++) {
        if (list[c] && list[c].id) pMap.set(list[c].id, list[c]);
      }
    } else {
      pMap = getProductMap();
    }

    var tokens = wishlistStr.split(",").slice(0, MAX_SHARED_WISHLIST_ITEMS);
    var seen = new Set();
    var out = [];
    var unavailableCount = 0;
    var defaultedVariantCount = 0;
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i].trim();
      if (!token) continue;
      var parts = token.split(":");
      var id = parts[0].trim();
      if (!id || id === "__proto__" || id === "constructor" || id === "prototype") {
        unavailableCount++;
        continue;
      }
      var product = pMap.get(id);
      if (!product) {
        unavailableCount++;
        continue;
      }
      var rawVariant = parts.slice(1).join(":").trim();
      var variantValid = !!(rawVariant && findVariantOption(product, rawVariant));
      var validVariant = variantValid ? rawVariant : "";
      var key = wishKey(id, validVariant);
      if (seen.has(key)) continue;
      seen.add(key);
      if (rawVariant && !variantValid) defaultedVariantCount++;
      out.push({ id: id, variantLabel: validVariant });
    }
    return attachSharedWishlistMeta(out, unavailableCount, defaultedVariantCount);
  }

  function hydrateSharedWishlist() {
    if (
      typeof window === "undefined" ||
      !window.location ||
      typeof window.location.search !== "string" ||
      !window.location.search
    ) {
      return false;
    }
    var params;
    try {
      params = new URLSearchParams(window.location.search);
    } catch {
      return false;
    }
    var param = params.get("wishlist");
    if (!param) return false;
    var parsed = parseSharedWishlistParam(param);
    if (window.history && typeof window.history.replaceState === "function") {
      try {
        params.delete("wishlist");
        var nextSearch = params.toString();
        var nextUrl =
          (window.location.pathname || "") +
          (nextSearch ? "?" + nextSearch : "") +
          (window.location.hash || "");
        window.history.replaceState(null, "", nextUrl);
      } catch {
        /* ignore history restriction */
      }
    }
    sharedWishlist = parsed.slice();
    sharedWishlistMeta = {
      unavailableCount: parsed.unavailableCount || 0,
      defaultedVariantCount: parsed.defaultedVariantCount || 0,
      emptyInvalid: !parsed.length
    };
    wishUndoState = null;
    wishStatusMessage = "";
    openWishDrawer();
    return true;
  }

  function saveAllSharedWishlist() {
    if (!sharedWishlist.length) return false;
    var prevList = getWishlist().map((entry) => {
      return { id: entry.id, variantLabel: entry.variantLabel };
    });
    var prevShared = sharedWishlist.slice();
    var prevMeta = sharedWishlistMeta ? Object.assign({}, sharedWishlistMeta) : null;
    var merged = normalizeWishlist(prevList.concat(prevShared));
    var addedCount = Math.max(0, merged.length - prevList.length);
    sharedWishlist = [];
    sharedWishlistMeta = null;
    wishStatusMessage = "";
    wishUndoState = {
      prevList: prevList,
      sharedItems: prevShared,
      sharedMeta: prevMeta,
      addedCount: addedCount,
      totalShared: prevShared.length
    };
    saveWishlist(merged);
    syncWishButtons();
    return true;
  }

  function undoSaveAllSharedWishlist() {
    if (!wishUndoState) return false;
    var snap = wishUndoState;
    wishUndoState = null;
    sharedWishlist = snap.sharedItems.slice();
    sharedWishlistMeta = snap.sharedMeta;
    wishStatusMessage = { k: "wish.restoredList", f: "Restored your saved list." };
    saveWishlist(snap.prevList);
    syncWishButtons();
    return true;
  }

  function dismissSharedWishlist() {
    sharedWishlist = [];
    sharedWishlistMeta = null;
    wishUndoState = null;
    wishStatusMessage = "";
    renderWishDrawer();
  }

  function saveOneSharedWishlistItem(id, variantLabel) {
    var cleanId = typeof id === "string" ? id.trim() : "";
    if (!cleanId) return false;
    var cleanVariant = typeof variantLabel === "string" ? variantLabel.trim() : "";
    var p = getProductMap().get(cleanId);
    sharedWishlist = sharedWishlist.filter((entry) => {
      return !(entry.id === cleanId && (entry.variantLabel || "") === cleanVariant);
    });
    if (
      !sharedWishlist.length &&
      sharedWishlistMeta &&
      !sharedWishlistMeta.unavailableCount &&
      !sharedWishlistMeta.defaultedVariantCount &&
      !sharedWishlistMeta.emptyInvalid
    ) {
      sharedWishlistMeta = null;
    }
    wishStatusMessage = p
      ? { k: "tpl.wishSavedItem", v: { product: p.name }, f: "Saved " + p.name + " to your list." }
      : { k: "wish.savedItemFallback", f: "Saved item to your list." };
    addWish(cleanId, cleanVariant);
    return true;
  }

  /**
   * Updates the text content of the header wishlist count badge and keeps
   * #wishToggle's aria-label aligned with the visible badge text (WCAG 2.5.3).
   */
  function updateWishBadge() {
    var badge = byId("wishCount");
    var count = getWishlist().length;
    if (badge) badge.textContent = count > 0 ? String(count) : "";
    var toggle = document.getElementById("wishToggle");
    if (toggle) {
      var enBase =
        toggle.getAttribute("data-base-aria-label") ||
        toggle.getAttribute("aria-label") ||
        "Open your saved items";
      if (!toggle.getAttribute("data-base-aria-label")) {
        toggle.setAttribute("data-base-aria-label", enBase);
      }
      var lang =
        window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.getCurrentLanguage === "function"
          ? window.YL_TRANSLATOR.getCurrentLanguage()
          : "en";
      var base =
        lang &&
        lang !== "en" &&
        window.YL_TRANSLATOR &&
        typeof window.YL_TRANSLATOR.t === "function"
          ? window.YL_TRANSLATOR.t("nav.savedItems", enBase)
          : enBase;
      if (lang && lang !== "en") {
        toggle.setAttribute("data-yl-localized", lang);
        delete toggle.__ylOriginalAriaLabel;
      } else {
        toggle.removeAttribute("data-yl-localized");
        delete toggle.__ylOriginalAriaLabel;
      }
      toggle.setAttribute("aria-label", count > 0 ? base + ", " + count : base);
    }
  }

  /* Cross-tab state synchronization for Wishlist, Recently Viewed & Theme */
  window.addEventListener("storage", (e) => {
    if (e.key === WISH_KEY) {
      wishCache = null;
      wishSet = null;
      getWishlist();
      updateWishBadge();
      renderWishDrawer();
      syncWishButtons();
    } else if (e.key === "yl-recently-viewed" && browsingExtras) {
      browsingExtras._reset();
      getRecentlyViewed();
      renderRecentlyViewedCarousel();
    } else if (e.key === "yl-theme" && (e.newValue === "dark" || e.newValue === "light")) {
      applyTheme(e.newValue);
    }
  });
  function initWishNavButton() {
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
    updateWishBadge();
  }
  function ensureWishDrawer() {
    if (byId("wishDrawer")) return;
    var backdrop = document.createElement("div");
    backdrop.className = "wish-backdrop";
    backdrop.id = "wishBackdrop";
    var drawer = document.createElement("div");
    drawer.className = "wish-drawer";
    drawer.id = "wishDrawer";
    drawer.setAttribute("role", "dialog");
    drawer.setAttribute("aria-modal", "true");
    drawer.setAttribute("aria-labelledby", "wishDrawerTitle");
    /* Same off-canvas-but-still-in-the-DOM issue as the mobile nav below:
       closed just moves the drawer off-screen via transform, so its
       close/checkout/remove buttons stay tabbable and screen-reader-
       visible unless explicitly made inert while closed. */
    drawer.setAttribute("inert", "");
    drawer.innerHTML =
      '<div class="wish-drawer-head"><h3 id="wishDrawerTitle" data-i18n="wish.title">' +
      attrEsc(tr("wish.title", null, "Saved For Later")) +
      "</h3>" +
      '<button class="wish-drawer-close" id="wishClose" type="button" aria-label="' +
      attrEsc(tr("wish.close", null, "Close saved items")) +
      '" data-i18n-aria-label="wish.close">&times;</button></div>' +
      '<div class="wish-drawer-body" id="wishBody"></div>' +
      '<div class="wish-drawer-foot">' +
      '<button class="btn btn-primary btn-block wish-add-all-btn" id="wishAddAllBtn" type="button" data-i18n="pdp.addAllToCart">' +
      attrEsc(tr("pdp.addAllToCart", null, "Add All to Cart")) +
      "</button>" +
      '<button class="btn btn-outline btn-block" type="button" data-yl-cart-open data-i18n="wish.viewCartCheckout">' +
      attrEsc(tr("wish.viewCartCheckout", null, "View Cart & Checkout")) +
      "</button>" +
      '<button class="btn btn-outline btn-block wish-share-btn" id="wishShareBtn" type="button" data-i18n="wish.share">' +
      attrEsc(tr("wish.share", null, "Share Wishlist")) +
      "</button>" +
      '<div class="wish-share-fallback" id="wishShareFallback" hidden>' +
      '<label class="sr-only" for="wishShareInput">Wishlist share link</label>' +
      '<div class="wish-share-fallback-row">' +
      '<input class="wish-share-input" id="wishShareInput" name="wishlistShareUrl" type="text" readonly>' +
      '<button class="btn btn-outline btn-sm wish-share-copy-btn" id="wishShareCopyBtn" type="button">Copy</button>' +
      "</div>" +
      '<p class="wish-share-status muted" id="wishShareStatus" role="status" aria-live="polite"></p>' +
      "</div>" +
      '<p class="muted" data-i18n="wish.storageNote">' +
      attrEsc(
        tr(
          "wish.storageNote",
          null,
          'Saved items live in this browser only. Tap "Add to Cart" on anything above, then check out securely right here.'
        )
      ) +
      "</p>" +
      "</div>";
    document.body.appendChild(backdrop);
    document.body.appendChild(drawer);
    if (a11y && typeof a11y.announce === "function") {
      a11y.announce("", { container: drawer });
    }
    backdrop.addEventListener("click", closeWishDrawer);
    byId("wishClose").addEventListener("click", closeWishDrawer);
    var wishShareBtn = byId("wishShareBtn");
    var wishShareFallback = byId("wishShareFallback");
    var wishShareInput = byId("wishShareInput");
    var wishShareCopyBtn = byId("wishShareCopyBtn");
    var wishShareStatus = byId("wishShareStatus");
    var wishShareTimer = null;
    var wishCopyTimer = null;
    var selectShareInput = function () {
      if (!wishShareInput) return;
      wishShareInput?.focus?.();
      wishShareInput?.select?.();
    };
    var copyViaClipboard = function (url, onOk, onFail) {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        navigator.clipboard.writeText(url).then(onOk).catch(onFail);
      } else {
        onFail();
      }
    };
    var showShareFallback = function (url) {
      if (!wishShareFallback || !wishShareInput) return;
      wishShareInput.value = url;
      wishShareFallback.hidden = false;
      if (wishShareStatus) {
        wishShareStatus.textContent = tr("wish.copyPrompt", null, "Copy your wishlist share link:");
      }
      selectShareInput();
    };
    function syncWishShareLabel() {
      if (!wishShareBtn) return;
      var copied = wishShareTimer !== null;
      var key = copied ? "wish.linkCopied" : "wish.share";
      var en = copied ? "Link Copied to Clipboard!" : "Share Wishlist";
      wishShareBtn.setAttribute("data-i18n", key);
      wishShareBtn.textContent = tr(key, null, en);
      wishShareBtn.__ylOriginalText = en;
    }
    function syncWishDrawerChrome() {
      var titleEl = byId("wishDrawerTitle");
      if (titleEl) {
        titleEl.textContent = tr("wish.title", null, "Saved For Later");
        titleEl.__ylOriginalText = "Saved For Later";
      }
      var closeEl = byId("wishClose");
      if (closeEl) {
        closeEl.setAttribute("aria-label", tr("wish.close", null, "Close saved items"));
        closeEl.__ylOriginalAriaLabel = "Close saved items";
      }
      var addAllEl = byId("wishAddAllBtn");
      if (addAllEl) {
        addAllEl.textContent = tr("pdp.addAllToCart", null, "Add All to Cart");
        addAllEl.__ylOriginalText = "Add All to Cart";
      }
      var checkoutEl =
        typeof drawer.querySelector === "function"
          ? drawer.querySelector("[data-yl-cart-open]")
          : null;
      if (checkoutEl) {
        checkoutEl.textContent = tr("wish.viewCartCheckout", null, "View Cart & Checkout");
        checkoutEl.__ylOriginalText = "View Cart & Checkout";
      }
      var noteEl =
        typeof drawer.querySelector === "function"
          ? drawer.querySelector('[data-i18n="wish.storageNote"]')
          : null;
      if (noteEl) {
        var noteEn =
          'Saved items live in this browser only. Tap "Add to Cart" on anything above, then check out securely right here.';
        noteEl.textContent = tr("wish.storageNote", null, noteEn);
        noteEl.__ylOriginalText = noteEn;
      }
      syncWishShareLabel();
      var wishBodyEl = byId("wishBody");
      if (wishBodyEl && (wishBodyEl.innerHTML || (drawer && drawer.classList.contains("open")))) {
        renderWishDrawer();
      }
    }
    syncWishDrawerChrome();
    document.addEventListener("yl-language-changed", function () {
      syncWishDrawerChrome();
      updateWishBadge();
    });
    if (wishShareBtn) {
      wishShareBtn.addEventListener("click", function () {
        var url = generateShareWishlistUrl(getWishlist());
        if (!url) return;
        copyViaClipboard(
          url,
          function () {
            if (wishShareFallback) wishShareFallback.hidden = true;
            if (wishShareTimer) clearTimeout(wishShareTimer);
            wishShareTimer = setTimeout(function () {
              wishShareTimer = null;
              syncWishShareLabel();
            }, 3000);
            syncWishShareLabel();
            if (a11y && typeof a11y.announce === "function") {
              a11y.announce(tr("wish.linkCopied", null, "Wishlist link copied to clipboard"), {
                container: drawer
              });
            }
          },
          function () {
            showShareFallback(url);
          }
        );
      });
    }
    if (wishShareCopyBtn) {
      wishShareCopyBtn.addEventListener("click", function () {
        var url =
          (wishShareInput && wishShareInput.value) || generateShareWishlistUrl(getWishlist());
        if (!url) return;
        selectShareInput();
        var markCopied = function () {
          wishShareCopyBtn.textContent = "Copied!";
          if (wishShareStatus) wishShareStatus.textContent = "Link copied to clipboard.";
          if (wishCopyTimer) clearTimeout(wishCopyTimer);
          wishCopyTimer = setTimeout(function () {
            wishShareCopyBtn.textContent = "Copy";
            wishCopyTimer = null;
          }, 3000);
        };
        copyViaClipboard(url, markCopied, function () {
          if (wishShareStatus) {
            wishShareStatus.textContent = "Link selected \u2014 press Ctrl+C or Cmd+C to copy.";
          }
        });
      });
    }
    /* Close and release background inert before cart.js's document-level click
       handler opens #yl-cart-drawer, so the cart drawer is never left inert. */
    drawer.addEventListener("click", function (e) {
      if (
        e.target &&
        typeof e.target.closest === "function" &&
        e.target.closest("[data-yl-cart-open], .yl-add-item, [data-yl-add]")
      ) {
        closeWishDrawer();
      }
    });
  }

  var DIALOG_FOCUSABLE_SELECTOR =
    'button:not(:disabled), a[href], input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not(:disabled)';

  function trapDialogTabFocus(e, container, opts) {
    a11y?.trapDialogTabFocus?.(e, container, DIALOG_FOCUSABLE_SELECTOR, opts);
  }

  document.addEventListener("keydown", (e) => {
    var drawer = byId("wishDrawer");
    if (!drawer) return;
    if (e.key === "Escape") {
      closeWishDrawer();
      return;
    }
    // Focus trap: while open, Tab/Shift+Tab should cycle only through
    // the drawer's own controls, not escape into the rest of the page
    // (which a keyboard user would otherwise have to tab all the way
    // through -- header, hero, every product card -- to get back).
    if (e.key === "Tab" && drawer.classList.contains("open")) {
      trapDialogTabFocus(e, drawer);
    }
  });
  function setWishBackgroundInert(on) {
    a11y?.setSiblingsInert?.(on, [byId("wishDrawer"), byId("wishBackdrop")], "data-wish-inert");
  }
  function openWishDrawer() {
    ensureWishDrawer();
    renderWishDrawer();
    var backdrop = byId("wishBackdrop");
    if (backdrop) backdrop.classList.add("open");
    var d = byId("wishDrawer");
    if (d) {
      d.classList.add("open");
      d.removeAttribute("inert");
    }
    setWishBackgroundInert(true);
    var wishToggle = byId("wishToggle");
    if (wishToggle) wishToggle.setAttribute("aria-expanded", "true");
    var closeBtn = byId("wishClose");
    if (closeBtn) closeBtn.focus();
  }
  function closeWishDrawer() {
    var b = byId("wishBackdrop"),
      d = byId("wishDrawer");
    var wasOpen = !!(d && d.classList.contains("open"));
    if (b) b.classList.remove("open");
    if (d) {
      d.classList.remove("open");
      d.setAttribute("inert", "");
    }
    var fallback = byId("wishShareFallback");
    if (fallback) fallback.hidden = true;
    setWishBackgroundInert(false);
    var wishToggle = byId("wishToggle");
    if (wishToggle) wishToggle.setAttribute("aria-expanded", "false");
    // Setting `inert` blurs focus out from under a keyboard user if it was
    // inside the drawer (e.g. pressing Escape mid-tab) -- send it somewhere
    // sensible instead of letting it fall back to <body>. Only do this if
    // the drawer was actually open, since Escape is listened for globally.
    if (wasOpen) {
      var trigger = byId("wishToggle");
      if (trigger) trigger.focus();
    }
  }
  function buildSharedWishlistNotice(sharedCount, meta) {
    if (!meta) return "";
    var u = meta.unavailableCount || 0;
    var d = meta.defaultedVariantCount || 0;
    var unavailMsg = function (all) {
      if (all && u > 1) {
        return tr(
          "tpl.wishSharedAllUnavailableOther",
          { count: u },
          "All " + u + " items in this link are no longer available."
        );
      }
      return tr(
        u === 1 ? "tpl.wishSharedUnavailableOne" : "tpl.wishSharedUnavailableOther",
        { count: u },
        u +
          (u === 1 ? " item in this link is" : " items in this link are") +
          " no longer available."
      );
    };
    if (!sharedCount) {
      if (u > 0) return unavailMsg(true);
      return meta.emptyInvalid
        ? tr(
            "wish.sharedAllUnavailable",
            null,
            "The items in this shared link are no longer available."
          )
        : "";
    }
    var parts = [];
    if (u > 0) parts.push(unavailMsg(false));
    if (d > 0) {
      parts.push(
        tr(
          d === 1 ? "tpl.wishSharedDefaultedOne" : "tpl.wishSharedDefaultedOther",
          { count: d },
          d +
            (d === 1 ? " item\u2019s option was" : " items\u2019 options were") +
            " unavailable and defaulted to the standard option."
        )
      );
    }
    return parts.join(" ");
  }

  function resolveWishItems(entries, pMap) {
    return entries
      .map((entry) => {
        var product = pMap.get(entry.id);
        return product ? { product: product, variantLabel: entry.variantLabel || "" } : null;
      })
      .filter(Boolean);
  }

  function buildWishlistCartLines(resolvedItems) {
    var items = [];
    var skippedCount = 0;
    (resolvedItems || []).forEach(function (entry) {
      var p = entry && entry.product;
      if (
        !p ||
        p.id === "yallternative-gift-card" ||
        p.comingSoon ||
        p.stock === 0 ||
        p.inStock === false
      ) {
        skippedCount++;
        return;
      }
      var opts = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
      var avail = opts.filter(function (o) {
        return o && !o.soldOut;
      });
      var req = typeof entry.variantLabel === "string" ? entry.variantLabel.trim() : "";
      var reqOpt = req ? findVariantOption(p, req) : null;
      if ((opts.length && !avail.length) || (reqOpt && reqOpt.soldOut)) {
        skippedCount++;
        return;
      }
      var opt = reqOpt && !reqOpt.soldOut ? reqOpt : avail[0] || null;
      var cap = sizeStockLeft(p, opt ? opt.label : null);
      if (cap === 0) {
        skippedCount++;
        return;
      }
      var line = {
        id: p.id,
        name: p.name,
        price: p.price,
        image: p.image || p.img || "",
        category: p.category || "",
        qty: 1
      };
      if (typeof cap === "number" && cap > 0) line.maxQty = cap;
      if (opt) {
        line.variantName = p.variants.name || "Option";
        line.variantLabel = opt.label;
        line.variantDelta = Number(opt.priceDelta) || 0;
      }
      items.push(line);
    });
    return { items: items, skippedCount: skippedCount };
  }

  function addAllWishlistToCart(source) {
    var bulk = buildWishlistCartLines(
      resolveWishItems(source === "shared" ? sharedWishlist : getWishlist(), getProductMap())
    );
    if (!bulk.items.length) return false;
    closeWishDrawer();
    if (window.YLCart && typeof window.YLCart.addItems === "function") {
      window.YLCart.addItems(bulk.items);
    } else if (window.YLCart && typeof window.YLCart.addItem === "function") {
      bulk.items.forEach(window.YLCart.addItem);
    }
    if (bulk.skippedCount > 0 && a11y && typeof a11y.announce === "function") {
      var n = bulk.items.length;
      var s = bulk.skippedCount;
      var cartDrawer = byId("yl-cart-drawer");
      a11y.announce(
        n +
          (n === 1 ? " item" : " items") +
          " added to cart. " +
          s +
          (s === 1
            ? " unavailable or gift card item was"
            : " unavailable or gift card items were") +
          " skipped.",
        cartDrawer ? { container: cartDrawer } : undefined
      );
    }
    return true;
  }

  function wishItemHTML(item, isShared) {
    var p = item.product;
    var v = item.variantLabel;
    var variantHTML = v
      ? '<p class="wish-item-variant muted">' +
        attrEsc(p.variants && p.variants.name ? p.variants.name + ": " + v : v) +
        "</p>"
      : "";
    var itemLabel = v ? p.name + " (" + v + ")" : p.name;
    var secondaryBtn = isShared
      ? '<button class="wish-text-btn wish-save-one" type="button" aria-label="' +
        attrEsc(
          tr("tpl.wishSaveToSaved", { product: itemLabel }, "Save " + itemLabel + " to saved items")
        ) +
        '" data-id="' +
        attrEsc(p.id) +
        '" data-variant="' +
        attrEsc(v) +
        '">' +
        attrEsc(tr("wish.save", null, "Save")) +
        "</button>"
      : '<button class="wish-remove" type="button" aria-label="' +
        attrEsc(
          tr(
            "tpl.removeFromSaved",
            { product: itemLabel },
            "Remove " + itemLabel + " from saved items"
          )
        ) +
        '" data-id="' +
        attrEsc(p.id) +
        '" data-variant="' +
        attrEsc(v) +
        '">' +
        attrEsc(tr("orders.claimRemovePhoto", null, "Remove")) +
        "</button>";
    return (
      '<div class="wish-item">' +
      pictureHTML(p, { single: true, width: 64, height: 64 }) +
      '<div class="wish-item-body">' +
      "<h4>" +
      attrEsc(p.name) +
      "</h4>" +
      variantHTML +
      /* The price of the option Add to Cart adds, as on the card: this
         row said "From $14" beside a button that added the $20 jar. */
      cardPriceHTML(p, v) +
      '<div class="wish-item-actions">' +
      addToCartHTML(p, "", v ? { variantLabel: v } : undefined) +
      secondaryBtn +
      "</div>" +
      "</div></div>"
    );
  }

  function renderWishDrawer() {
    var body = byId("wishBody");
    if (!body) return;
    var drawer = document.getElementById("wishDrawer");
    var foot =
      (drawer && typeof drawer.querySelector === "function"
        ? drawer.querySelector(".wish-drawer-foot")
        : null) || document.querySelector(".wish-drawer-foot");
    var pMap = getProductMap();
    var items = resolveWishItems(getWishlist(), pMap);
    var sharedItems = resolveWishItems(sharedWishlist, pMap);
    var personalBulk = buildWishlistCartLines(items);
    var sharedBulk = buildWishlistCartLines(sharedItems);
    var addAllBtn =
      byId("wishAddAllBtn") ||
      (foot && typeof foot.querySelector === "function"
        ? foot.querySelector("#wishAddAllBtn")
        : null);
    var noticeText = buildSharedWishlistNotice(sharedItems.length, sharedWishlistMeta);
    var hasSharedSection = !!(sharedItems.length || noticeText);
    var hasUndoBar = !!wishUndoState;

    var statusText = wishStatusMessage
      ? typeof wishStatusMessage === "string"
        ? wishStatusMessage
        : tr(wishStatusMessage.k, wishStatusMessage.v || null, wishStatusMessage.f)
      : "";

    if (!items.length && !hasSharedSection && !hasUndoBar) {
      if (foot) foot.hidden = true;
      if (addAllBtn) addAllBtn.hidden = true;
      var loc = typeof window !== "undefined" && window.location;
      var onShop = !!(
        loc &&
        typeof loc.pathname === "string" &&
        /\/shop\.html$/.test(loc.pathname)
      );
      body.innerHTML =
        (statusText
          ? '<p class="wish-status-note muted" role="status" aria-live="polite">' +
            attrEsc(statusText) +
            "</p>"
          : "") +
        '<div class="wish-empty"><span class="glyph" aria-hidden="true"><svg class="yl-icon" width="20" height="20" ' +
        _S.b +
        '><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg></span><p>' +
        attrEsc(
          tr(
            "wish.empty",
            null,
            "Nothing saved yet. Tap the heart on anything in the shop to keep it here."
          )
        ) +
        "</p>" +
        (onShop
          ? ""
          : '<a class="btn btn-outline btn-sm wish-empty-cta" href="/shop.html">' +
            attrEsc(tr("wish.browseShop", null, "Browse shop")) +
            "</a>") +
        "</div>";
      return;
    }

    if (foot) foot.hidden = !items.length;
    if (addAllBtn) addAllBtn.hidden = !personalBulk.items.length;
    var html = "";
    if (hasSharedSection) {
      var sn = sharedItems.length;
      var sharedHeading = sn
        ? tr(
            sn === 1 ? "tpl.wishSharedWithYouOne" : "tpl.wishSharedWithYouOther",
            { count: sn },
            "Shared With You (" + sn + " " + (sn === 1 ? "item" : "items") + ")"
          )
        : tr("wish.sharedWithYou", null, "Shared With You");
      html +=
        '<section class="wish-shared-card" aria-labelledby="wishSharedHeading">' +
        '<div class="wish-shared-head">' +
        '<h4 class="wish-shared-title" id="wishSharedHeading">' +
        attrEsc(sharedHeading) +
        "</h4>" +
        '<div class="wish-shared-actions">' +
        (sharedBulk.items.length
          ? '<button class="btn btn-primary btn-sm wish-shared-add-all" type="button">' +
            attrEsc(tr("pdp.addAllToCart", null, "Add All to Cart")) +
            "</button>"
          : "") +
        (sn
          ? '<button class="btn ' +
            (sharedBulk.items.length ? "btn-outline" : "btn-primary") +
            ' btn-sm wish-save-all" type="button">' +
            attrEsc(tr("wish.saveAll", null, "Save All to My List")) +
            "</button>"
          : "") +
        '<button class="wish-text-btn wish-dismiss" type="button">' +
        attrEsc(tr("wish.dismiss", null, "Dismiss")) +
        "</button>" +
        "</div></div>" +
        (noticeText
          ? '<p class="wish-notice" role="status" aria-live="polite">' +
            attrEsc(noticeText) +
            "</p>"
          : "") +
        (sn
          ? '<div class="wish-shared-list">' +
            sharedItems
              .map((item) => {
                return wishItemHTML(item, true);
              })
              .join("") +
            "</div>"
          : "") +
        "</section>" +
        '<hr class="wish-divider">';
    }
    if (hasUndoBar) {
      var ac = wishUndoState.addedCount;
      var undoText =
        ac > 0
          ? tr(
              ac === 1 ? "tpl.wishSavedSharedOne" : "tpl.wishSavedSharedOther",
              { count: ac },
              "Saved " + ac + " shared " + (ac === 1 ? "item" : "items") + " to your list."
            )
          : tr("wish.allSharedAlreadySaved", null, "All shared items were already in your list.");
      html +=
        '<div class="wish-undo-bar" role="status" aria-live="polite">' +
        "<span>" +
        attrEsc(undoText) +
        "</span>" +
        '<button class="wish-text-btn wish-undo" type="button">' +
        attrEsc(tr("cart.undo", null, "Undo")) +
        "</button>" +
        "</div>";
    } else if (statusText) {
      html +=
        '<p class="wish-status-note muted" role="status" aria-live="polite">' +
        attrEsc(statusText) +
        "</p>";
    }

    if (hasSharedSection || hasUndoBar) {
      html +=
        '<section class="wish-saved-section" aria-labelledby="wishSavedHeading">' +
        '<h4 class="wish-section-label" id="wishSavedHeading">' +
        attrEsc(
          tr(
            "tpl.wishYourSavedItems",
            { count: items.length },
            "Your Saved Items (" + items.length + ")"
          )
        ) +
        "</h4>" +
        (items.length
          ? items
              .map((item) => {
                return wishItemHTML(item, false);
              })
              .join("")
          : '<p class="wish-saved-empty muted">' +
            attrEsc(tr("wish.noPersonalSaved", null, "No personal items saved yet.")) +
            "</p>") +
        "</section>";
    } else {
      html += items
        .map((item) => {
          return wishItemHTML(item, false);
        })
        .join("");
    }
    body.innerHTML = html;
  }
  function focusWishControl(sel) {
    var body = byId("wishBody");
    var el = (body && body.querySelector(sel)) || byId("wishClose");
    if (el) el.focus();
  }
  document.addEventListener("click", (e) => {
    var btn = e.target.closest(".wish-btn");
    var removeBtn = e.target.closest(".wish-remove");
    var addAllPersonalBtn = e.target.closest("#wishAddAllBtn");
    var addAllSharedBtn = e.target.closest(".wish-shared-add-all");
    var saveAllBtn = e.target.closest(".wish-save-all");
    var undoBtn = e.target.closest(".wish-undo");
    var dismissBtn = e.target.closest(".wish-dismiss");
    var saveOneBtn = e.target.closest(".wish-save-one");
    if (btn) {
      e.preventDefault();
      toggleWish(btn.getAttribute("data-id"), getActiveVariantForWishBtn(btn));
    } else if (addAllPersonalBtn) {
      addAllWishlistToCart("personal");
    } else if (addAllSharedBtn) {
      addAllWishlistToCart("shared");
    } else if (saveAllBtn) {
      saveAllSharedWishlist();
      focusWishControl(".wish-undo");
    } else if (undoBtn) {
      undoSaveAllSharedWishlist();
      focusWishControl(".wish-save-all");
    } else if (dismissBtn) {
      dismissSharedWishlist();
      focusWishControl(".wish-remove");
    } else if (saveOneBtn) {
      var bodyOne = byId("wishBody");
      var idxOne = bodyOne
        ? Array.from(bodyOne.querySelectorAll(".wish-save-one")).indexOf(saveOneBtn)
        : -1;
      saveOneSharedWishlistItem(
        saveOneBtn.getAttribute("data-id"),
        saveOneBtn.getAttribute("data-variant") || ""
      );
      if (bodyOne) {
        var afterSave = bodyOne.querySelectorAll(".wish-save-one");
        if (afterSave.length) {
          afterSave[idxOne >= 0 ? Math.min(idxOne, afterSave.length - 1) : 0].focus();
        } else {
          focusWishControl(".wish-dismiss, .wish-remove");
        }
      }
    } else if (removeBtn) {
      var drawer = document.getElementById("wishDrawer");
      var drawerOpen = !!(drawer && drawer.classList.contains("open"));
      var body = document.getElementById("wishBody");
      var removeIdx = -1;
      if (drawerOpen && body) {
        var beforeBtns = Array.from(body.querySelectorAll(".wish-remove"));
        removeIdx = beforeBtns.indexOf(removeBtn);
      }
      toggleWish(removeBtn.getAttribute("data-id"), removeBtn.getAttribute("data-variant") || "");
      if (drawerOpen && body) {
        var afterBtns = body.querySelectorAll(".wish-remove");
        if (afterBtns.length) {
          var nextIdx = removeIdx >= 0 ? Math.min(removeIdx, afterBtns.length - 1) : 0;
          afterBtns[nextIdx].focus();
        } else {
          var closeBtn = document.getElementById("wishClose");
          if (closeBtn) closeBtn.focus();
        }
      }
    }
  });
  initWishNavButton();
  syncWishButtons();
  hydrateSharedWishlist();

  /* ---------- Shop-card photo gallery: on-demand hydration ----------
     A slide with a data-image attribute hasn't had its real <picture>
     built yet (see cardGalleryHTML above). Building it here, the first
     time it's actually needed, is what keeps the extra photos from
     costing bandwidth on every page load. Safe to call repeatedly --
     it's a no-op once the slide's data-image attribute is gone. */
  function hydrateGallerySlide(gallery, slide) {
    if (!slide) return;
    var imgPath = slide.getAttribute("data-image");
    if (!imgPath) return;
    var productId = gallery.getAttribute("data-product-id");
    var p = getProductMap().get(productId);
    if (!p) return;
    // Differentiate alt text per photo (index > 0) instead of repeating
    // the product name identically on every slide -- a screen-reader
    // user stepping through the gallery dots otherwise hears the exact
    // same announcement for every photo with no way to tell them apart.
    var idx = parseInt(slide.getAttribute("data-idx"), 10);
    var total = parseInt(gallery.getAttribute("data-count"), 10);
    var alt =
      slide.getAttribute("data-alt") ||
      (idx > 0 && total > 1 ? p.name + ", photo " + (idx + 1) + " of " + total : p.name);
    slide.innerHTML = pictureHTML(p, {
      width: 600,
      height: 510,
      imagePath: imgPath,
      alt: alt,
      sizes: CARD_IMAGE_SIZES
    });
    slide.removeAttribute("data-image");
  }

  /* ---------- Premium 2026 Lightbox Modal ---------- */
  (function initLightbox() {
    var DEFAULT_LIGHTBOX_LABEL = "Product photo viewer";
    var dialog = document.createElement("dialog");
    dialog.id = "imageLightboxModal";
    dialog.className = "lightbox-modal";
    /* Without a name a screen reader announces this as just "dialog" -- the
       other two dialogs on the page both carry aria-labelledby, this one was
       missed. */
    dialog.setAttribute("aria-label", DEFAULT_LIGHTBOX_LABEL);
    dialog.setAttribute("closedby", "any");
    dialog.innerHTML =
      '<div class="lightbox-toolbar">' +
      '  <button type="button" class="pdp-zoom-btn" id="lightboxZoomBtn" aria-pressed="false" aria-label="Zoom image">' +
      '    <svg class="yl-icon" width="18" height="18" ' +
      _S.a +
      '><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line class="pdp-zoom-plus" x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>' +
      '    <span class="pdp-zoom-label">Zoom</span>' +
      "  </button>" +
      '  <button type="button" class="lightbox-close" aria-label="Close lightbox">&times;</button>' +
      "</div>" +
      '<div class="lightbox-content">' +
      '  <button type="button" class="lightbox-prev" aria-label="Previous image">&#10094;</button>' +
      '  <div class="lightbox-stage" id="lightboxStage"><img id="lightboxImage" alt="Enlarged product image"></div>' +
      '  <button type="button" class="lightbox-next" aria-label="Next image">&#10095;</button>' +
      "</div>" +
      '<div class="lightbox-dots" id="lightboxDots"></div>' +
      '<div class="sr-only" id="lightboxStatus" aria-live="polite" aria-atomic="true"></div>';

    var currentImages = [];
    var currentAlts = [];
    var currentIndex = 0;
    var currentProduct = null;
    var isZoomed = false;
    var lastTapTime = 0;
    var stageEl = dialog.querySelector("#lightboxStage");
    var statusEl = dialog.querySelector("#lightboxStatus");
    var imgEl = dialog.querySelector("#lightboxImage");
    var zoomBtn = dialog.querySelector("#lightboxZoomBtn");
    var dotsContainer = dialog.querySelector("#lightboxDots");

    function updateZoomOrigin(clientX, clientY) {
      if (!isZoomed || !stageEl || !imgEl) return;
      if (typeof stageEl.getBoundingClientRect !== "function") return;
      var rect = stageEl.getBoundingClientRect();
      if (!rect || !rect.width || !rect.height) return;
      var px = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
      var py = Math.max(0, Math.min(100, ((clientY - rect.top) / rect.height) * 100));
      imgEl.style.transformOrigin = px.toFixed(1) + "% " + py.toFixed(1) + "%";
    }

    function setZoom(nextZoomed, originX, originY) {
      isZoomed = !!nextZoomed;
      dialog.classList.toggle("is-zoomed", isZoomed);
      if (stageEl) {
        stageEl.classList.toggle("is-zoomed", isZoomed);
      }
      if (imgEl) {
        imgEl.classList.toggle("is-zoomed", isZoomed);
        if (isZoomed) {
          if (typeof originX === "number" && typeof originY === "number") {
            updateZoomOrigin(originX, originY);
          } else {
            imgEl.style.transformOrigin = "50% 50%";
          }
          imgEl.style.transform = "scale(2)";
        } else {
          imgEl.style.transform = "";
          imgEl.style.transformOrigin = "";
        }
      }
      if (zoomBtn) {
        zoomBtn.setAttribute("aria-pressed", isZoomed ? "true" : "false");
        zoomBtn.setAttribute(
          "aria-label",
          isZoomed
            ? tr("lightbox.resetZoom", null, "Reset image zoom")
            : tr("auto.zoomImage.30144a", null, "Zoom image")
        );
        zoomBtn.classList.toggle("is-active", isZoomed);
        var zoomLabel = zoomBtn.querySelector(".pdp-zoom-label");
        if (zoomLabel) {
          zoomLabel.textContent = isZoomed
            ? tr("lightbox.zoomOut", null, "Zoom Out")
            : tr("auto.zoom.9b3cbe", null, "Zoom");
        }
        var plusLine = zoomBtn.querySelector(".pdp-zoom-plus");
        if (plusLine) plusLine.style.display = isZoomed ? "none" : "";
      }
    }

    function showImage(idx) {
      /* With no images the index maths below lands on currentImages[0] ===
         undefined, and `img.src = undefined` stringifies to "undefined" --
         a real request for /undefined (404) behind a broken-image icon. */
      if (!currentImages.length) return;
      setZoom(false);
      if (idx < 0) idx = currentImages.length - 1;
      if (idx >= currentImages.length) idx = 0;
      currentIndex = idx;
      var total = currentImages.length;
      var photoLabel = total > 1 ? "Photo " + (currentIndex + 1) + " of " + total : "Photo";
      var customAlt =
        (currentProduct &&
          (currentIndex === 0
            ? currentProduct.imageAlt && String(currentProduct.imageAlt).trim()
            : Array.isArray(currentProduct.images) &&
              imgItemAlt(currentProduct.images[currentIndex - 1]))) ||
        (Array.isArray(currentAlts) && currentAlts[currentIndex]
          ? String(currentAlts[currentIndex]).trim()
          : "");
      var alt =
        customAlt ||
        (currentProduct
          ? currentProduct.name +
            (total > 1 ? ", photo " + (currentIndex + 1) + " of " + total : "")
          : "Enlarged product image");
      /* The image list is the JPEG originals (data-images / p.images), but
         every one of them has AVIF and WebP renditions in the manifest;
         loading the JPEG here was ~2x the bytes on the most-used
         interaction on the page. Same <picture> the cards and PDP use. */
      var manifest =
        window.YL_IMAGES &&
        window.YL_IMAGES[String(currentImages[currentIndex]).replace(/^\/+/, "")];
      if (stageEl && manifest && typeof pictureHTML === "function") {
        stageEl.innerHTML = pictureHTML(currentProduct || { name: alt }, {
          imagePath: currentImages[currentIndex],
          width: manifest.width || 900,
          height: manifest.height || 900,
          loading: "eager",
          decoding: "async",
          sizes: "(max-width: 900px) 100vw, 900px",
          alt: alt
        });
        imgEl = stageEl.querySelector("img") || imgEl;
        imgEl.id = "lightboxImage";
      } else {
        /* No manifest entry for this photo: a bare <img>, and a FRESH one --
           setting src on the <img> inside the previous <picture> left its
           AVIF/WebP <source>s in charge, so the old photo kept showing under
           the new alt text. */
        if (stageEl) {
          stageEl.innerHTML = '<img id="lightboxImage" alt="">';
          imgEl = stageEl.querySelector("img");
        }
        imgEl.src = currentImages[currentIndex];
        imgEl.alt = alt;
      }
      if (statusEl) {
        statusEl.textContent = photoLabel;
        statusEl.setAttribute("data-i18n-tpl", total > 1 ? "tpl.photoNofM" : "tpl.photo");
        statusEl.setAttribute(
          "data-i18n-vars",
          JSON.stringify({ n: currentIndex + 1, total: total })
        );
      }

      // Update dots
      var dots = dotsContainer.querySelectorAll(".lightbox-dot");
      dots.forEach((dot, i) => {
        var isActive = i === currentIndex;
        dot.classList.toggle("active", isActive);
        if (isActive) {
          dot.setAttribute("aria-current", "true");
        } else {
          dot.removeAttribute("aria-current");
        }
      });
    }

    if (zoomBtn) {
      zoomBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        setZoom(!isZoomed);
      });
    }

    if (stageEl) {
      stageEl.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        setZoom(!isZoomed, e.clientX, e.clientY);
      });
      stageEl.addEventListener("pointermove", (e) => {
        if (!isZoomed) return;
        updateZoomOrigin(e.clientX, e.clientY);
      });
      stageEl.addEventListener(
        "touchend",
        (e) => {
          var now = Date.now();
          if (now - lastTapTime > 0 && now - lastTapTime < 320) {
            var touch = e.changedTouches && e.changedTouches[0];
            setZoom(
              !isZoomed,
              touch ? touch.clientX : undefined,
              touch ? touch.clientY : undefined
            );
            lastTapTime = 0;
          } else {
            lastTapTime = now;
          }
        },
        { passive: true }
      );
    }

    dialog.addEventListener("close", function () {
      setZoom(false);
      var op = dialog._ylOpener;
      dialog._ylOpener = null;
      if (dialog._ylCartHandoff) {
        dialog._ylCartHandoff = false;
        return;
      }
      if (op && typeof op.focus === "function" && document.contains(op)) {
        if (window.YL_A11y && window.YL_A11y.restoreOpener) window.YL_A11y.restoreOpener(op);
        else op.focus();
      }
    });

    dialog.querySelector(".lightbox-close").addEventListener("click", () => {
      setZoom(false);
      dialog.close();
    });

    dialog.querySelector(".lightbox-prev").addEventListener("click", (e) => {
      e.stopPropagation();
      showImage(currentIndex - 1);
    });

    dialog.querySelector(".lightbox-next").addEventListener("click", (e) => {
      e.stopPropagation();
      showImage(currentIndex + 1);
    });

    // Close when clicking the backdrop
    dialog.addEventListener("click", (e) => {
      var rect = dialog.getBoundingClientRect();
      var isInDialog =
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom;
      if (!isInDialog) {
        dialog.close();
      }
    });

    // Keyboard navigation (Arrow keys)
    dialog.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        showImage(currentIndex - 1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        showImage(currentIndex + 1);
      }
    });

    // Mobile touch swipe gestures
    attachSwipe(
      dialog,
      function () {
        showImage(currentIndex + 1);
      },
      function () {
        showImage(currentIndex - 1);
      }
    );

    window.openLightbox = function (images, startSrc, productId, alts, dialogLabel) {
      currentImages = images || [];
      currentAlts = Array.isArray(alts) ? alts : [];
      currentProduct = null;
      if (productId) {
        var lbMap = getProductMap();
        currentProduct = (lbMap && lbMap.get(productId)) || null;
        if (
          !currentProduct &&
          window.YL_SEARCH_INDEX &&
          Array.isArray(window.YL_SEARCH_INDEX.products)
        ) {
          currentProduct =
            window.YL_SEARCH_INDEX.products.find((p) => {
              return p && p.id === productId;
            }) || null;
        }
      }
      // Nothing to enlarge: opening an empty viewer shows the reader a blank
      // modal they then have to dismiss.
      if (!currentImages.length) return;
      if (!dialog.parentNode) document.body.appendChild(dialog);
      var resolvedLabel =
        typeof dialogLabel === "string" && dialogLabel.trim()
          ? dialogLabel.trim()
          : DEFAULT_LIGHTBOX_LABEL;
      dialog.setAttribute("aria-label", resolvedLabel);
      var startIdx = currentImages.indexOf(startSrc);
      if (startIdx === -1) startIdx = 0;

      // Build dots
      dotsContainer.innerHTML = "";
      if (currentImages.length > 1) {
        currentImages.forEach(function (_, i) {
          var dot = document.createElement("button");
          dot.type = "button";
          dot.className = "lightbox-dot";
          dot.setAttribute("aria-label", "Go to image " + (i + 1));
          dot.addEventListener("click", (e) => {
            e.stopPropagation();
            showImage(i);
          });
          dotsContainer.appendChild(dot);
        });
        dialog.querySelector(".lightbox-prev").style.display = "flex";
        dialog.querySelector(".lightbox-next").style.display = "flex";
      } else {
        dialog.querySelector(".lightbox-prev").style.display = "none";
        dialog.querySelector(".lightbox-next").style.display = "none";
      }

      if (!dialog.open) {
        var ae = document.activeElement;
        dialog._ylOpener =
          ae && ae !== document.body && ae !== document.documentElement && !dialog.contains(ae)
            ? ae
            : byId("pdpGalleryOpen") || null;
        dialog._ylCartHandoff = false;
      }
      showImage(startIdx);
      dialog.showModal();
    };
  })();

  /* ---------- Shop-card photo gallery: dot clicks ----------
     Delegated so it works for cards rendered now, later (re-filtered/
     re-sorted), or added by any future page -- no per-card listener
     bookkeeping needed. */
  document.addEventListener("click", (e) => {
    /* Dots only. A click on the photo itself is a real link to the product
       page now (.card-media-link, see cardGalleryHTML); the lightbox it used
       to open belongs to the product page's gallery. */
    var dot = e.target.closest(".card-gallery-dot");
    if (!dot) return;
    var gallery = dot.closest(".card-gallery");
    if (!gallery) return;
    var idx = dot.getAttribute("data-idx");
    var targetSlide = gallery.querySelector('.card-gallery-slide[data-idx="' + idx + '"]');
    hydrateGallerySlide(gallery, targetSlide);
    gallery.querySelectorAll(".card-gallery-slide").forEach((slide) => {
      slide.classList.toggle("active", slide.getAttribute("data-idx") === idx);
    });
    gallery.querySelectorAll(".card-gallery-dot").forEach((d) => {
      var active = d === dot;
      d.classList.toggle("active", active);
      d.setAttribute("aria-pressed", active ? "true" : "false");
      /* Roving tabindex: the pressed dot is the strip's one tab stop. */
      d.setAttribute("tabindex", active ? "0" : "-1");
    });
  });

  /* The box builder is in assets/js/shop-tools.js (loaded by shop.html); the
     Apothecary Quiz is lazy-loaded on demand from assets/js/apothecary-quiz.js. */
  var shopToolsDeps = {
    attrEsc: attrEsc,
    cssAttrEsc: cssAttrEsc,
    i18nVarsAttr: i18nVarsAttr,
    i18nTplAttr: i18nTplAttr,
    i18nTr: i18nTr,
    variantAttrs: variantAttrs,
    onLang: function (fn) {
      document.addEventListener("yl-language-changed", fn);
    },
    formatMoney: formatMoney,
    pictureHTML: pictureHTML,
    wireReveal: wireReveal,
    rootAbsLink: rootAbsLink,
    pricePrefixFrom: pricePrefixFrom,
    priceFromHTML: priceFromHTML,
    getProductMap: getProductMap,
    bundlePriceFor: bundlePriceFor,
    getLoyaltyConfig: getLoyaltyConfig,
    loyaltyPointsForPrice: loyaltyPointsForPrice,
    quizParamName: quizParamName,
    onStockChange: function (listener) {
      stockListeners.push(listener);
    }
  };
  var shopTools = (function () {
    var make = window.YL_SHOP_TOOLS;
    if (!make && typeof module !== "undefined" && module.exports && typeof require === "function") {
      make = require("./shop-tools.js");
    }
    if (typeof make !== "function") return null;
    return make(shopToolsDeps);
  })();
  if (shopTools) shopTools.initCustomBox();

  /* ---------- Restock / Launch Alert Modal Controller ---------- */
  function bindRestockState(state) {
    if (!state.form) {
      state.form = byId("restockAlertForm");
      state.emailInput = byId("restock-email-input");
      state.errorSpan = byId("restockEmailError");
      state.successMsg = byId("restockSuccessMessage");
      state.submitBtn = byId("restockSubmitBtn");
    }
    if (state.form && !state.formBound) {
      state.formBound = true;
      state.form.addEventListener("submit", (e) => {
        handleRestockFormSubmit(e, state);
      });
    }
  }

  function openRestockModal(productId, state, variant, fallback) {
    window.YL_UTILS?.hydrateDialog?.(state.modal);
    bindRestockState(state);
    state.lastFocusedElement = document.activeElement;

    // Reset state
    if (state.form) {
      state.form.reset();
      state.form.hidden = false;
    }
    if (state.errorSpan) {
      state.errorSpan.textContent = "";
      state.errorSpan.hidden = true;
    }
    if (state.successMsg) state.successMsg.hidden = true;
    if (state.submitBtn) {
      state.submitBtn.disabled = false;
      var btnSpan = state.submitBtn.querySelector("span");
      if (btnSpan) btnSpan.textContent = "Notify Me When in Stock";
      else state.submitBtn.textContent = "Notify Me When in Stock";
    }

    // Find product details
    var p = getProductMap().get(productId);
    var chosenVariant = typeof variant === "string" ? variant.trim() : "";
    var fallbackName = fallback && typeof fallback.name === "string" ? fallback.name.trim() : "";
    var fallbackImage = fallback && typeof fallback.image === "string" ? fallback.image.trim() : "";

    var prodIdInput = byId("restockProductId");
    var prodNameInput = byId("restockProductNameInput");
    var variantInput = byId("restockVariantInput");
    var nameHeading = byId("restockProductName");
    var badge = byId("restockProductBadge");
    var img = byId("restockProductImg");

    var productName = (p && p.name) || fallbackName || productId;
    var productImage = (p && p.image) || fallbackImage;
    if (prodIdInput) prodIdInput.value = productId;
    if (prodNameInput) prodNameInput.value = productName;
    if (variantInput) variantInput.value = chosenVariant;
    if (nameHeading) {
      nameHeading.textContent = chosenVariant
        ? productName + " (" + chosenVariant + ")"
        : productName;
    }

    if (badge) {
      var isSoon = !chosenVariant && p && p.comingSoon;
      badge.textContent = isSoon ? "Coming Soon" : "Sold Out";
      badge.className = "stock-badge " + (isSoon ? "coming-soon" : "sold-out");
    }

    if (img) {
      if (productImage) {
        img.src = rootAbsImage(productImage);
        img.alt = productName;
        img.hidden = false;
      } else {
        img.hidden = true;
        /* Drop the attribute rather than blanking it: src="" is invalid and
           resolves to the current document (live audit 2026-09-02, N-1), so
           re-opening the modal for a product with no photo would leave the
           previous product's photo attached to a hidden element. */
        img.removeAttribute("src");
        img.alt = "";
      }
    }

    if (typeof state.modal.showModal === "function") {
      if (!state.modal.open && !state.modal.hasAttribute("open")) {
        state.modal.showModal();
      }
    } else {
      state.modal.setAttribute("open", "true");
    }

    setTimeout(function () {
      if (state.emailInput) state.emailInput.focus();
    }, 50);
  }

  function closeRestockModal(state) {
    if (typeof state.modal.close === "function") {
      state.modal.close();
    } else {
      state.modal.removeAttribute("open");
    }
    if (state.lastFocusedElement && typeof state.lastFocusedElement.focus === "function") {
      state.lastFocusedElement.focus();
    }
  }

  function handleRestockModalKeydown(e, state) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeRestockModal(state);
      return;
    }
    if (e.key === "Tab") {
      trapDialogTabFocus(e, state.modal);
    }
  }

  function handleRestockFormSubmit(e, state) {
    e.preventDefault();

    // Honeypot check
    var hp = byId("restock-hp-field");
    if (hp && hp.value.trim() !== "") {
      state.form.hidden = true;
      if (state.successMsg) state.successMsg.hidden = false;
      focusElementFallback(
        [byId("restockDoneBtn"), state.successMsg, byId("closeRestockModalBtn")],
        true
      );
      return;
    }

    var email = state.emailInput ? state.emailInput.value.trim() : "";
    var emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!email || !emailPattern.test(email)) {
      if (state.errorSpan) {
        state.errorSpan.textContent = "Please enter a valid email address.";
        state.errorSpan.hidden = false;
      }
      if (state.emailInput) {
        state.emailInput.setAttribute("aria-invalid", "true");
        state.emailInput.setAttribute("aria-describedby", "restockEmailError");
        state.emailInput.focus();
      }
      return;
    }
    if (state.errorSpan) state.errorSpan.hidden = true;
    if (state.emailInput) state.emailInput.removeAttribute("aria-invalid");

    /* The signup goes to the shop's own Worker (POST /api/restock): it tells
       the owner and stores the address so the hourly job can email the
       shopper itself when the product is back. Formspree was the old sink
       and never fed that job. */
    var restockEndpoint = "/api/restock";
    if (!restockEndpoint) {
      showFormFallback(
        state.form,
        "Restock alerts aren't connected yet -- you haven't been added to a list. Email us and we'll tell you when it lands: ",
        "shop@yallternativeliving.com"
      );
      return;
    }

    if (state.submitBtn) {
      state.submitBtn.disabled = true;
      var btnSpan = state.submitBtn.querySelector("span");
      if (btnSpan) btnSpan.textContent = "Saving…";
      else state.submitBtn.textContent = "Saving…";
    }

    var restoreRestockBtn = function () {
      if (!state.submitBtn) return;
      state.submitBtn.disabled = false;
      var btnSpan = state.submitBtn.querySelector("span");
      if (btnSpan) btnSpan.textContent = "Notify Me When in Stock";
      else state.submitBtn.textContent = "Notify Me When in Stock";
    };

    var restockPayload = {};
    new FormData(state.form).forEach((value, key) => {
      restockPayload[key] = typeof value === "string" ? value : "";
    });
    var restockToken = restockPayload["cf-turnstile-response"]
      ? Promise.resolve(restockPayload["cf-turnstile-response"])
      : waitForFormTurnstile(state.form);
    restockToken
      .then((restockTs) => {
        if (restockTs) restockPayload["cf-turnstile-response"] = restockTs;
        return callFetchWithTimeoutJson(restockEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(restockPayload)
        });
      })
      .then(function (result) {
        var body = result.isJson ? result.data : null;
        if (result.ok && body && body.success === true) {
          var oldFallback = state.form.querySelector(".form-fallback-note");
          if (oldFallback) oldFallback.remove();
          resetFormTurnstile(state.form);
          state.form.hidden = true;
          if (state.successMsg) state.successMsg.hidden = false;
          focusElementFallback(
            [byId("restockDoneBtn"), state.successMsg, byId("closeRestockModalBtn")],
            true
          );
          /* Restock Alert: fires only on a real, confirmed /api/restock submit --
             never on the honeypot's fake-success branch above, and never when
             the endpoint isn't configured (handled by the early return above
             this fetch). */
          if (typeof window.plausible === "function") {
            var prodIdInput = byId("restockProductId");
            window.plausible("Restock Alert", {
              props: { product: prodIdInput ? prodIdInput.value : "unknown" }
            });
          }
        } else {
          resetFormTurnstile(state.form);
          restoreRestockBtn();
          var serverError = body && typeof body.error === "string" ? body.error.trim() : "";
          showFormFallback(
            state.form,
            serverError || "That didn't go through. Please email us instead: ",
            "shop@yallternativeliving.com"
          );
        }
      })
      .catch(() => {
        resetFormTurnstile(state.form);
        restoreRestockBtn();
        showFormFallback(
          state.form,
          "That didn't go through. Please email us instead: ",
          "shop@yallternativeliving.com"
        );
      });
  }

  function setupRestockAlertModalTriggers(state) {
    document.addEventListener("click", (e) => {
      var toggle = e.target.closest(".yl-notify-toggle");
      if (toggle) {
        e.preventDefault();
        var productId = toggle.getAttribute("data-notify-for");
        var variant = toggle.getAttribute("data-notify-variant") || "";
        var fallback = {
          name: toggle.getAttribute("data-notify-name") || "",
          image: toggle.getAttribute("data-notify-image") || ""
        };
        if (productId) openRestockModal(productId, state, variant, fallback);
        return;
      }

      var closeBtn = e.target.closest(
        '#closeRestockModalBtn, [data-action="close-restock-modal"], #restockDoneBtn'
      );
      if (closeBtn) {
        e.preventDefault();
        closeRestockModal(state);
      }
    });

    state.modal.addEventListener("click", (e) => {
      if (e.target === state.modal) {
        closeRestockModal(state);
      }
    });

    state.modal.addEventListener("keydown", (e) => {
      handleRestockModalKeydown(e, state);
    });

    bindRestockState(state);
  }

  function initRestockAlertModal() {
    var modal = byId("restock-alert-modal");
    if (!modal) return;

    var state = { modal: modal, lastFocusedElement: null };

    setupRestockAlertModalTriggers(state);
  }
  initRestockAlertModal();

  /* Left/Right on a gallery dot moves to its neighbour and shows that photo.
     The strip is one tab stop (roving tabindex, see cardGalleryHTML), so the
     arrows are how a keyboard reaches the other photos. Dots a narrow card
     hides (styles.css shows three on a phone) are skipped. Delegated to match
     the click handler, so it covers cards re-rendered after a filter/sort. */
  document.addEventListener("keydown", function (e) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    var dot = e.target?.closest?.(".card-gallery-dot");
    if (!dot || !dot.parentNode) return;
    var dots = Array.from(dot.parentNode.querySelectorAll(".card-gallery-dot")).filter(
      function (d) {
        return d === dot || d.offsetParent !== null;
      }
    );
    var at = dots.indexOf(dot);
    if (at === -1 || dots.length < 2) return;
    var next = dots[(at + (e.key === "ArrowRight" ? 1 : dots.length - 1)) % dots.length];
    e.preventDefault();
    next.click();
    next.focus();
  });

  /* Pre-hydrate on hover/keyboard-focus (before the click/Enter actually
     lands) so desktop users seeing the dots up close never see a blank
     flash -- mouseover/focusin both bubble, unlike mouseenter/focus, so
     one delegated listener each covers every card. Harmless no-op on
     touch devices, which just hydrate at click time above. */
  function prefetchGallerySlide(dot) {
    var gallery = dot.closest(".card-gallery");
    if (!gallery) return;
    var idx = dot.getAttribute("data-idx");
    hydrateGallerySlide(
      gallery,
      gallery.querySelector('.card-gallery-slide[data-idx="' + idx + '"]')
    );
  }
  document.addEventListener("mouseover", (e) => {
    var dot = e.target.closest(".card-gallery-dot");
    if (dot) prefetchGallerySlide(dot);
  });
  document.addEventListener("focusin", (e) => {
    var dot = e.target.closest(".card-gallery-dot");
    if (dot) prefetchGallerySlide(dot);
  });

  /* ---------- Variant picker: keep price + Add to Cart button in sync ----------
     Delegated "change" listener (change bubbles, so this covers every
     card without per-select bookkeeping). Reads the chosen <option>'s
     data-delta, adds it to the <select>'s own data-base-price, and pushes
     both the visible price and the Add to Cart button's data-item-price /
     data-item-custom1-value up to date before the shopper can click
     Add to Cart. */
  document.addEventListener("change", (e) => {
    var pill = e.target?.closest?.(".variant-pill-input");
    if (pill) {
      var group = pill.closest(".variant-pill-group");
      if (group) syncVariantSelection(group, pill);
      return;
    }
    var select = e.target?.closest?.(".variant-select");
    if (!select) return;
    syncVariantSelection(select);
  });

  function isDisabledOption(opt) {
    return !!opt && (opt.disabled || opt.getAttribute("aria-disabled") === "true");
  }

  function restoreVariantSelection(control) {
    var card = control?.closest?.(".card") ?? null;
    var addBtn = card ? card.querySelector(".yl-add-item") : null;
    var carried = addBtn ? addBtn.getAttribute("data-item-custom1-value") : null;
    if (control.options) {
      var opts = control.options || [];
      var firstAvailable = -1;
      for (var i = 0; i < opts.length; i++) {
        if (isDisabledOption(opts[i])) continue;
        if (carried !== null && opts[i].value === carried) {
          control.selectedIndex = i;
          return;
        }
        if (firstAvailable === -1) firstAvailable = i;
      }
      if (firstAvailable !== -1) control.selectedIndex = firstAvailable;
      return;
    }
    var radios = control.querySelectorAll ? control.querySelectorAll('input[type="radio"]') : [];
    var firstRadio = null;
    for (var j = 0; j < radios.length; j++) {
      if (isDisabledOption(radios[j])) continue;
      if (carried !== null && radios[j].value === carried) {
        radios[j].checked = true;
        return;
      }
      if (!firstRadio) firstRadio = radios[j];
    }
    if (firstRadio) firstRadio.checked = true;
  }

  /**
   * Applies the chosen variant option to its card: visible price, loyalty
   * points, Add button's variant, stock badge, and multi-buy note.
   * @param {!Element} control A `.variant-pill-group` or legacy `.variant-select`.
   * @param {Element=} chosenRadio The checked radio input when using pills.
   */
  function syncVariantSelection(control, chosenRadio) {
    var opt =
      chosenRadio ||
      (control.options
        ? control.options[control.selectedIndex]
        : control.querySelector('input[type="radio"]:checked'));
    if (!opt) return;
    if (isDisabledOption(opt)) {
      restoreVariantSelection(control);
      return;
    }
    var delta = parseFloat(opt.getAttribute("data-delta")) || 0;
    var basePrice = parseFloat(control.getAttribute("data-base-price")) || 0;
    var newPrice = basePrice + delta;
    var card = control.closest(".card");
    if (!card) return;
    var priceEl = card.querySelector(".card-foot .price");
    if (priceEl) priceEl.textContent = formatMoney(newPrice);
    var loyalty = getLoyaltyConfig();
    var pointsTag = card.querySelector(".alt-points-badge");
    if (pointsTag) {
      var nextPts = loyaltyPointsForPrice(newPrice, 1, loyalty);
      var ptsUnit = nextPts === 1 && loyalty.singular ? loyalty.singular : loyalty.name;
      setTpl(pointsTag, loyalty.emoji + " Earn " + nextPts + " " + ptsUnit, "tpl.earnPoints", {
        emoji: loyalty.emoji,
        points: String(nextPts),
        unit: ptsUnit
      });
    }
    var addBtn = card.querySelector(".yl-add-item");
    if (addBtn) {
      addBtn.setAttribute("data-item-custom1-value", opt.value);
    }
    /* Sizes counted separately: the badge and the cap follow the size. */
    var sizedProduct = card.getAttribute("data-id")
      ? getProductMap().get(card.getAttribute("data-id"))
      : null;
    if (sizedProduct && sizedProduct.stockByOption === true) {
      var sizeLeft = sizeStockLeft(sizedProduct, opt.value);
      if (addBtn) {
        if (sizeLeft > 0) addBtn.setAttribute("data-item-max-quantity", String(sizeLeft));
        else addBtn.removeAttribute("data-item-max-quantity");
      }
      var sizeBadge = card.querySelector(".card-size-stock");
      if (sizeBadge) sizeBadge.innerHTML = sizeStockBadgeHTML(sizedProduct, opt.value);
    }

    /* The multi-buy note is per-variant: the cart only counts a 2oz salve
       toward the 2oz tier, so leaving "2+ for $14.99 each" on screen after
       the shopper picks 1oz promises a price the cart will not give them. */
    var cardId = card.getAttribute("data-id");
    var volumeProduct = cardId ? getProductMap().get(cardId) : null;
    var stillQualifies = volumeProduct ? !!getMatchingVolumeRule(volumeProduct, opt.value) : false;
    var volumeNote = card.querySelector(".volume-pricing-note");
    if (volumeNote) volumeNote.hidden = !stillQualifies;

    if (cardId) syncWishButtons(cardId);

    /* Which size/scent people actually pick, before they add anything. Two
       properties, both drawn from the catalogue rather than from anything the
       shopper typed. */
    if (cardId && typeof window.plausible === "function") {
      window.plausible("Variant Selected", {
        props: { product: cardId, variant: opt.value || "default" }
      });
    }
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

  /* ---------- Tag pills HTML ---------- */
  function tagIcon(paths, label) {
    return (
      '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      paths +
      "</svg>" +
      label
    );
  }
  var TAG_LABELS = {
    vegan: tagIcon(
      '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"></path><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"></path>',
      "Vegan"
    ),
    unscented: tagIcon(
      '<path d="M17.7 7.7a2.5 2.5 0 1 1 1.8 4.3H2"/><path d="M9.6 4.6A2 2 0 1 1 11 8H2"/><path d="M12.6 19.4A2 2 0 1 0 14 16H2"/>',
      "Unscented"
    ),
    "essential-oil-free": tagIcon(
      '<path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/>',
      "EO-Free"
    ),
    "sensitive-safe": tagIcon(
      '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
      "Sensitive Safe"
    ),
    "cruelty-free": tagIcon(
      '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
      "Cruelty-Free"
    ),
    organic: tagIcon(
      '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 3.5 1 9.8a7 7 0 0 1-9 8.2Z"/><path d="M19 2c-2.26 4.33-5.27 7.14-8 10"/>',
      "Organic"
    ),
    "locally-sourced": tagIcon(
      '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
      "Locally Sourced"
    ),
    "instant-delivery": tagIcon(
      '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
      "Instant delivery"
    )
  };
  function tagPillsHTML(p) {
    /* "bestseller" is worn as the flag on the photo (cardFlagHTML); as a pill
       it printed the raw tag, lower-case, among the attribute pills. */
    var tags = (p.tags || []).filter((t) => {
      return t !== "bestseller";
    });
    if (!tags.length) return "";
    return (
      '<div class="tag-pills">' +
      tags
        .map((t) => {
          /* TAG_LABELS covers the tags the shop uses today, but `tags` is a
             free-text list in /admin: an unlisted tag fell through to the raw
             value and landed in the card on the home and shop pages. */
          return '<span class="tag-pill">' + (TAG_LABELS[t] || attrEsc(t)) + "</span>";
        })
        .join("") +
      "</div>"
    );
  }

  /* ==================== MEDICAL-QUERY ROUTER ====================
     Somebody types "psoriasis" into a shop that sells body butter. Three things
     could happen, and the legal brief of 2026-09-04 (section 7(c)) picks the
     third:

       1. zero results -- loses the shopper and teaches her nothing;
       2. silent routing to products -- which is the disease-to-product mapping
          the EU treats as advertising (Case C-657/11, where the court held that
          it is "irrelevant" that the words are invisible to the user);
       3. recognise the word, match on NOTHING, and answer with a fixed note
          that says we make comfort products and not medicines, above a link to
          a cosmetically-named shelf.

     The note is not a disclaimer curing a claim -- that would fail FTC's
     net-impression test. It works only because there is no claim to cure: no
     product, tile, filter label, URL or published keyword anywhere on this site
     says a disease word. Keep it that way and the note reads as what it is, an
     affirmative denial of intended use under 21 CFR 201.128.

     Three implementation rules, all of them load-bearing:

       - the note renders INLINE, above the results, never behind a link, a
         tooltip or an accordion. FTC's Health Products Compliance Guidance says
         hyperlinked disclosures are avoidable, and 16 CFR 465.1(c)(4) says a
         disclosure is not clear and conspicuous if the reader must click or
         hover to see it;
       - the words are RECOGNISED, never PRESENTED. The list comes from
         window.YL_SEARCH_INDEX.medicalQueryTerms (built from
         scripts/lib/search-enrichment-rules.js) and is rendered nowhere: no
         chips, no suggestions, no "did you mean". Presenting them is MHRA
         Appendix 9's "lists of adverse medical conditions which take a consumer
         to a page displaying a product", which is the one thing this must never
         become;
       - the shopper's own words still work. Only the medical tokens are taken
         out of the matching query, so "wound salve" still finds the salves on
         "salve" and "cure for itchy skin" still finds everything "itchy skin"
         finds. A query that was ONLY medical words matches nothing at all --
         see the guard in render(), because an empty query otherwise means
         "match everything".

     Nothing here echoes what was typed back into the page. The word stays in
     the input, where the shopper put it, and reaches no rendered label. */
  var MEDICAL_NOTE_LEDE =
    "We make comfort products, not medicines \u2014 nothing here is meant to diagnose, treat, cure or prevent anything.";

  /* Which cosmetically-named shelf a recognised word points at. The shelf names
     and hrefs are the shop's own concern vocabulary (assets/data/products.json
     -> concerns), never a condition name, and the link text is always the same
     three words. A term that is on the router's list but in none of these
     groups still gets the note; it just lands on the shop's concern row, which
     is why an addition to the word list can never silently lose its note. */
  var MEDICAL_QUERY_SHELVES = [
    {
      concern: "dry-skin",
      invitation: "If you're looking for something kind to dry, rough skin, ",
      i18nKey: "search.medicalInviteDrySkin",
      terms: [
        "eczema",
        "psoriasis",
        "dermatitis",
        "rosacea",
        "acne",
        "wound",
        "infection",
        "antibacterial",
        "antiseptic",
        "antifungal"
      ]
    },
    {
      concern: "sleep-relaxation",
      invitation: "If you're looking for something kind to a wind-down evening, ",
      i18nKey: "search.medicalInviteSleep",
      terms: ["insomnia", "anxiety"]
    },
    {
      concern: "sore-muscles",
      invitation: "If you're looking for something kind to a body that worked hard today, ",
      i18nKey: "search.medicalInviteSoreMuscles",
      terms: ["pain", "inflammation", "anti-inflammatory", "arthritis", "migraine"]
    },
    {
      concern: "outdoor-defense",
      invitation: "If you're looking for something kind to porch nights and trail days, ",
      i18nKey: "search.medicalInviteOutdoor",
      /* The pests joined repel/repellent on 2026-09-04. The invitation is
         unchanged and stays unchanged on purpose: it is product-independent by
         design, it names a porch and a trail rather than anything that repels
         anything, and a shelf whose wording moves with its word list is a
         shelf that can drift into a claim. */
      terms: [
        "repel",
        "repellent",
        "mosquito",
        "mosquitos",
        "mosquitoes",
        "tick",
        "ticks",
        "bite",
        "bites"
      ]
    }
  ];

  /* The fallback: the verbatim wording from the brief, pointing at the shop's
     concern row rather than at any one shelf. */
  var MEDICAL_QUERY_DEFAULT_SHELF = {
    concern: null,
    invitation: "If you're looking for something kind to dry, rough skin, ",
    i18nKey: "search.medicalInviteDrySkin",
    href: "shop.html#shop-catalog"
  };

  function medicalQueryTerms() {
    var index = (typeof window !== "undefined" && window.YL_SEARCH_INDEX) || null;
    return index && Array.isArray(index.medicalQueryTerms) ? index.medicalQueryTerms : [];
  }

  /* The same normal form both search surfaces tokenize with: lower case,
     everything that is not a letter or a digit becomes a gap. "Anti-Inflammatory"
     and "anti inflammatory" therefore land on the same two tokens, which is how
     a multi-word entry in the list matches a phrase a shopper typed. */
  function medicalTokens(raw) {
    return String(raw === undefined || raw === null ? "" : raw)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(" ")
      .filter(Boolean);
  }

  /**
   * Recognise a medical query, and say what to do about it.
   *
   * @param {string} rawQuery what the shopper typed, untouched.
   * @return {?{terms: !Array<string>, strippedQuery: string, href: string,
   *            invitation: string, concern: ?string}} null when the query is an
   *     ordinary one -- the overwhelmingly common case, and the one that must
   *     cost nothing.
   */
  function medicalQueryRoute(rawQuery) {
    var list = medicalQueryTerms();
    if (!list.length) return null;
    var tokens = medicalTokens(rawQuery);
    if (!tokens.length) return null;
    /* Two or more words of a product's own name ("Y'all Heal Now") ask for
       that product, not for a treatment. One word alone still routes. */
    var asName = " " + tokens.join(" ") + " ";
    if (
      tokens.length > 1 &&
      ((window.YL_PRODUCTS && window.YL_PRODUCTS.products) || []).some((p) => {
        return p && (" " + medicalTokens(p.name).join(" ") + " ").includes(asName);
      })
    ) {
      return null;
    }

    var covered = new Array(tokens.length);
    var found = [];
    list.forEach((term) => {
      var needle = medicalTokens(term);
      if (!needle.length || needle.length > tokens.length) return;
      for (var i = 0; i + needle.length <= tokens.length; i++) {
        var hit = true;
        for (var j = 0; j < needle.length; j++) {
          if (tokens[i + j] !== needle[j]) {
            hit = false;
            break;
          }
        }
        if (!hit) continue;
        if (!found.includes(term)) found.push(term);
        for (var k = 0; k < needle.length; k++) covered[i + k] = true;
      }
    });
    if (!found.length) return null;

    var remaining = tokens.filter((_t, i) => {
      return !covered[i];
    });

    var shelf = null;
    MEDICAL_QUERY_SHELVES.forEach(function (candidate) {
      if (shelf) return;
      var match = candidate.terms.some((term) => {
        return found.includes(term);
      });
      if (match) shelf = candidate;
    });

    return {
      terms: found,
      strippedQuery: remaining.join(" "),
      concern: shelf ? shelf.concern : MEDICAL_QUERY_DEFAULT_SHELF.concern,
      invitation: shelf ? shelf.invitation : MEDICAL_QUERY_DEFAULT_SHELF.invitation,
      i18nKey: shelf ? shelf.i18nKey : MEDICAL_QUERY_DEFAULT_SHELF.i18nKey,
      href: shelf ? "shop.html?concern=" + shelf.concern : MEDICAL_QUERY_DEFAULT_SHELF.href
    };
  }

  /* The note's markup. One <p>, plain text, one link whose text is never a
     condition name and whose href never carries one either. */
  function medicalNoteHtml(route) {
    var inviteText = String((route && route.invitation) || "").trim();
    var inviteKey = (route && route.i18nKey) || MEDICAL_QUERY_DEFAULT_SHELF.i18nKey;
    return (
      '<p class="yl-medical-note-text">' +
      '<span data-i18n="search.medicalNoteLede">' +
      MEDICAL_NOTE_LEDE +
      "</span> " +
      '<span data-i18n="' +
      inviteKey +
      '">' +
      inviteText +
      '</span> <a class="yl-medical-note-link" data-i18n="search.medicalStartHere" href="' +
      rootAbsLink(route.href) +
      '">start here</a>.</p>'
    );
  }

  /**
   * Put the note above `anchorEl`, or take it away again. The host element is
   * created once and then emptied -- never hidden behind anything, never
   * collapsed, and never a sibling the reader has to open.
   */
  function renderMedicalNote(anchorEl, route, id) {
    if (!anchorEl || !anchorEl.parentNode) return null;
    var host = byId(id);
    if (!host) {
      if (!route) return null;
      host = document.createElement("div");
      host.id = id;
      host.className = "yl-medical-note";
      host.setAttribute("role", "status");
      anchorEl.parentNode.insertBefore(host, anchorEl);
    }
    host.innerHTML = route ? medicalNoteHtml(route) : "";
    host.hidden = !route;
    return host;
  }

  /* A results view that answers a medical query must not be indexable: the
     query stays in ?q= / the input and never becomes a route, and this keeps a
     crawler that renders JS from filing the rendered page under the word. Two
     independent callers (the shop grid and the search modal) can each ask for
     it, so the meta goes away only when neither wants it. */
  var medicalNoindexWanted = { shop: false, search: false };

  function setMedicalNoindex(source, wanted) {
    if (typeof document === "undefined" || !document.head) return;
    medicalNoindexWanted[source] = !!wanted;
    var any = medicalNoindexWanted.shop || medicalNoindexWanted.search;
    var tag = document.head.querySelector("meta[data-yl-medical-noindex]");
    if (any && !tag) {
      tag = document.createElement("meta");
      tag.setAttribute("name", "robots");
      tag.setAttribute("content", "noindex");
      tag.setAttribute("data-yl-medical-noindex", "");
      document.head.appendChild(tag);
    } else if (!any && tag) {
      tag.parentNode.removeChild(tag);
    }
  }

  /* ---------- Shop: render products from products.json + filter/sort ---------- */
  var shopGrid = byId("shopGrid");
  var featuredGrid = byId("featuredGrid");
  var notFoundPopularGrid = byId("notFoundPopularGrid");
  var notFoundPopularSection = byId("notFoundPopularSection");
  var filterRow = byId("filterRow");
  var sortSelect = byId("sortSelect");
  var shopCount = byId("shopCount");
  var shopSearch = byId("shopSearch");

  if (shopGrid || featuredGrid || notFoundPopularGrid) {
    // Data ships as a plain <script> global (assets/js/products-data.js),
    // not a fetch() of JSON -- so the catalog renders instantly whether
    // the site is opened straight off disk (file://) or from a live host.
    var data = window.YL_PRODUCTS;
    if (data) {
      // Not eager here -- the homepage's own hero image is the real LCP
      // element and already carries its own preload + fetchpriority=high;
      // eagerly loading featured-grid photos too would just compete with
      // it for bandwidth at the moment that matters most.
      if (featuredGrid) {
        var featuredProducts = pickFeatured(data.products);
        if (canHydrateStaticCards(featuredGrid, featuredProducts)) {
          hydrateStaticCards(featuredGrid, featuredProducts, { eagerFirst: false });
        } else {
          renderCards(featuredGrid, featuredProducts, { eagerFirst: false });
        }
      }
      if (notFoundPopularGrid)
        renderNotFoundPopular(notFoundPopularGrid, notFoundPopularSection, data);
      if (shopGrid) {
        var sf = getShopFilters();
        if (filterRow && sf) {
          sf.buildFilters(
            filterRow,
            data.categories,
            shopGrid,
            data.products,
            sortSelect,
            shopCount,
            shopSearch
          );
        } else {
          renderCards(shopGrid, data.products);
        }
      }
      /* The shop's filters (buildFilters -> render) already drew the sets
         for the filters in the URL; drawing them again here, unfiltered,
         put all eight back under ?scent=, ?concern= or ?q= and showed the
         section under a category that hides it (2026-12 audit). */
      if (!(shopGrid && filterRow)) renderBundles(data);
      var sfPickup = getShopFilters();
      if (sfPickup) sfPickup.handlePickupMarketDeepLink();

      // The static cards are painted; now the live count, once. Only the
      // cards whose number moved are re-rendered (see fetchLiveInventory).
      fetchLiveInventory(data.products, refreshLiveCards);
    } else {
      if (notFoundPopularGrid)
        renderNotFoundPopular(notFoundPopularGrid, notFoundPopularSection, null);
      console.warn("Product data (assets/js/products-data.js) did not load.");
    }
  }

  /* Sort is independent of category -- applied after filtering, never
     instead of it. "featured" keeps the catalog's own listed order. */
  function sortProducts(list, mode) {
    var arr = list.slice();
    // Sort on the price the card shows: a "From $14" card sorted as its $20
    // base used to land after a $19 one (2026-12 audit).
    var shown = cardDisplayPrice;
    if (mode === "price-asc")
      arr.sort(function (a, b) {
        return shown(a) - shown(b);
      });
    else if (mode === "price-desc")
      arr.sort(function (a, b) {
        return shown(b) - shown(a);
      });
    else if (mode === "name-asc")
      arr.sort(function (a, b) {
        return compareAscii(a.name, b.name);
      });
    else if (mode === "rating-desc") {
      arr.sort(function (a, b) {
        var av = a && a.rating && a.rating.count >= 1 ? a.rating.value : -1;
        var bv = b && b.rating && b.rating.count >= 1 ? b.rating.value : -1;
        return (
          bv - av ||
          ((b && b.rating && b.rating.count) || 0) - ((a && a.rating && a.rating.count) || 0)
        );
      });
    }
    /* Whatever the order, what can be bought comes before what cannot be
       bought yet: "Price: Low to High" put two Coming Soon placeholders at
       positions 3 and 4 of 22 (2026-12 shop audit). A stable partition, so
       each half keeps the order the sort above gave it -- and the catalogue's
       own order under "featured". */
    var buyable = [];
    var later = [];
    arr.forEach((p) => {
      (p && p.comingSoon ? later : buyable).push(p);
    });
    return buyable.concat(later);
  }

  function pickFeatured(products) {
    if (!Array.isArray(products)) return [];
    return products.filter((p) => {
      return p.featured === true;
    });
  }

  function pickNotFoundPopular(products, limit) {
    if (!Array.isArray(products)) return [];
    var max = typeof limit === "number" ? limit : 3;
    var available = products.filter((p) => {
      return p && !p.comingSoon && !isSoldOutProduct(p);
    });
    var bestsellers = available.filter((p) => {
      return p.bestseller === true || (Array.isArray(p.tags) && p.tags.includes("bestseller"));
    });
    var featured = available.filter((p) => {
      return p.featured === true && !bestsellers.includes(p);
    });
    var rest = available.filter((p) => {
      return !bestsellers.includes(p) && !featured.includes(p);
    });
    return bestsellers.concat(featured, rest).slice(0, max);
  }

  function renderNotFoundPopular(grid, section, catalogData) {
    if (!grid) return 0;
    var picks = catalogData ? pickNotFoundPopular(catalogData.products, 3) : [];
    if (!picks.length) {
      grid.innerHTML = "";
      if (section) section.hidden = true;
      return 0;
    }
    if (section) section.hidden = false;
    renderCards(grid, picks, { eagerFirst: false });
    return picks.length;
  }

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

  /* A set's price is either set outright (`price`) or worked out as a
     percentage off the sum of its parts (`discountPercent`, the older form
     and still the fallback). A chosen member upgrade (the 8 oz shea, the
     24 oz soak) is added ON TOP: at face value against an explicit price,
     folded in before the discount on the percentage path. Either way the
     picker never gives an upgrade away. bundleLinePrice() in cart.js,
     resolveBundlePriceDollars() in workers/checkout.js and bundlePricing()
     in scripts/build-site-data.js run the identical rule and the four MUST
     agree -- the Worker is what actually charges, so a mismatch means the
     card advertises a price the customer is not billed. */
  function bundleVariantPickerHTML(bundle, members) {
    if (!members.length) return "";
    var fields = members
      .map(function (m) {
        var radioName = "bundle-variant-" + bundle.id + "-" + m.productId;
        var memberBase = m.product && typeof m.product.price === "number" ? m.product.price : 0;
        var pricesDiffer = m.options.some((o) => {
          return o && Number(o.priceDelta);
        });
        var options = m.options
          .map((o) => {
            var delta = Number(o.priceDelta) || 0;
            var suffixHtml = o.soldOut
              ? " <small>sold out</small>"
              : pricesDiffer && memberBase > 0
                ? ' <small class="pdp-variant-price">&middot; ' +
                  formatMoney(memberBase + delta) +
                  "</small>"
                : "";
            return (
              '<label class="pdp-variant-option' +
              (o.soldOut ? " is-sold-out" : "") +
              '">' +
              '<input type="radio" class="bundle-variant-radio" name="' +
              attrEsc(radioName) +
              '" value="' +
              attrEsc(o.label) +
              '" data-delta="' +
              delta +
              '" data-product-id="' +
              attrEsc(m.productId) +
              '"' +
              (o.soldOut ? ' disabled aria-disabled="true" data-sold-out="true"' : "") +
              ">" +
              "<span>" +
              attrEsc(o.label) +
              suffixHtml +
              "</span>" +
              "</label>"
            );
          })
          .join("");
        return (
          '<fieldset class="bundle-variant-field pdp-variant-group bundle-variant-group" data-product-id="' +
          attrEsc(m.productId) +
          '" data-variant-name="' +
          attrEsc(m.variantName) +
          '" data-required="true">' +
          '<legend class="bundle-variant-label" data-i18n-tpl="tpl.bundleVariantLabel" data-i18n-vars="' +
          i18nVarsAttr({ product: m.product.name, variant: m.variantName }) +
          '">' +
          attrEsc(m.product.name) +
          " \u2014 " +
          attrEsc(m.variantName) +
          "</legend>" +
          options +
          "</fieldset>"
        );
      })
      .join("");
    return (
      '<div class="bundle-variants">' +
      '<p class="bundle-variants-hint">' +
      (members.length > 1
        ? "This set needs a choice for each of these before it can go in the cart."
        : "This set needs a choice before it can go in the cart.") +
      "</p>" +
      fields +
      '<p class="bundle-variant-error" role="alert" hidden></p>' +
      "</div>"
    );
  }

  /* The shop's scent filter, for a gift set: a set has no scent of its own,
     only its members do. A set matches a scent when ANY member carries it
     ("a set with something lavender in it"), except "Unscented", which a set
     only matches when EVERY member that has a scent is unscented -- anyone
     filtering for unscented is avoiding fragrance, and one lavender salve in
     the box defeats that. Members with no scent field at all (a tee, a
     keychain) neither match nor spoil a match. Sets used to ignore the
     filter entirely: all eight showed under every scent (2026-12 audit). */
  function bundleMatchesScent(b, scent, pMap) {
    if (!scent || scent === "all") return true;
    if (!Array.isArray(b?.productIds)) return false;
    var scents = b.productIds
      .map((id) => {
        var sc = pMap?.get?.(id)?.scent;
        return typeof sc === "string" ? sc.trim() : "";
      })
      .filter(Boolean);
    return (
      !!scents.length &&
      (scent === "Unscented" ? scents.every((s) => s === "Unscented") : scents.includes(scent))
    );
  }

  function matchList(arr, req, negate) {
    return (
      !req?.length ||
      (negate
        ? !req.some((v) => (arr || []).includes(v))
        : req.every((v) => (arr || []).includes(v)))
    );
  }

  function bundleMatchesAttributes(b, tags, excl, pMap) {
    if (!tags?.length && !excl?.length) return true;
    if (!Array.isArray(b?.productIds)) return false;
    var members = b.productIds.map((id) => pMap?.get?.(id)).filter(Boolean);
    if (tags?.length) {
      var topical = members.filter(
        (p) => p.category !== "apparel" && p.category !== "gift-cards" && p.category !== "potions"
      );
      if (!topical.length || !topical.every((p) => matchList(p.tags, tags))) return false;
    }
    return !excl?.length || members.every((p) => matchList(p.allergens, excl, 1));
  }

  function isBundleAvailable(b, pMap) {
    return !!(
      b &&
      bundleMembersAvailable(b, pMap) &&
      bundleVariantMembers(b, pMap).every((m) => m.options.some((o) => o && !o.soldOut))
    );
  }

  function pdpProductBuyable(p) {
    return (
      !p ||
      (!p.comingSoon &&
        p.inStock !== false &&
        !(typeof p.stock === "number" && p.stock <= 0) &&
        (!p.variants?.options?.length || p.variants.options.some((o) => o && !o.soldOut)))
    );
  }

  function syncBundleCardOptions(card, pMap) {
    var displaced;
    card.querySelectorAll(".bundle-variant-radio").forEach((radio) => {
      var opt = pMap
        .get(radio.getAttribute("data-product-id"))
        ?.variants?.options?.find((o) => o && o.label === radio.value);
      if (!opt) return;
      if (opt.soldOut && radio.checked) displaced = !(radio.checked = false);
      markOptionSoldOut(radio, !!opt.soldOut, true);
    });
    if (displaced) refreshBundleCardPrice(card);
  }

  function matchesPriceBand(price, band) {
    if (!band || band === "all") return true;
    var n = Number(price);
    if (!Number.isFinite(n)) return false;
    if (band === "under-15") return n < 15;
    if (band === "15-25") return n >= 15 && n < 25;
    if (band === "25-40") return n >= 25 && n < 40;
    if (band === "40-plus") return n >= 40;
    return true;
  }

  function productMatchesPrice(p, band) {
    if (!band || band === "all") return true;
    if (!p || typeof p.price !== "number") return false;
    var opts = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
    var open = opts.filter((o) => {
      return o && !o.soldOut;
    });
    var pool = open.length ? open : opts;
    if (pool.length) {
      return pool.some((o) => {
        return matchesPriceBand(p.price + (Number(o.priceDelta) || 0), band);
      });
    }
    return matchesPriceBand(cardDisplayPrice(p), band);
  }

  function bundleBasePrice(b, pMap) {
    var full = (b.productIds || []).reduce((sum, id) => {
      var p = pMap ? pMap.get(id) : null;
      return sum + (p ? p.originalPrice || p.price || 0 : 0);
    }, 0);
    return bundlePriceFor(b, full, 0);
  }

  function filterBundlesList(bundles, pMap, q, concern, scent, tags, excl, expandedTokens, price) {
    var c = (concern || "all").trim();
    return (bundles || []).filter((b) => {
      if (
        !isBundleAvailable(b, pMap) ||
        !bundleMatchesScent(b, scent, pMap) ||
        !bundleMatchesAttributes(b, tags, excl, pMap) ||
        (c !== "all" && !b.concerns?.includes(c)) ||
        (price && price !== "all" && !matchesPriceBand(bundleBasePrice(b, pMap), price))
      )
        return false;
      if (!q) return true;
      var haystack = (
        b.name +
        " " +
        b.blurb +
        " " +
        b.productIds.map((id) => pMap.get(id)?.name || "").join(" ")
      ).toLowerCase();
      return (
        haystack.includes(q) ||
        !!(expandedTokens && [...expandedTokens].some((t) => haystack.includes(t)))
      );
    });
  }

  function bundlesHTML(bundles, productsById) {
    var pMap = getProductMap();
    return bundles
      .map((b) => {
        var items = b.productIds.map((id) => getProdFrom(id, productsById, pMap)).filter(Boolean);
        if (items.length !== b.productIds.length) return ""; // a referenced product went missing -- skip rather than show a broken card
        var fullPrice = items.reduce((sum, p) => sum + (p.originalPrice || p.price), 0);
        var bundlePrice = bundlePriceFor(b, fullPrice, 0);
        var members = bundleVariantMembers(b, productsById);
        var firstImage = items[0].image;
        var includesList = items.map((p) => "<li>" + attrEsc(p.name) + "</li>").join("");
        return (
          '<article class="card bundle-card reveal" data-bundle-id="' +
          attrEsc(b.id) +
          '">' +
          '<div class="card-media">' +
          pictureHTML(items[0], { imagePath: firstImage, alt: b.name }) +
          "</div>" +
          '<div class="card-body">' +
          '<span class="card-cat">Gift Set</span>' +
          "<h3>" +
          attrEsc(b.name) +
          "</h3>" +
          "<p>" +
          attrEsc(b.blurb) +
          "</p>" +
          '<ul class="bundle-includes">' +
          includesList +
          "</ul>" +
          bundleVariantPickerHTML(b, members) +
          '<div class="card-foot">' +
          '<div class="card-foot-row">' +
          '<span class="price"><span class="bundle-price-now">' +
          formatMoney(bundlePrice) +
          '</span> <s class="bundle-full-price">' +
          formatMoney(fullPrice) +
          "</s></span>" +
          '<button type="button" class="btn btn-primary btn-sm ' +
          (members.length ? "bundle-add-btn" : "yl-add-item") +
          '"' +
          ' data-item-id="bundle-' +
          attrEsc(b.id) +
          '"' +
          ' data-item-name="' +
          attrEsc(b.name) +
          '"' +
          ' data-item-price="' +
          bundlePrice.toFixed(2) +
          '"' +
          ' data-item-description="' +
          attrEsc(b.blurb) +
          '"' +
          ' data-item-image="' +
          attrEsc(firstImage) +
          '"' +
          ' data-bundle-full-price="' +
          fullPrice.toFixed(2) +
          '"' +
          ' data-bundle-discount="' +
          (Number(b.discountPercent) || 0) +
          '"' +
          (typeof b.price === "number" && isFinite(b.price) && b.price > 0
            ? ' data-bundle-price="' + b.price.toFixed(2) + '"'
            : "") +
          ' data-item-categories="bundle">' +
          "Add Set to Cart" +
          "</button>" +
          "</div>" +
          "</div>" +
          "</div>" +
          "</article>"
        );
      })
      .join("");
  }

  /* Read every option picker on one gift-set card: what has been chosen,
     what is still missing, and what the choices add to the full price. */
  function bundleCardSelection(card) {
    var groups = card.querySelectorAll(".bundle-variant-field[data-product-id]");
    var chosen = {};
    var missing = null;
    var missingFields = [];
    var deltaSum = 0;
    [...groups].forEach((grp) => {
      var checked = grp.querySelector('input[type="radio"]:checked');
      if (!checked || !checked.value || checked.disabled) {
        if (!missing) missing = grp;
        missingFields.push(grp);
        return;
      }
      chosen[grp.getAttribute("data-product-id")] = checked.value;
      deltaSum += Number(checked.getAttribute("data-delta")) || 0;
    });
    return {
      chosen: chosen,
      missing: missing,
      missingFields: missingFields,
      deltaSum: deltaSum,
      total: groups.length
    };
  }

  /* Upgrading a member (e.g., the 24 oz soak) genuinely costs more, so the
     set's price moves with the choice instead of selling an $8 upgrade for
     nothing. resolveBundlePriceDollars() in workers/checkout.js does the
     identical arithmetic and is what actually charges. */
  function refreshBundleCardPrice(card) {
    var btn = card.querySelector(".bundle-add-btn");
    if (!btn) return null;
    var baseFull = parseFloat(btn.getAttribute("data-bundle-full-price")) || 0;
    var discount = Number(btn.getAttribute("data-bundle-discount")) || 0;
    var setPrice = parseFloat(btn.getAttribute("data-bundle-price"));
    var sel = bundleCardSelection(card);
    var full = Math.round((baseFull + sel.deltaSum) * 100) / 100;
    var now = bundlePriceFor(
      { price: isFinite(setPrice) ? setPrice : undefined, discountPercent: discount },
      baseFull,
      sel.deltaSum
    );
    var nowEl = card.querySelector(".bundle-price-now");
    var fullEl = card.querySelector(".bundle-full-price");
    if (nowEl) nowEl.textContent = formatMoney(now);
    if (fullEl) fullEl.textContent = formatMoney(full);
    btn.setAttribute("data-item-price", now.toFixed(2));
    return sel;
  }

  document.addEventListener("change", (e) => {
    var radio = e.target?.closest?.(".bundle-variant-radio");
    if (!radio) return;
    var field = radio.closest(".bundle-variant-field");
    if (field) field.classList.remove("is-missing");
    var card = radio.closest(".bundle-card");
    if (!card) return;
    var sel = refreshBundleCardPrice(card);
    var err = card.querySelector(".bundle-variant-error");
    if (err && sel && !sel.missing) {
      err.textContent = "";
      err.hidden = true;
    }
  });

  function formatBundleMissingError(option) {
    return i18nTr(
      "tpl.bundleMissingOption",
      { option: option },
      "Choose " + option + " before adding this set."
    );
  }

  document.addEventListener("yl-language-changed", () => {
    qsa(".bundle-card .bundle-variant-error:not([hidden])").forEach((err) => {
      var missing = err.closest(".bundle-card")?.querySelector(".bundle-variant-field.is-missing");
      if (!missing) return;
      var label = missing.querySelector(".bundle-variant-label");
      err.textContent = formatBundleMissingError(label ? label.textContent : "an option");
    });
  });

  document.addEventListener("click", function (e) {
    var btn = e.target?.closest?.(".bundle-add-btn");
    if (!btn) return;
    var card = btn.closest(".bundle-card");
    if (!card) return;
    e.preventDefault();
    var pMap = getProductMap();
    var bundle = pMap.get(card.getAttribute("data-bundle-id") || btn.getAttribute("data-item-id"));
    syncBundleCardOptions(card, pMap);
    var err = card.querySelector(".bundle-variant-error");
    if (bundle && !isBundleAvailable(bundle, pMap)) {
      if (err) {
        err.textContent = "This gift set is currently sold out.";
        err.hidden = false;
      }
      return;
    }
    var sel = refreshBundleCardPrice(card);
    if (!sel) return;
    if (sel.missing) {
      /* Refuse the add and say which choice is outstanding, rather than
         disabling a button with no explanation. role="alert" on the notice
         means a screen reader hears it without moving focus off the set. */
      card.querySelectorAll(".bundle-variant-field[data-product-id]").forEach((f) => {
        f.classList.toggle("is-missing", sel.missingFields.includes(f));
      });
      var label = sel.missing.querySelector(".bundle-variant-label");
      if (err) {
        err.textContent = formatBundleMissingError(label ? label.textContent : "an option");
        err.hidden = false;
      }
      var firstRadio = sel.missing.querySelector('input[type="radio"]:not(:disabled)');
      if (firstRadio) firstRadio.focus();
      return;
    }
    if (err) {
      err.textContent = "";
      err.hidden = true;
    }
    if (!(window.YLCart && typeof window.YLCart.addItem === "function")) return;
    window.YLCart.addItem({
      id: btn.getAttribute("data-item-id"),
      name: btn.getAttribute("data-item-name"),
      price: parseFloat(btn.getAttribute("data-item-price")) || 0,
      image: btn.getAttribute("data-item-image") || "",
      category: btn.getAttribute("data-item-categories") || "bundle",
      bundleVariants: sel.chosen,
      qty: 1
    });
  });

  function renderBundles(data, query, concern, scent, tags, excludeAllergens, price) {
    var bundlesList = byId("bundlesList");
    var bundlesSection = qs(".bundles-section");
    if (!bundlesList) return;
    if (!data.bundles || !data.bundles.length) {
      bundlesList.innerHTML = "";
      bundlesList.removeAttribute("data-yl-bundles");
      if (bundlesSection) bundlesSection.style.display = "none";
      return;
    }
    var tpl = bundlesList.querySelector?.("template");
    var hash = window.location?.hash || "";
    var hashTargetsBundles = /^#(?:gift-sets|(?:set|bundle)-)/.test(hash);
    if (
      tpl &&
      !(query && query.trim()) &&
      (!concern || concern === "all") &&
      (!scent || scent === "all") &&
      (!price || price === "all") &&
      !(tags && tags.length) &&
      !(excludeAllergens && excludeAllergens.length) &&
      !hashTargetsBundles &&
      window.YL_UTILS?.observeNear
    ) {
      if (bundlesSection) bundlesSection.style.display = "";
      if (!tpl._o) {
        var hydrateBundles = () => {
          if (bundlesSection && bundlesSection.style.display === "none") return;
          if (tpl._o) tpl._o.disconnect();
          tpl.remove();
          renderBundles(data);
        };
        tpl._o = window.YL_UTILS.observeNear(bundlesSection || bundlesList, hydrateBundles);
        if (!tpl._h && typeof window.addEventListener === "function") {
          tpl._h = () => {
            if (/^#(?:gift-sets|(?:set|bundle)-)/.test(window.location?.hash || "")) {
              hydrateBundles();
              window.removeEventListener("hashchange", tpl._h);
            }
          };
          window.addEventListener("hashchange", tpl._h);
        }
      }
      return;
    }
    if (tpl?._o) tpl._o.disconnect();
    if (tpl?._h && typeof window.removeEventListener === "function") {
      window.removeEventListener("hashchange", tpl._h);
    }
    var pMap = getProductMap();
    var filteredBundles = filterBundlesList(
      data.bundles,
      pMap,
      (query || "").trim().toLowerCase(),
      concern,
      scent,
      tags,
      excludeAllergens,
      null,
      price
    );

    if (!filteredBundles.length) {
      bundlesList.innerHTML = "";
      bundlesList.removeAttribute("data-yl-bundles");
      if (bundlesSection) bundlesSection.style.display = "none";
      return;
    }
    if (bundlesSection) bundlesSection.style.display = "";
    var bundleSig = filteredBundles
      .map((b) => {
        return b.id;
      })
      .join("|");
    if (
      bundlesList.getAttribute("data-yl-bundles") === bundleSig &&
      bundlesList.children &&
      bundlesList.children.length === filteredBundles.length
    ) {
      return;
    }
    bundlesList.innerHTML = bundlesHTML(filteredBundles, pMap);
    bundlesList.setAttribute("data-yl-bundles", bundleSig);
    wireReveal(bundlesList);
  }

  /* Only rendered for products carrying real per-listing Etsy review data
     (products-data.js's p.rating, kept in sync by scripts/apply-etsy-
     snapshot.js) -- never a fabricated or shop-wide number. Visual stars
     are aria-hidden with a proper sr-only equivalent, same pattern used
     for the testimonial stars on index.html and the shop-page trust line.

     Threshold used to be 3+ reviews, which hid the star row on most of the
     catalog (a 1-2 review product showed nothing at all despite having real
     Etsy history to draw on -- see docs/archive/2026-09-01/research/research-K-
     reviews-ugc.md §3/§5: the steep conversion lift is 0->a few reviews,
     not 12->32, so hiding social proof at exactly the volume this shop
     actually has was the wrong call). Now shows from 1 review, with the
     count spelled out ("5.0 · 1 review") so a single review never reads as
     a shop-wide average. */
  function ratingHTML(p) {
    if (!p.rating || !(p.rating.count >= 1)) return "";
    var full = Math.max(0, Math.min(5, Math.round(Number(p.rating.value) || 0)));
    var stars = "";
    for (var i = 0; i < 5; i++) stars += i < full ? "★" : "☆";
    var reviewWord = p.rating.count === 1 ? "review" : "reviews";
    var valueText = p.rating.value.toFixed(1);
    var plural = p.rating.count === 1 ? "One" : "Other";
    var ratingVars = i18nVarsAttr({ value: valueText, count: p.rating.count });
    return (
      '<div class="card-rating">' +
      '<span data-stars="' +
      full +
      '" aria-hidden="true">' +
      stars +
      "</span>" +
      /* Visible, but aria-hidden: the sr-only span right after it already
         announces this same information in full sentence form, so a screen
         reader would otherwise hear the count twice. Both spans carry a
         value AND a count in the middle, so no single English phrase
         matches every product's version of either -- each gets its own
         tpl.* key (see translator.js's file-header comment). */
      '<span class="card-rating-count" aria-hidden="true" data-i18n-tpl="tpl.cardRatingVisible' +
      plural +
      '" data-i18n-vars="' +
      ratingVars +
      '">' +
      valueText +
      " &middot; " +
      p.rating.count +
      " " +
      reviewWord +
      "</span>" +
      '<span class="sr-only" data-i18n-tpl="tpl.cardRatingSr' +
      plural +
      '" data-i18n-vars="' +
      ratingVars +
      '">Rated ' +
      valueText +
      " out of 5 stars, " +
      p.rating.count +
      " " +
      reviewWord +
      "</span>" +
      "</div>"
    );
  }

  /* Real, per-product ingredient/materials lists -- gathered from each
     listing's own Etsy description (never the generic reused "Materials"
     tag alone, which turned out to be copy-pasted boilerplate across a
     few unrelated listings; see products-data.js entries for the
     product-specific source used instead). Rendered collapsed by
     default via <details> so it adds real value without bloating every
     card -- only shoppers who want to check for an allergen expand it. */
  function ingredientsHTML(p) {
    if (!p.ingredients || !p.ingredients.length) return "";
    /* "Show Botanical Ingredients Info" in the CMS was read by nothing, so the
       disclosure was permanently on. Gated here rather than by a build-time
       style rule because these cards are rendered by JS -- skipping the markup
       outright is cheaper than emitting it and hiding it. Defaults to on when
       the flag is absent, matching the CMS default. */
    var site = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
    if (site.enableIngredientsModal === false) return "";
    var label =
      (p.ingredientsLabel && p.ingredientsLabel.trim()) ||
      (p.category === "apparel" || p.category === "potions" ? "Materials" : "Ingredients");
    return (
      '<details class="card-ingredients" data-ingredients-for="' +
      attrEsc(p.id) +
      '"><summary>' +
      attrEsc(label) +
      "</summary></details>"
    );
  }

  document.addEventListener(
    "toggle",
    (e) => {
      var el = e.target;
      if (!el?.open || !el.classList?.contains("card-ingredients") || el.querySelector?.("ul"))
        return;
      var p = getProductMap().get(
        el.getAttribute("data-ingredients-for") || el.closest?.(".card")?.getAttribute("data-id")
      );
      if (!p?.ingredients?.length) return;
      el.insertAdjacentHTML(
        "beforeend",
        "<ul>" +
          p.ingredients.map((i) => "<li>" + attrEsc(i) + "</li>").join("") +
          "</ul>" +
          (p.ingredientsNote
            ? '<p class="ingredients-note">' + attrEsc(p.ingredientsNote) + "</p>"
            : "") +
          '<p class="ingredients-caveat">Have a sensitivity or allergy? Double-check this list before use, and message us with any questions.</p>'
      );
      var lang = window.YL_TRANSLATOR?.getCurrentLanguage?.();
      if (lang && lang !== "en") window.YL_TRANSLATOR.translateTree?.(el, lang);
    },
    true
  );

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

  function renderPointsBadgeHTML(price, loyalty) {
    if (!loyalty || !loyalty.enabled) return "";
    var badge = utils.formatLoyaltyBadgeText
      ? utils.formatLoyaltyBadgeText(price, loyalty)
      : (function () {
          var pts = loyaltyPointsForPrice(price, 1, loyalty);
          var unit = pts === 1 && loyalty.singular ? loyalty.singular : loyalty.name;
          return {
            points: pts,
            unit: unit,
            text: loyalty.emoji + " Earn " + pts + " " + unit
          };
        })();
    return (
      '<span class="alt-points-badge" data-i18n-tpl="tpl.earnPoints" data-i18n-vars="' +
      i18nVarsAttr({ emoji: loyalty.emoji, points: String(badge.points), unit: badge.unit }) +
      '">' +
      attrEsc(badge.text) +
      "</span>"
    );
  }

  function cardHTML(p, opts) {
    opts = opts || {};
    var loyalty = getLoyaltyConfig();
    var shownPrice = cardDisplayPrice(p);
    var defaultOpt = cardDefaultOption(p);
    var unavailable = !!p.comingSoon || isSoldOutProduct(p);
    var pointsBadgeHTML = renderPointsBadgeHTML(shownPrice, loyalty);
    var dispatchHTML = getDispatchBadgeHTML(p);
    var catLabel =
      {
        apparel: "Apparel",
        salves: "Salves & Balms",
        body: "Body & Skin",
        soaks: "Soaks",
        potions: "Potions & Spellwork",
        ritual: "Ritual & Home",
        "gift-cards": "Gift Cards"
      }[p.category] || p.category;
    var wished = isWished(p.id, defaultOpt ? defaultOpt.label : "");
    /* Compare sits on the category line, in the card's body. It used to be
       emitted inside .card-media with no slot there at all, so it landed
       below the photo's overflow:hidden box: on every card, invisible and
       untappable, and tabbing to it scrolled the photo out of its own frame
       (2026-12 shop audit). styles.css hides it on a phone's two-column
       card, where three products side by side do not fit a screen anyway. */
    var compareHTML = "";
    if (
      p.id !== "yallternative-gift-card" &&
      (productCompare ||
        (typeof window !== "undefined" && typeof window.YL_PRODUCT_COMPARE === "function"))
    ) {
      var comparing = isInCompare(p.id);
      compareHTML =
        '<button class="card-compare-btn' +
        (comparing ? " is-comparing" : "") +
        '" type="button" data-id="' +
        attrEsc(p.id) +
        '" data-compare-id="' +
        attrEsc(p.id) +
        '" aria-pressed="' +
        (comparing ? "true" : "false") +
        '" aria-label="' +
        (comparing ? "Comparing " + attrEsc(p.name) : "Compare " + attrEsc(p.name)) +
        '">' +
        '<svg class="yl-icon" width="14" height="14" ' +
        _S.a +
        '><path d="M18 20V10M12 20V4M6 20v-6"/></svg>' +
        "<span>" +
        (comparing ? "Comparing" : "Compare") +
        "</span></button>";
    }
    /* The multi-buy deal, said once (it used to be a full-width bar in the
       Add to Cart fill AND this sentence). Asked of the option the picker
       opens on, so it is true of the price printed beside it. */
    var vRule = unavailable
      ? null
      : getMatchingVolumeRule(p, defaultOpt ? defaultOpt.label : undefined);
    var volumeNoteHTML = "";
    if (vRule) {
      var promoFormatted =
        vRule.label || vRule.minQuantity + "+ for " + formatMoney(vRule.unitPrice) + " each";
      volumeNoteHTML =
        '<p class="volume-pricing-note" data-i18n-tpl="tpl.volumeNote" data-i18n-vars="' +
        i18nVarsAttr({
          base: formatMoney(shownPrice),
          min: String(vRule.minQuantity),
          price: formatMoney(vRule.unitPrice)
        }) +
        '">' +
        formatMoney(shownPrice) +
        " each · " +
        attrEsc(promoFormatted) +
        " (Mix &amp; Match)</p>";
    }
    return (
      '<article class="card reveal' +
      (unavailable ? " card-unavailable" : "") +
      '" data-id="' +
      attrEsc(p.id) +
      '" data-category="' +
      attrEsc(p.category) +
      '">' +
      '<div class="card-media">' +
      cardGalleryHTML(p, { eager: !!opts.eager, highPriority: !!opts.highPriority }) +
      cardFlagHTML(p) +
      /* aria-label carries the product name in the middle, so it needs the
         tpl mechanism (see translator.js's file header); syncWishButtons()
         above keeps these two attributes in sync every time the button
         toggles, product name and all. */
      '<button class="wish-btn' +
      (wished ? " active" : "") +
      '" type="button" data-id="' +
      attrEsc(p.id) +
      '" aria-pressed="' +
      (wished ? "true" : "false") +
      '" data-i18n-tpl-aria-label="' +
      (wished ? "tpl.removeFromSaved" : "tpl.saveForLater") +
      '" data-i18n-vars="' +
      i18nVarsAttr({ product: p.name }) +
      '" aria-label="' +
      (wished
        ? "Remove " + attrEsc(p.name) + " from saved items"
        : "Save " + attrEsc(p.name) + " for later") +
      '">' +
      wishHeartSVG +
      "</button>" +
      "</div>" +
      '<div class="card-body">' +
      '<div class="card-topline">' +
      '<span class="card-cat">' +
      attrEsc(catLabel) +
      "</span>" +
      compareHTML +
      "</div>" +
      /* The name links to the product's own page: every product has a real,
         indexable page now and the card is how shoppers and crawlers reach
         it. The photo above links to the same page (cardGalleryHTML); this
         is the one of the two a keyboard and a screen reader meet. */
      '<h3><a class="card-title-link" href="/products/' +
      attrEsc(p.id) +
      '.html">' +
      attrEsc(p.name) +
      "</a></h3>" +
      ratingHTML(p) +
      '<p class="card-blurb">' +
      attrEsc(p.blurb) +
      "</p>" +
      tagPillsHTML(p) +
      ingredientsHTML(p) +
      '<div class="card-foot">' +
      (cardHasPicker(p) ? variantSelectHTML(p) : "") +
      volumeNoteHTML +
      (dispatchHTML || pointsBadgeHTML
        ? '<div class="card-meta">' + dispatchHTML + pointsBadgeHTML + "</div>"
        : "") +
      '<div class="card-foot-row">' +
      '<div class="card-price-block">' +
      cardPriceHTML(p) +
      stockBadgeHTML(p) +
      "</div>" +
      addToCartHTML(p, "", { notifyOnly: true }) +
      "</div>" +
      "</div>" +
      "</div>" +
      "</article>"
    );
  }

  function renderCards(container, products, opts) {
    opts = opts || {};
    var eagerFirst = opts.eagerFirst !== false;
    if (!products || !products.length) {
      container.innerHTML =
        /* --paper-dim is a TEXT colour, not a surface (see the palette at the
           top of styles.css). Used as a background here it painted a light tan
           panel, and the body copy below is --paper-muted, which resolves to
           that same --paper-dim -- identical foreground and background, so the
           "we couldn't find anything" message was invisible. Only ever visible
           on a zero-result search, which is why it survived this long. */
        '<div class="yl-no-results" style="grid-column: 1 / -1; text-align: center; padding: 3rem 1.5rem; background: var(--ink-2); border: 1px dashed var(--hide); border-radius: var(--radius-md); margin: 1rem 0;">' +
        '  <span style="display: flex; justify-content: center; margin-bottom: 0.75rem;"><svg class="yl-icon" width="36" height="36" ' +
        _S.b +
        ' style="color: var(--whiskey);">' +
        _S.search +
        '<line x1="8" y1="11" x2="14" y2="11"></line></svg></span>' +
        '  <h3 style="font-family: var(--font-display); margin-bottom: 0.5rem; color: var(--whiskey);">No Apothecary Items Found</h3>' +
        '  <p style="color: var(--paper-dim); max-width: 420px; margin: 0 auto 1.25rem; font-size: 0.9rem;">We couldn\'t find any salves, soaks, or goods matching your search or active filter.</p>' +
        '  <button type="button" class="btn btn-outline btn-sm" id="resetFiltersBtn">Reset Filters & Search</button>' +
        "</div>";
      var resetBtn = container.querySelector("#resetFiltersBtn");
      if (resetBtn) {
        resetBtn.addEventListener("click", () => {
          var searchInput = byId("shopSearch") || byId("shopSearch");
          if (searchInput) {
            searchInput.value = "";
            searchInput.dispatchEvent(new Event("input"));
          }
          var allPill = qs('.filter-pill[data-filter="all"]');
          if (allPill) {
            allPill.click();
          }
          var allConcernPill = qs('.concern-pill[data-concern="all"]');
          if (allConcernPill) {
            allConcernPill.click();
          }
          var scentSelect = byId("scentSelect");
          if (scentSelect) {
            scentSelect.value = "all";
            scentSelect.dispatchEvent(new Event("change"));
          }
        });
      }
      return;
    }
    container.innerHTML = products
      .map((p, i) => {
        return cardHTML(p, {
          eager: eagerFirst && i < EAGER_CARD_COUNT,
          highPriority: eagerFirst && i === 0
        });
      })
      .join("");
    wireReveal(container, eagerFirst);
  }

  function directStaticCards(container) {
    if (!container || typeof container.querySelectorAll !== "function") return [];
    return Array.from(container.querySelectorAll("article.card[data-id]")).filter((el) => {
      return el.parentNode === container;
    });
  }

  function canHydrateStaticCards(container, products) {
    if (!products || !products.length) return false;
    var cards = directStaticCards(container);
    if (cards.length !== products.length) return false;
    for (var i = 0; i < products.length; i++) {
      if (cards[i].getAttribute("data-id") !== products[i].id) return false;
    }
    return true;
  }

  function hydrateStaticCards(container, products, opts) {
    var eagerFirst = !opts || opts.eagerFirst !== false;
    var cards = directStaticCards(container);
    var loyalty = getLoyaltyConfig();
    var compareIds = getCompareIds();
    for (var i = 0; i < products.length; i++) {
      var p = products[i];
      var card = cards[i];
      if (!card) continue;
      var cBtn = compareIds.length && card.querySelector(".card-compare-btn");
      if (cBtn) {
        var cmp = compareIds.includes(p.id);
        cBtn.classList.toggle("is-comparing", cmp);
        cBtn.setAttribute("aria-pressed", cmp ? "true" : "false");
        cBtn.setAttribute("aria-label", cmp ? "Comparing " + p.name : "Compare " + p.name);
        var cSpan = cBtn.querySelector("span");
        if (cSpan) cSpan.textContent = cmp ? "Comparing" : "Compare";
      }
      var foot = card.querySelector(".card-foot");
      if (foot) {
        var metaHtml =
          getDispatchBadgeHTML(p) + renderPointsBadgeHTML(cardDisplayPrice(p), loyalty);
        var metaEl = foot.querySelector(".card-meta");
        if (metaHtml) {
          if (!metaEl) {
            metaEl = document.createElement("div");
            metaEl.className = "card-meta";
            var footRow = foot.querySelector(".card-foot-row");
            foot.insertBefore(metaEl, footRow || null);
          }
          metaEl.innerHTML = metaHtml;
        } else if (metaEl && metaEl.parentNode) {
          metaEl.parentNode.removeChild(metaEl);
        }
        if (p.stockByOption === true) {
          var priceBlock = foot.querySelector(".card-price-block");
          if (priceBlock) priceBlock.innerHTML = cardPriceHTML(p) + stockBadgeHTML(p);
          var addBtn = foot.querySelector(".yl-add-item");
          var defOpt = cardDefaultOption(p);
          var cap = sizeStockLeft(p, defOpt ? defOpt.label : null);
          if (addBtn && typeof cap === "number" && cap > 0) {
            addBtn.setAttribute("data-item-max-quantity", String(cap));
          }
        }
      }
    }
    syncWishButtons();
    wireReveal(container, eagerFirst);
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

  var reviewsEngine = (function () {
    var make = window.YL_REVIEWS_ENGINE;
    if (!make && typeof module !== "undefined" && module.exports && typeof require === "function") {
      make = require("./reviews-engine.js");
    }
    if (typeof make !== "function") return null;
    return make({
      byId: byId,
      qs: qs,
      qsa: qsa,
      attrEsc: attrEsc,
      rootAbsLink: rootAbsLink,
      i18nVarsAttr: i18nVarsAttr,
      setTpl: setTpl,
      tr: tr,
      wireReveal: wireReveal,
      focusElementFallback: focusElementFallback,
      MAX_REVIEW_PHOTOS: MAX_REVIEW_PHOTOS
    });
  })();
  if (reviewsEngine) reviewsEngine.initReviewsEngine();

  /* ---------- Milestone 6: Dedicated Order Status Page Controller ----------
     Extracted to assets/js/order-status.js (loaded only by orders.html). */
  var orderStatus = (function () {
    var make = window.YL_ORDER_STATUS;
    if (!make && typeof module !== "undefined" && module.exports && typeof require === "function") {
      make = require("./order-status.js");
    }
    if (typeof make !== "function") return null;
    return make({
      byId: byId,
      attrEsc: attrEsc,
      safeLinkUrl: safeLinkUrl,
      formatMoney: formatMoney,
      setTpl: setTpl,
      siteFlagEnabled: siteFlagEnabled,
      trapDialogTabFocus: trapDialogTabFocus
    });
  })();
  if (orderStatus) orderStatus.initOrderStatusPage();

  /* ---------- Events & workshops engine (extracted to assets/js/events-engine.js) ---------- */
  var eventsEngine = (function () {
    var make = typeof window !== "undefined" ? window.YL_EVENTS_ENGINE : null;
    if (!make && typeof module !== "undefined" && module.exports && typeof require === "function") {
      make = require("./events-engine.js");
    }
    if (typeof make !== "function") return null;
    return make({
      LIVE_INVENTORY_URL: LIVE_INVENTORY_URL,
      LOW_STOCK_THRESHOLD: LOW_STOCK_THRESHOLD,
      _S: _S,
      attachSwipe: attachSwipe,
      attrEsc: attrEsc,
      byId: byId,
      callFetchWithTimeoutJson: callFetchWithTimeoutJson,
      classifyWorkshopTicket: classifyWorkshopTicket,
      escapeRegExp: escapeRegExp,
      eventEndMs: eventEndMs,
      eventIsOver: eventIsOver,
      eventStartMs: eventStartMs,
      getEasternOffsetForDate: getEasternOffsetForDate,
      i18nVarsAttr: i18nVarsAttr,
      labelEndClock: labelEndClock,
      labelStartClock: labelStartClock,
      liveStockEnabled: liveStockEnabled,
      markReveal: markReveal,
      resetFormTurnstile: resetFormTurnstile,
      safeUrl: safeUrl,
      siteFlagEnabled: siteFlagEnabled,
      todayInEastern: todayInEastern,
      tr: tr,
      waitForFormTurnstile: waitForFormTurnstile,
      wireReveal: wireReveal
    });
  })();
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
    var make = typeof window !== "undefined" ? window.YL_SHOP_FILTERS : null;
    if (!make && typeof module !== "undefined" && module.exports && typeof require === "function") {
      make = require("./shop-filters.js");
    }
    if (typeof make !== "function") return null;
    shopFilters = make({
      EAGER_CARD_COUNT: EAGER_CARD_COUNT,
      SPANISH_SEARCH_ALIASES: SPANISH_SEARCH_ALIASES,
      _S: _S,
      a11y: a11y,
      attrEsc: attrEsc,
      bundleBasePrice: bundleBasePrice,
      bundlesHTML: bundlesHTML,
      byId: byId,
      canHydrateStaticCards: canHydrateStaticCards,
      cardHTML: cardHTML,
      compareAscii: compareAscii,
      damerauLevenshtein: damerauLevenshtein,
      directStaticCards: directStaticCards,
      ensureSearchIndexLoaded: ensureSearchIndexLoaded,
      filterBundlesList: filterBundlesList,
      getActiveVariantForWishBtn: getActiveVariantForWishBtn,
      getCompareIds: getCompareIds,
      getHdrBottom: function () {
        return hdrBottom;
      },
      getProductMap: getProductMap,
      getWishlist: getWishlist,
      hydrateStaticCards: hydrateStaticCards,
      isWished: isWished,
      matchList: matchList,
      medicalQueryRoute: medicalQueryRoute,
      normalizeSearchDiacritics: normalizeSearchDiacritics,
      productMatchesPrice: productMatchesPrice,
      qs: qs,
      qsa: qsa,
      quizVibeShopConcern: quizVibeShopConcern,
      renderBundles: renderBundles,
      renderCards: renderCards,
      renderMedicalNote: renderMedicalNote,
      replaceSpanishSearchPhrases: replaceSpanishSearchPhrases,
      scheduleHeaderBottom: scheduleHeaderBottom,
      setMedicalNoindex: setMedicalNoindex,
      setTpl: setTpl,
      sortProducts: sortProducts,
      syncWishButtons: syncWishButtons,
      watchHeaderBottom: watchHeaderBottom,
      wireReveal: wireReveal
    });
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
      var threshold = data && data.shop && data.shop.freeShippingThreshold;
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
    var hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController) {
        hadController = true;
        return;
      }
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

        var updateBtn = document.createElement("button");
        updateBtn.type = "button";
        updateBtn.className = "btn btn-sm btn-primary";
        updateBtn.style.marginLeft = "12px";
        updateBtn.textContent = "Update now";
        updateBtn.addEventListener("click", function () {
          /* Umami sends with keepalive:true, so this survives the reload that
             follows on the very next line -- and the reload is not waiting on
             it either way. */
          if (window.plausible) window.plausible("App Updated");
          window.location.reload();
        });
        toast.appendChild(updateBtn);

        var dismissBtn = document.createElement("button");
        dismissBtn.type = "button";
        dismissBtn.className = "btn btn-sm btn-outline";
        dismissBtn.style.marginLeft = "6px";
        dismissBtn.setAttribute("aria-label", "Dismiss");
        dismissBtn.textContent = "\u00d7";
        dismissBtn.addEventListener("click", () => {
          if (toast && toast.parentNode) toast.parentNode.removeChild(toast);
        });
        toast.appendChild(dismissBtn);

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
  var socialFeedGrid = byId("socialFeedGrid");
  var homeSocialFeedSection = byId("homeSocialFeed");
  var shopSocialFeedGrid = byId("shopSocialFeedGrid");
  var shopSocialFeedSection = byId("shopSocialFeed");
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

  /* Only fetch the live Behold Instagram feed on production hosts and outside
     automated browsers (same boundary as assets/js/telemetry.js). Every local
     preview, CI integration run, and browser audit that opens index.html or
     shop.html otherwise counts against Behold's monthly view quota (which hit
     HTTP 402 pausedByOverage on 2026-11-28). Non-production and webdriver
     sessions render the static YL_SOCIAL_FEED fallback instead. */
  var LIVE_SOCIAL_PROD_HOSTS = ["yallternativeliving.com", "www.yallternativeliving.com"];

  function shouldFetchLiveSocialFeed() {
    if (
      (typeof window !== "undefined" && window.navigator && window.navigator.webdriver) ||
      (typeof navigator !== "undefined" && navigator && navigator.webdriver)
    ) {
      return false;
    }
    var host;
    try {
      host = (typeof window !== "undefined" && window.location && window.location.hostname) || "";
    } catch {
      return false;
    }
    return LIVE_SOCIAL_PROD_HOSTS.indexOf(String(host).toLowerCase()) !== -1;
  }

  function renderUgcFeed(gridElem, sectionElem) {
    var isEnabled =
      window.YL_CONTENT &&
      window.YL_CONTENT.site &&
      window.YL_CONTENT.site.enableSocialFeed !== undefined
        ? window.YL_CONTENT.site.enableSocialFeed
        : enableSocialFeed;
    if (!isEnabled || !gridElem || !sectionElem) return;

    var feedId =
      window.YL_CONTENT &&
      window.YL_CONTENT.site &&
      window.YL_CONTENT.site.instagramFeedId !== undefined
        ? String(window.YL_CONTENT.site.instagramFeedId).trim()
        : instagramFeedId;

    function renderCards(posts) {
      if (!posts || posts.length === 0) return;
      sectionElem.style.display = "block";
      gridElem.innerHTML = posts
        .map((post) => {
          var altText =
            (post.imageAlt && String(post.imageAlt).trim()) ||
            post.altText ||
            (post.caption
              ? "Instagram post: " + post.caption.slice(0, 80)
              : "Y'allternative Living customer post");
          var productTagHtml = "";
          if (post.productId && post.productName) {
            productTagHtml =
              '<a href="shop.html#' +
              attrEsc(post.productId) +
              '" class="ugc-product-tag" aria-label="View ' +
              attrEsc(post.productName) +
              ' in shop">' +
              '  <svg class="yl-icon" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
              _S.bag +
              "</svg> " +
              attrEsc(post.productName) +
              "</a>";
          }
          var postLink = instagramPermalink(post.url);
          var postHandle = post.handle || "@yallternativeliving";
          var linkHtml = "";
          if (postLink) {
            linkHtml =
              '<a href="' +
              attrEsc(postLink) +
              '" target="_blank" rel="noopener noreferrer" class="ugc-post-link">View Post <span aria-hidden="true">&#8599;</span><span class="sr-only" data-i18n-tpl="tpl.ugcPostContext" data-i18n-vars="' +
              i18nVarsAttr({ handle: postHandle }) +
              '"> by ' +
              attrEsc(postHandle) +
              " (opens in new tab)</span></a>";
          } else if (post.productId && post.productName) {
            linkHtml =
              '<a href="shop.html#' +
              attrEsc(post.productId) +
              '" class="ugc-product-link">Shop ' +
              attrEsc(post.productName) +
              ' <span aria-hidden="true">&#8594;</span></a>';
          }

          var badgeHtml = "";
          if (postLink) {
            var isReel = Boolean(post.isReel || post.mediaType === "VIDEO");
            var badgeLabel = isReel ? "Reel" : post.badge || "Instagram";
            var badgeIcon = isReel
              ? '<svg class="yl-icon" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="6 3 20 12 6 21 6 3"/></svg>'
              : '<svg class="yl-icon" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.2" cy="6.8" r="1"/></svg>';
            badgeHtml =
              '    <div class="ugc-media-badge">' +
              badgeIcon +
              "      <span>" +
              attrEsc(badgeLabel) +
              "</span>" +
              "    </div>";
          }

          var ugcImgSrc = safeImageSrc(post.image);
          var ugcMediaHtml = pictureHTML(
            { image: ugcImgSrc },
            {
              alt: altText,
              width: 400,
              height: 400,
              loading: "lazy",
              sizes: "(max-width: 600px) 92vw, (max-width: 980px) 46vw, 400px"
            }
          );

          return (
            /* A <div>, not an <article>: role="listitem" is not a valid role
               override for <article>, so each card announced itself as a
               stray article instead of as item N of the surrounding
               role="list" feed (axe aria-allowed-role). */
            '<div class="ugc-card reveal" role="listitem">' +
            '  <div class="ugc-card-media">' +
            "    " +
            ugcMediaHtml +
            badgeHtml +
            productTagHtml +
            "  </div>" +
            '  <div class="ugc-card-body">' +
            '    <div class="ugc-author-row">' +
            '      <span class="ugc-author-handle">' +
            attrEsc(post.handle || "@yallternativeliving") +
            "</span>" +
            "    </div>" +
            '    <p class="ugc-caption">' +
            attrEsc(post.caption) +
            "</p>" +
            linkHtml +
            "  </div>" +
            "</div>"
          );
        })
        .join("");
      wireReveal(sectionElem);
    }

    function fallbackToStaticFeed() {
      if (!window.YL_SOCIAL_FEED) return;
      var socialPosts = window.YL_SOCIAL_FEED.posts || [];
      if (socialPosts.length === 0) return;
      renderCards(socialPosts);
    }

    // Zero CLS: render static fallback feed synchronously on initial paint
    // so the section height and card grid layout are established before the
    // asynchronous Behold network request completes.
    fallbackToStaticFeed();

    if (feedId && shouldFetchLiveSocialFeed()) {
      fetch("https://feeds.behold.so/" + encodeURIComponent(feedId))
        .then((res) => {
          if (!res.ok) throw new Error("Behold fetch failed: " + res.status);
          return res.json();
        })
        .then(function (data) {
          var rawPosts = Array.isArray(data) ? data : (data && data.posts) || [];
          if (rawPosts.length === 0) {
            fallbackToStaticFeed();
            return;
          }
          var defaultUsername = (data && data.username) || "yallternativeliving";
          var normalized = rawPosts
            .map((p) => {
              var isReel = Boolean(p.isReel || p.mediaType === "VIDEO");
              var img =
                (p.sizes && p.sizes.medium && p.sizes.medium.mediaUrl) ||
                (p.sizes && p.sizes.small && p.sizes.small.mediaUrl) ||
                (p.sizes && p.sizes.large && p.sizes.large.mediaUrl) ||
                p.thumbnailUrl ||
                (!isReel ? p.mediaUrl : "") ||
                "";
              var cap = p.prunedCaption || p.caption || "";
              var handle = p.username ? "@" + p.username : "@" + defaultUsername;
              return {
                image: img,
                caption: cap,
                altText:
                  p.altText ||
                  p.accessibilityCaption ||
                  (cap
                    ? "Y'allternative Living post: " + cap.slice(0, 80)
                    : "Y'allternative Living Instagram post"),
                author:
                  p.author ||
                  (p.username && p.username !== defaultUsername
                    ? p.username
                    : "Y'allternative Living"),
                handle: handle,
                /* A permalink that is not on instagram.com is dropped rather
                   than fixed up: the card then renders with no View Post link. */
                url:
                  instagramPermalink(p.permalink) ||
                  (!p.permalink && p.id ? "https://www.instagram.com/p/" + p.id : ""),
                isReel: isReel,
                mediaType: p.mediaType
              };
            })
            .filter((post) => {
              return Boolean(post.image);
            });
          renderCards(normalized.slice(0, 6));
        })
        .catch(() => {
          fallbackToStaticFeed();
        });
    } else {
      fallbackToStaticFeed();
    }
  }

  renderUgcFeed(socialFeedGrid, homeSocialFeedSection);
  if (shopSocialFeedGrid && shopSocialFeedSection) {
    var hydrateShopSocial = () => renderUgcFeed(shopSocialFeedGrid, shopSocialFeedSection);
    var socialAnchor =
      shopSocialFeedSection.style?.display === "none"
        ? shopSocialFeedSection.previousElementSibling || shopSocialFeedSection
        : shopSocialFeedSection;
    if (window.location?.hash === "#shopSocialFeed" || !window.YL_UTILS?.observeNear) {
      hydrateShopSocial();
    } else {
      window.YL_UTILS.observeNear(socialAnchor, hydrateShopSocial);
    }
  }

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
  function labelClockMinutes(label) {
    var text = String(label || "");
    var TOKEN =
      /(^|[^\d:])(?:\b(?:12\s*)?(noon|midnight)\b|(\d{1,2})(?::([0-5]\d))?(?!\d)(?:\s*([ap])\.?\s?m(?![a-z])\.?|([ap])(?![a-z]))?)/gi;
    var SEP = /^\s*(?:-|–|—|\/|to|till?|['’]til|until|thru|through)\s*$/i;
    var tokens = [];
    var m;
    while ((m = TOKEN.exec(text))) {
      var t = { at: m.index + m[1].length, end: TOKEN.lastIndex, value: null, endValue: null };
      if (m[2]) {
        var isNoon = m[2].toLowerCase() === "noon";
        t.value = isNoon ? 720 : 0;
        // As the END of a range, midnight closes the day.
        t.endValue = isNoon ? 720 : 1440;
        t.kind = "fixed";
      } else {
        var h = parseInt(m[3], 10);
        var min = m[4] ? parseInt(m[4], 10) : 0;
        var mer = (m[5] || m[6] || "").toLowerCase();
        if (mer) {
          if (h < 1 || h > 12) continue;
          t.value = t.endValue = ((h % 12) + (mer === "p" ? 12 : 0)) * 60 + min;
          t.kind = "fixed";
        } else if (m[4]) {
          if (h > 23) continue;
          if (h >= 13 || h === 0 || m[3].charAt(0) === "0") {
            t.value = t.endValue = h * 60 + min;
            t.kind = "h24";
          } else {
            t.kind = "bare";
          }
        } else {
          if (h < 1 || h > 12) continue;
          t.kind = "hour";
        }
        t.h = h;
        t.min = min;
      }
      tokens.push(t);
    }
    function borrow(tok, endValue) {
      var pm = ((tok.h % 12) + 12) * 60 + tok.min;
      return pm < endValue ? pm : (tok.h % 12) * 60 + tok.min;
    }
    // Ranges: a start with no am/pm of its own takes it from the end.
    for (var i = 0; i + 1 < tokens.length; i++) {
      var a = tokens[i];
      var b = tokens[i + 1];
      if (a.value !== null || b.value === null) continue;
      if (!SEP.test(text.slice(a.end, b.at))) continue;
      a.value = b.kind === "h24" ? a.h * 60 + a.min : borrow(a, b.endValue);
    }
    // A bare H:MM outside a range borrows from the next time after it.
    for (var j = tokens.length - 1; j >= 0; j--) {
      var c = tokens[j];
      if (c.kind !== "bare" || c.value !== null) continue;
      var next = null;
      for (var k = j + 1; k < tokens.length && !next; k++) {
        if (tokens[k].value !== null) next = tokens[k];
      }
      if (!next || next.kind === "h24") c.value = c.h * 60 + c.min;
      else c.value = borrow(c, next.endValue !== null ? next.endValue : next.value);
    }
    var minutes = [];
    for (var n = 0; n < tokens.length; n++) {
      if (tokens[n].value !== null) minutes.push(tokens[n].value);
    }
    return minutes;
  }

  function labelStartClock(label) {
    var mins = labelClockMinutes(label);
    return mins.length ? { hour: Math.floor(mins[0] / 60), minute: mins[0] % 60 } : null;
  }

  /* The closing time: the last of two or more times in the label
     ("10am–4pm"). A label with one time names only the start. */
  function labelEndClock(label) {
    var mins = labelClockMinutes(label);
    if (mins.length < 2) return null;
    var last = mins[mins.length - 1];
    return { hour: Math.floor(last / 60), minute: last % 60 };
  }

  /* When the event's last day closes, in ms, or null when the label gives
     no closing time (then the whole last day counts, as before). */
  function eventEndMs(evt) {
    var clock = labelEndClock(evt && evt.dateLabel);
    var lastDay = String((evt && (evt.endDate || evt.date)) || "");
    if (!clock || !/^\d{4}-\d{2}-\d{2}$/.test(lastDay)) return null;
    return eventStartMs({
      date: lastDay,
      dateLabel:
        String(clock.hour % 12 || 12) +
        ":" +
        String(clock.minute).padStart(2, "0") +
        (clock.hour >= 12 ? "pm" : "am")
    });
  }

  function eventIsOver(evt) {
    var end = eventEndMs(evt);
    return end !== null && end < Date.now();
  }
  if (typeof window !== "undefined") window.YL_EVENT_OVER = eventIsOver;

  /* Resolves the real America/New_York UTC offset ("-04:00" EDT or "-05:00"
     EST) for a given calendar date, so a market's start time can be
     serialized as a correct, DST-aware ISO-8601 timestamp regardless of
     which side of a March/November transition it falls on. Uses noon UTC
     of that calendar date -- comfortably inside the same Eastern calendar
     day on either side of midnight, so it can never resolve to the wrong
     day's offset near a transition. Returns null if Intl can't answer
     (extremely old engines only; every call site treats null as "omit the
     offset" rather than guessing). */
  function getEasternOffsetForDate(dateObj) {
    try {
      var parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        timeZoneName: "shortOffset"
      }).formatToParts(dateObj);
      var tzPart = parts.find((p) => {
        return p.type === "timeZoneName";
      });
      var raw = tzPart ? tzPart.value : "";
      var m = /GMT([+-])(\d{1,2})(?::?(\d{2}))?/.exec(raw);
      if (!m) return null;
      return m[1] + m[2].padStart(2, "0") + ":" + (m[3] || "00");
    } catch {
      return null;
    }
  }

  function eventStartMs(evt) {
    var date = String(evt.date);
    var day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!day) return new Date(date).getTime();
    var hour = 9;
    var minute = 0;
    var clock = labelStartClock(evt.dateLabel);
    if (clock) {
      hour = clock.hour;
      minute = clock.minute;
    }
    var y = Number(day[1]);
    var m = Number(day[2]);
    var d = Number(day[3]);
    var offset = getEasternOffsetForDate(new Date(Date.UTC(y, m - 1, d, 12)));
    if (!offset) return new Date(y, m - 1, d, hour, minute, 0).getTime();
    return new Date(
      date +
        "T" +
        String(hour).padStart(2, "0") +
        ":" +
        String(minute).padStart(2, "0") +
        ":00" +
        offset
    ).getTime();
  }

  function pickNextEvent(list, todayStr, nowMs) {
    var now = typeof nowMs === "number" ? nowMs : Date.now();
    var best = null;
    (list || []).forEach((evt) => {
      if (!evt || !evt.date) return;
      /* Same cutoff the events.html list uses (see the auto-promote block
         above): a multi-day market stays the "next" pop-up through its final
         day, so day two reads as happening now instead of skipping ahead to
         the following event while the list right below it still shows the
         market that's open today. */
      if (String(evt.endDate || evt.date).slice(0, 10) < todayStr) return;
      /* ...but not past its closing time on that last day: the hero said
         "HAPPENING NOW" all evening after a 4pm close (2026-12 audit). */
      var endMs = eventEndMs(evt);
      if (endMs !== null && !isNaN(endMs) && endMs <= now) return;
      var t = eventStartMs(evt);
      if (isNaN(t)) return;
      /* Take the SOONEST event, not merely the first one in the array.
         events.json is hand-ordered through the CMS, so an event Savanna
         adds out of sequence would otherwise have the hero counting down to
         a date weeks away while events.html -- which sorts -- names a
         different pop-up as the next one. */
      if (!best || t < best.startTime) best = { event: evt, startTime: t };
    });
    return best;
  }

  /* The countdown's wording, shared by the hero ticker and the events-page
     banner. They used to format separately and drifted: the banner said
     "1 Day, 01 Hour" while the hero said "1 Days, 01 Hours", and under a
     minute both said "00 Mins". One rule now: the leading unit is unpadded,
     the second is zero-padded ("3 Days, 03 Hours"), a value of 1 takes the
     singular, and under a minute there are no units at all -- the callers
     say "Less than a minute" instead.

     The unit words are literals here on purpose: the hero's text nodes
     ("Day,", "Hours until", ...) are matched against en.json by
     translator.js, and assets/data/i18n-runtime-strings.json verifies each
     of them against this file. */
  function countdownParts(remMs) {
    var totalMin = Math.floor(Math.max(0, Number(remMs) || 0) / 60000);
    if (totalMin < 1) return [];
    var d = Math.floor(totalMin / 1440);
    var h = Math.floor((totalMin % 1440) / 60);
    var m = totalMin % 60;
    var DAY = ["days", "Day", "Days"];
    var HOUR = ["hours", "Hour", "Hours"];
    var MIN = ["minutes", "Min", "Mins"];
    var units =
      d >= 1
        ? [
            [DAY, d],
            [HOUR, h]
          ]
        : h > 0
          ? [
              [HOUR, h],
              [MIN, m]
            ]
          : [[MIN, m]];
    return units.map((u, i) => {
      var n = u[1];
      return {
        unit: u[0][0],
        value: i === 0 || n >= 10 ? String(n) : "0" + n,
        word: n === 1 ? u[0][1] : u[0][2]
      };
    });
  }

  /* The hero ticker's inner HTML: one span per unit, so the digits keep
     their ids (#yl-countdown-days / -hours / -minutes). */
  /* `place` is optional and gets its own span so a phone can drop it: the
     name, the countdown and "(Greenville, SC)" wrapped the sticky bar to
     three lines (61px, 15% of a 375px-wide screen) in the 2026-12 audit. */
  /* The events-page banner names the next event; this makes that name a
     link to the event's own card further down the page, which is where the
     tickets, directions and calendar buttons are. The banner used to be a
     dead end: on a workshop night it counted down to an event whose card
     sat three phone screens below it, under two markets a week away
     (rendered-page audit, 2026-12-11). Cards carry id="<event id>". */
  function countdownCardName(evt) {
    var name = attrEsc((evt && evt.name) || "");
    var id = evt && typeof evt.id === "string" ? evt.id : "";
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) return name;
    return '<a class="countdown-card-link" href="#' + attrEsc(id) + '">' + name + "</a>";
  }

  function countdownHeroHtml(parts, detailsText, place) {
    var details =
      '<span id="heroEventDetails">' +
      attrEsc(detailsText) +
      (place ? '<span class="hero-event-place"> (' + attrEsc(place) + ")</span>" : "") +
      "</span>";
    if (!parts.length) return "Less than a minute until " + details;
    return (
      parts
        .map((p, i) => {
          return (
            '<span id="yl-countdown-' +
            p.unit +
            '">' +
            p.value +
            "</span> " +
            p.word +
            (i < parts.length - 1 ? ", " : " until ")
          );
        })
        .join("") + details
    );
  }

  /* The events banner's "3 Days, 03 Hours" (it adds " until pop-up"). */
  function countdownBannerTime(parts) {
    if (!parts.length) return "Less than a minute";
    return parts
      .map((p) => {
        return p.value + " " + p.word;
      })
      .join(", ");
  }

  function initCountdownTicker() {
    var tickerContainer = byId("yl-countdown-ticker");
    var bannerContainer = byId("eventsCountdownBanner");
    if (!tickerContainer && !bannerContainer) return;

    var upcomingList =
      window.YL_EVENTS && window.YL_EVENTS.upcoming ? window.YL_EVENTS.upcoming : [];
    var picked = pickNextEvent(upcomingList, todayInEastern());
    var nextEvt = picked ? picked.event : null;
    /* A workshop is a ticketed night, not a pop-up: the countdown names it
       as what it is. */
    var nextKindWord = nextEvt && nextEvt.kind === "workshop" ? "workshop" : "pop-up";
    var targetTime = picked ? picked.startTime : 0;

    if (!nextEvt) {
      if (tickerContainer) {
        var timerEl = byId("heroCountdownTimer");
        if (timerEl) {
          timerEl.textContent =
            "Stay tuned for new confirmed market dates! | Handcrafted in Landrum, SC";
        }
        if (
          tickerContainer.classList &&
          typeof tickerContainer.querySelector === "function" &&
          tickerContainer.querySelector(".announcement-segment")
        ) {
          tickerContainer.classList.add("is-fallback-countdown");
        }
      }
      if (bannerContainer) {
        bannerContainer.hidden = true;
        bannerContainer.innerHTML = "";
      }
      updateAnnouncementCrowding();
      return;
    }
    if (bannerContainer) {
      bannerContainer.hidden = false;
    }
    if (tickerContainer && tickerContainer.classList) {
      tickerContainer.classList.remove("is-fallback-countdown");
    }

    /* .countdown-card has no rule in styles.css -- the card is drawn entirely
       by these inline styles. The "in progress today" branch below used to
       emit the bare class with nothing on it, so from 9am on a market day the
       banner dropped its panel, border and rendered as raw text. Shared here
       so both states of the same card stay identical.

       Left-aligned, not centred: the card sits directly under the
       left-aligned "Upcoming Pop-Ups" heading and above left-aligned event
       cards, and every page title and section heading on the site shares
       that left edge. A centred block there put two alignment axes on one
       screen (2026-09-03). */
    var countdownCardStyle =
      "background: var(--ink-3); color: var(--paper); border: 1px solid var(--hide); border-radius: var(--radius-md); padding: 1.25rem; margin-bottom: 1.5rem; text-align: left;";

    function update() {
      var rem = targetTime - Date.now();
      var timerEl = tickerContainer ? byId("heroCountdownTimer") : null;
      var iconHtml = nextEvt.emoji
        ? '<span class="ticker-emoji" aria-hidden="true" style="margin-right: 4px;">' +
          attrEsc(nextEvt.emoji) +
          "</span>"
        : '<svg class="yl-icon" width="13" height="13" ' + _S.a + ">" + _S.bolt + "</svg> ";

      if (rem <= 0) {
        if (tickerContainer) {
          if (timerEl) {
            var livePlace = nextEvt.venue || nextEvt.location || "";
            var liveText = livePlace ? nextEvt.name + " \u00b7 " + livePlace : nextEvt.name;
            timerEl.innerHTML =
              '<a href="/events.html" style="color: inherit; text-decoration: underline;">' +
              attrEsc(liveText) +
              "</a>";
          }
          /* The badge next to it is baked into the HTML as "NEXT POP-UP:",
             which reads wrong once the pop-up is the one happening right now.
             Match the events-page banner, which already says "Happening Now". */
          var badgeEl = tickerContainer.querySelector(".ticker-badge");
          if (badgeEl) {
            badgeEl.innerHTML =
              iconHtml + '<span data-i18n="home.happeningNow">HAPPENING NOW:</span>';
          }
        }
        if (bannerContainer) {
          var placePart = [nextEvt.venue, nextEvt.location].filter(Boolean).join(", ");
          var liveSub =
            [placePart, nextEvt.dateLabel].filter(Boolean).join(" \u00b7 ") ||
            "Come find our table today.";
          bannerContainer.innerHTML =
            '<div class="countdown-card" style="' +
            countdownCardStyle +
            '"><span class="card-cat" style="color: var(--whiskey); font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.1em; font-weight: 700;">Happening Now</span>' +
            '<p class="countdown-card-title" style="margin: 0.4rem 0 0.6rem; font-family: var(--font-heading);">' +
            countdownCardName(nextEvt) +
            "</p>" +
            '<p style="margin: 0;">' +
            attrEsc(liveSub) +
            "</p></div>";
        }
        updateAnnouncementCrowding();
        return;
      }

      if (tickerContainer) {
        var tickerBadgeEl = tickerContainer.querySelector(".ticker-badge");
        if (tickerBadgeEl) {
          tickerBadgeEl.innerHTML =
            iconHtml +
            (nextKindWord === "workshop"
              ? '<span data-i18n="home.nextWorkshop">NEXT WORKSHOP:</span>'
              : '<span data-i18n="home.nextPopUp">NEXT POP-UP:</span>');
        }
      }

      /* Adaptive precision: when an event is >=24 hours away, minutes are omitted
         to reduce mobile banner crowding and eliminate artificial tick urgency.
         When <24 hours away, hours and minutes provide relevant countdown
         precision, dropping to minutes only under 1 hour. */
      var parts = countdownParts(rem);

      if (tickerContainer && timerEl) {
        /* One link, the whole countdown: the bar shipped as a link to the
           events page and stopped being one the moment this line replaced
           its contents. */
        timerEl.innerHTML =
          '<a class="ticker-link" href="' +
          attrEsc(rootAbsLink("events.html")) +
          '">' +
          countdownHeroHtml(parts, nextEvt.name, nextEvt.location || "") +
          "</a>";
      }

      if (bannerContainer) {
        var timeStr = countdownBannerTime(parts);
        var nextAppCatHtml = nextEvt.emoji
          ? '<span aria-hidden="true" style="margin-right: 4px;">' +
            attrEsc(nextEvt.emoji) +
            "</span>Next Live Appearance"
          : "Next Live Appearance";
        bannerContainer.innerHTML =
          '<div class="countdown-card" style="' +
          countdownCardStyle +
          '">' +
          '  <span class="card-cat" style="color: var(--whiskey); font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.1em; font-weight: 700;">' +
          nextAppCatHtml +
          "</span>" +
          /* Not an <h3>: the "Next Live Appearance" hero repeats the very
             next event, which the list below renders as its own card with
             its own heading, so the page outline carried the same heading
             text twice (audit C, nit N5). It is a restatement, not a new
             section, so it is styled text now -- .countdown-card-title in
             styles.css matches the h3 typography exactly. */
          '  <p class="countdown-card-title">' +
          countdownCardName(nextEvt) +
          "</p>" +
          '  <p class="event-timer-clock" style="font-size: 1.1rem; margin: 0.2rem 0 0.4rem;"><svg class="yl-icon" width="16" height="16" ' +
          _S.a +
          '><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 14 14"></polyline></svg> <strong>' +
          timeStr +
          "</strong> until " +
          nextKindWord +
          "</p>" +
          '  <p class="event-location" style="font-size: 0.85rem; color: var(--paper-dim); margin: 0;"><svg class="yl-icon" width="14" height="14" ' +
          _S.a +
          ">" +
          _S.pin +
          "</svg> " +
          attrEsc([nextEvt.venue, nextEvt.location].filter(Boolean).join(", ") || "Upstate, SC") +
          "</p>" +
          /* The day and hours, as the card below words them. The banner
             said "3 Hours, 11 Mins until workshop" and never said when. */
          (nextEvt.dateLabel
            ? '  <p class="event-when" style="font-size: 0.85rem; color: var(--paper-dim); margin: 0.3rem 0 0;">' +
              attrEsc(nextEvt.dateLabel) +
              "</p>"
            : "") +
          "</div>";
      }
      updateAnnouncementCrowding();
    }

    update();
    /* Minutes are the finest unit shown, so a 30s tick is plenty. This used
       to be a bare 1Hz setInterval, so a timer kept running against
       detached nodes for the life of the tab once the events page re-rendered
       its banner or a soft navigation replaced the hero ticker. Stop as soon
       as neither element is the one still mounted under its id. */
    var countdownIntervalId = setInterval(function () {
      var tickerMounted = !!tickerContainer && byId("yl-countdown-ticker") === tickerContainer;
      var bannerMounted = !!bannerContainer && byId("eventsCountdownBanner") === bannerContainer;
      if (!tickerMounted && !bannerMounted) {
        clearInterval(countdownIntervalId);
        return;
      }
      /* update() rewrites both regions, which destroyed the link someone
         had tabbed to and dropped their focus to <body> every 30 seconds. */
      var holder = [tickerContainer, bannerContainer].filter((region) => {
        return (
          region &&
          document.activeElement &&
          document.activeElement !== region &&
          region.contains(document.activeElement)
        );
      })[0];
      update();
      if (holder && !holder.contains(document.activeElement)) {
        var again = holder.querySelector("a[href]");
        if (again) {
          try {
            again.focus({ preventScroll: true });
          } catch (e) {
            void e;
            again.focus();
          }
        }
      }
    }, 30000);
  }
  if (siteFlagEnabled("enableCountdownTicker")) initCountdownTicker();

  if (orderStatus) orderStatus.initOrderStatusModal();

  /* ---------- R4: Apothecary Recommendation Quiz Controller ---------- */

  /**
   * The radio-group name of one quiz question. MUST stay the same rule as
   * quizParamName() in scripts/build-site-data.js, which names the inputs
   * buildQuizFlowHtml() writes and this reads. Questions added in /admin
   * carry neither `name` nor `id` (the CMS offers neither field), and while
   * this side used "quiz-" + q.id the build named them "quiz-step<N>" -- so
   * the scorer looked for `quiz-undefined`, found nothing, and silently
   * scored the first answer whatever the shopper picked. The shipped
   * questions all have a `name`, so their inputs are unchanged.
   * @param {?Object} q A question from quiz.json.
   * @param {number} idx Its position in quiz.questions (0-based).
   * @return {string}
   */
  function quizParamName(q, idx) {
    return (q && q.name) || "quiz-" + ((q && q.id) || "step" + (idx + 1));
  }

  var apothecaryQuiz = null;
  var apothecaryQuizApi = null;
  var apothecaryQuizLoadPromise = null;

  function ensureApothecaryQuiz(fn) {
    if (!apothecaryQuiz && typeof fn === "function") {
      apothecaryQuiz = fn(shopToolsDeps);
    }
    return apothecaryQuiz;
  }

  if (typeof window !== "undefined" && window.YL_APOTHECARY_QUIZ) {
    ensureApothecaryQuiz(window.YL_APOTHECARY_QUIZ);
  } else if (typeof module !== "undefined" && module.exports && typeof require === "function") {
    ensureApothecaryQuiz(require("./apothecary-quiz.js"));
  }

  function loadApothecaryQuiz() {
    if (apothecaryQuiz) return Promise.resolve(apothecaryQuiz);
    if (typeof window !== "undefined" && window.YL_APOTHECARY_QUIZ) {
      return Promise.resolve(ensureApothecaryQuiz(window.YL_APOTHECARY_QUIZ));
    }
    if (apothecaryQuizLoadPromise) return apothecaryQuizLoadPromise;
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
      return Promise.resolve(null);
    }
    apothecaryQuizLoadPromise = new Promise(function (resolve, reject) {
      var existing =
        typeof document.querySelector === "function" ? qs("script[data-yl-apothecary-quiz]") : null;
      var s = existing || document.createElement("script");
      var onFail = function () {
        apothecaryQuizLoadPromise = null;
        if (s.parentNode) s.parentNode.removeChild(s);
        reject(new Error("Failed to load assets/js/apothecary-quiz.js"));
      };
      s.addEventListener(
        "load",
        function () {
          var mod = ensureApothecaryQuiz(
            typeof window !== "undefined" ? window.YL_APOTHECARY_QUIZ : null
          );
          if (mod) resolve(mod);
          else onFail();
        },
        { once: true }
      );
      s.addEventListener("error", onFail, { once: true });
      if (!existing) {
        s.src = "assets/js/apothecary-quiz.js?v=2.0";
        s.async = true;
        s.setAttribute("data-yl-apothecary-quiz", "1");
        (document.head || document.body || document.documentElement).appendChild(s);
      }
    });
    return apothecaryQuizLoadPromise;
  }

  function initApothecaryQuizLazy() {
    if (!siteFlagEnabled("enableApothecaryQuiz")) return;
    if (!byId("apothecary-quiz-section")) return;
    if (apothecaryQuiz) {
      apothecaryQuizApi = apothecaryQuiz.initApothecaryQuiz() || {};
      return;
    }
    var pendingOpen = null;
    var openBtn = byId("open-apothecary-quiz-btn");
    var entryLink = byId("shop-quiz-entry-link");

    var activateQuiz = function (openOpts) {
      if (openOpts) pendingOpen = openOpts;
      loadApothecaryQuiz()
        .then(function (mod) {
          if (!mod) return;
          if (!apothecaryQuizApi) {
            apothecaryQuizApi = mod.initApothecaryQuiz() || {};
          }
          var req = pendingOpen;
          pendingOpen = null;
          if (req) {
            if (typeof apothecaryQuizApi.openQuizModal === "function") {
              apothecaryQuizApi.openQuizModal(req.opener);
            }
            if (req.closeFilterSheet) {
              var fs = byId("shopFilterSheet");
              if (fs && fs.open && typeof fs.close === "function") fs.close();
            }
          }
        })
        .catch(function () {
          pendingOpen = null;
        });
    };

    if (openBtn) {
      openBtn.addEventListener("click", function () {
        if (apothecaryQuizApi) return;
        activateQuiz({ opener: document.activeElement || openBtn });
      });
    }
    if (entryLink) {
      entryLink.addEventListener("click", function (e) {
        if (apothecaryQuizApi) return;
        if (e && typeof e.preventDefault === "function") e.preventDefault();
        var fs = byId("shopFilterSheet");
        var opener = (fs && fs._ylOpener) || byId("shopFilterOpenBtn");
        activateQuiz({ opener: opener, closeFilterSheet: true });
      });
    }

    var isQuizHash = function () {
      var h = String(
        (typeof window !== "undefined" && window.location && window.location.hash) || ""
      ).toLowerCase();
      return h === "#apothecary-quiz-section" || h === "#quiz";
    };
    var hasQuizQuery = /(?:^|[?&])quiz=/.test(
      String((typeof window !== "undefined" && window.location && window.location.search) || "")
    );
    if (hasQuizQuery) {
      activateQuiz(null);
    } else if (isQuizHash()) {
      activateQuiz({ opener: openBtn || null });
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("hashchange", function () {
        if (!isQuizHash()) return;
        if (apothecaryQuizApi) {
          if (typeof apothecaryQuizApi.openQuizModal === "function") {
            apothecaryQuizApi.openQuizModal(openBtn || null);
          }
        } else {
          activateQuiz({ opener: openBtn || null });
        }
      });
    }
  }
  initApothecaryQuizLazy();
  /* ==================== GLOBAL SEARCH SUITE ==================== */
  var searchIndexCache = null;

  var searchIndexLoadPromise = null;

  function ensureSearchIndexLoaded() {
    if (typeof window !== "undefined" && window.YL_SEARCH_INDEX) {
      searchIndexCache = window.YL_SEARCH_INDEX;
      return Promise.resolve(window.YL_SEARCH_INDEX);
    }
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
      return Promise.resolve(getSearchIndex());
    }
    if (searchIndexLoadPromise) return searchIndexLoadPromise;
    searchIndexLoadPromise = new Promise(function (resolve) {
      var existing =
        typeof document.querySelector === "function" ? qs('script[src*="search-data.js"]') : null;
      var finish = function () {
        if (typeof window !== "undefined" && window.YL_SEARCH_INDEX) {
          searchIndexCache = window.YL_SEARCH_INDEX;
          if (searchResultCache) searchResultCache.clear();
          resolve(window.YL_SEARCH_INDEX);
        } else {
          resolve(getSearchIndex());
        }
      };
      if (existing) {
        existing.addEventListener("load", finish, { once: true });
        existing.addEventListener("error", finish, { once: true });
        return;
      }
      var s = document.createElement("script");
      s.src = "/assets/js/search-data.js?v=2.0";
      s.async = true;
      s.addEventListener("load", finish, { once: true });
      s.addEventListener(
        "error",
        function () {
          searchIndexLoadPromise = null;
          resolve(getSearchIndex());
        },
        { once: true }
      );
      (document.head || document.body || document.documentElement).appendChild(s);
    });
    return searchIndexLoadPromise;
  }

  function normalizeSearchDiacritics(raw) {
    var s = String(raw == null ? "" : raw);
    return typeof s.normalize === "function"
      ? s.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      : s;
  }

  /**
   * Bounded Optimal String Alignment / Damerau-Levenshtein distance.
   * Returns a value > maxDist as soon as the edit distance cannot be <= maxDist.
   * @param {string} a First normalized string.
   * @param {string} b Second normalized string.
   * @param {number=} maxDist Maximum edit distance (default 2).
   * @return {number}
   */
  function damerauLevenshtein(a, b, maxDist) {
    var limit = typeof maxDist === "number" && maxDist >= 0 ? maxDist : 2;
    var s1 = String(a || "");
    var s2 = String(b || "");
    if (s1 === s2) return 0;
    var len1 = s1.length;
    var len2 = s2.length;
    if (Math.abs(len1 - len2) > limit) return limit + 1;
    if (!len1) return len2 <= limit ? len2 : limit + 1;
    if (!len2) return len1 <= limit ? len1 : limit + 1;

    var prev2 = null;
    var prev = new Array(len2 + 1);
    var curr = new Array(len2 + 1);
    for (var j = 0; j <= len2; j++) prev[j] = j;

    for (var i = 1; i <= len1; i++) {
      curr[0] = i;
      var rowMin = i;
      var c1 = s1.charCodeAt(i - 1);
      for (var k = 1; k <= len2; k++) {
        var c2 = s2.charCodeAt(k - 1);
        var cost = c1 === c2 ? 0 : 1;
        var val = Math.min(prev[k] + 1, curr[k - 1] + 1, prev[k - 1] + cost);
        if (prev2 && i > 1 && k > 1 && c1 === s2.charCodeAt(k - 2) && s1.charCodeAt(i - 2) === c2) {
          val = Math.min(val, prev2[k - 2] + 1);
        }
        curr[k] = val;
        if (val < rowMin) rowMin = val;
      }
      if (rowMin > limit) return limit + 1;
      prev2 = prev;
      prev = curr;
      curr = new Array(len2 + 1);
    }
    return prev[len2];
  }

  function getSearchIndex() {
    if (searchIndexCache) return searchIndexCache;
    if (typeof window !== "undefined" && window.YL_SEARCH_INDEX) {
      searchIndexCache = window.YL_SEARCH_INDEX;
      return searchIndexCache;
    }
    var prods = (typeof window !== "undefined" && window.PRODUCTS) || [];
    var jrnl =
      typeof window !== "undefined" && window.JOURNAL
        ? window.JOURNAL.articles || window.JOURNAL
        : [];
    var evts =
      typeof window !== "undefined" && window.EVENTS
        ? (window.EVENTS.upcoming || []).concat(window.EVENTS.past || [])
        : [];
    var fqs = (typeof window !== "undefined" && window.FAQ) || [];
    return {
      version: "fallback",
      products: prods,
      journal: jrnl,
      events: evts,
      faq: fqs,
      synonyms: {}
    };
  }

  var tokenQueryCache = new Map();

  function tokenizeQuery(rawQuery) {
    if (!rawQuery || typeof rawQuery !== "string") return [];
    var hit = tokenQueryCache.get(rawQuery);
    if (hit !== undefined) return hit;
    var cleaned = normalizeSearchDiacritics(rawQuery)
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .trim();
    if (!cleaned) {
      if (tokenQueryCache.size < 2000) tokenQueryCache.set(rawQuery, []);
      return [];
    }
    var rawTokens = cleaned.split(/\s+/).filter(Boolean);
    var seen = new Set();
    var result = [];
    for (var i = 0; i < rawTokens.length; i++) {
      if (!seen.has(rawTokens[i])) {
        seen.add(rawTokens[i]);
        result.push(rawTokens[i]);
      }
    }
    if (tokenQueryCache.size < 2000) {
      tokenQueryCache.set(rawQuery, result);
    }
    return result;
  }

  /* Expanding a token pulls in its synonym group, and a reverse match pulls
     in every SIBLING of whatever group the token was found in -- tokenised
     down to single words. That is only safe while a group holds one intent.
     It did not: "shipping" was a grab-bag carrying "refund", "gift card
     balance", "balance" and "landrum" together, so typing "refund" injected
     "gift", "card", "balance" and "landrum" and answered a return-policy
     question with six gift sets and four farmers' markets (live audit M1).
     The fix is upstream, in the groups themselves (searchSynonymDefaults in
     scripts/build-site-data.js, now four separate policy intents); the
     tokenisation here is deliberate and load-bearing for the ingredient and
     intent groups, where "body butter" genuinely has to contribute "body"
     and "butter" for shea-butter to rank first. */
  var expandCache = new Map();

  function expandTokensWithSynonyms(tokens, synonymsMap, autoSynonymsMap) {
    if (!tokens || !tokens.length) return [];
    var idx = !synonymsMap ? getSearchIndex() : null;
    var synMap = synonymsMap || (idx && idx.synonyms) || {};
    var autoMap = autoSynonymsMap || (idx && idx.autoSynonyms) || null;
    var canCache = !synonymsMap && !autoSynonymsMap;
    var cacheKey = canCache ? tokens.join("\0") : null;
    if (canCache) {
      var hit = expandCache.get(cacheKey);
      if (hit !== undefined) return hit;
    }
    var expanded = new Set();
    var seedTokens = [];

    var normalizedTokens = replaceSpanishSearchPhrases(
      tokens
        .map(function (token) {
          return normalizeSearchDiacritics(token).toLowerCase();
        })
        .filter(Boolean)
    ).tokens;

    normalizedTokens.forEach(function (norm) {
      if (!norm) return;
      expanded.add(norm);
      if (!seedTokens.includes(norm)) seedTokens.push(norm);
      if (Object.prototype.hasOwnProperty.call(SPANISH_SEARCH_ALIASES, norm)) {
        tokenizeQuery(SPANISH_SEARCH_ALIASES[norm]).forEach(function (enTok) {
          expanded.add(enTok);
          if (!seedTokens.includes(enTok)) seedTokens.push(enTok);
        });
      }
    });

    function matchReverse(map, token) {
      if (!map) return;
      Object.keys(map).forEach(function (key) {
        if (!Array.isArray(map[key])) return;
        var keyTokens = tokenizeQuery(key.replace(/_/g, " "));
        map[key].forEach(function (variant) {
          var varTokens = tokenizeQuery(variant);
          var isMatch =
            varTokens.length === 1
              ? variant === token || varTokens[0] === token
              : varTokens.length > 1 &&
                varTokens.every(function (vt) {
                  return seedTokens.includes(vt);
                });
          if (isMatch) {
            keyTokens.forEach(function (t) {
              expanded.add(t);
            });
            varTokens.forEach(function (t) {
              expanded.add(t);
            });
            if (Array.isArray(synMap[key])) {
              synMap[key].forEach(function (sibling) {
                tokenizeQuery(sibling).forEach(function (st) {
                  expanded.add(st);
                });
              });
            }
          }
        });
      });
    }

    seedTokens.forEach(function (token) {
      // 1. Direct key lookup (curated owner synonyms only)
      if (synMap[token] && Array.isArray(synMap[token])) {
        tokenizeQuery(token.replace(/_/g, " ")).forEach(function (t) {
          expanded.add(t);
        });
        synMap[token].forEach(function (syn) {
          tokenizeQuery(syn).forEach(function (t) {
            expanded.add(t);
          });
        });
      }

      // 2. Reverse variant match (owner synonyms + recall-only bot autoSynonyms)
      matchReverse(synMap, token);
      matchReverse(autoMap, token);
    });

    var result = [...expanded];
    if (canCache && expandCache.size < 2000) {
      expandCache.set(cacheKey, result);
    }
    return result;
  }

  /* True once a search-index event's last day is behind us (Eastern). */
  function searchEventIsPast(ev) {
    var last = String((ev && (ev.endDate || ev.date)) || "");
    return /^\d{4}-\d{2}-\d{2}$/.test(last) && last < todayInEastern();
  }

  function scoreTextMatch(targetText, queryTokens, expandedTokens, weights) {
    if (!targetText || typeof targetText !== "string") return 0;
    var lower = targetText.toLowerCase();
    var targetTokens = tokenizeQuery(targetText);
    var score = 0;
    var directWeight = weights && weights.direct ? weights.direct : 10;
    var synWeight = weights && weights.synonym ? weights.synonym : 4;

    queryTokens.forEach(function (tok) {
      if (!tok) return;
      if (lower === tok) {
        score += directWeight * 3;
      } else if (targetTokens.includes(tok)) {
        score += directWeight * 2;
      } else if (tok.length > 2 && lower.includes(tok)) {
        score += directWeight;
      }
    });

    expandedTokens.forEach(function (tok) {
      if (!tok || queryTokens.includes(tok)) return;
      if (lower === tok) {
        score += synWeight * 3;
      } else if (targetTokens.includes(tok)) {
        score += synWeight * 2;
      } else if (tok.length > 2 && lower.includes(tok)) {
        score += synWeight;
      }
    });

    return score;
  }

  var searchResultCache = new Map();

  /**
   * The global search engine, for the modal and for anything that calls in.
   *
   * It routes the query itself -- see the note on expandQuery() for why the
   * router moved out of the two UI call sites and into the engines on
   * 2026-09-05. A medicalQueryTerms word is stripped before matching and never
   * reaches the index, so `searchGlobal("eczema")` returns nothing whoever
   * calls it, and the `medical` field on the envelope is how the caller learns
   * that the note is owed. An empty `query` with a non-null `medical` is the
   * "she typed only medical words" case.
   *
   * @param {string} rawQuery
   * @return {{query: string, totalCount: number, products: !Array,
   *           journal: !Array, events: !Array, faq: !Array, medical: ?Object}}
   */
  function searchGlobal(rawQuery) {
    function emptyResult(medical) {
      return {
        query: "",
        totalCount: 0,
        products: [],
        journal: [],
        events: [],
        faq: [],
        medical: medical || null
      };
    }
    if (!rawQuery || typeof rawQuery !== "string") return emptyResult(null);
    if (searchResultCache.has(rawQuery)) {
      var cached = searchResultCache.get(rawQuery);
      return {
        query: cached.query,
        totalCount: cached.totalCount,
        products: cached.products.slice(),
        journal: cached.journal.slice(),
        events: cached.events.slice(),
        faq: cached.faq.slice(),
        medical: cached.medical
      };
    }
    var medical = medicalQueryRoute(rawQuery);
    var query = (medical ? medical.strippedQuery : rawQuery).trim();
    if (!query) return emptyResult(medical);

    var index = getSearchIndex();
    var queryTokens = replaceSpanishSearchPhrases(tokenizeQuery(query)).tokens;
    var expandedTokens = expandTokensWithSynonyms(queryTokens, index.synonyms, index.autoSynonyms);

    // 1. Search Products
    var productEntries = (index.products || []).map(function (prod) {
      var score = 0;
      score += scoreTextMatch(prod.name, queryTokens, expandedTokens, {
        direct: 30,
        synonym: 12
      });
      if (Array.isArray(prod.keywords)) {
        score += scoreTextMatch(prod.keywords.join(" "), queryTokens, expandedTokens, {
          direct: 20,
          synonym: 10
        });
      }
      if (Array.isArray(prod.concerns)) {
        score += scoreTextMatch(prod.concerns.join(" "), queryTokens, expandedTokens, {
          direct: 18,
          synonym: 9
        });
      }
      if (Array.isArray(prod.tags)) {
        score += scoreTextMatch(prod.tags.join(" "), queryTokens, expandedTokens, {
          direct: 15,
          synonym: 8
        });
      }
      if (prod.scent) {
        score += scoreTextMatch(prod.scent, queryTokens, expandedTokens, {
          direct: 14,
          synonym: 7
        });
      }
      if (Array.isArray(prod.ingredients)) {
        score += scoreTextMatch(prod.ingredients.join(" "), queryTokens, expandedTokens, {
          direct: 12,
          synonym: 6
        });
      }
      score += scoreTextMatch(prod.blurb || prod.description || "", queryTokens, expandedTokens, {
        direct: 8,
        synonym: 4
      });
      score += scoreTextMatch(prod.category || "", queryTokens, expandedTokens, {
        direct: 6,
        synonym: 3
      });
      if (prod.categoryLabel) {
        score += scoreTextMatch(prod.categoryLabel, queryTokens, expandedTokens, {
          direct: 6,
          synonym: 3
        });
      }

      /* RECALL ONLY, AND ONLY WHEN NOTHING THE OWNER WROTE MATCHED.
         The enrichment bot's keywords used to be appended into `keywords`
         and scored 20 -- the same as a word the owner typed -- and its first
         successful run re-ranked eleven curated searches: "woodsy" put the
         deodorant above the frankincense salve, "pride gift" put a body
         butter above the Pride bundle. Scoring them low was not enough on
         its own; at any weight above zero they still decide the ties, and
         "goth" tipped from the tank top to the keychain on 2 points.
         So they are not a ranking signal at all. Everything above this line
         is the owner's: name, keywords, concerns, tags, scent, ingredients,
         blurb, category. If any of it matched, this product is already
         ranked by her words and the bot has no vote. Only when none of it
         matched -- the product would score 0 and never be seen -- do the
         bot's words put it on the page, below everything that matched
         honestly. That is the job it was given: find the shopper who typed
         "that bug stuff", never re-order the shop. */
      if (score === 0 && Array.isArray(prod.autoKeywords)) {
        score += scoreTextMatch(prod.autoKeywords.join(" "), queryTokens, expandedTokens, {
          direct: 2,
          synonym: 1
        });
      }

      // "coming soon" / "preorder" / "waitlist" intent: the flag is a boolean, not text,
      // so give upcoming products a direct hit when the query is about what's next.
      if (prod.comingSoon && expandedTokens.includes("soon")) {
        score += 20;
      }

      if (prod.outOfStock || prod.inStock === false || prod.stock === 0) {
        score = score * 0.7;
      }

      return { item: prod, score: score };
    });

    /* Bounded typo-tolerant fallback (Damerau-Levenshtein). Runs STRICTLY
       AFTER medicalQueryRoute() has already stripped medical terms, and ONLY
       when exact/substring/synonym scoring produced zero product matches for
       tokens of length >= 4 (so curated exact rankings NEVER shift). */
    var hasExactProductHit = productEntries.some(function (entry) {
      return entry.score > 0;
    });
    if (!hasExactProductHit && queryTokens.length) {
      var medicalSet = new Set(
        medicalQueryTerms().map(function (t) {
          return String(t || "").toLowerCase();
        })
      );
      var fuzzyQueryTokens = queryTokens
        .filter(function (tok) {
          return tok.length >= 4 && tok.length <= 24;
        })
        .slice(0, 8);
      if (fuzzyQueryTokens.length) {
        productEntries.forEach(function (entry) {
          var prod = entry.item;
          var candidateFields = [
            { text: prod.name || "", weight: 1.8 },
            { text: Array.isArray(prod.keywords) ? prod.keywords.join(" ") : "", weight: 1.4 },
            { text: prod.scent || "", weight: 1.2 },
            { text: (prod.category || "") + " " + (prod.categoryLabel || ""), weight: 1.0 }
          ];
          var fScore = 0;
          for (var fi = 0; fi < fuzzyQueryTokens.length; fi++) {
            var qTok = fuzzyQueryTokens[fi];
            var maxDist = qTok.length <= 6 ? 1 : 2;
            for (var cf = 0; cf < candidateFields.length; cf++) {
              var candTokens = tokenizeQuery(candidateFields[cf].text);
              var matchedField = false;
              for (var ct = 0; ct < candTokens.length; ct++) {
                var cTok = candTokens[ct];
                if (cTok.length < 4 || cTok.length > 24 || medicalSet.has(cTok)) continue;
                var dist = damerauLevenshtein(qTok, cTok, maxDist);
                if (dist <= maxDist) {
                  fScore += candidateFields[cf].weight / dist;
                  matchedField = true;
                  break;
                }
              }
              if (matchedField) break;
            }
          }
          if (fScore > 0) {
            if (prod.outOfStock || prod.inStock === false || prod.stock === 0) {
              fScore = fScore * 0.7;
            }
            entry.score = fScore;
          }
        });
      }
    }

    var scoredProducts = productEntries
      .filter(function (res) {
        return res.score > 0;
      })
      .sort(function (a, b) {
        return b.score - a.score;
      })
      .slice(0, 6)
      .map(function (res) {
        return res.item;
      });

    // 2. Search Journal
    var scoredJournal = (index.journal || [])
      .map(function (art) {
        var score = 0;
        score += scoreTextMatch(art.title, queryTokens, expandedTokens, {
          direct: 25,
          synonym: 10
        });
        if (Array.isArray(art.tags)) {
          score += scoreTextMatch(art.tags.join(" "), queryTokens, expandedTokens, {
            direct: 18,
            synonym: 8
          });
        }
        score += scoreTextMatch(art.excerpt || "", queryTokens, expandedTokens, {
          direct: 10,
          synonym: 5
        });
        score += scoreTextMatch(art.content || "", queryTokens, expandedTokens, {
          direct: 4,
          synonym: 2
        });
        return { item: art, score: score };
      })
      .filter(function (res) {
        return res.score > 0;
      })
      .sort(function (a, b) {
        return b.score - a.score;
      })
      .slice(0, 4)
      .map(function (res) {
        return res.item;
      });

    // 3. Search Events
    var scoredEvents = (index.events || [])
      .map(function (ev) {
        var score = 0;
        score += scoreTextMatch(ev.name || ev.title, queryTokens, expandedTokens, {
          direct: 25,
          synonym: 10
        });
        score += scoreTextMatch(ev.location || "", queryTokens, expandedTokens, {
          direct: 20,
          synonym: 8
        });
        score += scoreTextMatch(ev.type || "", queryTokens, expandedTokens, {
          direct: 15,
          synonym: 6
        });
        score += scoreTextMatch(ev.note || ev.description || "", queryTokens, expandedTokens, {
          direct: 10,
          synonym: 4
        });

        /* The generic event words count only when the shopper typed one of
           them ("market", "fair"). Matched loosely, they gave every event a
           score, so "deodorant" listed four markets, two of them long over
           (2026-12 audit). */
        var eventKeywords = "market booth pop-up festival in-person calendar craft show fair pride";
        var keywordHit = queryTokens.some(function (tok) {
          return eventKeywords.split(" ").includes(tok);
        });
        if (keywordHit) score += 16;
        /* ...and synonyms only rank an event, never qualify one: "deodorant"
           expands to "aluminum free" and "body odor", whose loose words
           matched "Free family fun" and "body butters". */
        var ownWords = [ev.name || ev.title, ev.location, ev.type, ev.note || ev.description]
          .filter(Boolean)
          .join(" ");
        if (!keywordHit && !scoreTextMatch(ownWords, queryTokens, [], { direct: 1, synonym: 1 })) {
          score = 0;
        }

        // isUpcoming is decided at build time; a market that has ended since
        // the last deploy is past all the same, and ranks below the ones
        // still to come.
        if (ev.isUpcoming && !searchEventIsPast(ev)) {
          score = score * 1.25;
        }
        return { item: ev, score: score };
      })
      .filter(function (res) {
        return res.score > 0;
      })
      .sort(function (a, b) {
        return b.score - a.score;
      })
      .slice(0, 4)
      .map(function (res) {
        return res.item;
      });

    // 4. Search FAQ
    var scoredFaq = (index.faq || [])
      .map(function (f) {
        var score = 0;
        score += scoreTextMatch(f.question, queryTokens, expandedTokens, {
          direct: 25,
          synonym: 10
        });
        if (Array.isArray(f.keywords)) {
          score += scoreTextMatch(f.keywords.join(" "), queryTokens, expandedTokens, {
            direct: 18,
            synonym: 8
          });
        }
        score += scoreTextMatch(f.answer, queryTokens, expandedTokens, { direct: 10, synonym: 4 });
        score += scoreTextMatch(f.category || "", queryTokens, expandedTokens, {
          direct: 8,
          synonym: 3
        });
        return { item: f, score: score };
      })
      .filter(function (res) {
        return res.score > 0;
      })
      .sort(function (a, b) {
        return b.score - a.score;
      })
      .slice(0, 4)
      .map(function (res) {
        return res.item;
      });

    var totalCount =
      scoredProducts.length + scoredJournal.length + scoredEvents.length + scoredFaq.length;

    var result = {
      query: query,
      totalCount: totalCount,
      products: scoredProducts,
      journal: scoredJournal,
      events: scoredEvents,
      faq: scoredFaq,
      medical: medical
    };
    if (searchResultCache.size < 500) {
      searchResultCache.set(rawQuery, result);
    }
    return result;
  }

  function formatVariantChipLabel(prod, opt) {
    if (!prod || !opt) return "";
    var delta = Number(opt.priceDelta) || 0;
    var finalPrice = prod.price + delta;

    /* A label that already states its own dollar amount ("$25", or the
       gift card's "Preset $25" that the Worker parses) is self-describing;
       appending " - $25.00" would just say the price twice. */
    if (opt.label && /\$\s*\d/.test(opt.label)) {
      return opt.label;
    }

    var hasDeltas =
      prod.variants &&
      Array.isArray(prod.variants.options) &&
      prod.variants.options.some(function (o) {
        return (Number(o.priceDelta) || 0) !== 0;
      });

    if (hasDeltas || delta !== 0) {
      return opt.label + " - " + formatMoney(finalPrice);
    }

    return opt.label;
  }

  function renderVariantChipsHtml(prod) {
    if (
      !prod ||
      !prod.variants ||
      !Array.isArray(prod.variants.options) ||
      prod.variants.options.length <= 1
    ) {
      return "";
    }

    var variantName = prod.variants.name || "Option";
    var pickerId = "search-variant-picker-" + attrEsc(prod.id);
    var html =
      '    <div class="search-variant-picker" id="' +
      pickerId +
      '" role="radiogroup" aria-label="' +
      attrEsc(variantName) +
      " for " +
      attrEsc(prod.name) +
      '" hidden>';
    html += '      <div class="search-variant-chips">';

    prod.variants.options.forEach(function (opt) {
      var delta = Number(opt.priceDelta) || 0;
      var finalPrice = prod.price + delta;
      var isSold = !!opt.soldOut;
      var chipText = formatVariantChipLabel(prod, opt);
      var chipAriaLabel =
        opt.label +
        (delta !== 0 ? " (" + formatMoney(finalPrice) + ")" : "") +
        (isSold ? " (Sold Out)" : "");

      html +=
        '        <button type="button" class="search-variant-chip' +
        (isSold ? " is-sold-out" : "") +
        '" role="radio" aria-checked="false"' +
        ' data-item-id="' +
        attrEsc(prod.id) +
        '" data-variant-name="' +
        attrEsc(variantName) +
        '" data-variant-label="' +
        attrEsc(opt.label) +
        '" data-variant-delta="' +
        delta +
        '" data-price="' +
        finalPrice.toFixed(2) +
        '"' +
        (isSold ? ' disabled aria-disabled="true"' : ' tabindex="-1"') +
        ' aria-label="' +
        attrEsc(chipAriaLabel) +
        '">' +
        escapeSearchHtml(chipText + (isSold ? " (Sold Out)" : "")) +
        "</button>";
    });

    html += "      </div>";
    html += "    </div>";
    return html;
  }

  /* A search hit whose id is "bundle-<id>" is a gift set. The search index
     records carry no productIds (and variants: null), so the members -- and
     therefore the choices the set needs -- come from the live catalog, which
     every page loads. Returns null when the hit is not a set. */
  function searchBundleRecord(prod) {
    if (!prod || typeof prod.id !== "string" || prod.id.indexOf("bundle-") !== 0) return null;
    var bundles = (window.YL_PRODUCTS && window.YL_PRODUCTS.bundles) || [];
    var bare = prod.id.slice("bundle-".length);
    for (var i = 0; i < bundles.length; i++) {
      if (bundles[i] && bundles[i].id === bare) return bundles[i];
    }
    return null;
  }

  function searchBundleMembers(prod) {
    var bundle = searchBundleRecord(prod);
    return bundle ? bundleVariantMembers(bundle) : [];
  }

  /* Same shape as renderVariantChipsHtml() above, but a gift set needs one
     radiogroup PER member, and the add only fires once every group has an
     answer -- a set with an unanswered size is exactly the C1 bug. */
  function renderBundleVariantChipsHtml(prod, members) {
    if (!members.length) return "";
    var pickerId = "search-variant-picker-" + attrEsc(prod.id);
    var html =
      '    <div class="search-variant-picker search-bundle-picker" id="' +
      pickerId +
      '" data-bundle-item-id="' +
      attrEsc(prod.id) +
      '" hidden>';
    members.forEach(function (m) {
      html +=
        '      <div class="search-variant-group" role="radiogroup" data-product-id="' +
        attrEsc(m.productId) +
        '" aria-label="' +
        attrEsc(m.variantName + " for " + m.product.name) +
        '">';
      html +=
        '        <span class="search-variant-group-label" aria-hidden="true">' +
        escapeSearchHtml(m.product.name) +
        "</span>";
      html += '        <div class="search-variant-chips">';
      m.options.forEach(function (opt) {
        var isSold = !!opt.soldOut;
        html +=
          '<button type="button" class="search-variant-chip' +
          (isSold ? " is-sold-out" : "") +
          '" role="radio" aria-checked="false"' +
          ' data-item-id="' +
          attrEsc(prod.id) +
          '" data-bundle-product-id="' +
          attrEsc(m.productId) +
          '" data-variant-name="' +
          attrEsc(m.variantName) +
          '" data-variant-label="' +
          attrEsc(opt.label) +
          '" data-variant-delta="' +
          (Number(opt.priceDelta) || 0) +
          '"' +
          (isSold ? ' disabled aria-disabled="true"' : ' tabindex="-1"') +
          ' aria-label="' +
          attrEsc(
            m.product.name + " " + m.variantName + " " + opt.label + (isSold ? " (Sold Out)" : "")
          ) +
          '">' +
          escapeSearchHtml(opt.label + (isSold ? " (Sold Out)" : "")) +
          "</button>";
      });
      html += "        </div>";
      html += "      </div>";
    });
    html += '      <p class="search-bundle-hint" role="status"></p>';
    html += "    </div>";
    return html;
  }

  /* Popular-search chips come from content.json "search" (editable in /admin)
     via window.YL_CONTENT; the static markup in each page is rendered from the
     same list by scripts/build-site-data.js. The icon set is duplicated there
     on purpose (the build cannot load this browser file) and a test keeps the
     two identical. */
  var SEARCH_CHIP_ICONS = {
    moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
    waves:
      '<path d="M2 6c2 0 3-1.5 5-1.5S10 6 12 6s3-1.5 5-1.5S20 6 22 6"/><path d="M2 12c2 0 3-1.5 5-1.5S10 12 12 12s3-1.5 5-1.5S20 12 22 12"/><path d="M2 18c2 0 3-1.5 5-1.5S10 18 12 18s3-1.5 5-1.5S20 18 22 18"/>',
    droplet: '<path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    calendar:
      '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
    gift: '<polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/><line x1="12" y1="22" x2="12" y2="7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/>',
    sparkle: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
    leaf: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>'
  };

  var DEFAULT_SEARCH_CHIPS = [
    { label: "Bedtime & Wind-Down", query: "sleep", icon: "moon" },
    { label: "Bath Soaks", query: "soak", icon: "waves" },
    { label: "Dry, Rough Skin", query: "dry skin", icon: "droplet" },
    { label: "Bug Defense", query: "bug spray", icon: "shield" },
    { label: "Pop-Up Markets", query: "events", icon: "calendar" },
    { label: "Gift Cards", query: "gift card", icon: "gift" }
  ];

  function getSearchChips() {
    var raw = window.YL_CONTENT && window.YL_CONTENT.search;
    var list = raw && Array.isArray(raw.popularChips) ? raw.popularChips : [];
    var chips = [];
    list.forEach(function (c) {
      if (!c || typeof c.label !== "string" || typeof c.query !== "string") return;
      var label = c.label.trim().slice(0, 40);
      var query = c.query.trim().slice(0, 60);
      if (!label || !query) return;
      chips.push({
        label: label,
        query: query,
        icon: SEARCH_CHIP_ICONS[c.icon] ? c.icon : "sparkle"
      });
    });
    return chips.length ? chips.slice(0, 8) : DEFAULT_SEARCH_CHIPS.slice();
  }

  function renderSearchChipsHtml(chips) {
    return chips
      .map(function (c) {
        return (
          '<button type="button" class="search-chip" data-search-query="' +
          escapeSearchHtml(c.query) +
          '"><svg class="yl-icon" width="16" height="16" ' +
          _S.a +
          ">" +
          SEARCH_CHIP_ICONS[c.icon] +
          "</svg><span>" +
          escapeSearchHtml(c.label) +
          "</span></button>"
        );
      })
      .join("");
  }

  /* Zero-result state for the global search modal. Beyond the popular-search
     chips, always ends with a suggestion row pointing to the full catalog
     and the contact page -- a shopper who typed something real and got
     nothing still has two honest next steps instead of a dead end. */
  function renderNoResultsHtml(query) {
    return (
      '<div class="search-empty-state">' +
      '  <svg class="yl-icon search-empty-icon" width="36" height="36" ' +
      _S.b +
      '><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' +
      '  <h3 class="search-empty-title">No potion found for &ldquo;' +
      escapeSearchHtml(query) +
      "&rdquo;</h3>" +
      '  <p class="search-empty-text">Looking for bedtime rituals, bath soaks, bug defense, or upcoming pop-up markets? Try one of these popular searches:</p>' +
      '  <div class="search-empty-suggestions">' +
      renderSearchChipsHtml(getSearchChips()) +
      "  </div>" +
      '  <div class="search-empty-links">' +
      '    <a class="search-empty-link" href="/shop.html">Browse the full shop &rarr;</a>' +
      '    <a class="search-empty-link" href="/contact.html">Can&rsquo;t find it? Ask us directly &rarr;</a>' +
      "  </div>" +
      "</div>"
    );
  }

  var RECENT_SEARCHES_KEY = "yl-recent-searches";
  var MAX_RECENT_SEARCHES = 5;

  function getRecentSearches() {
    try {
      var raw = localStorage.getItem(RECENT_SEARCHES_KEY);
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter(function (q) {
          return typeof q === "string" && q.trim().length > 0;
        })
        .slice(0, MAX_RECENT_SEARCHES);
    } catch {
      return [];
    }
  }

  function recordRecentSearch(rawQuery, results) {
    var clean = String(rawQuery || "")
      .trim()
      .slice(0, 60);
    if (!clean) return getRecentSearches();
    if (results && (results.medical || results.totalCount <= 0)) return getRecentSearches();
    if (!results && medicalQueryRoute(clean)) return getRecentSearches();
    var existing = getRecentSearches();
    var lower = clean.toLowerCase();
    var next = [clean].concat(
      existing.filter(function (q) {
        return q.toLowerCase() !== lower;
      })
    );
    next = next.slice(0, MAX_RECENT_SEARCHES);
    try {
      localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
    return next;
  }

  function clearRecentSearches() {
    try {
      localStorage.removeItem(RECENT_SEARCHES_KEY);
    } catch {
      /* storage unavailable */
    }
  }

  function renderRecentSearchesInto(chipsSection) {
    if (!chipsSection) return;
    var existingGroup =
      typeof chipsSection.querySelector === "function"
        ? chipsSection.querySelector(".search-recent-group")
        : null;
    var recent = getRecentSearches();
    if (!recent.length) {
      if (existingGroup && existingGroup.parentNode) {
        existingGroup.parentNode.removeChild(existingGroup);
      }
      return;
    }
    if (!existingGroup) {
      existingGroup = document.createElement("div");
      existingGroup.className = "search-recent-group";
      if (typeof chipsSection.insertBefore === "function" && chipsSection.firstChild) {
        chipsSection.insertBefore(existingGroup, chipsSection.firstChild);
      } else if (typeof chipsSection.appendChild === "function") {
        chipsSection.appendChild(existingGroup);
      }
    }
    existingGroup.innerHTML =
      '<div class="search-recent-header">' +
      '  <span class="search-recent-title">Recent Searches</span>' +
      '  <button type="button" class="search-recent-clear" aria-label="Clear recent searches">Clear</button>' +
      "</div>" +
      '<div class="search-recent-chips" role="group" aria-label="Recent searches">' +
      recent
        .map(function (q) {
          return (
            '<button type="button" class="search-chip search-recent-chip" data-search-query="' +
            escapeSearchHtml(q) +
            '">' +
            escapeSearchHtml(q) +
            "</button>"
          );
        })
        .join("") +
      "</div>";
  }

  if (typeof window !== "undefined") {
    window.YL_SEARCH = {
      searchGlobal: searchGlobal,
      medicalQueryRoute: medicalQueryRoute,
      damerauLevenshtein: damerauLevenshtein,
      ensureSearchIndexLoaded: ensureSearchIndexLoaded,
      getRecentSearches: getRecentSearches,
      recordRecentSearch: recordRecentSearch,
      clearRecentSearches: clearRecentSearches
    };
  }

  function initGlobalSearchModal() {
    var modal = byId("global-search-modal");
    if (!modal) return;
    modal.setAttribute("data-yl-keep-open-on-cart", "1");

    var input = null;
    var clearBtn = null;
    var closeBtn = null;
    var chipsSection = null;
    var resultsList = null;
    var resultCount = null;
    var bodyBound = false;
    var bindSearchModalBody = function () {};

    var lastFocusedElement = null;
    var debounceTimer = null;
    var selectedIndex = -1;
    var currentItems = [];
    var lastSuccessfulSearch = null;

    /* A count that moved while results are up redraws them, unless the
       shopper is already on a row. */
    stockListeners.push(function () {
      if (modal.hasAttribute("open") && input && input.value.trim() && selectedIndex === -1) {
        if (!modal.querySelector(".search-item-action.is-expanded")) triggerSearch(input.value);
      }
    });

    function openModal(initialQuery) {
      window.YL_UTILS?.hydrateDialog?.(modal);
      bindSearchModalBody();
      if (window.YLCart && typeof window.YLCart.close === "function") window.YLCart.close();
      if (typeof closeWishDrawer === "function") closeWishDrawer();
      var openNav = qs(".nav-links.open");
      if (openNav) {
        var navToggleBtn = qs(".nav-toggle");
        if (navToggleBtn && typeof navToggleBtn.click === "function") navToggleBtn.click();
      }
      modal.removeAttribute("inert");
      modal._ylCartHandoff = false;
      lastFocusedElement = document.activeElement;
      window.YL_REFRESH_STOCK();
      if (typeof modal.showModal === "function") {
        modal.showModal();
      } else {
        modal.setAttribute("open", "");
      }

      var triggers = qsa("#globalSearchTrigger, [data-action='open-global-search']");
      triggers.forEach(function (btn) {
        btn.setAttribute("aria-expanded", "true");
      });

      var indexMissingAtOpen = !(typeof window !== "undefined" && window.YL_SEARCH_INDEX);
      ensureSearchIndexLoaded().then(function () {
        if (indexMissingAtOpen && modal.hasAttribute("open") && input && input.value.trim()) {
          triggerSearch(input.value);
        }
      });

      if (input) {
        if (typeof initialQuery === "string") {
          input.value = initialQuery;
          triggerSearch(initialQuery);
        } else if (!input.value) {
          renderRecentSearchesInto(chipsSection);
          if (chipsSection) chipsSection.hidden = false;
          if (resultsList) resultsList.innerHTML = "";
          setResultsGridRole(false);
          if (clearBtn) clearBtn.hidden = true;
          if (resultCount) resultCount.textContent = "";
          input.setAttribute("aria-expanded", "false");
        } else {
          triggerSearch(input.value);
        }

        /* The fallback below exists for the `setAttribute("open")` path and for
           browsers whose showModal() does not run the dialog focusing steps.
           In every current browser showModal() has ALREADY focused this input
           synchronously -- it is the dialog's first focusable descendant -- so
           by the time this timer fires, a shopper who pressed Cmd+K or "/" and
           started typing at once has real characters in here. The old
           `if (input.value) input.select()` then selected them, and their next
           keystroke replaced the lot: measured 2026-09-04 by opening the modal
           and typing "salve" immediately, 16 of 20 trials kept only "e", "ve",
           "lve" or "alve". So the selection is offered only while the field
           still holds exactly the value it opened with -- the leftover query a
           returning shopper wants to overwrite -- and never fresh typing. */
        var valueAtOpen = input.value;
        setTimeout(function () {
          if (document.activeElement !== input) input.focus();
          if (input.value && input.value === valueAtOpen && document.activeElement === input) {
            input.select();
          }
        }, 50);
      }
    }

    function onSearchModalClosed() {
      var triggers = qsa("#globalSearchTrigger, [data-action='open-global-search']");
      triggers.forEach(function (btn) {
        btn.setAttribute("aria-expanded", "false");
      });

      var openPickers = modal.querySelectorAll(".search-item-action.is-expanded");
      openPickers.forEach(function (wrap) {
        wrap.classList.remove("is-expanded");
        var trg = wrap.querySelector(".search-variant-trigger");
        if (trg) trg.setAttribute("aria-expanded", "false");
        var pck = wrap.querySelector(".search-variant-picker");
        if (pck) pck.hidden = true;
      });

      selectedIndex = -1;
      if (input) {
        input.removeAttribute("aria-activedescendant");
        input.setAttribute("aria-expanded", "false");
      }

      if (
        !modal._ylCartHandoff &&
        lastFocusedElement &&
        typeof lastFocusedElement.focus === "function"
      ) {
        lastFocusedElement.focus();
      }
      lastFocusedElement = null;
      modal._ylCartHandoff = false;
    }

    function closeModal() {
      if (typeof modal.close === "function") {
        modal.close();
      } else {
        modal.removeAttribute("open");
      }
      onSearchModalClosed();
    }

    modal.addEventListener("close", onSearchModalClosed);

    function triggerSearch(query) {
      var trimmed = (query || "").trim();
      if (!trimmed) {
        lastSuccessfulSearch = null;
        renderMedicalNote(resultsList, null, "globalSearchMedicalNote");
        setMedicalNoindex("search", false);
        renderRecentSearchesInto(chipsSection);
        if (chipsSection) chipsSection.hidden = false;
        if (resultsList) resultsList.innerHTML = "";
        setResultsGridRole(false);
        if (clearBtn) clearBtn.hidden = true;
        if (resultCount) resultCount.textContent = "";
        if (input) {
          input.setAttribute("aria-expanded", "false");
          input.removeAttribute("aria-activedescendant");
        }
        currentItems = [];
        selectedIndex = -1;
        return;
      }

      if (chipsSection) chipsSection.hidden = true;
      if (clearBtn) clearBtn.hidden = false;

      if (!window.YL_SEARCH_INDEX && !searchIndexLoadPromise) {
        ensureSearchIndexLoaded().then(function () {
          if (window.YL_SEARCH_INDEX && modal.hasAttribute("open") && input && input.value.trim()) {
            triggerSearch(input.value);
          }
        });
      }

      /* searchGlobal() routes the query itself and reports what it found, so
         the modal reads the answer instead of deriving it a second time from
         the same list. The note is still rendered here, before anything else
         is decided, because it is a disclosure and its position in the DOM is
         the thing 16 CFR 465.1(c)(4) is about. */
      var results = searchGlobal(trimmed);
      var medical = results.medical;
      renderMedicalNote(resultsList, medical, "globalSearchMedicalNote");
      setMedicalNoindex("search", !!medical);
      lastSuccessfulSearch =
        !medical && results.totalCount > 0 ? { query: trimmed, results: results } : null;

      if (medical && !results.query) {
        /* Only medical words were typed. No rows, and no zero-result panel
           either: that panel names the query in a heading, and the one string
           this must never render is the word she typed. */
        if (resultsList) resultsList.innerHTML = "";
        setResultsGridRole(false);
        if (resultCount) resultCount.textContent = "";
        currentItems = [];
        selectedIndex = -1;
        if (input) {
          input.setAttribute("aria-expanded", "false");
          input.removeAttribute("aria-activedescendant");
        }
        return;
      }

      renderResults(results);
    }

    /* ---------- combobox popup: an ARIA GRID, not a listbox ----------
       Each result row carries a link AND (for products) an "+ Add" button.
       The APG is explicit that the listbox pattern "does not provide an
       accessible way to present a list of interactive elements, such as
       links, buttons, or checkboxes" and points at the Grid Pattern
       instead; axe-core agreed, reporting 13 serious `nested-interactive`
       nodes for the focusable link/button inside each role="option" (audit
       C, finding H5). tabindex="-1" is NOT a fix -- axe-core ships a
       dedicated message saying a negative tabindex does not stop assistive
       technology focusing the element.

       So: container role="grid", one role="rowgroup" per section, each
       result a role="row" with a role="gridcell" around the link and a
       second role="gridcell" around the action buttons. DOM focus stays in
       the input and aria-activedescendant still names search-opt-N, which
       is exactly the APG "editable combobox with grid popup" shape and
       leaves the arrow-key/Enter behaviour (and its tests) untouched.

       The role is applied only while rows exist: an empty grid, or one
       holding the zero-result panel, would have invalid required children. */
    function setResultsGridRole(hasRows) {
      if (!resultsList) return;
      if (hasRows) {
        resultsList.setAttribute("role", "grid");
        resultsList.setAttribute("aria-label", "Search results");
      } else {
        /* The name goes with the role. A bare <div> is the generic role,
           and ARIA 1.2 prohibits aria-label there -- most screen readers
           drop it anyway (audit C, finding M7). */
        resultsList.removeAttribute("role");
        resultsList.removeAttribute("aria-label");
      }
    }

    function renderResults(results) {
      if (!resultsList) return;
      currentItems = [];
      selectedIndex = -1;

      if (results.totalCount === 0) {
        resultsList.innerHTML = renderNoResultsHtml(results.query);
        /* The zero-result panel is prose and chips, not rows -- a grid whose
           only child is a <div class="search-empty-state"> would be an
           invalid structure. The container is only a grid while it actually
           holds rows (see setResultsGridRole below). */
        setResultsGridRole(false);

        if (resultCount) {
          /* This live region's textContent is reassigned directly (not
             through markup translator.js's tree walk can attach a
             data-i18n-tpl attribute to), and it carries the shopper's own
             query in the middle -- no single English phrase matches every
             query. window.YL_T (see translator.js's file header) fills in
             tpl.searchNoResults for whatever language is active right now;
             falling back to plain English when it is not loaded (e.g. this
             file's own unit tests). */
          resultCount.textContent =
            typeof window !== "undefined" && typeof window.YL_T === "function"
              ? window.YL_T("tpl.searchNoResults", { query: results.query })
              : "No results found for " + results.query;
        }
        if (input) {
          input.setAttribute("aria-expanded", "false");
          input.removeAttribute("aria-activedescendant");
        }
        return;
      }

      var html = "";
      var globalIdx = 0;

      // 1. Products Section
      if (results.products.length > 0) {
        html += '<div class="search-results-section" role="rowgroup">';
        html +=
          '  <div class="search-section-header" role="row" id="search-section-products-title">';
        html +=
          '    <span role="gridcell"><svg class="yl-icon" width="16" height="16" ' +
          _S.a +
          ">" +
          _S.bag +
          "</svg> Products</span>";
        html +=
          '    <span class="search-section-count" role="gridcell">' +
          results.products.length +
          "</span>";
        html += "  </div>";
        results.products.forEach(function (prod) {
          var itemOptId = "search-opt-" + globalIdx;
          currentItems.push({ id: itemOptId, url: prod.url, type: "product", item: prod });

          /* A search row is a card too, so the same "From" rule applies --
             it must not advertise the ceiling either (audit C, L8). */
          var searchFrom = pricePrefixFrom(prod);
          var priceStr = searchFrom === null ? formatMoney(prod.price) : priceFromHTML(searchFrom);
          /* The index carries inStock (false when sold out) and comingSoon;
             a product that is not on sale yet must never offer "+ Add" or
             claim to be in stock -- the PDP's notify-me button is the CTA. */
          var liveSearchProd = getProductMap().get(prod.id) || null;
          /* The index is as old as the build; the catalog carries the live
             count. The badge used to read the index alone, so a sold-out row
             said "In Stock" and had no button at all. */
          var soldOut =
            prod.outOfStock === true ||
            prod.inStock === false ||
            prod.stock === 0 ||
            (!!liveSearchProd &&
              (liveSearchProd.inStock === false ||
                liveSearchProd.stock === 0 ||
                (Array.isArray(liveSearchProd.productIds) &&
                  !bundleMembersAvailable(liveSearchProd, getProductMap()))));
          var comingSoon = !!prod.comingSoon;
          var stockBadge = comingSoon
            ? '<span class="stock-badge coming-soon">Coming Soon</span>'
            : soldOut
              ? '<span class="stock-badge out-of-stock">Sold Out</span>'
              : '<span class="stock-badge in-stock">In Stock</span>';

          var hasVariants =
            !soldOut &&
            !comingSoon &&
            prod.variants &&
            Array.isArray(prod.variants.options) &&
            prod.variants.options.length > 1;

          html +=
            '<div class="search-result-item" id="' +
            itemOptId +
            '" role="row" aria-selected="false" data-item-index="' +
            globalIdx +
            '" data-url="' +
            attrEsc(rootAbsLink(prod.url)) +
            '">';
          html += '  <div class="search-item-cell" role="gridcell">';
          html += '    <a href="' + attrEsc(rootAbsLink(prod.url)) + '" class="search-item-main">';
          html +=
            '    <img src="' +
            attrEsc(rootAbsImage(prod.image)) +
            '" alt="' +
            attrEsc(prod.name) +
            '" class="search-item-thumb" width="52" height="52" loading="lazy">';
          html += '    <div class="search-item-info">';
          html += '      <h4 class="search-item-title">' + escapeSearchHtml(prod.name) + "</h4>";
          html += '      <div class="search-item-meta">';
          html += '        <span class="search-item-price">' + priceStr + "</span>";
          html += "        " + stockBadge;
          html += "      </div>";
          if (prod.blurb) {
            html += '      <p class="search-item-blurb">' + escapeSearchHtml(prod.blurb) + "</p>";
          }
          html += "    </div>";
          html += "    </a>";
          html += "  </div>";
          html +=
            '  <div class="search-item-action" role="gridcell" data-product-id="' +
            attrEsc(prod.id) +
            '">';
          var liveStockCap =
            liveSearchProd && typeof liveSearchProd.stock === "number" && liveSearchProd.stock > 0
              ? liveSearchProd.stock
              : typeof prod.stock === "number" && prod.stock > 0
                ? prod.stock
                : null;
          if (comingSoon || (soldOut && !(liveSearchProd && liveSearchProd.productIds))) {
            html +=
              '    <a class="btn btn-outline btn-sm search-add-btn search-notify-link" href="' +
              attrEsc(rootAbsLink(prod.url)) +
              '">Notify me</a>';
          } else if (prod.id === "yallternative-gift-card") {
            /* Gift cards require a recipient email collected via the gift-card
               configurator — never let search add a recipient-less card that
               checkout will refuse. */
            html +=
              '    <a class="btn btn-outline btn-sm search-notify-link" href="/shop.html#gift-cards">Configure Card</a>';
          } else if (!soldOut) {
            var bundleMembers = searchBundleMembers(prod);
            if (bundleMembers.length) {
              var bundlePickerId = "search-variant-picker-" + attrEsc(prod.id);
              html +=
                '    <button type="button" class="btn btn-primary btn-sm search-add-btn search-variant-trigger"' +
                ' data-item-id="' +
                attrEsc(prod.id) +
                '" data-has-variants="true" aria-expanded="false" aria-controls="' +
                bundlePickerId +
                '" aria-label="Add ' +
                attrEsc(prod.name) +
                ': choose options">' +
                "+ Add</button>";
              html += renderBundleVariantChipsHtml(prod, bundleMembers);
            } else if (hasVariants) {
              var pickerId = "search-variant-picker-" + attrEsc(prod.id);
              var variantName = prod.variants.name || "Option";
              html +=
                '    <button type="button" class="btn btn-primary btn-sm search-add-btn search-variant-trigger"' +
                ' data-item-id="' +
                attrEsc(prod.id) +
                '" data-has-variants="true" aria-expanded="false" aria-controls="' +
                pickerId +
                '" aria-label="Add ' +
                attrEsc(prod.name) +
                ": choose " +
                attrEsc(variantName) +
                '">' +
                "+ Add</button>";
              html += renderVariantChipsHtml(prod);
            } else {
              var maxStockAttr = liveStockCap
                ? ' data-item-max-quantity="' + liveStockCap + '"'
                : "";
              html +=
                '    <button type="button" class="btn btn-primary btn-sm yl-add-item search-add-btn"' +
                ' data-item-id="' +
                attrEsc(prod.id) +
                '"' +
                ' data-item-name="' +
                attrEsc(prod.name) +
                '"' +
                ' data-item-price="' +
                prod.price.toFixed(2) +
                '"' +
                ' data-item-image="' +
                attrEsc(rootAbsImage(prod.image)) +
                '"' +
                ' data-item-description="' +
                attrEsc(prod.blurb || "") +
                '"' +
                ' data-item-url="' +
                attrEsc(prod.url || "") +
                '"' +
                maxStockAttr +
                ">" +
                "+ Add</button>";
            }
          }
          html += "  </div>";
          html += "</div>";
          globalIdx++;
        });
        html += "</div>";
      }

      // 2. Journal Section
      if (results.journal.length > 0) {
        html += '<div class="search-results-section" role="rowgroup">';
        var jTitle =
          (window.YL_CONTENT && window.YL_CONTENT.journal && window.YL_CONTENT.journal.title) ||
          "Root & Ritual";
        html +=
          '  <div class="search-section-header" role="row" id="search-section-journal-title">';
        html +=
          '    <span role="gridcell"><svg class="yl-icon" width="16" height="16" ' +
          _S.a +
          ">" +
          _S.book +
          "</svg> " +
          escapeSearchHtml(jTitle) +
          "</span>";
        html +=
          '    <span class="search-section-count" role="gridcell">' +
          results.journal.length +
          "</span>";
        html += "  </div>";
        results.journal.forEach(function (art) {
          var itemOptId = "search-opt-" + globalIdx;
          currentItems.push({ id: itemOptId, url: art.url, type: "journal", item: art });

          html +=
            '<div class="search-result-item" id="' +
            itemOptId +
            '" role="row" aria-selected="false" data-item-index="' +
            globalIdx +
            '" data-url="' +
            attrEsc(rootAbsLink(art.url)) +
            '">';
          html += '  <div class="search-item-cell" role="gridcell">';
          html += '    <a href="' + attrEsc(rootAbsLink(art.url)) + '" class="search-item-main">';
          html +=
            '    <div class="search-faq-icon" aria-hidden="true"><svg class="yl-icon" width="18" height="18" ' +
            _S.a +
            ">" +
            _S.book +
            "</svg></div>";
          html += '    <div class="search-item-info">';
          html += '      <h4 class="search-item-title">' + escapeSearchHtml(art.title) + "</h4>";
          html += '      <div class="search-item-meta">';
          if (art.readTime) {
            html +=
              '        <span class="search-tag-pill">' + escapeSearchHtml(art.readTime) + "</span>";
          }
          if (art.date) {
            html +=
              '        <span class="search-tag-pill">' + escapeSearchHtml(art.date) + "</span>";
          }
          html += "      </div>";
          if (art.excerpt) {
            html += '      <p class="search-item-blurb">' + escapeSearchHtml(art.excerpt) + "</p>";
          }
          html += "    </div>";
          html += "    </a>";
          html += "  </div>";
          html += "</div>";
          globalIdx++;
        });
        html += "</div>";
      }

      // 3. Markets & Events Section
      if (results.events.length > 0) {
        html += '<div class="search-results-section" role="rowgroup">';
        html += '  <div class="search-section-header" role="row" id="search-section-events-title">';
        html +=
          '    <span role="gridcell"><svg class="yl-icon" width="16" height="16" ' +
          _S.a +
          '><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg> Markets &amp; Events</span>';
        html +=
          '    <span class="search-section-count" role="gridcell">' +
          results.events.length +
          "</span>";
        html += "  </div>";
        results.events.forEach(function (ev) {
          var itemOptId = "search-opt-" + globalIdx;
          currentItems.push({ id: itemOptId, url: ev.url, type: "event", item: ev });

          html +=
            '<div class="search-result-item" id="' +
            itemOptId +
            '" role="row" aria-selected="false" data-item-index="' +
            globalIdx +
            '" data-url="' +
            attrEsc(rootAbsLink(ev.url)) +
            '">';
          html += '  <div class="search-item-cell" role="gridcell">';
          html += '    <a href="' + attrEsc(rootAbsLink(ev.url)) + '" class="search-item-main">';
          html +=
            '    <div class="search-event-badge"><span class="event-badge-day">' +
            escapeSearchHtml(ev.dateLabel || ev.date || "") +
            "</span></div>";
          html += '    <div class="search-item-info">';
          html +=
            '      <h4 class="search-item-title">' +
            escapeSearchHtml(ev.name || ev.title) +
            "</h4>";
          html += '      <div class="search-item-meta">';
          if (ev.location) {
            html += "        <span>" + escapeSearchHtml(ev.location) + "</span>";
          }
          if (ev.type) {
            html +=
              '        <span class="search-tag-pill">' + escapeSearchHtml(ev.type) + "</span>";
          }
          // A past market used to read exactly like an upcoming one (2026-12 audit).
          if (searchEventIsPast(ev)) {
            html += '        <span class="search-tag-pill">Past event</span>';
          }
          html += "      </div>";
          if (ev.note || ev.description) {
            html +=
              '      <p class="search-item-blurb">' +
              escapeSearchHtml(ev.note || ev.description) +
              "</p>";
          }
          html += "    </div>";
          html += "    </a>";
          html += "  </div>";
          html += "</div>";
          globalIdx++;
        });
        html += "</div>";
      }

      // 4. FAQ Section
      if (results.faq.length > 0) {
        html += '<div class="search-results-section" role="rowgroup">';
        html += '  <div class="search-section-header" role="row" id="search-section-faq-title">';
        html +=
          '    <span role="gridcell"><svg class="yl-icon" width="16" height="16" ' +
          _S.a +
          ">" +
          _S.help +
          "</svg> FAQ &amp; Help</span>";
        html +=
          '    <span class="search-section-count" role="gridcell">' +
          results.faq.length +
          "</span>";
        html += "  </div>";
        results.faq.forEach(function (f) {
          var itemOptId = "search-opt-" + globalIdx;
          currentItems.push({ id: itemOptId, url: f.url, type: "faq", item: f });

          html +=
            '<div class="search-result-item" id="' +
            itemOptId +
            '" role="row" aria-selected="false" data-item-index="' +
            globalIdx +
            '" data-url="' +
            attrEsc(rootAbsLink(f.url)) +
            '">';
          html += '  <div class="search-item-cell" role="gridcell">';
          html += '    <a href="' + attrEsc(rootAbsLink(f.url)) + '" class="search-item-main">';
          html +=
            '    <div class="search-faq-icon" aria-hidden="true"><svg class="yl-icon" width="18" height="18" ' +
            _S.a +
            ">" +
            _S.help +
            "</svg></div>";
          html += '    <div class="search-item-info">';
          html += '      <h4 class="search-item-title">' + escapeSearchHtml(f.question) + "</h4>";
          if (f.category) {
            html +=
              '      <div class="search-item-meta"><span class="search-tag-pill">' +
              escapeSearchHtml(f.category) +
              "</span></div>";
          }
          if (f.answer) {
            html += '      <p class="search-item-blurb">' + escapeSearchHtml(f.answer) + "</p>";
          }
          html += "    </div>";
          html += "    </a>";
          html += "  </div>";
          html += "</div>";
          globalIdx++;
        });
        html += "</div>";
      }

      resultsList.innerHTML = html;
      setResultsGridRole(currentItems.length > 0);

      // Screen reader announcement
      if (resultCount) {
        var hasJournal = (getSearchIndex().journal || []).length > 0;
        var t = typeof window !== "undefined" ? window.YL_T : null;
        var pluralUnit = function (n, oneKey, manyKey, oneFb, manyFb) {
          return n + " " + tr(n === 1 ? oneKey : manyKey, null, n === 1 ? oneFb : manyFb);
        };
        var prodTxt = pluralUnit(
          results.products.length,
          "search.productOne",
          "search.productOther",
          "product",
          "products"
        );
        var jrnlTxt = pluralUnit(
          results.journal.length,
          "search.articleOne",
          "search.articleOther",
          "article",
          "articles"
        );
        var evtTxt = pluralUnit(
          results.events.length,
          "search.eventOne",
          "search.eventOther",
          "event",
          "events"
        );
        var faqTxt = pluralUnit(
          results.faq.length,
          "search.faqOne",
          "search.faqOther",
          "FAQ",
          "FAQs"
        );
        var summaryVars = {
          products: prodTxt,
          journal: hasJournal ? jrnlTxt : "",
          events: evtTxt,
          faqs: faqTxt,
          query: results.query
        };
        /* Same reasoning as the no-results branch above: this is a live
           region's textContent, reassigned directly, carrying the shopper's
           own query -- window.YL_T fills in whichever tpl.* key matches
           whether the journal is in play (see translator.js's file header). */
        var summary =
          typeof t === "function"
            ? t(
                hasJournal ? "tpl.searchResultsFoundWithJournal" : "tpl.searchResultsFound",
                summaryVars
              )
            : "Found " +
              prodTxt +
              ", " +
              (hasJournal ? jrnlTxt + ", " : "") +
              evtTxt +
              ", and " +
              faqTxt +
              " for " +
              results.query;
        resultCount.textContent = summary;
      }

      if (input) {
        input.setAttribute("aria-expanded", "true");
      }
    }

    function selectOption(index, scrollIntoView) {
      if (!currentItems.length) {
        selectedIndex = -1;
        if (input) input.removeAttribute("aria-activedescendant");
        return;
      }

      if (index < 0) index = currentItems.length - 1;
      if (index >= currentItems.length) index = 0;

      selectedIndex = index;
      var activeItemMeta = currentItems[selectedIndex];

      var items = resultsList ? resultsList.querySelectorAll(".search-result-item") : [];
      items.forEach(function (el, idx) {
        if (idx === selectedIndex) {
          el.classList.add("is-selected");
          el.setAttribute("aria-selected", "true");
          if (scrollIntoView && typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ block: "nearest", behavior: "smooth" });
          }
        } else {
          el.classList.remove("is-selected");
          el.setAttribute("aria-selected", "false");
        }
      });

      if (input && activeItemMeta) {
        input.setAttribute("aria-activedescendant", activeItemMeta.id);
      }
    }

    function executeOption(index) {
      if (index < 0 || index >= currentItems.length) return;
      var activeItemMeta = currentItems[index];
      /* The index is CMS-editable JSON, and this is a navigation sink: a
         "javascript:" entry here executes on Enter even though the same
         string is inert in the href above (the CSP blocks that one). Refuse
         to navigate rather than sanitising into a broken URL. */
      var target = activeItemMeta ? safeLinkUrl(rootAbsLink(activeItemMeta.url)) : "";
      if (target) {
        if (lastSuccessfulSearch) {
          recordRecentSearch(lastSuccessfulSearch.query, lastSuccessfulSearch.results);
        }
        closeModal();
        window.location.href = target;
      }
    }

    // Event Listeners
    document.addEventListener("click", function (e) {
      var trigger = e.target.closest("#globalSearchTrigger, [data-action='open-global-search']");
      if (trigger) {
        e.preventDefault();
        openModal();
        return;
      }

      var clearRecent = e.target.closest(".search-recent-clear");
      if (clearRecent) {
        e.preventDefault();
        clearRecentSearches();
        renderRecentSearchesInto(chipsSection);
        return;
      }

      // Quick chip clicks (inside modal, empty state, or inline recovery chips)
      var chip = e.target.closest(".search-chip");
      if (chip) {
        e.preventDefault();
        var query = chip.getAttribute("data-search-query") || chip.textContent.trim();
        if (!modal.hasAttribute("open")) {
          openModal(query);
          if (lastSuccessfulSearch) {
            recordRecentSearch(lastSuccessfulSearch.query, lastSuccessfulSearch.results);
          }
          return;
        }
        if (input) {
          input.value = query;
          triggerSearch(query);
          if (lastSuccessfulSearch) {
            recordRecentSearch(lastSuccessfulSearch.query, lastSuccessfulSearch.results);
          }
          input.focus();
        }
      }
    });

    modal.addEventListener("click", function (e) {
      if (e.target === modal) {
        closeModal();
      }
    });

    // Focus trapping and modal keydown handler
    modal.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeModal();
        return;
      }

      if (e.key === "Tab") {
        trapDialogTabFocus(e, modal);
      }
    });

    // Global keyboard shortcut: Cmd+K / Ctrl+K
    document.addEventListener("keydown", function (e) {
      var isMac =
        typeof navigator !== "undefined" && /(Mac|iPhone|iPod|iPad)/i.test(navigator.platform);
      var isCmdK = (isMac ? e.metaKey : e.ctrlKey) && (e.key === "k" || e.key === "K");

      if (isCmdK) {
        e.preventDefault();
        if (modal.hasAttribute("open")) {
          closeModal();
        } else {
          openModal();
        }
      }
    });

    /* One gift-set chip click: mark the answer inside its own radiogroup,
       then either move on to the next unanswered group or -- when they are
       all answered -- add the set with every choice attached. */
    function handleBundleChipClick(chip) {
      var picker = chip.closest(".search-bundle-picker");
      if (!picker) return;
      var group = chip.closest(".search-variant-group");
      if (group) {
        group.querySelectorAll(".search-variant-chip").forEach(function (c) {
          c.setAttribute("aria-checked", c === chip ? "true" : "false");
          c.classList.toggle("is-selected", c === chip);
        });
      }

      var groups = Array.from(picker.querySelectorAll(".search-variant-group"));
      var chosen = {};
      var pending = null;
      groups.forEach(function (g) {
        var picked = g.querySelector('.search-variant-chip[aria-checked="true"]');
        if (picked) {
          chosen[g.getAttribute("data-product-id")] = picked.getAttribute("data-variant-label");
        } else if (!pending) {
          pending = g;
        }
      });

      var hint = picker.querySelector(".search-bundle-hint");
      if (pending) {
        var pendingLabel = pending.querySelector(".search-variant-group-label");
        if (hint) {
          hint.textContent =
            "Now pick a " +
            (pending.getAttribute("aria-label") || "option").split(" for ")[0].toLowerCase() +
            " for " +
            (pendingLabel ? pendingLabel.textContent : "the other item") +
            ".";
        }
        var nextChip = pending.querySelector(".search-variant-chip:not([disabled])");
        if (nextChip) {
          nextChip.setAttribute("tabindex", "0");
          nextChip.focus();
        }
        return;
      }
      if (hint) hint.textContent = "";

      var itemId = picker.getAttribute("data-bundle-item-id");
      var index = getSearchIndex();
      var prod = (index.products || []).find(function (p) {
        return p.id === itemId;
      });
      if (!prod) return;
      var bundle = searchBundleRecord(prod);
      var pMap = getProductMap();
      var price = prod.price;
      if (bundle && Array.isArray(bundle.productIds)) {
        var baseSum = 0;
        var deltaSum = 0;
        bundle.productIds.forEach(function (pid) {
          var member = pMap.get(pid);
          if (!member) return;
          baseSum += member.originalPrice || member.price || 0;
          var label = chosen[pid];
          if (label && member.variants && Array.isArray(member.variants.options)) {
            var opt = member.variants.options.find(function (o) {
              return o && o.label === label;
            });
            if (opt && typeof opt.priceDelta === "number") deltaSum += opt.priceDelta;
          }
        });
        if (baseSum > 0) price = bundlePriceFor(bundle, baseSum, deltaSum);
      }

      if (window.YLCart && typeof window.YLCart.addItem === "function") {
        window.YLCart.addItem({
          id: prod.id,
          name: prod.name,
          price: price,
          image: prod.image,
          category: "bundle",
          bundleVariants: chosen,
          qty: 1
        });
      }
      chip.classList.add("is-added");
      var addedText = chip.textContent;
      chip.textContent = "\u2713 Added";
      setTimeout(function () {
        chip.classList.remove("is-added");
        chip.textContent = addedText;
      }, 1000);
    }

    bindSearchModalBody = function () {
      if (bodyBound) return;
      input = byId("globalSearchInput");
      clearBtn = byId("globalSearchClearBtn");
      closeBtn = byId("globalSearchCloseBtn");
      chipsSection = byId("globalSearchChipsSection");
      resultsList = byId("globalSearchResultsList");
      resultCount = byId("globalSearchResultCount");
      if (!input && !resultsList) return;
      bodyBound = true;

      if (closeBtn) {
        closeBtn.addEventListener("click", function (e) {
          e.preventDefault();
          closeModal();
        });
      }

      if (clearBtn) {
        clearBtn.addEventListener("click", function (e) {
          e.preventDefault();
          if (input) {
            input.value = "";
            triggerSearch("");
            input.focus();
          }
        });
      }

      if (input) {
        input.addEventListener("input", function () {
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(function () {
            triggerSearch(input.value);
          }, 150);
        });

        input.addEventListener("keydown", function (e) {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            selectOption(selectedIndex + 1, true);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            selectOption(selectedIndex <= 0 ? currentItems.length - 1 : selectedIndex - 1, true);
          } else if (e.key === "Enter") {
            if (selectedIndex >= 0) {
              e.preventDefault();
              executeOption(selectedIndex);
            } else if (currentItems.length > 0) {
              e.preventDefault();
              executeOption(0);
            }
          }
        });
      }

      // Variant Picker and Add to Cart interactions
      if (resultsList) {
        resultsList.addEventListener("click", function (e) {
          if (
            lastSuccessfulSearch &&
            e.target.closest(".search-item-main, .search-add-btn, .search-variant-chip")
          ) {
            recordRecentSearch(lastSuccessfulSearch.query, lastSuccessfulSearch.results);
          }
          // 1. Variant Trigger Button click
          var variantTrigger = e.target.closest(".search-variant-trigger");
          if (variantTrigger) {
            e.preventDefault();
            e.stopPropagation();
            var actionWrap = variantTrigger.closest(".search-item-action");
            if (actionWrap) {
              var picker = actionWrap.querySelector(".search-variant-picker");
              if (picker) {
                var allOpenActions = resultsList.querySelectorAll(
                  ".search-item-action.is-expanded"
                );
                allOpenActions.forEach(function (openAction) {
                  if (openAction !== actionWrap) {
                    openAction.classList.remove("is-expanded");
                    var otherTrigger = openAction.querySelector(".search-variant-trigger");
                    if (otherTrigger) otherTrigger.setAttribute("aria-expanded", "false");
                    var otherPicker = openAction.querySelector(".search-variant-picker");
                    if (otherPicker) otherPicker.hidden = true;
                  }
                });

                actionWrap.classList.add("is-expanded");
                variantTrigger.setAttribute("aria-expanded", "true");
                picker.hidden = false;

                var chips = Array.from(
                  picker.querySelectorAll(".search-variant-chip:not([disabled])")
                );
                if (chips.length > 0) {
                  chips.forEach(function (c, idx) {
                    c.setAttribute("tabindex", idx === 0 ? "0" : "-1");
                  });
                  setTimeout(function () {
                    chips[0].focus();
                  }, 30);
                }
              }
            }
            return;
          }

          // 2. Variant Chip click
          var chip = e.target.closest(".search-variant-chip");
          if (chip) {
            e.preventDefault();
            e.stopPropagation();
            if (chip.disabled || chip.classList.contains("is-sold-out")) {
              return;
            }

            var itemId = chip.getAttribute("data-item-id");
            var variantName = chip.getAttribute("data-variant-name") || "";
            var variantLabel = chip.getAttribute("data-variant-label") || "";
            var variantDelta = Number(chip.getAttribute("data-variant-delta")) || 0;

            /* Gift set: record this group's answer, and only add once every
             group has one. Until then the hint says which choice is still
             outstanding and focus moves to it. */
            if (chip.hasAttribute("data-bundle-product-id")) {
              handleBundleChipClick(chip);
              return;
            }

            var index = getSearchIndex();
            var prod = (index.products || []).find(function (p) {
              return p.id === itemId;
            });

            var liveMap = getProductMap();
            var liveProd = liveMap ? liveMap.get(itemId) : null;
            var resolvedMaxQty =
              liveProd && typeof liveProd.stock === "number" && liveProd.stock > 0
                ? liveProd.stock
                : prod && typeof prod.stock === "number" && prod.stock > 0
                  ? prod.stock
                  : null;
            if (prod) {
              if (
                typeof window !== "undefined" &&
                window.YLCart &&
                typeof window.YLCart.addItem === "function"
              ) {
                window.YLCart.addItem({
                  id: prod.id,
                  name: prod.name,
                  price: prod.price,
                  image: prod.image,
                  category: prod.category,
                  variantName: variantName || (prod.variants ? prod.variants.name : ""),
                  variantLabel: variantLabel,
                  variantDelta: variantDelta,
                  maxQty: resolvedMaxQty,
                  qty: 1
                });
              }

              var chipPicker = chip.closest(".search-variant-picker");
              if (chipPicker) {
                var allChips = chipPicker.querySelectorAll(".search-variant-chip");
                allChips.forEach(function (c) {
                  c.setAttribute("aria-checked", c === chip ? "true" : "false");
                });
              }
              chip.classList.add("is-added");
              var originalText = chip.textContent;
              chip.textContent = "✓ Added";
              setTimeout(function () {
                chip.classList.remove("is-added");
                chip.textContent = originalText;
              }, 1000);
            }
            return;
          }

          // 3. Regular Add Button click (single items; exclude links like Notify me)
          var addBtn = e.target.closest(
            ".search-add-btn:not(.search-variant-trigger):not(.search-notify-link)"
          );
          if (addBtn) {
            addBtn.classList.add("is-added");
            var orig = addBtn.textContent;
            addBtn.textContent = "✓ Added";
            setTimeout(function () {
              addBtn.classList.remove("is-added");
              addBtn.textContent = orig;
            }, 1200);
          }
        });

        // Keyboard navigation for chips inside picker
        resultsList.addEventListener("keydown", function (e) {
          var chip = e.target.closest(".search-variant-chip");
          if (chip) {
            var picker = chip.closest(".search-variant-picker");
            if (!picker) return;
            var actionWrap = picker.closest(".search-item-action");
            var chips = Array.from(picker.querySelectorAll(".search-variant-chip:not([disabled])"));
            var currentIdx = chips.indexOf(chip);

            if (e.key === "ArrowRight" || e.key === "ArrowDown") {
              e.preventDefault();
              if (chips.length > 0) {
                var nextIdx = (currentIdx + 1) % chips.length;
                chips.forEach(function (c, idx) {
                  c.setAttribute("tabindex", idx === nextIdx ? "0" : "-1");
                });
                chips[nextIdx].focus();
              }
            } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
              e.preventDefault();
              if (chips.length > 0) {
                var prevIdx = (currentIdx - 1 + chips.length) % chips.length;
                chips.forEach(function (c, idx) {
                  c.setAttribute("tabindex", idx === prevIdx ? "0" : "-1");
                });
                chips[prevIdx].focus();
              }
            } else if (e.key === " " || e.key === "Enter" || e.key === "Spacebar") {
              e.preventDefault();
              chip.click();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (actionWrap) {
                actionWrap.classList.remove("is-expanded");
                picker.hidden = true;
                var trigger = actionWrap.querySelector(".search-variant-trigger");
                if (trigger) {
                  trigger.setAttribute("aria-expanded", "false");
                  trigger.focus();
                }
              }
            }
          }
        });
      }
    };
    bindSearchModalBody();
  }
  initGlobalSearchModal();

  /* ---------- Speculative hover prefetch & Recently Viewed (assets/js/browsing-extras.js) ---------- */
  var browsingExtras = null;
  function ensureBrowsingExtras(fn) {
    if (!browsingExtras && typeof fn === "function") {
      browsingExtras = fn({
        byId: byId,
        qs: qs,
        attrEsc: attrEsc,
        formatMoney: formatMoney,
        getProductMap: getProductMap,
        safeImageSrc: safeImageSrc,
        rootAbsImage: rootAbsImage,
        cardFlagHTML: cardFlagHTML,
        cardPriceHTML: cardPriceHTML,
        stockBadgeHTML: stockBadgeHTML,
        variantSelectHTML: variantSelectHTML,
        addToCartHTML: addToCartHTML,
        cardHasPicker: cardHasPicker,
        isSoldOutProduct: isSoldOutProduct
      });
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
      var s = document.createElement("script");
      s.src = "/assets/js/browsing-extras.js?v=2.0";
      s.async = true;
      s.setAttribute("data-yl-browsing-extras", "1");
      s.onload = function () {
        if (ensureBrowsingExtras(window.YL_BROWSING_EXTRAS)) {
          browsingExtras.initRecentlyViewed();
          browsingExtras.initHoverPrefetch();
        }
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
  var productCompare = (function () {
    var make = typeof window !== "undefined" ? window.YL_PRODUCT_COMPARE : null;
    if (!make && typeof module !== "undefined" && module.exports && typeof require === "function") {
      make = require("./product-compare.js");
    }
    if (typeof make !== "function") return null;
    return make({
      qsa: qsa,
      attrEsc: attrEsc,
      i18nTplAttr: i18nTplAttr,
      i18nTr: i18nTr,
      variantAttrs: variantAttrs,
      onLang: function (fn) {
        document.addEventListener("yl-language-changed", fn);
      },
      rootAbsLink: rootAbsLink,
      rootAbsImage: rootAbsImage,
      getProductMap: getProductMap,
      priceHTML: priceHTML,
      cardPriceHTML: cardPriceHTML,
      a11y: a11y,
      focusElementFallback: focusElementFallback
    });
  })();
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
  var pdpEngine = (function () {
    var make = typeof window !== "undefined" ? window.YL_PDP_ENGINE : null;
    if (!make && typeof module !== "undefined" && module.exports && typeof require === "function") {
      make = require("./pdp-engine.js");
    }
    if (typeof make !== "function") return null;
    return make({
      LOW_STOCK_THRESHOLD: LOW_STOCK_THRESHOLD,
      _S: _S,
      addToCartHTML: addToCartHTML,
      attachSwipe: attachSwipe,
      attrEsc: attrEsc,
      byId: byId,
      fetchLiveInventory: fetchLiveInventory,
      formatMoney: formatMoney,
      getDispatchBadgeHTML: getDispatchBadgeHTML,
      getHdrBottom: function () {
        return hdrBottom;
      },
      getLoyaltyConfig: getLoyaltyConfig,
      getProductMap: getProductMap,
      isBundleAvailable: isBundleAvailable,
      isVariantElSoldOut: isVariantElSoldOut,
      lowStockBadgeHTML: lowStockBadgeHTML,
      loyaltyPointsForPrice: loyaltyPointsForPrice,
      markOptionSoldOut: markOptionSoldOut,
      pdpProductBuyable: pdpProductBuyable,
      pictureHTML: pictureHTML,
      qs: qs,
      qsa: qsa,
      rootAbsImage: rootAbsImage,
      safeImageSrc: safeImageSrc,
      setTpl: setTpl,
      sizeStockLeft: sizeStockLeft,
      stockListeners: stockListeners,
      syncBundleCardOptions: syncBundleCardOptions,
      syncWishButtons: syncWishButtons,
      tr: tr,
      trapDialogTabFocus: trapDialogTabFocus,
      watchHeaderBottom: watchHeaderBottom
    });
  })();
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
    if (!window.YL_LOCALES && !qs('script[src*="locales-data.js"]')) {
      var sLoc = document.createElement("script");
      sLoc.src = "/assets/js/locales-data.js?v=2.0";
      sLoc.async = false;
      sLoc.defer = true;
      document.body.appendChild(sLoc);
    }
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
    parent.appendChild(s);
    return true;
  }
  ensureWebMcpLoaded();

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
    module.exports = {
      formatPostDate: journalEngine.formatPostDate,
      bundlePriceFor,
      bundleMembersAvailable,
      getWishlist: getWishlist,
      saveWishlist: saveWishlist,
      attrEsc: attrEsc,
      cssAttrEsc: cssAttrEsc,
      syncVariantSelection: syncVariantSelection,
      quizVibeShopConcern: quizVibeShopConcern,
      quizParamName: quizParamName,
      rankQuizItems: apothecaryQuiz.rankQuizItems,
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
      cardGalleryHTML: cardGalleryHTML,
      cardHTML: cardHTML,
      sortProducts: sortProducts,
      lowStockBadgeHTML: lowStockBadgeHTML,
      applyLiveInventory: applyLiveInventory,
      tellStockChanged: tellStockChanged,
      LIVE_INVENTORY_URL: LIVE_INVENTORY_URL,
      getMatchingVolumeRule: getMatchingVolumeRule,
      priceHTML: priceHTML,
      applyTheme: applyTheme,
      pickFeatured: pickFeatured,
      pickNextEvent: pickNextEvent,
      eventEndMs: eventEndMs,
      labelStartClock: labelStartClock,
      toggleWish: toggleWish,
      isWished: isWished,
      generateShareWishlistUrl: generateShareWishlistUrl,
      parseSharedWishlistParam: parseSharedWishlistParam,
      hydrateSharedWishlist: hydrateSharedWishlist,
      saveAllSharedWishlist: saveAllSharedWishlist,
      undoSaveAllSharedWishlist: undoSaveAllSharedWishlist,
      dismissSharedWishlist: dismissSharedWishlist,
      saveOneSharedWishlistItem: saveOneSharedWishlistItem,
      currentTheme: currentTheme,
      renderWishDrawer: renderWishDrawer,
      buildWishlistCartLines: buildWishlistCartLines,
      addAllWishlistToCart: addAllWishlistToCart,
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
      countdownParts: countdownParts,
      countdownHeroHtml: countdownHeroHtml,
      countdownBannerTime: countdownBannerTime,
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
      ratingHTML: ratingHTML,
      parseOrderStatusQuery: orderStatus.parseOrderStatusQuery,
      maskEmail: orderStatus.maskEmail,
      initOrderStatusPage: orderStatus.initOrderStatusPage,
      initOrderStatusModal: orderStatus.initOrderStatusModal,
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
      searchGlobal: searchGlobal,
      medicalQueryRoute: medicalQueryRoute,
      medicalNoteHtml: medicalNoteHtml,
      MEDICAL_NOTE_LEDE: MEDICAL_NOTE_LEDE,
      tokenizeQuery: tokenizeQuery,
      normalizeSearchDiacritics: normalizeSearchDiacritics,
      damerauLevenshtein: damerauLevenshtein,
      SPANISH_SEARCH_ALIASES: SPANISH_SEARCH_ALIASES,
      SPANISH_SEARCH_PHRASES: SPANISH_SEARCH_PHRASES,
      replaceSpanishSearchPhrases: replaceSpanishSearchPhrases,
      ensureSearchIndexLoaded: ensureSearchIndexLoaded,
      ensureWebMcpLoaded: ensureWebMcpLoaded,
      getRecentSearches: getRecentSearches,
      recordRecentSearch: recordRecentSearch,
      clearRecentSearches: clearRecentSearches,
      expandTokensWithSynonyms: expandTokensWithSynonyms,
      getSearchIndex: getSearchIndex,
      matchVariantOption: pdpEngine.matchVariantOption,
      syncPdpVariantUrl: pdpEngine.syncPdpVariantUrl,
      initPdpVariantDeepLink: pdpEngine.initPdpVariantDeepLink,
      sanitizeOrderRef: sanitizeOrderRef,
      prefillContactOrderRef: prefillContactOrderRef,
      normalizeContactTopic: normalizeContactTopic,
      syncContactTopic: syncContactTopic,
      getContactFallbackEmail: getContactFallbackEmail,
      getCompareIds: productCompare ? productCompare.getCompareIds : getCompareIds,
      toggleCompareId: productCompare ? productCompare.toggleCompareId : null,
      clearCompareIds: productCompare ? productCompare.clearCompareIds : null,
      renderCompareTableHtml: productCompare ? productCompare.renderCompareTableHtml : null,
      formatVariantChipLabel: formatVariantChipLabel,
      renderVariantChipsHtml: renderVariantChipsHtml,
      renderNoResultsHtml: renderNoResultsHtml,
      getSearchChips: getSearchChips,
      renderSearchChipsHtml: renderSearchChipsHtml,
      SEARCH_CHIP_ICONS: SEARCH_CHIP_ICONS,
      DEFAULT_SEARCH_CHIPS: DEFAULT_SEARCH_CHIPS,
      initGlobalSearchModal: initGlobalSearchModal,
      initHoverPrefetch: initHoverPrefetch,
      getRecentlyViewed: getRecentlyViewed,
      recordRecentlyViewed: recordRecentlyViewed,
      renderRecentlyViewedCarousel: renderRecentlyViewedCarousel,
      initRecentlyViewed: initRecentlyViewed,
      initPdpRitualSection: pdpEngine.initPdpRitualSection,
      initPdpStickyBar: pdpEngine.initPdpStickyBar,
      announcementBar: announcementBar,
      instagramPermalink: instagramPermalink,
      shouldFetchLiveSocialFeed: shouldFetchLiveSocialFeed,
      renderUgcFeed: renderUgcFeed,
      initApothecaryQuiz: apothecaryQuiz.initApothecaryQuiz,
      analyticsBeforeSend: analyticsBeforeSend,
      analyticsAllowedQuery: analyticsAllowedQuery,
      setupPastEventsRotation: eventsEngine.setupPastEventsRotation,
      renderPastEventsCarousel: eventsEngine.renderPastEventsCarousel,
      validateReviewPhotos: reviewForm.validateReviewPhotos,
      formatReviewPhotoSize: reviewForm.formatReviewPhotoSize,
      mergeReviewPhotos: reviewForm.mergeReviewPhotos,
      buildReviewFormData: reviewForm.buildReviewFormData,
      renderReviewPhotosHtml: reviewsEngine.renderReviewPhotosHtml,
      pickNotFoundPopular: pickNotFoundPopular,
      renderNotFoundPopular: renderNotFoundPopular,
      _resetState: function () {
        wishCache = null;
        wishSet = null;
        sharedWishlist = [];
        sharedWishlistMeta = null;
        wishUndoState = null;
        wishStatusMessage = "";
        cachedTheme = null;
        utils?.resetProductMapCache?.();
        searchIndexCache = null;
        if (browsingExtras && browsingExtras._reset) browsingExtras._reset();
        if (tokenQueryCache) tokenQueryCache.clear();
        if (expandCache) expandCache.clear();
        if (searchResultCache) searchResultCache.clear();
        if (eventsEngine && eventsEngine._resetState) eventsEngine._resetState();
      }
    };
  }
})();
