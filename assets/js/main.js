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
  function byId(id) {
    return document.getElementById(id);
  }
  function qs(s) {
    return document.querySelector(s);
  }
  function qsa(s) {
    return document.querySelectorAll(s);
  }

  var utils =
    (typeof window !== "undefined" && window.YL_UTILS) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./storefront-utils.js")
      : {});
  var todayInEastern = utils.todayInEastern;
  var attrEsc = utils.escapeHtml;
  var safeLinkUrl = utils.safeLinkUrl;
  var rootAbsImage = utils.rootAbsImage;
  var getVolumePricingRules = utils.getVolumePricingRules;
  var getProductMap = utils.getProductMap;
  var bundlePriceFor = utils.bundlePriceFor;
  var bundleMembersAvailable = utils.bundleMembersAvailable;
  var getLoyaltyConfig = utils.getLoyaltyConfig;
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
    if (a11y && a11y.focusFallback) {
      return a11y.focusFallback(candidates, { allowProgrammatic: !!allowProgrammatic });
    }
    var list = Array.isArray(candidates) ? candidates : [candidates];
    for (var i = 0; i < list.length; i++) {
      var item = typeof list[i] === "string" ? qs(list[i]) : list[i];
      if (!item || !item.focus || item.isConnected === false || item.hidden) continue;
      if (allowProgrammatic && item.tabIndex < 0) item.setAttribute("tabindex", "-1");
      item.focus();
      return true;
    }
    return false;
  }

  /* First-card-eager applies only when the grid is showing its default,
     unfiltered order (state.filter === "all" in buildFilters, or the plain
     renderCards(shopGrid, data.products) call with no filter UI at all) --
     restricting fetchpriority="high" to card 1 prevents cards 2..N from
     competing with the mobile LCP image. */
  var EAGER_CARD_COUNT = 1;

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
    .map(function (phrase) {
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
      ANALYTICS_ALLOWED_PARAMS.forEach(function (key) {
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
        Object.keys(payload.data).forEach(function (key) {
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
      function () {
        try {
          if (window.umami && typeof window.umami.track === "function") window.umami.track();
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
    queued.forEach(function (entry) {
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
      allToggles.forEach(function (btn) {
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
      if (navMQ.matches && !open) {
        navLinks.setAttribute("inert", "");
      } else {
        navLinks.removeAttribute("inert");
      }
      /* The open panel overlays a scroll-locked page: Tab must not walk out
         of it into links that are off-screen and cannot be scrolled to.
         Everything outside the header is made inert while it is open, and
         only what this code made inert is released on close (an element
         that was inert for its own reasons stays that way). */
      var header = typeof navLinks.closest === "function" ? navLinks.closest("header") : null;
      var bodyChildren = document.body && document.body.children ? document.body.children : [];
      Array.from(bodyChildren).forEach(function (el) {
        if (el === header || (header && header.contains(el))) return;
        if (el.tagName === "SCRIPT" || el.tagName === "STYLE" || el.tagName === "LINK") return;
        if (navMQ.matches && open) {
          if (!el.hasAttribute("inert")) {
            el.setAttribute("inert", "");
            el.setAttribute("data-nav-inert", "1");
          }
        } else if (el.getAttribute("data-nav-inert") === "1") {
          el.removeAttribute("inert");
          el.removeAttribute("data-nav-inert");
        }
      });
      syncNavSheet(navMQ.matches && open, header);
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
      var header = typeof navLinks.closest === "function" ? navLinks.closest("header") : null;
      syncNavSheet(navMQ.matches, header);
    };
    if (typeof window.addEventListener === "function") {
      window.addEventListener(
        "resize",
        function () {
          if (navLinks.classList.contains("open")) syncNavInert();
        },
        { passive: true }
      );
    }
    if (window.visualViewport && typeof window.visualViewport.addEventListener === "function") {
      window.visualViewport.addEventListener(
        "resize",
        function () {
          if (navLinks.classList.contains("open")) syncNavInert();
        },
        { passive: true }
      );
    }
    syncNavInert();
    var menuIconSVG =
      '<svg class="yl-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="3" y1="12" x2="21" y2="12"></line><line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="18" x2="21" y2="18"></line></svg>';
    var closeIconSVG =
      '<svg class="yl-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';

    function closeNav() {
      navLinks.classList.remove("open");
      navToggle.setAttribute("aria-expanded", "false");
      navToggle.setAttribute("aria-label", "Open menu");
      navToggle.innerHTML = menuIconSVG;
      syncNavInert();
    }

    navToggle.addEventListener("click", function () {
      var open = navLinks.classList.toggle("open");
      navToggle.setAttribute("aria-expanded", open ? "true" : "false");
      navToggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
      navToggle.innerHTML = open ? closeIconSVG : menuIconSVG;
      syncNavInert();
      /* nav-toggle sits after nav-links in the DOM (it lives inside
         nav-cta), so a keyboard user who just opened the menu and hits
         Tab would move into page content, not into the menu they just
         opened -- there's nothing later in tab order pointing back at
         it. Moving focus straight into the first link sidesteps the
         whole DOM-order problem instead of fighting it. */
      if (open) {
        var firstLink = navLinks.querySelector("a");
        /* preventScroll: focus() honours scroll-padding-top, and each open
           walked the page behind the menu up by 16px (900, 884, 868...). */
        if (firstLink) {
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
        ].forEach(function (cat) {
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
      extras.forEach(function (item) {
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
      mobileThemeBtn.addEventListener("click", function () {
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
      langSelect.setAttribute("aria-label", "Select language");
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
      langs.forEach(function (l) {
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
      document.addEventListener("yl-language-changed", function (e) {
        if (e.detail && e.detail.lang) {
          langSelect.value = e.detail.lang;
        }
      });
      langRow.appendChild(langLabel);
      langRow.appendChild(langSelect);
      prefsLi.appendChild(langRow);

      navLinks.appendChild(prefsLi);
    })();

    navLinks.querySelectorAll("a").forEach(function (a) {
      a.addEventListener("click", closeNav);
    });

    /* Tab used to walk off the end of the open drawer onto document.body for
       one stop before wrapping back round to the logo (live audit L8). The
       inert-everything-else approach keeps Tab inside the header, but the
       header is not the drawer -- so wrap explicitly, the same way the
       wishlist and restock dialogs do. */
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Tab") return;
      if (!navLinks.classList.contains("open")) return;
      var stops = [].slice
        .call(navLinks.querySelectorAll("a, button, select"))
        .filter(function (el) {
          return !el.hasAttribute("hidden") && el.getAttribute("aria-hidden") !== "true";
        })
        .concat([navToggle]);
      if (!stops.length) return;
      var first = stops[0];
      var last = stops[stops.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && navLinks.classList.contains("open")) {
        closeNav();
        navToggle.focus();
      }
    });
    document.addEventListener("click", function (e) {
      if (
        navLinks.classList.contains("open") &&
        !navLinks.contains(e.target) &&
        !navToggle.contains(e.target)
      ) {
        closeNav();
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
          entries.forEach(function (entry) {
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
        PerformanceObserver.supportedEntryTypes.indexOf("paint") !== -1;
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
      els.forEach(function (el) {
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
      els.forEach(function (el) {
        tops.push(el.getBoundingClientRect().top);
      });
    }
    els.forEach(function (el, i) {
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
      if (form.action.indexOf("YOUR_KIT_FORM_ACTION_URL") !== -1) {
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

      callFetchWithTimeoutJson(form.action, {
        method: "POST",
        body: new FormData(form),
        headers: { Accept: "application/json" }
      })
        .then(function (result) {
          var data = result.data;
          var hasError =
            !data ||
            typeof data !== "object" ||
            Array.isArray(data) ||
            Boolean(data.error) ||
            (Array.isArray(data.errors) ? data.errors.length > 0 : Boolean(data.errors)) ||
            data.ok === false ||
            data.success === false ||
            data.status === "error";
          if (!result.ok || !result.isJson || hasError) {
            throw new Error("Signup rejected: " + result.status);
          }
          var oldFallback = form.querySelector(".form-fallback-note");
          if (oldFallback) oldFallback.remove();
          var box = form.closest(".footer-signup");
          if (box) {
            box.classList.add("is-subscribed");
            focusConfirmation(box.querySelector(".footer-signup-confirm"));
          }
        })
        .catch(function () {
          /* Deliberately not falling back to form.submit() here. That fired a
             real full-page POST, dumping the visitor on Kit's own site with no
             way back. Say plainly that it did not go through and hand over a
             mailbox that does, matching the contact and restock handlers. */
          restoreButton();
          showFormFallback(
            form,
            "That didn't go through, so you haven't been subscribed. Email us and we'll add you: ",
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
  if (window.location.search.indexOf("subscribed=1") !== -1) {
    var signupBoxes = qsa(".footer-signup");
    signupBoxes.forEach(function (box) {
      box.classList.add("is-subscribed");
    });
    if (typeof window.plausible === "function") {
      window.plausible("Newsletter Signup");
    }
    if (window.history && window.history.replaceState) {
      window.history.replaceState({}, "", window.location.pathname + window.location.hash);
    }
  }

  // Gift Card Modal controller (Native Dialog Pattern)
  var giftModal = byId("giftCardModal");
  if (giftModal) {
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
        giftModal.showModal();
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

    // 2. Close modal via close button
    var closeBtn = byId("closeGiftModalBtn");
    if (closeBtn) {
      closeBtn.addEventListener("click", function () {
        giftModal.close();
      });
    }

    // 3. Fallback light-dismiss for older browsers that lack native closedby support
    if (typeof HTMLDialogElement !== "undefined" && !("closedBy" in HTMLDialogElement.prototype)) {
      giftModal.addEventListener("click", function (event) {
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

    // 4. Automatically open if hash matches on load
    if (window.location.hash === "#gift-cards") {
      giftModal.showModal();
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
    if (typeof el.setAttribute === "function") el.setAttribute("tabindex", "-1");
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

  /* ---------- Review form (shop.html, reviews.html, PDPs): first-party AJAX submit ----------
     Submits to /api/review (workers/routes/contact.js -> Resend -> shop@yallternativeliving.com)
     so every review is delivered directly from our own domain and sends the reviewer an
     automatic confirmation (when they give an email). Nothing publishes automatically;
     Savanna reviews each email and publishes approved ones via /admin. If fetch fails or the
     Worker reports sent === false (e.g. a tripped honeypot), show an honest mailto fallback
     instead of claiming success. */
  var reviewForms = qsa(".review-form");
  if (window.location.search.indexOf("review-sent=1") !== -1) {
    reviewForms.forEach(function (form) {
      var wrap = form.closest(".review-form-wrap");
      if (wrap) wrap.classList.add("is-submitted");
    });
    if (window.history && window.history.replaceState) {
      window.history.replaceState({}, "", window.location.pathname + window.location.hash);
    }
  }
  var MAX_REVIEW_PHOTOS = 3;
  var MAX_REVIEW_PHOTO_BYTES = 4 * 1024 * 1024;
  var MAX_REVIEW_TOTAL_PHOTO_BYTES = 10 * 1024 * 1024;
  var ALLOWED_REVIEW_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];

  function tr(key, vars, fallbackEn) {
    var t = typeof window !== "undefined" ? window.YL_T : null;
    if (typeof t !== "function") return fallbackEn;
    var out;
    try {
      out = t(key, vars || {});
    } catch {
      return fallbackEn;
    }
    return typeof out === "string" && out && out !== key ? out : fallbackEn;
  }

  function validateReviewPhotos(files) {
    var list = files && typeof files.length === "number" ? Array.from(files) : [];
    if (list.length === 0) return "";
    if (list.length > MAX_REVIEW_PHOTOS) {
      return tr(
        "tpl.reviewPhotoMaxCount",
        { max: MAX_REVIEW_PHOTOS },
        "You can attach up to " + MAX_REVIEW_PHOTOS + " photos per review."
      );
    }
    var total = 0;
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      var mime = String((f && f.type) || "")
        .trim()
        .toLowerCase();
      if (ALLOWED_REVIEW_PHOTO_TYPES.indexOf(mime) === -1) {
        return tr("reviews.photoInvalidType", null, "Photos must be JPEG, PNG, or WebP images.");
      }
      var size = Number(f && f.size) || 0;
      if (size <= 0) {
        return tr("reviews.photoEmpty", null, "One of the selected photos is empty.");
      }
      if (size > MAX_REVIEW_PHOTO_BYTES) {
        return tr("reviews.photoTooLarge", null, "Each photo must be 4 MB or smaller.");
      }
      total += size;
      if (total > MAX_REVIEW_TOTAL_PHOTO_BYTES) {
        return tr("reviews.photoTotalTooLarge", null, "Total photo size must be 10 MB or smaller.");
      }
    }
    return "";
  }

  function formatReviewPhotoSize(bytes) {
    var n = Number(bytes) || 0;
    if (n <= 0) return "0 MB";
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
    return Math.max(1, Math.round(n / 1024)) + " KB";
  }

  function mergeReviewPhotos(existingFiles, incomingFiles) {
    var existing = Array.isArray(existingFiles) ? existingFiles.slice() : [];
    var incoming =
      incomingFiles && typeof incomingFiles.length === "number"
        ? Array.prototype.slice.call(incomingFiles)
        : [];
    var total = 0;
    for (var k = 0; k < existing.length; k++) {
      total += Number(existing[k] && existing[k].size) || 0;
    }
    var added = [];
    var firstError = "";
    for (var i = 0; i < incoming.length; i++) {
      var f = incoming[i];
      var mime = String((f && f.type) || "")
        .trim()
        .toLowerCase();
      var size = Number(f && f.size) || 0;
      var err = "";
      if (ALLOWED_REVIEW_PHOTO_TYPES.indexOf(mime) === -1) {
        err = "Photos must be JPEG, PNG, or WebP images.";
      } else if (size <= 0) {
        err = "One of the selected photos is empty.";
      } else if (size > MAX_REVIEW_PHOTO_BYTES) {
        err = "Each photo must be 4 MB or smaller.";
      } else if (existing.length >= MAX_REVIEW_PHOTOS) {
        err = "You can attach up to " + MAX_REVIEW_PHOTOS + " photos per review.";
      } else if (total + size > MAX_REVIEW_TOTAL_PHOTO_BYTES) {
        err = "Total photo size must be 10 MB or smaller.";
      }
      if (err) {
        if (!firstError) firstError = err;
        continue;
      }
      existing.push(f);
      added.push(f);
      total += size;
    }
    return { files: existing, added: added, error: firstError };
  }

  function buildReviewFormData(form, managedFiles) {
    var fd = new FormData(form);
    if (typeof fd.delete === "function") fd.delete("photos");
    var list = Array.isArray(managedFiles) ? managedFiles : [];
    for (var i = 0; i < list.length; i++) {
      fd.append("photos", list[i]);
    }
    return fd;
  }

  function revokeReviewPhotoUrl(entry) {
    if (
      entry &&
      entry.url &&
      typeof URL !== "undefined" &&
      typeof URL.revokeObjectURL === "function"
    ) {
      URL.revokeObjectURL(entry.url);
      entry.url = "";
    }
  }

  function setReviewPhotoError(form, photoInput, msg) {
    var errEl = form.querySelector(".review-photo-error");
    if (errEl) {
      errEl.textContent = msg || "";
      errEl.hidden = !msg;
    }
    if (photoInput) {
      if (msg) photoInput.setAttribute("aria-invalid", "true");
      else photoInput.removeAttribute("aria-invalid");
    }
  }

  var activeReviewPhotoPools = [];
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", function () {
      for (var p = 0; p < activeReviewPhotoPools.length; p++) {
        var pool = activeReviewPhotoPools[p];
        for (var q = 0; q < pool.length; q++) {
          revokeReviewPhotoUrl(pool[q]);
        }
      }
    });
  }

  reviewForms.forEach(function (form) {
    var textarea = form.querySelector('textarea[name="review"]');
    var charCounter = null;
    var maxLen = textarea ? Number(textarea.getAttribute("maxlength")) || 0 : 0;
    function updateCharCount() {
      if (charCounter && textarea && maxLen > 0) {
        charCounter.textContent = textarea.value.length + " / " + maxLen;
      }
    }
    if (textarea && maxLen > 0 && textarea.parentNode) {
      charCounter = document.createElement("div");
      charCounter.className = "review-char-count";
      charCounter.setAttribute("aria-live", "off");
      textarea.parentNode.appendChild(charCounter);
      updateCharCount();
      textarea.addEventListener("input", updateCharCount);
    }

    var photoInput = form.querySelector('input[type="file"][name="photos"]');
    var selectedPhotos = [];
    activeReviewPhotoPools.push(selectedPhotos);
    var statusCountEl = null;
    var statusSizeEl = null;
    var trayEl = null;
    var hintId = photoInput ? photoInput.getAttribute("aria-describedby") || "" : "";

    function clearSelectedPhotos() {
      for (var i = 0; i < selectedPhotos.length; i++) {
        revokeReviewPhotoUrl(selectedPhotos[i]);
      }
      selectedPhotos.length = 0;
      if (photoInput) photoInput.value = "";
      renderPhotoTray();
    }

    function renderPhotoTray() {
      if (!trayEl) return;
      var totalBytes = 0;
      for (var i = 0; i < selectedPhotos.length; i++) {
        totalBytes += Number(selectedPhotos[i].file && selectedPhotos[i].file.size) || 0;
      }
      if (statusCountEl) {
        statusCountEl.textContent = selectedPhotos.length + " of " + MAX_REVIEW_PHOTOS + " photos";
      }
      if (statusSizeEl) {
        statusSizeEl.textContent = formatReviewPhotoSize(totalBytes) + " / 10 MB";
      }
      while (trayEl.firstChild) trayEl.removeChild(trayEl.firstChild);

      selectedPhotos.forEach(function (entry, idx) {
        var file = entry.file;
        var fileName = (file && file.name) || "Photo " + (idx + 1);
        var sizeLabel = formatReviewPhotoSize(file && file.size);

        var slot = document.createElement("div");
        slot.className = "review-photo-slot";

        var thumb = document.createElement("div");
        thumb.className = "review-photo-thumb";

        var img = document.createElement("img");
        img.className = "review-photo-img";
        img.alt = fileName;
        if (entry.url) img.src = entry.url;
        thumb.appendChild(img);

        var removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "review-photo-remove";
        removeBtn.setAttribute("aria-label", "Remove " + fileName);
        var glyph = document.createElement("span");
        glyph.className = "review-photo-remove-glyph";
        glyph.setAttribute("aria-hidden", "true");
        glyph.textContent = "\u00d7";
        removeBtn.appendChild(glyph);
        removeBtn.addEventListener("click", function () {
          var removed = selectedPhotos.splice(idx, 1)[0];
          revokeReviewPhotoUrl(removed);
          setReviewPhotoError(form, photoInput, "");
          renderPhotoTray();
          var focusTarget =
            trayEl.querySelectorAll(".review-photo-remove")[idx] ||
            trayEl.querySelectorAll(".review-photo-remove")[idx - 1] ||
            trayEl.querySelector(".review-photo-add");
          if (focusTarget && typeof focusTarget.focus === "function") focusTarget.focus();
        });
        thumb.appendChild(removeBtn);
        slot.appendChild(thumb);

        var meta = document.createElement("span");
        meta.className = "review-photo-meta";
        meta.title = fileName + " \u00b7 " + sizeLabel;
        var nameSpan = document.createElement("span");
        nameSpan.className = "review-photo-name";
        nameSpan.textContent = fileName;
        var sizeSpan = document.createElement("span");
        sizeSpan.className = "review-photo-size";
        sizeSpan.textContent = "\u00b7 " + sizeLabel;
        meta.appendChild(nameSpan);
        meta.appendChild(sizeSpan);
        slot.appendChild(meta);

        trayEl.appendChild(slot);
      });

      if (selectedPhotos.length < MAX_REVIEW_PHOTOS) {
        var addSlot = document.createElement("div");
        addSlot.className = "review-photo-slot";
        var addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "review-photo-add";
        if (hintId) addBtn.setAttribute("aria-describedby", hintId);
        addBtn.innerHTML =
          '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg><span>Add photo</span>';
        addBtn.addEventListener("click", function () {
          if (photoInput && typeof photoInput.click === "function") photoInput.click();
        });
        addSlot.appendChild(addBtn);
        trayEl.appendChild(addSlot);
      }
    }

    if (photoInput && photoInput.parentNode) {
      photoInput.classList.add("review-photo-native-input");
      photoInput.setAttribute("tabindex", "-1");

      var statusRow = document.createElement("div");
      statusRow.className = "review-photo-status";
      statusRow.setAttribute("aria-live", "polite");
      statusCountEl = document.createElement("span");
      statusSizeEl = document.createElement("span");
      statusRow.appendChild(statusCountEl);
      statusRow.appendChild(statusSizeEl);

      trayEl = document.createElement("div");
      trayEl.className = "review-photo-tray";

      photoInput.parentNode.insertBefore(statusRow, photoInput.nextSibling);
      photoInput.parentNode.insertBefore(trayEl, statusRow.nextSibling);
      renderPhotoTray();

      photoInput.addEventListener("change", function () {
        var existingFiles = selectedPhotos.map(function (entry) {
          return entry.file;
        });
        var merged = mergeReviewPhotos(existingFiles, photoInput.files);
        for (var i = 0; i < merged.added.length; i++) {
          var f = merged.added[i];
          var url =
            typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
              ? URL.createObjectURL(f)
              : "";
          selectedPhotos.push({ file: f, url: url });
        }
        photoInput.value = "";
        setReviewPhotoError(form, photoInput, merged.error);
        renderPhotoTray();
      });
    }

    form.addEventListener("reset", function () {
      clearSelectedPhotos();
      setReviewPhotoError(form, photoInput, "");
      if (charCounter && maxLen > 0) {
        charCounter.textContent = "0 / " + maxLen;
      }
    });

    form.addEventListener("submit", function (e) {
      if (form.action.indexOf("YOUR_FORMSPREE_FORM_ID") !== -1) {
        e.preventDefault();
        showFormFallback(
          form,
          "Review submissions aren't connected yet, so this wasn't sent. Please email your review to ",
          "shop@yallternativeliving.com"
        );
        return;
      }

      var managedFiles = selectedPhotos.map(function (entry) {
        return entry.file;
      });
      if (photoInput) {
        var photoErr = validateReviewPhotos(managedFiles);
        setReviewPhotoError(form, photoInput, photoErr);
        if (photoErr) {
          e.preventDefault();
          var focusEl =
            (trayEl && trayEl.querySelector(".review-photo-add")) ||
            (trayEl && trayEl.querySelector(".review-photo-remove")) ||
            photoInput;
          if (focusEl && typeof focusEl.focus === "function") focusEl.focus();
          return;
        }
      }

      if (!window.fetch) return; // let the native POST proceed with JS off/unsupported
      e.preventDefault();
      var wrap = form.closest(".review-form-wrap");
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
        .then(function () {
          return callFetchWithTimeoutJson(form.action, {
            method: "POST",
            body: buildReviewFormData(form, managedFiles),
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
            setReviewPhotoError(form, photoInput, "");
            if (wrap) {
              wrap.classList.add("is-submitted");
              if (typeof wrap.scrollIntoView === "function") {
                wrap.scrollIntoView({ behavior: "smooth", block: "nearest" });
              }
              focusConfirmation(wrap.querySelector(".review-form-confirm"));
            }
            clearSelectedPhotos();
            form.reset();
            resetFormTurnstile(form);
            restoreBtn();
          } else {
            resetFormTurnstile(form);
            restoreBtn();
            showFormFallback(
              form,
              (body && body.error) ||
                "Could not send your review right now. Please email it directly to ",
              "shop@yallternativeliving.com"
            );
          }
        })
        .catch(function () {
          resetFormTurnstile(form);
          restoreBtn();
          showFormFallback(
            form,
            "Could not send your review right now. Please email it directly to ",
            "shop@yallternativeliving.com"
          );
        });
    });
  });

  /* Shared fetch-with-timeout + safe JSON helper (assets/js/storefront-utils.js). */
  function callFetchWithTimeoutJson(url, options) {
    var helper =
      window.YL_FETCH_JSON ||
      (utils && utils.YL_FETCH_JSON) ||
      (typeof module !== "undefined" && module.exports && typeof require === "function"
        ? require("./storefront-utils.js").YL_FETCH_JSON
        : null);
    if (helper && typeof helper.fetchWithTimeoutJson === "function") {
      return helper.fetchWithTimeoutJson(url, options);
    }
    return fetch(url, options).then(function (res) {
      return res.json().then(
        function (data) {
          return { res: res, ok: !!res.ok, status: res.status, data: data, isJson: true };
        },
        function () {
          return { res: res, ok: !!res.ok, status: res.status, data: null, isJson: false };
        }
      );
    });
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
      typeof retryBtn.focus === "function" &&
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
    Array.from(forms).forEach(function (form) {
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

  var contactForms = qsa(".contact-form");
  if (window.location.search.indexOf("sent=1") !== -1) {
    contactForms.forEach(function (form) {
      var col = form.closest(".contact-form-col");
      if (col) col.classList.add("is-submitted");
    });
    if (window.history && window.history.replaceState) {
      window.history.replaceState({}, "", window.location.pathname + window.location.hash);
    }
  }
  prefillContactOrderRef(contactForms, window.location.search);
  contactForms.forEach(function (form) {
    form.addEventListener("submit", function (e) {
      var col = form.closest(".contact-form-col");
      if (form.action.indexOf("YOUR_FORM_ID") !== -1) {
        e.preventDefault();
        showFormFallback(
          form,
          "This form isn't connected yet, so your message wasn't sent. Please email us directly at ",
          "hello@yallternativeliving.com"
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
        .then(function () {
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
            resetFormTurnstile(form);
            restoreBtn();
          } else {
            resetFormTurnstile(form);
            restoreBtn();
            showFormFallback(
              form,
              (body && body.error) ||
                "Could not send your message right now. Please email us directly at ",
              "hello@yallternativeliving.com"
            );
          }
        })
        .catch(function () {
          resetFormTurnstile(form);
          restoreBtn();
          showFormFallback(
            form,
            "Could not send your message right now. Please email us directly at ",
            "hello@yallternativeliving.com"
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
    '<svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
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

  /**
   * Evaluates whether a CMS feature switch in content.json is enabled.
   * Defaults to true if the switch is absent.
   * @param {string} name Feature switch identifier.
   * @return {boolean} True if enabled or omitted.
   */
  function siteFlagEnabled(name) {
    var site = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
    return site[name] !== false;
  }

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

  /* ---------- shared: "$20" for whole dollars, "$21.60" only when there are cents ----------
     Every product is priced in whole dollars; cents only arise from percentage
     bundle/box discounts, custom gift-card amounts and the totals that include
     them. cart.js money(), gift-card.js and thank-you.js apply the same rule.
     Machine-facing values (data-item-price, the [+6.00] option tokens, JSON-LD)
     keep toFixed(2). */

  /**
   * Formats a monetary number into whole dollars or dollar and cents string.
   * @param {number|string} n Amount in dollars.
   * @return {string} Formatted string like "$20" or "$21.60".
   */
  function formatMoney(n) {
    var v = Number(n);
    if (!isFinite(v)) return "$0";
    var cents = Math.round(v * 100);
    return cents % 100 === 0 ? "$" + cents / 100 : "$" + (cents / 100).toFixed(2);
  }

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
     safeUrl() accepts any http(s) or protocol-relative host because the
     event/social JSON in this repo is trusted CMS content. A Behold feed is a
     third-party response, so its "View Post" link is held to the one host it
     can legitimately be: instagram.com. Anything else is dropped. */

  /**
   * Accepts a permalink only when it is an https Instagram post/reel/tv URL.
   * Rejects profile-root URLs (e.g. https://www.instagram.com/yallternativeliving).
   * @param {?string} url Candidate permalink from the feed.
   * @return {string} The URL, or empty string when it is not an individual Instagram post URL.
   */
  function instagramPermalink(url) {
    var cleaned = safeLinkUrl(url);
    if (!cleaned) return "";
    return /^https:\/\/(?:www\.)?instagram\.com\/(?:p|reel|tv)\/[A-Za-z0-9_-]+(?:\/)?(?:[?#].*)?$/i.test(
      cleaned
    )
      ? cleaned
      : "";
  }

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
      .map(function (p) {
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
      function (e) {
        startX = e.changedTouches[0].screenX;
      },
      { passive: true }
    );
    el.addEventListener(
      "touchend",
      function (e) {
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
        .map(function (v) {
          return attrEsc(rootAbsImage(v.file)) + " " + v.width + "w";
        })
        .join(", ");
      sourcesFull +=
        '<source type="image/avif" srcset="' + avifSrcset + '" sizes="' + attrEsc(sizes) + '">';
    }
    if (webpVariants && webpVariants.length) {
      var webpSrcset = webpVariants
        .map(function (v) {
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
    // eager: true is only passed for the first card on an initial,
    // unfiltered load (see renderCards) so only the LCP candidate gets
    // fetchpriority="high" and loading="eager".
    var firstSlideOpts = opts.eager
      ? { width: 600, height: 510, loading: "eager", fetchpriority: "high" }
      : { width: 600, height: 510 };
    firstSlideOpts.sizes = CARD_IMAGE_SIZES;
    var extra = Array.isArray(p.images) ? p.images : [];
    var allImages = [{ photo: p.image, alt: p.imageAlt || "" }].concat(
      extra
        .map(function (it) {
          return { photo: imgItemSrc(it), alt: imgItemAlt(it) };
        })
        .filter(function (it) {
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
      .map(function (item, i) {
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
      .map(function (_, i) {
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
        ? p.variants.options.filter(function (o) {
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
        .map(function (o) {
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
  function normalizeVariantLabel(label) {
    return String(label == null ? "" : label)
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "");
  }

  /* Deliberately in step with itemMatchesRule() in assets/js/cart.js, which is
     itself byte-identical to the copy in workers/checkout.js. The badge's own
     version used to be looser -- no text match, no miracle-balm/sleep-salve
     cases, no price comparison -- so a variantless salve, or one priced under
     the tier, was badged "2+ for $14.99 ea" on the card while the cart and
     Stripe both refused to honour it.

     `selectedVariantLabel` is the option the shopper currently has chosen. The
     cart matches an item's own variantLabel, so the card must too: with 1oz
     selected, a 2oz-only tier does not apply and the badge must go. Omit it to
     ask the looser "could any option qualify" question the initial render
     needs. */
  function productQualifiesForVolumeRule(p, rule, selectedVariantLabel) {
    var normQ = normalizeVariantLabel(rule.qualifyingVariant);
    var id = String(p.id || "");
    if (id === "miracle-balm") return false;
    if (id === "sleep-salve") return true;

    var options = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
    if (options.length > 0) {
      if (selectedVariantLabel !== undefined && selectedVariantLabel !== null) {
        return normalizeVariantLabel(selectedVariantLabel) === normQ;
      }
      return options.some(function (opt) {
        return normalizeVariantLabel(opt.label) === normQ;
      });
    }

    /* No variants at all: cart.js falls back to a text match on the product's
       own copy, so a salve with "2oz" in its name or blurb qualifies. */
    var text = (
      String(p.name || "") +
      " " +
      String(p.blurb || "") +
      " " +
      String(p.description || "")
    )
      .toLowerCase()
      .replace(/\s+/g, "");
    return text.indexOf(normQ) !== -1;
  }

  function getMatchingVolumeRule(p, selectedVariantLabel) {
    if (!p || !p.category) return null;
    var rules = getVolumePricingRules();
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      if (r.category !== p.category) continue;
      /* A tier that is not cheaper than the product is not a deal: the Worker
         charges min(base, unitPrice), so a salve at or under the tier price
         pays the same either way and the badge would advertise a discount
         nobody receives. */
      if (typeof p.price === "number" && isFinite(Number(r.unitPrice))) {
        if (Number(r.unitPrice) >= p.price) continue;
      }
      if (r.qualifyingVariant && !productQualifiesForVolumeRule(p, r, selectedVariantLabel)) {
        continue;
      }
      return r;
    }
    return null;
  }

  var LOW_STOCK_THRESHOLD = 5;

  /* Nothing of this product can be ordered right now: the count is zero, the
     CMS switched it off, or every size is sold out. The same three tests
     addToCartHTML() runs for its inert button, so the flag on the photo and
     the button under it cannot disagree. */
  function isSoldOutProduct(p) {
    if (!p) return false;
    var options = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
    var everyVariantSoldOut =
      options.length > 0 &&
      !options.some(function (o) {
        return o && !o.soldOut;
      });
    return p.stock === 0 || p.inStock === false || everyVariantSoldOut;
  }

  /* The ONE badge a card wears on its photo, by priority: not for sale yet,
     sold out, on sale, bestseller. A card used to stack up to three full-width
     bars in its body (stock, multi-buy, sale) in the same fills as its
     buttons, and they read as buttons (2026-12 shop audit). The sale label is
     build-site-data.js's `sale: {label}`; bestseller comes from the CMS
     boolean `bestseller` field (with a legacy fallback for the "bestseller"
     tag in older product JSON or search bundles). Low stock is not here on
     purpose: it follows the size the shopper has picked, so it sits by the
     price (stockBadgeHTML below). */
  function cardFlagHTML(p) {
    if (!p) return "";
    if (p.comingSoon) return '<span class="card-flag card-flag-soon">Coming Soon</span>';
    if (isSoldOutProduct(p)) return '<span class="card-flag card-flag-sold-out">Sold out</span>';
    if (p.sale && p.sale.label) {
      return '<span class="card-flag card-flag-sale">' + attrEsc(p.sale.label) + "</span>";
    }
    if (p.bestseller === true || (Array.isArray(p.tags) && p.tags.indexOf("bestseller") !== -1)) {
      return '<span class="card-flag card-flag-bestseller">Bestseller</span>';
    }
    return "";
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
    options.forEach(function (o) {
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
    products.forEach(function (p) {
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
    options.forEach(function (o) {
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

  function syncPdpVariantActions(val, soldOut) {
    var doc = document;
    var actions = doc.querySelector(".pdp-actions");
    var addBtn =
      doc.getElementById("pdpAddToCart") || doc.querySelector(".pdp-actions .yl-add-item");
    var buyBtn = doc.getElementById("pdpBuyNow");
    if (!actions || (!addBtn && !buyBtn)) return;
    var stickyAdd = doc.querySelector("#pdpStickyBar .pdp-sticky-add-btn.yl-add-item");
    [actions.querySelector(".pdp-qty"), addBtn, buyBtn, stickyAdd].forEach(function (el) {
      if (el) el.hidden = soldOut;
    });
    var notifyBtn = doc.getElementById("pdpVariantNotifyBtn");
    var stickyNotify = doc.getElementById("pdpStickyVariantNotifyBtn");
    if (soldOut) {
      var id =
        (addBtn && addBtn.getAttribute("data-item-id")) ||
        (buyBtn && buyBtn.getAttribute("data-item-id")) ||
        "";
      var ensureBtn = function (el, btnId, cls, parent, before) {
        if (!el && id && parent) {
          el = doc.createElement("button");
          el.type = "button";
          el.id = btnId;
          el.className = cls + " yl-notify-toggle";
          parent.insertBefore(el, before);
        }
        if (el) {
          el.setAttribute("data-notify-for", id);
          el.setAttribute("data-notify-variant", val || "");
          el.hidden = false;
        }
        return el;
      };
      notifyBtn = ensureBtn(
        notifyBtn,
        "pdpVariantNotifyBtn",
        "btn btn-primary btn-lg pdp-cta-btn",
        actions,
        actions.querySelector(".pdp-wish-btn")
      );
      if (notifyBtn) {
        notifyBtn.textContent = val ? "Notify me when " + val + " is back" : "Notify me when back";
      }
      stickyNotify = ensureBtn(
        stickyNotify,
        "pdpStickyVariantNotifyBtn",
        "btn btn-outline btn-sm pdp-sticky-add-btn",
        stickyAdd && stickyAdd.parentNode,
        stickyAdd && stickyAdd.nextSibling
      );
      if (stickyNotify) stickyNotify.textContent = "Notify Me";
    } else {
      if (notifyBtn) notifyBtn.hidden = true;
      if (stickyNotify) stickyNotify.hidden = true;
    }
    if (pdpCtaRewatch) pdpCtaRewatch();
  }

  /* The product page of a product whose sizes are counted separately: a size
     the live count has just sold out is marked sold out like one the page was
     built with (remaining selectable for restock alerts), and if it was the
     size selected, the first size still on sale takes its place (firing
     `change`, so the price, the add buttons and the sticky bar follow as they
     do for a tap). */
  function syncPdpSoldOutOptions(p) {
    var group = qs(".pdp-details .pdp-variant-group");
    if (!group || !p || !p.variants || !Array.isArray(p.variants.options)) return;
    var stickySelect = document.querySelector("#pdpStickyBar .pdp-sticky-variant-select");
    var radios = group.querySelectorAll('input[type="radio"]');
    var displaced = false;
    Array.from(radios).forEach(function (radio) {
      var opt = null;
      p.variants.options.forEach(function (o) {
        if (o && o.label === radio.value) opt = o;
      });
      if (!opt || !opt.soldOut || radio.getAttribute("data-sold-out") === "true") return;
      radio.setAttribute("data-sold-out", "true");
      if (stickySelect) {
        Array.from(stickySelect.options).forEach(function (sOpt) {
          if (sOpt.value === radio.value) sOpt.setAttribute("data-sold-out", "true");
        });
      }
      var label = radio.closest ? radio.closest("label") : null;
      if (label) {
        label.classList.add("is-sold-out");
        var small = label.querySelector("small");
        if (!small) {
          small = document.createElement("small");
          var text = label.querySelector("span");
          if (text) {
            text.appendChild(document.createTextNode(" "));
            text.appendChild(small);
          }
        }
        small.className = "";
        small.textContent = "sold out";
      }
      if (radio.checked) {
        radio.checked = false;
        displaced = true;
      }
    });
    if (!displaced) return;
    var next = group.querySelector(
      'input[type="radio"]:not([data-sold-out="true"]):not([disabled])'
    );
    if (!next) return;
    next.checked = true;
    next.dispatchEvent(new Event("change", { bubbles: true }));
  }

  /* What the page's stock badge and quantity cap count: the size selected
     where sizes are counted separately, else the product. */
  function pdpStockLeft(p) {
    if (!p || p.stockByOption !== true || !p.variants) return p ? p.stock : undefined;
    var radio = qs('.pdp-details .pdp-variant-group input[type="radio"]:checked');
    return sizeStockLeft(p, radio ? radio.value : null);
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
    stockListeners.forEach(function (listener) {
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
        .then(function (res) {
          if (res && res.ok) return res.json();
          if (attempt === 0 && res && res.status !== 429) throw new Error("retry");
          return null;
        })
        .then(function (payload) {
          liveReadPending = false;
          if (!payload) return;
          var changed = applyLiveInventory(payload, products);
          if (payload.products) writeLiveSnapshot(payload);
          if (changed.length) tellStockChanged(changed);
        })
        .catch(function () {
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
      Array.from(cards).forEach(function (old) {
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
          if (again && typeof again.focus === "function") again.focus({ preventScroll: true });
        }
      });
    });
  }

  /* Set on a product page whose sizes are counted separately: re-reads the
     badge and the quantity cap for the size now selected. */
  var pdpStockRefresh = null;
  var pdpCtaRewatch = null;

  /* The PDP is static markup: patch its two Add to Cart buttons and the
     quantity cap from the live count. Sold out swaps the buttons for the
     same inert button build-site-data.js renders when the CMS says 0. */
  function applyLiveStockToPdp(p) {
    if (!p || typeof p.stock !== "number") return;
    if (p.stockByOption === true && p.stock > 0) syncPdpSoldOutOptions(p);
    /* `left` is what the badge and the cap count: the whole product's count,
       or -- sizes counted separately -- the selected size's. The page only
       goes "Sold Out" when the product as a whole has nothing left. */
    var left = p.stock <= 0 ? 0 : pdpStockLeft(p);
    var buttons = qsa("#pdpAddToCart, .pdp-sticky-add-btn.yl-add-item");
    var qtyInput = byId("pdpQty");
    var actions = qs(".pdp-actions");
    if (!buttons.length) {
      /* Built as sold out, so there are only "Notify me" buttons. Restocked
         since in /admin's Live Inventory, they become Add to Cart. With sizes
         nothing is wired to the choice: that page waits for a publish. */
      var asks = qsa(".pdp-cta-btn.yl-notify-toggle, .pdp-sticky-add-btn.yl-notify-toggle");
      if (left <= 0 || p.variants || p.inStock === false || !asks.length) return;
      asks.forEach(function (ask) {
        ask.outerHTML = addToCartHTML(
          p,
          ask.classList.contains("pdp-cta-btn") ? "btn-lg pdp-cta-btn" : "pdp-sticky-add-btn"
        );
      });
      qsa(".pdp-express, .pdp-details .stock-badge.sold-out").forEach(function (el) {
        el.remove();
      });
    }
    if (p.stock <= 0) {
      Array.from(buttons).forEach(function (btn) {
        var inert = document.createElement("button");
        inert.type = "button";
        inert.className = btn.className
          .replace(/\byl-add-item\b/, "")
          .replace(/\s+/g, " ")
          .trim();
        inert.disabled = true;
        inert.setAttribute("aria-disabled", "true");
        inert.textContent = "Sold Out";
        btn.parentNode.replaceChild(inert, btn);
      });
      if (qtyInput) qtyInput.disabled = true;
      Array.from(qsa(".pdp-qty-btn")).forEach(function (b) {
        b.disabled = true;
      });
      /* Buy Now was left live beside a disabled "Sold Out": it posts straight
         to checkout, which refuses the line, so the shopper got an error
         after "Redirecting..." (live audit 2026-12-09, cream deodorant). A
         page the BUILD knows is sold out offers the restock list in that
         spot; a page the LEDGER says is sold out now does the same. */
      var buyNow = byId("pdpBuyNow");
      if (buyNow && buyNow.parentNode && p.id) {
        var notify = document.createElement("button");
        notify.type = "button";
        notify.className = "btn btn-outline btn-lg pdp-buy-now-btn yl-notify-toggle";
        notify.setAttribute("data-notify-for", String(p.id));
        notify.textContent = "Notify me when it is back";
        buyNow.parentNode.replaceChild(notify, buyNow);
      }
    } else if (left <= 0) {
      var checkedSold = document.querySelector(
        '.pdp-details .pdp-variant-group input[type="radio"]:checked'
      );
      syncPdpVariantActions(checkedSold ? checkedSold.value : "", true);
    } else {
      /* Two numbers, kept apart on purpose. The LINE's cap is the shelf:
         what the cart may hold of this product (or this size), the same
         number a shop card, a reload (cart.js sanitizeStoredItems) and the
         Worker use. The stepper's 10 is only how many one tap adds; it used
         to be written onto the button as the line cap too, so a line added
         here stopped at 10 and the same line after a reload went to 173. */
      var cap = Math.min(left, 10);
      Array.from(buttons).forEach(function (btn) {
        btn.setAttribute("data-item-max-quantity", String(left));
        // The button carries its own quantity too; a stale 5 over a cap of 2
        // only worked because cart.js re-clamps -- keep them in step anyway.
        var want = parseInt(btn.getAttribute("data-item-quantity"), 10);
        if (want > cap) btn.setAttribute("data-item-quantity", String(cap));
      });
      if (qtyInput) {
        qtyInput.setAttribute("max", String(cap));
        if (parseInt(qtyInput.value, 10) > cap) qtyInput.value = String(cap);
      }
    }
    /* The count baked into the page at build time ("Only 5 left in this
       batch") stayed on screen next to the live badge, so a sold-out page
       read "Only 5 left" and "Sold out" at once. The live number replaces
       it, whatever it says. */
    Array.from(qsa(".pdp-details .stock-badge.low-stock")).forEach(function (staticBadge) {
      if (!staticBadge.closest(".pdp-live-stock") && staticBadge.parentNode) {
        staticBadge.parentNode.removeChild(staticBadge);
      }
    });
    if (actions) {
      /* The live badge is a SIBLING of .pdp-actions (inserted before it
         below), so looking for it inside .pdp-actions never found it and a
         second refresh stacked a second badge. */
      var badge = actions.parentNode.querySelector(".pdp-live-stock");
      var html =
        left <= 0
          ? '<span class="stock-badge sold-out">Sold out</span>'
          : left <= LOW_STOCK_THRESHOLD
            ? lowStockBadgeHTML(left)
            : "";
      if (!badge && html) {
        badge = document.createElement("div");
        badge.className = "pdp-live-stock";
        actions.parentNode.insertBefore(badge, actions);
      }
      if (badge) badge.innerHTML = html;
    }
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
    var open = opts.filter(function (o) {
      return o && !o.soldOut;
    });
    var pool = open.length ? open : opts;
    if (!pool.length) return p.price;
    return Math.min.apply(
      null,
      pool.map(function (o) {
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
     A card with an option picker shows the price of the option it has
     selected, from first paint: the frankincense card opened on "2 oz" with
     "From $14" beside a button that added $20 (2026-12 shop audit). "From"
     is for cards with nothing to pick on them: the gift card, and a product
     that cannot be bought yet, whose card carries no picker. */
  function cardHasPicker(p) {
    if (!p || p.id === "yallternative-gift-card") return false;
    if (p.comingSoon || isSoldOutProduct(p)) return false;
    return !!(p.variants && Array.isArray(p.variants.options) && p.variants.options.length);
  }

  /* The option a card's picker opens on: the first one that is not sold out
     (the same one variantSelectHTML marks `selected` and addToCartHTML puts
     in data-item-custom1-value). */
  function cardDefaultOption(p) {
    if (!cardHasPicker(p)) return null;
    for (var i = 0; i < p.variants.options.length; i++) {
      var o = p.variants.options[i];
      if (o && !o.soldOut) return o;
    }
    return null;
  }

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
    var delta = Number(opt.priceDelta) || 0;
    var html = '<span class="price">' + formatMoney(p.price + delta);
    if (!delta && p.sale && typeof p.originalPrice === "number" && p.originalPrice > p.price) {
      html += ' <s class="original-price">' + formatMoney(p.originalPrice) + "</s>";
    }
    return html + "</span>";
  }

  /* ---------- Size/scent/blend picker (only for products that have one) ----------
     The <option> value doubles as the exact label the button's
     data-item-custom1-value must match (see addToCartHTML() and cart.js's
     deltaForLabel()); data-delta feeds the price-update math in the
     change handler below. Real <select> means full keyboard/AT support
     for free -- no custom listbox widget needed for something this simple. */
  function variantSelectHTML(p) {
    if (p.id === "yallternative-gift-card") return "";
    if (!p.variants || !Array.isArray(p.variants.options) || !p.variants.options.length) return "";
    /* A sold-out option stays visible but disabled -- honest "S — sold out"
       beats the option silently vanishing (which reads as "we don't make S").
       `selected` goes explicitly on the first available option: per the HTML
       spec the browser's default is the first non-disabled option anyway,
       but being explicit keeps that guaranteed when the first option in the
       list is the sold-out one. */
    var firstAvailableSelected = false;
    var selectedLabel = "";
    var longestLabel = 0;
    /* The option's own PRICE in its label ("2 oz · $20"), as the product
       page's size pills have it -- never the delta: "1oz (-$6.00)" read as a
       mystery discount. Only where the options differ in price; four tee
       sizes at one price say it once, under the picker. */
    var pricesDiffer = p.variants.options.some(function (o) {
      return o && Number(o.priceDelta);
    });
    var options = p.variants.options
      .map(function (o) {
        var delta = o.priceDelta || 0;
        var priceSuffix = "";
        var stateAttrs = "";
        longestLabel = Math.max(longestLabel, String(o.label || "").length);
        if (o.soldOut) {
          stateAttrs = ' disabled aria-disabled="true"';
          priceSuffix = " — sold out";
        } else {
          if (pricesDiffer && typeof p.price === "number") {
            priceSuffix = " \u00b7 " + formatMoney(p.price + (Number(delta) || 0));
          }
          if (!firstAvailableSelected) {
            firstAvailableSelected = true;
            selectedLabel = String(o.label || "");
            stateAttrs = " selected";
          }
        }
        return (
          '<option value="' +
          attrEsc(o.label) +
          '" data-delta="' +
          delta +
          '"' +
          stateAttrs +
          ">" +
          attrEsc(o.label) +
          priceSuffix +
          "</option>"
        );
      })
      .join("");
    var selectId = "variant-select-" + attrEsc(p.id);
    return (
      '<label class="variant-select-wrap" for="' +
      selectId +
      '">' +
      /* Visible, not sr-only -- a bare unlabeled <select> made it easy
         for a sighted shopper to add to cart without ever noticing a
         Size/Scent/Blend choice existed at all. aria-label stays on the
         <select> itself since it's more specific ("Size for Tank Top")
         than the short visible caption alone would convey out of context. */
      '<span class="variant-select-label">' +
      attrEsc(p.variants.name) +
      "</span>" +
      /* aria-label carries both the variant name and the product name, so no
         single English phrase matches every product's version of it --
         tpl.variantFor fills it in, and re-translates {variant} for free
         since "Size"/"Scent"/"Blend"/"Amount" are themselves ordinary
         dictionary phrases (see renderTemplate() in translator.js). */
      '<select class="variant-select" id="' +
      selectId +
      '" name="variant" data-base-price="' +
      p.price +
      '" data-i18n-tpl-aria-label="tpl.variantFor" data-i18n-vars="' +
      i18nVarsAttr({ variant: p.variants.name, product: p.name }) +
      '" aria-label="' +
      attrEsc(p.variants.name) +
      " for " +
      attrEsc(p.name) +
      '">' +
      options +
      "</select>" +
      /* A closed <select> shows one line and clips the rest: the keychain's
         "Black Lava & Pink Himalayan Salt (Protection + Self Love)" read
         "Black Lava & Pink Himalayan Sa" on a phone. Options that long get
         the chosen one spelled out under the control (syncVariantSelection
         keeps it current). aria-hidden: the select already announces it. */
      (longestLabel > VARIANT_LABEL_MIRROR_CHARS
        ? '<span class="variant-selected-full" aria-hidden="true">' +
          attrEsc(selectedLabel) +
          "</span>"
        : "") +
      "</label>"
    );
  }
  var VARIANT_LABEL_MIRROR_CHARS = 20;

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
    var attr = typeof btn.getAttribute === "function" ? btn.getAttribute("data-variant") : "";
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
          hadLegacyStrings = parsed.some(function (x) {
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
    var exists = list.some(function (e) {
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
      if (typeof window.plausible === "function") {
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
      .map(function (it) {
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
    var prevList = getWishlist().map(function (entry) {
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
    wishStatusMessage = "Restored your saved list.";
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
    sharedWishlist = sharedWishlist.filter(function (entry) {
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
    wishStatusMessage = p ? "Saved " + p.name + " to your list." : "Saved item to your list.";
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
      var base =
        toggle.getAttribute("data-base-aria-label") ||
        toggle.getAttribute("aria-label") ||
        "Open your saved items";
      if (!toggle.getAttribute("data-base-aria-label")) {
        toggle.setAttribute("data-base-aria-label", base);
      }
      toggle.setAttribute("aria-label", count > 0 ? base + ", " + count : base);
    }
  }

  /* Cross-tab state synchronization for Wishlist, Recently Viewed & Theme */
  window.addEventListener("storage", function (e) {
    if (e.key === WISH_KEY) {
      wishCache = null;
      wishSet = null;
      getWishlist();
      updateWishBadge();
      renderWishDrawer();
      syncWishButtons();
    } else if (e.key === RECENTLY_VIEWED_KEY) {
      recentlyViewedCache = null;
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
      '<button class="btn btn-primary btn-block" type="button" data-yl-cart-open data-i18n="wish.viewCartCheckout">' +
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
      if (typeof wishShareInput.focus === "function") wishShareInput.focus();
      if (typeof wishShareInput.select === "function") wishShareInput.select();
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
      if (wishShareStatus)
        wishShareStatus.textContent = "Copy the link below to share your wishlist.";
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
    }
    syncWishDrawerChrome();
    document.addEventListener("yl-language-changed", syncWishDrawerChrome);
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
          var ok = false;
          try {
            ok = !!(typeof document.execCommand === "function" && document.execCommand("copy"));
          } catch {
            /* ignore */
          }
          if (ok) markCopied();
          else if (wishShareStatus) {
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

  function trapDialogTabFocus(e, container) {
    if (!e || e.key !== "Tab" || !container || typeof container.querySelectorAll !== "function") {
      return;
    }
    var allFocusables = Array.from(container.querySelectorAll(DIALOG_FOCUSABLE_SELECTOR));
    var focusables = allFocusables.filter(function (el) {
      if (!el) return false;
      if (el.disabled || (typeof el.hasAttribute === "function" && el.hasAttribute("disabled"))) {
        return false;
      }
      if (
        el.tagName === "INPUT" &&
        (el.type === "hidden" ||
          (typeof el.getAttribute === "function" && el.getAttribute("type") === "hidden"))
      ) {
        return false;
      }
      if (
        el.hidden ||
        (typeof el.hasAttribute === "function" && el.hasAttribute("hidden")) ||
        (typeof el.getAttribute === "function" && el.getAttribute("aria-hidden") === "true")
      ) {
        return false;
      }
      if (
        (typeof el.tabIndex === "number" && el.tabIndex < 0) ||
        (typeof el.getAttribute === "function" && el.getAttribute("tabindex") === "-1")
      ) {
        return false;
      }
      if (
        typeof el.closest === "function" &&
        el.closest("[hidden], [style*='display: none'], .is-hidden")
      ) {
        return false;
      }
      return true;
    });
    if (focusables.length === 0) {
      e.preventDefault();
      return;
    }
    var first = focusables[0];
    var last = focusables[focusables.length - 1];

    if (focusables.length === 1) {
      e.preventDefault();
      first.focus();
      return;
    }

    if (e.shiftKey) {
      if (document.activeElement === first || !focusables.includes(document.activeElement)) {
        e.preventDefault();
        last.focus();
      }
    } else {
      if (document.activeElement === last || !focusables.includes(document.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  document.addEventListener("keydown", function (e) {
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
    var body = document.body;
    var kids = body && body.children ? body.children : null;
    if (!kids || typeof kids.length !== "number") return;
    var drawer = document.getElementById("wishDrawer");
    var backdrop = document.getElementById("wishBackdrop");
    Array.from(kids).forEach(function (el) {
      if (!el || typeof el.setAttribute !== "function") return;
      if (el === drawer || el === backdrop) return;
      var tag = el.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "LINK" || tag === "TEMPLATE") return;
      if (on) {
        if (!el.hasAttribute("inert")) {
          el.setAttribute("inert", "");
          el.setAttribute("data-wish-inert", "1");
        }
      } else if (el.getAttribute("data-wish-inert") === "1") {
        el.removeAttribute("inert");
        el.removeAttribute("data-wish-inert");
      }
    });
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
    var unavailMsg = function (prefix) {
      return (
        (prefix || "") +
        u +
        (u === 1 ? " item in this link is" : " items in this link are") +
        " no longer available."
      );
    };
    if (!sharedCount) {
      if (u > 0) return unavailMsg(u > 1 ? "All " : "");
      return meta.emptyInvalid ? "The items in this shared link are no longer available." : "";
    }
    var parts = [];
    if (u > 0) parts.push(unavailMsg(""));
    if (d > 0) {
      parts.push(
        d +
          (d === 1 ? " item\u2019s option was" : " items\u2019 options were") +
          " unavailable and defaulted to the standard option."
      );
    }
    return parts.join(" ");
  }

  function resolveWishItems(entries, pMap) {
    return entries
      .map(function (entry) {
        var product = pMap.get(entry.id);
        return product ? { product: product, variantLabel: entry.variantLabel || "" } : null;
      })
      .filter(Boolean);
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
      ? '<button class="wish-text-btn wish-save-one" type="button" aria-label="Save ' +
        attrEsc(itemLabel) +
        ' to saved items" data-id="' +
        attrEsc(p.id) +
        '" data-variant="' +
        attrEsc(v) +
        '">Save</button>'
      : '<button class="wish-remove" type="button" aria-label="Remove ' +
        attrEsc(itemLabel) +
        ' from saved items" data-id="' +
        attrEsc(p.id) +
        '" data-variant="' +
        attrEsc(v) +
        '">Remove</button>';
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
    var noticeText = buildSharedWishlistNotice(sharedItems.length, sharedWishlistMeta);
    var hasSharedSection = !!(sharedItems.length || noticeText);
    var hasUndoBar = !!wishUndoState;

    if (!items.length && !hasSharedSection && !hasUndoBar) {
      if (foot) foot.hidden = true;
      var loc = typeof window !== "undefined" && window.location;
      var onShop = !!(
        loc &&
        typeof loc.pathname === "string" &&
        /\/shop\.html$/.test(loc.pathname)
      );
      body.innerHTML =
        (wishStatusMessage
          ? '<p class="wish-status-note muted" role="status" aria-live="polite">' +
            attrEsc(wishStatusMessage) +
            "</p>"
          : "") +
        '<div class="wish-empty"><span class="glyph" aria-hidden="true"><svg class="yl-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg></span><p>Nothing saved yet. Tap the heart on anything in the shop to keep it here.</p>' +
        (onShop
          ? ""
          : '<a class="btn btn-outline btn-sm wish-empty-cta" href="/shop.html">Browse shop</a>') +
        "</div>";
      return;
    }

    if (foot) foot.hidden = !items.length;
    var html = "";
    if (hasSharedSection) {
      var sharedHeading = sharedItems.length
        ? "Shared With You (" +
          sharedItems.length +
          " " +
          (sharedItems.length === 1 ? "item" : "items") +
          ")"
        : "Shared With You";
      html +=
        '<section class="wish-shared-card" aria-labelledby="wishSharedHeading">' +
        '<div class="wish-shared-head">' +
        '<h4 class="wish-shared-title" id="wishSharedHeading">' +
        attrEsc(sharedHeading) +
        "</h4>" +
        '<div class="wish-shared-actions">' +
        (sharedItems.length
          ? '<button class="btn btn-primary btn-sm wish-save-all" type="button">Save All to My List</button>'
          : "") +
        '<button class="wish-text-btn wish-dismiss" type="button">Dismiss</button>' +
        "</div></div>" +
        (noticeText
          ? '<p class="wish-notice" role="status" aria-live="polite">' +
            attrEsc(noticeText) +
            "</p>"
          : "") +
        (sharedItems.length
          ? '<div class="wish-shared-list">' +
            sharedItems
              .map(function (item) {
                return wishItemHTML(item, true);
              })
              .join("") +
            "</div>"
          : "") +
        "</section>" +
        '<hr class="wish-divider">';
    }
    if (hasUndoBar) {
      var undoText =
        wishUndoState.addedCount > 0
          ? "Saved " +
            wishUndoState.addedCount +
            " shared " +
            (wishUndoState.addedCount === 1 ? "item" : "items") +
            " to your list."
          : "All shared items were already in your list.";
      html +=
        '<div class="wish-undo-bar" role="status" aria-live="polite">' +
        "<span>" +
        attrEsc(undoText) +
        "</span>" +
        '<button class="wish-text-btn wish-undo" type="button">Undo</button>' +
        "</div>";
    } else if (wishStatusMessage) {
      html +=
        '<p class="wish-status-note muted" role="status" aria-live="polite">' +
        attrEsc(wishStatusMessage) +
        "</p>";
    }

    if (hasSharedSection || hasUndoBar) {
      html +=
        '<section class="wish-saved-section" aria-labelledby="wishSavedHeading">' +
        '<h4 class="wish-section-label" id="wishSavedHeading">Your Saved Items (' +
        items.length +
        ")</h4>" +
        (items.length
          ? items
              .map(function (item) {
                return wishItemHTML(item, false);
              })
              .join("")
          : '<p class="wish-saved-empty muted">No personal items saved yet.</p>') +
        "</section>";
    } else {
      html += items
        .map(function (item) {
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
  document.addEventListener("click", function (e) {
    var btn = e.target.closest(".wish-btn");
    var removeBtn = e.target.closest(".wish-remove");
    var saveAllBtn = e.target.closest(".wish-save-all");
    var undoBtn = e.target.closest(".wish-undo");
    var dismissBtn = e.target.closest(".wish-dismiss");
    var saveOneBtn = e.target.closest(".wish-save-one");
    if (btn) {
      e.preventDefault();
      toggleWish(btn.getAttribute("data-id"), getActiveVariantForWishBtn(btn));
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
        ? Array.prototype.slice.call(bodyOne.querySelectorAll(".wish-save-one")).indexOf(saveOneBtn)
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
    var dialog = document.createElement("dialog");
    dialog.id = "imageLightboxModal";
    dialog.className = "lightbox-modal";
    /* Without a name a screen reader announces this as just "dialog" -- the
       other two dialogs on the page both carry aria-labelledby, this one was
       missed. */
    dialog.setAttribute("aria-label", "Product photo viewer");
    dialog.setAttribute("closedby", "any");
    dialog.innerHTML =
      '<div class="lightbox-toolbar">' +
      '  <button type="button" class="pdp-zoom-btn" id="lightboxZoomBtn" aria-pressed="false" aria-label="Zoom image">' +
      '    <svg class="yl-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>' +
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
      '<div class="lightbox-ritual-wrap" id="lightboxRitualWrap"></div>' +
      '<div class="sr-only" id="lightboxStatus" aria-live="polite" aria-atomic="true"></div>';
    document.body.appendChild(dialog);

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
    var ritualWrap = dialog.querySelector("#lightboxRitualWrap");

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
        zoomBtn.setAttribute("aria-label", isZoomed ? "Reset image zoom" : "Zoom image");
        zoomBtn.classList.toggle("is-active", isZoomed);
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
      dots.forEach(function (dot, i) {
        dot.classList.toggle("active", i === currentIndex);
      });
    }

    if (zoomBtn) {
      zoomBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        setZoom(!isZoomed);
      });
    }

    if (stageEl) {
      stageEl.addEventListener("dblclick", function (e) {
        e.stopPropagation();
        setZoom(!isZoomed, e.clientX, e.clientY);
      });
      stageEl.addEventListener("pointermove", function (e) {
        if (!isZoomed) return;
        updateZoomOrigin(e.clientX, e.clientY);
      });
      stageEl.addEventListener(
        "touchend",
        function (e) {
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
    });

    dialog.querySelector(".lightbox-close").addEventListener("click", function () {
      setZoom(false);
      dialog.close();
    });

    dialog.querySelector(".lightbox-prev").addEventListener("click", function (e) {
      e.stopPropagation();
      showImage(currentIndex - 1);
    });

    dialog.querySelector(".lightbox-next").addEventListener("click", function (e) {
      e.stopPropagation();
      showImage(currentIndex + 1);
    });

    // Close when clicking the backdrop
    dialog.addEventListener("click", function (e) {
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
    dialog.addEventListener("keydown", function (e) {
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

    window.openLightbox = function (images, startSrc, productId, alts) {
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
            window.YL_SEARCH_INDEX.products.find(function (p) {
              return p && p.id === productId;
            }) || null;
        }
      }
      // Nothing to enlarge: opening an empty viewer shows the reader a blank
      // modal they then have to dismiss.
      if (!currentImages.length) return;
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
          dot.addEventListener("click", function (e) {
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

      if (ritualWrap) {
        if (productId) {
          var pMap = getProductMap();
          var prod = pMap ? pMap.get(productId) : null;
          if (!prod && window.YL_SEARCH_INDEX && Array.isArray(window.YL_SEARCH_INDEX.products)) {
            prod = window.YL_SEARCH_INDEX.products.find(function (p) {
              return p && p.id === productId;
            });
          }
          if (prod && Array.isArray(prod.pairsWith) && prod.pairsWith.length) {
            ritualWrap.innerHTML = renderModalRitualHtml(prod, pMap);
            ritualWrap.style.display = "block";
            var modalRitualSec = ritualWrap.querySelector("#modalRitualSection");
            if (modalRitualSec) {
              initPdpRitualSection(modalRitualSec);
            }
          } else {
            ritualWrap.innerHTML = "";
            ritualWrap.style.display = "none";
          }
        } else {
          ritualWrap.innerHTML = "";
          ritualWrap.style.display = "none";
        }
      }

      showImage(startIdx);
      dialog.showModal();
    };
  })();

  /* ---------- Shop-card photo gallery: dot clicks ----------
     Delegated so it works for cards rendered now, later (re-filtered/
     re-sorted), or added by any future page -- no per-card listener
     bookkeeping needed. */
  document.addEventListener("click", function (e) {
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
    gallery.querySelectorAll(".card-gallery-slide").forEach(function (slide) {
      slide.classList.toggle("active", slide.getAttribute("data-idx") === idx);
    });
    gallery.querySelectorAll(".card-gallery-dot").forEach(function (d) {
      var active = d === dot;
      d.classList.toggle("active", active);
      d.setAttribute("aria-pressed", active ? "true" : "false");
      /* Roving tabindex: the pressed dot is the strip's one tab stop. */
      d.setAttribute("tabindex", active ? "0" : "-1");
    });
  });

  /* The box builder and the quiz are in assets/js/shop-tools.js, which only
     shop.html loads (before this file): no other page has their markup. */
  var shopTools = (function () {
    var make = window.YL_SHOP_TOOLS;
    if (!make && typeof module !== "undefined" && module.exports && typeof require === "function") {
      make = require("./shop-tools.js");
    }
    if (typeof make !== "function") return null;
    return make({
      attrEsc: attrEsc,
      cssAttrEsc: cssAttrEsc,
      i18nVarsAttr: i18nVarsAttr,
      formatMoney: formatMoney,
      pictureHTML: pictureHTML,
      wireReveal: wireReveal,
      rootAbsLink: rootAbsLink,
      pricePrefixFrom: pricePrefixFrom,
      priceFromHTML: priceFromHTML,
      getProductMap: getProductMap,
      bundlePriceFor: bundlePriceFor,
      getLoyaltyConfig: getLoyaltyConfig,
      quizParamName: quizParamName,
      onStockChange: function (listener) {
        stockListeners.push(listener);
      }
    });
  })();
  if (shopTools) shopTools.initCustomBox();

  /* ---------- Restock / Launch Alert Modal Controller ---------- */
  function openRestockModal(productId, state, variant) {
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

    var prodIdInput = byId("restockProductId");
    var prodNameInput = byId("restockProductNameInput");
    var variantInput = byId("restockVariantInput");
    var nameHeading = byId("restockProductName");
    var badge = byId("restockProductBadge");
    var img = byId("restockProductImg");

    var productName = p ? p.name : productId;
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
      if (p && p.image) {
        img.src = rootAbsImage(p.image);
        img.alt = p.name;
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
    new FormData(state.form).forEach(function (value, key) {
      restockPayload[key] = typeof value === "string" ? value : "";
    });
    var restockToken = restockPayload["cf-turnstile-response"]
      ? Promise.resolve(restockPayload["cf-turnstile-response"])
      : waitForFormTurnstile(state.form);
    restockToken
      .then(function (restockTs) {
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
      .catch(function () {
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
    document.addEventListener("click", function (e) {
      var toggle = e.target.closest(".yl-notify-toggle");
      if (toggle) {
        e.preventDefault();
        var productId = toggle.getAttribute("data-notify-for");
        var variant = toggle.getAttribute("data-notify-variant") || "";
        if (productId) openRestockModal(productId, state, variant);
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

    state.modal.addEventListener("click", function (e) {
      if (e.target === state.modal) {
        closeRestockModal(state);
      }
    });

    state.modal.addEventListener("keydown", function (e) {
      handleRestockModalKeydown(e, state);
    });

    if (state.form) {
      state.form.addEventListener("submit", function (e) {
        handleRestockFormSubmit(e, state);
      });
    }
  }

  function initRestockAlertModal() {
    var modal = byId("restock-alert-modal");
    if (!modal) return;

    var state = {
      modal: modal,
      lastFocusedElement: null,
      form: byId("restockAlertForm"),
      emailInput: byId("restock-email-input"),
      errorSpan: byId("restockEmailError"),
      successMsg: byId("restockSuccessMessage"),
      submitBtn: byId("restockSubmitBtn")
    };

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
    var dot = e.target && e.target.closest ? e.target.closest(".card-gallery-dot") : null;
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
  document.addEventListener("mouseover", function (e) {
    var dot = e.target.closest(".card-gallery-dot");
    if (dot) prefetchGallerySlide(dot);
  });
  document.addEventListener("focusin", function (e) {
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
  document.addEventListener("change", function (e) {
    var select = e.target.closest(".variant-select");
    if (!select) return;
    syncVariantSelection(select);
  });

  function isDisabledOption(opt) {
    return !!opt && (opt.disabled || opt.getAttribute("aria-disabled") === "true");
  }

  /* Puts a <select> back on the option its card's Add button will actually
     add (the first available one if the button carries none), so what the
     shopper sees selected is what the cart gets. Setting selectedIndex fires
     no change event, so this cannot loop back into the handler. */
  function restoreVariantSelection(select) {
    var card = typeof select.closest === "function" ? select.closest(".card") : null;
    var addBtn = card ? card.querySelector(".yl-add-item") : null;
    var carried = addBtn ? addBtn.getAttribute("data-item-custom1-value") : null;
    var opts = select.options || [];
    var firstAvailable = -1;
    for (var i = 0; i < opts.length; i++) {
      if (isDisabledOption(opts[i])) continue;
      if (carried !== null && opts[i].value === carried) {
        select.selectedIndex = i;
        return;
      }
      if (firstAvailable === -1) firstAvailable = i;
    }
    if (firstAvailable !== -1) select.selectedIndex = firstAvailable;
  }

  /**
   * Applies the option a variant <select> now shows to its card: visible
   * price, loyalty points, the Add button's variant, and the multi-buy badge.
   * @param {!Element} select A `.variant-select` inside a product card.
   */
  function syncVariantSelection(select) {
    var opt = select.options[select.selectedIndex];
    if (!opt) return;
    /* A sold-out size is rendered `disabled`, so a mouse or keyboard user
       cannot choose it -- but script can (`select.value = "S"`), and this
       handler is what copies the choice onto the Add button's
       data-item-custom1-value. Without this guard that path put a sold-out
       variant in the cart (live audit, 2026-09-16). The options list the
       button advertises already omits it; this makes the two agree. Just
       returning left the select SHOWING the sold-out size while the button
       still added the previous one, so the select is put back as well. */
    if (isDisabledOption(opt)) {
      restoreVariantSelection(select);
      return;
    }
    var delta = parseFloat(opt.getAttribute("data-delta")) || 0;
    var basePrice = parseFloat(select.getAttribute("data-base-price")) || 0;
    var newPrice = basePrice + delta;
    var card = select.closest(".card");
    if (!card) return;
    // Visible price only -- purely informational, shown to the shopper
    // before they click Add to Cart.
    var priceEl = card.querySelector(".card-foot .price");
    if (priceEl) priceEl.textContent = formatMoney(newPrice);
    var loyalty = getLoyaltyConfig();
    var pointsValEl = card.querySelector(".alt-points-badge .pts-val");
    if (pointsValEl) {
      pointsValEl.textContent = Math.floor(newPrice * loyalty.rate);
    } else {
      var pointsTag = card.querySelector(".alt-points-badge");
      if (pointsTag) {
        pointsTag.textContent =
          loyalty.emoji + " Earn " + Math.floor(newPrice * loyalty.rate) + " " + loyalty.name;
      }
    }
    var addBtn = card.querySelector(".yl-add-item");
    if (addBtn) {
      addBtn.setAttribute("data-item-custom1-value", opt.value);
    }
    var fullLabel = card.querySelector(".variant-selected-full");
    if (fullLabel) fullLabel.textContent = opt.value;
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
    window.addEventListener("appinstalled", function () {
      if (typeof window.plausible === "function") window.plausible("PWA Installed");
    });
  }

  /* A 404 is already a pageview, but a pageview does not say "this was a dead
     link" -- you would have to know 404.html's title to spot one. As its own
     event it can be a Goal, and the path plus the referrer Umami records
     alongside it is exactly what is needed to find the broken link. The path
     only: the query string is scrubbed before anything is sent. */
  if (document.body && document.body.getAttribute("data-yl-page") === "404") {
    if (typeof window.plausible === "function") {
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
    var tags = (p.tags || []).filter(function (t) {
      return t !== "bestseller";
    });
    if (!tags.length) return "";
    return (
      '<div class="tag-pills">' +
      tags
        .map(function (t) {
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
      ((window.YL_PRODUCTS && window.YL_PRODUCTS.products) || []).some(function (p) {
        return p && (" " + medicalTokens(p.name).join(" ") + " ").indexOf(asName) !== -1;
      })
    ) {
      return null;
    }

    var covered = new Array(tokens.length);
    var found = [];
    list.forEach(function (term) {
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
        if (found.indexOf(term) === -1) found.push(term);
        for (var k = 0; k < needle.length; k++) covered[i + k] = true;
      }
    });
    if (!found.length) return null;

    var remaining = tokens.filter(function (_t, i) {
      return !covered[i];
    });

    var shelf = null;
    MEDICAL_QUERY_SHELVES.forEach(function (candidate) {
      if (shelf) return;
      var match = candidate.terms.some(function (term) {
        return found.indexOf(term) !== -1;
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
      if (featuredGrid)
        renderCards(featuredGrid, pickFeatured(data.products), { eagerFirst: false });
      if (notFoundPopularGrid)
        renderNotFoundPopular(notFoundPopularGrid, notFoundPopularSection, data);
      if (shopGrid) {
        if (filterRow) {
          buildFilters(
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
      handlePickupMarketDeepLink();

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
        return a.name.localeCompare(b.name);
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
    arr.forEach(function (p) {
      (p && p.comingSoon ? later : buyable).push(p);
    });
    return buyable.concat(later);
  }

  function pickFeatured(products) {
    if (!Array.isArray(products)) return [];
    return products.filter(function (p) {
      return p.featured === true;
    });
  }

  function pickNotFoundPopular(products, limit) {
    if (!Array.isArray(products)) return [];
    var max = typeof limit === "number" ? limit : 3;
    var available = products.filter(function (p) {
      return p && !p.comingSoon && !isSoldOutProduct(p);
    });
    var bestsellers = available.filter(function (p) {
      return (
        p.bestseller === true || (Array.isArray(p.tags) && p.tags.indexOf("bestseller") !== -1)
      );
    });
    var featured = available.filter(function (p) {
      return p.featured === true && bestsellers.indexOf(p) === -1;
    });
    var rest = available.filter(function (p) {
      return bestsellers.indexOf(p) === -1 && featured.indexOf(p) === -1;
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
  function bundleVariantMembers(bundle, productsById) {
    if (!bundle || !Array.isArray(bundle.productIds)) return [];
    var pMap = getProductMap();
    var isMap = productsById && typeof productsById.get === "function";
    var members = [];
    bundle.productIds.forEach(function (id) {
      var p = isMap
        ? productsById.get(id)
        : productsById && productsById[id]
          ? productsById[id]
          : pMap.get(id);
      if (!p || !p.variants || !Array.isArray(p.variants.options) || !p.variants.options.length) {
        return;
      }
      members.push({
        productId: id,
        product: p,
        variantName: p.variants.name || "Option",
        options: p.variants.options
      });
    });
    return members;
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
  function bundleVariantSelectId(bundleId, productId) {
    return "bundle-variant-" + bundleId + "-" + productId;
  }

  function bundleVariantPickerHTML(bundle, members) {
    if (!members.length) return "";
    var fields = members
      .map(function (m) {
        var selectId = bundleVariantSelectId(bundle.id, m.productId);
        var options = m.options
          .map(function (o) {
            var delta = Number(o.priceDelta) || 0;
            var suffix = o.soldOut ? " \u2014 sold out" : "";
            return (
              '<option value="' +
              attrEsc(o.label) +
              '" data-delta="' +
              delta +
              '"' +
              (o.soldOut ? " disabled" : "") +
              ">" +
              attrEsc(o.label + suffix) +
              "</option>"
            );
          })
          .join("");
        return (
          '<div class="bundle-variant-field">' +
          /* "Sleep Salve \u2014 Size": the product name varies per bundle member,
             so it needs tpl.bundleVariantLabel (see translator.js's file
             header) -- {variant} is re-translated for free since
             "Size"/"Scent"/"Blend" are ordinary dictionary phrases too. */
          '<label class="bundle-variant-label" for="' +
          attrEsc(selectId) +
          '" data-i18n-tpl="tpl.bundleVariantLabel" data-i18n-vars="' +
          i18nVarsAttr({ product: m.product.name, variant: m.variantName }) +
          '">' +
          attrEsc(m.product.name) +
          " \u2014 " +
          attrEsc(m.variantName) +
          "</label>" +
          '<select class="bundle-variant-select" id="' +
          attrEsc(selectId) +
          '" data-product-id="' +
          attrEsc(m.productId) +
          '" data-variant-name="' +
          attrEsc(m.variantName) +
          '" required aria-required="true">' +
          '<option value="">Choose ' +
          attrEsc(m.variantName.toLowerCase()) +
          "\u2026</option>" +
          options +
          "</select>" +
          "</div>"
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
    if (!b || !Array.isArray(b.productIds)) return false;
    var scents = [];
    b.productIds.forEach(function (id) {
      var p = pMap && typeof pMap.get === "function" ? pMap.get(id) : null;
      var sc = p && typeof p.scent === "string" ? p.scent.trim() : "";
      if (sc) scents.push(sc);
    });
    if (!scents.length) return false;
    if (scent === "Unscented") {
      return scents.every(function (sc) {
        return sc === "Unscented";
      });
    }
    return scents.indexOf(scent) !== -1;
  }

  function matchList(arr, req, negate) {
    if (!req || !req.length) return true;
    var list = arr || [];
    return negate
      ? !req.some(function (v) {
          return list.indexOf(v) !== -1;
        })
      : req.every(function (v) {
          return list.indexOf(v) !== -1;
        });
  }

  function bundleMatchesAttributes(b, tags, excl, pMap) {
    if ((!tags || !tags.length) && (!excl || !excl.length)) return true;
    if (!b || !Array.isArray(b.productIds)) return false;
    var members = b.productIds
      .map(function (id) {
        return pMap && pMap.get ? pMap.get(id) : null;
      })
      .filter(Boolean);
    if (tags && tags.length) {
      var topical = members.filter(function (p) {
        return p.category !== "apparel" && p.category !== "gift-cards" && p.category !== "potions";
      });
      if (
        !topical.length ||
        !topical.every(function (p) {
          return matchList(p.tags, tags);
        })
      )
        return false;
    }
    return (
      !excl ||
      !excl.length ||
      members.every(function (p) {
        return matchList(p.allergens, excl, 1);
      })
    );
  }

  function filterBundlesList(bundles, pMap, q, concern, scent, tags, excl, expandedTokens) {
    var c = (concern || "all").trim();
    return (bundles || []).filter(function (b) {
      if (
        !bundleMembersAvailable(b, pMap) ||
        !bundleMatchesScent(b, scent, pMap) ||
        !bundleMatchesAttributes(b, tags, excl, pMap)
      )
        return false;
      if (c !== "all" && (!Array.isArray(b.concerns) || !b.concerns.includes(c))) return false;
      if (!q) return true;
      var haystack = (
        b.name +
        " " +
        b.blurb +
        " " +
        b.productIds
          .map(function (id) {
            var p = pMap.get(id);
            return p ? p.name : "";
          })
          .join(" ")
      ).toLowerCase();
      if (haystack.indexOf(q) !== -1) return true;
      if (!expandedTokens) return false;
      var hasToken = false;
      expandedTokens.forEach(function (tok) {
        if (haystack.indexOf(tok) !== -1) hasToken = true;
      });
      return hasToken;
    });
  }

  function bundlesHTML(bundles, productsById) {
    var pMap = getProductMap();
    var isMap = productsById && typeof productsById.get === "function";
    return bundles
      .map(function (b) {
        var items = b.productIds
          .map(function (id) {
            if (isMap) {
              return productsById.get(id);
            }
            return productsById && productsById[id] ? productsById[id] : pMap.get(id);
          })
          .filter(Boolean);
        if (items.length !== b.productIds.length) return ""; // a referenced product went missing -- skip rather than show a broken card
        var fullPrice = items.reduce(function (sum, p) {
          var original = p.originalPrice || p.price;
          return sum + original;
        }, 0);
        var bundlePrice = bundlePriceFor(b, fullPrice, 0);
        var members = bundleVariantMembers(b, productsById);
        var firstImage = items[0].image;
        var includesList = items
          .map(function (p) {
            return "<li>" + attrEsc(p.name) + "</li>";
          })
          .join("");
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
    var selects = card.querySelectorAll(".bundle-variant-select");
    var chosen = {};
    var missing = null;
    var deltaSum = 0;
    Array.from(selects).forEach(function (sel) {
      var val = sel.value;
      if (!val) {
        if (!missing) missing = sel;
        return;
      }
      chosen[sel.getAttribute("data-product-id")] = val;
      var opt = sel.options[sel.selectedIndex];
      deltaSum += (opt && Number(opt.getAttribute("data-delta"))) || 0;
    });
    return { chosen: chosen, missing: missing, deltaSum: deltaSum, total: selects.length };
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

  document.addEventListener("change", function (e) {
    var sel = e.target && e.target.closest ? e.target.closest(".bundle-variant-select") : null;
    if (!sel) return;
    var card = sel.closest(".bundle-card");
    if (!card) return;
    refreshBundleCardPrice(card);
    var err = card.querySelector(".bundle-variant-error");
    if (err && sel.value) {
      err.textContent = "";
      err.hidden = true;
    }
  });

  document.addEventListener("click", function (e) {
    var btn = e.target && e.target.closest ? e.target.closest(".bundle-add-btn") : null;
    if (!btn) return;
    var card = btn.closest(".bundle-card");
    if (!card) return;
    e.preventDefault();
    var sel = refreshBundleCardPrice(card);
    if (!sel) return;
    var err = card.querySelector(".bundle-variant-error");
    if (sel.missing) {
      /* Refuse the add and say which choice is outstanding, rather than
         disabling a button with no explanation. role="alert" on the notice
         means a screen reader hears it without moving focus off the set. */
      var field = sel.missing.closest(".bundle-variant-field");
      var label = field ? field.querySelector(".bundle-variant-label") : null;
      if (err) {
        err.textContent =
          "Choose " + (label ? label.textContent : "an option") + " before adding this set.";
        err.hidden = false;
      }
      sel.missing.focus();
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

  function renderBundles(data, query, concern, scent, tags, excludeAllergens) {
    var bundlesList = byId("bundlesList");
    var bundlesSection = qs(".bundles-section");
    if (!bundlesList) return;
    if (!data.bundles || !data.bundles.length) {
      bundlesList.innerHTML = "";
      if (bundlesSection) bundlesSection.style.display = "none";
      return;
    }
    var pMap = getProductMap();
    var filteredBundles = filterBundlesList(
      data.bundles,
      pMap,
      (query || "").trim().toLowerCase(),
      concern,
      scent,
      tags,
      excludeAllergens
    );

    if (!filteredBundles.length) {
      bundlesList.innerHTML = "";
      if (bundlesSection) bundlesSection.style.display = "none";
      return;
    }
    if (bundlesSection) bundlesSection.style.display = "";
    bundlesList.innerHTML = bundlesHTML(filteredBundles, pMap);
    wireReveal(bundlesList);
  }

  /* Only rendered for products carrying real per-listing Etsy review data
     (products-data.js's p.rating, kept in sync by scripts/apply-etsy-
     snapshot.js) -- never a fabricated or shop-wide number. Visual stars
     are aria-hidden with a proper sr-only equivalent, same pattern used
     for the testimonial stars on index.html and the shop-page trust line.

     Threshold used to be 3+ reviews, which hid the star row on most of the
     catalog (a 1-2 review product showed nothing at all despite having real
     Etsy history to draw on -- see docs/research-2026-09-01/research-K-
     reviews-ugc.md §3/§5: the steep conversion lift is 0->a few reviews,
     not 12->32, so hiding social proof at exactly the volume this shop
     actually has was the wrong call). Now shows from 1 review, with the
     count spelled out ("5.0 · 1 review") so a single review never reads as
     a shop-wide average. */
  function ratingHTML(p) {
    if (!p.rating || !(p.rating.count >= 1)) return "";
    var full = Math.max(0, Math.min(5, Math.round(p.rating.value)));
    var stars = "";
    for (var i = 0; i < 5; i++) stars += i < full ? "★" : "☆";
    var reviewWord = p.rating.count === 1 ? "review" : "reviews";
    var valueText = p.rating.value.toFixed(1);
    var plural = p.rating.count === 1 ? "One" : "Other";
    var ratingVars = i18nVarsAttr({ value: valueText, count: p.rating.count });
    return (
      '<div class="card-rating">' +
      '<span aria-hidden="true">' +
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
    var items = p.ingredients
      .map(function (i) {
        return "<li>" + attrEsc(i) + "</li>";
      })
      .join("");
    var note = p.ingredientsNote
      ? '<p class="ingredients-note">' + attrEsc(p.ingredientsNote) + "</p>"
      : "";
    return (
      '<details class="card-ingredients">' +
      "<summary>" +
      attrEsc(label) +
      "</summary>" +
      "<ul>" +
      items +
      "</ul>" +
      note +
      '<p class="ingredients-caveat">Have a sensitivity or allergy? Double-check this list before use, and message us with any questions.</p>' +
      "</details>"
    );
  }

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
    var zapIcon =
      '<svg class="yl-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>';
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

  function cardHTML(p, opts) {
    opts = opts || {};
    var loyalty = getLoyaltyConfig();
    var shownPrice = cardDisplayPrice(p);
    var defaultOpt = cardDefaultOption(p);
    var unavailable = !!p.comingSoon || isSoldOutProduct(p);
    var pointsBadgeHTML = loyalty.enabled
      ? '<span class="alt-points-badge">' +
        attrEsc(loyalty.emoji) +
        ' Earn <span class="pts-val">' +
        Math.floor(shownPrice * loyalty.rate) +
        "</span> " +
        attrEsc(loyalty.name) +
        "</span>"
      : "";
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
    if (p.id !== "yallternative-gift-card") {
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
        (comparing
          ? "Remove " + attrEsc(p.name) + " from comparison"
          : "Compare " + attrEsc(p.name)) +
        '">' +
        '<svg class="yl-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>' +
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
      cardGalleryHTML(p, { eager: !!opts.eager }) +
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
        '  <span style="display: flex; justify-content: center; margin-bottom: 0.75rem;"><svg class="yl-icon" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color: var(--whiskey);"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line><line x1="8" y1="11" x2="14" y2="11"></line></svg></span>' +
        '  <h3 style="font-family: var(--font-display); margin-bottom: 0.5rem; color: var(--whiskey);">No Apothecary Items Found</h3>' +
        '  <p style="color: var(--paper-dim); max-width: 420px; margin: 0 auto 1.25rem; font-size: 0.9rem;">We couldn\'t find any salves, soaks, or goods matching your search or active filter.</p>' +
        '  <button type="button" class="btn btn-outline btn-sm" id="resetFiltersBtn">Reset Filters & Search</button>' +
        "</div>";
      var resetBtn = container.querySelector("#resetFiltersBtn");
      if (resetBtn) {
        resetBtn.addEventListener("click", function () {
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
      .map(function (p, i) {
        return cardHTML(p, { eager: eagerFirst && i < EAGER_CARD_COUNT });
      })
      .join("");
    wireReveal(container, eagerFirst);
  }

  function directStaticCards(container) {
    if (!container || typeof container.querySelectorAll !== "function") return [];
    return Array.from(container.querySelectorAll("article.card[data-id]")).filter(function (el) {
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

  function hydrateStaticCards(container, products) {
    var cards = directStaticCards(container);
    var loyalty = getLoyaltyConfig();
    var compareIds = getCompareIds();
    for (var i = 0; i < products.length; i++) {
      var p = products[i];
      var card = cards[i];
      if (!card) continue;
      var cBtn = card.querySelector(".card-compare-btn");
      if (cBtn) {
        var cmp = compareIds.indexOf(p.id) !== -1;
        cBtn.classList.toggle("is-comparing", cmp);
        cBtn.setAttribute("aria-pressed", cmp ? "true" : "false");
        cBtn.setAttribute(
          "aria-label",
          cmp ? "Remove " + p.name + " from comparison" : "Compare " + p.name
        );
        var cSpan = cBtn.querySelector("span");
        if (cSpan) cSpan.textContent = cmp ? "Comparing" : "Compare";
      }
      var foot = card.querySelector(".card-foot");
      if (foot) {
        var metaHtml =
          getDispatchBadgeHTML(p) +
          (loyalty.enabled
            ? '<span class="alt-points-badge">' +
              attrEsc(loyalty.emoji) +
              ' Earn <span class="pts-val">' +
              Math.floor(cardDisplayPrice(p) * loyalty.rate) +
              "</span> " +
              attrEsc(loyalty.name) +
              "</span>"
            : "");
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
    wireReveal(container, true);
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
    if (srcs.length) window.openLightbox(srcs, startSrc, null, alts);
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

  /* The sentence shown under the input, and the promise the shop is making.
     workers/routes/market-alerts.js stores this EXACT string on every row as
     `consent_text`, so a subscriber's record always says what they were told
     -- CONSENT_TEXT there and this constant are asserted equal by
     scripts/worker-market-alerts.test.js. Change one, change the other. */
  var MARKET_ALERT_CONSENT = "One email the day before each market. Unsubscribe any time.";

  /* ---------- Events page: render from events-data.js ---------- */
  var upcomingEl = byId("upcomingEvents");
  var pastEl = byId("pastEvents");

  if (upcomingEl || pastEl) {
    var events = window.YL_EVENTS || { upcoming: [], past: [] };
    var rawUpcoming = events.upcoming || [];
    var rawPast = events.past || [];
    var todayStr = todayInEastern();

    var upcoming = [];
    var past = [];

    // Auto-promote upcoming events in the past to the past array
    rawUpcoming.forEach(function (ev) {
      // Multi-day events stay listed through their final day (endDate); the
      // countdown still targets the start date so it counts down to opening.
      var evCutoff = ev.endDate || ev.date;
      if ((evCutoff && evCutoff < todayStr) || eventIsOver(ev)) {
        past.push(ev);
      } else {
        upcoming.push(ev);
      }
    });

    rawPast.forEach(function (ev) {
      past.push(ev);
    });

    if (upcomingEl) {
      // Decorate-sort-undecorate: parse each date once (O(n)) instead of
      // allocating two Date objects on every comparison (O(n log n)).
      var sortedUpcoming = upcoming
        .map(function (ev) {
          return { ev: ev, t: new Date(ev.date).getTime() };
        })
        .sort(function (a, b) {
          return a.t - b.t;
        })
        .map(function (x) {
          return x.ev;
        });
      /* Workshops & classes get their own section (#upcomingWorkshops) when
         the page has one; markets stay in this grid. A calendar holding only
         workshops leaves this grid empty rather than saying no dates are
         booked right above one. */
      var workshopsEl = byId("upcomingWorkshops");
      var workshopList = workshopsEl
        ? sortedUpcoming.filter(function (ev) {
            return ev && ev.kind === "workshop";
          })
        : [];
      var marketList = workshopsEl
        ? sortedUpcoming.filter(function (ev) {
            return !(ev && ev.kind === "workshop");
          })
        : sortedUpcoming;
      if (workshopsEl) renderWorkshops(workshopsEl, workshopList);
      if (marketList.length) {
        upcomingEl.hidden = false;
        /* No `reveal` on above-the-fold upcoming market cards: #upcomingEvents
           already shows a loading skeleton until main.js runs, so arming a fade
           from opacity 0 here blinks the newly-rendered cards out on arrival
           (same rule as renderWorkshops and .event-empty below; caught by
           scripts/reveal-check.js). */
        upcomingEl.innerHTML = marketList
          .map(function (ev) {
            return eventCardHTML(ev, { noReveal: true });
          })
          .join("");
        wireEventShare(upcomingEl, marketList);
      } else if (workshopList.length) {
        upcomingEl.hidden = true;
        upcomingEl.innerHTML = "";
      } else {
        upcomingEl.hidden = false;
        /* No `reveal` here: this block only exists once main.js has run,
           and it lands on screen, so a fade-in from opacity 0 read as blank
           space for as long as the script took (scripts/reveal-check.js,
           events.html with an empty calendar). It appears as soon as it is
           inserted. */
        upcomingEl.innerHTML =
          '<div class="event-empty">' +
          '<h3 data-i18n="events.emptyTitle">Between Market Seasons</h3>' +
          '<p class="event-empty-copy" data-i18n="events.emptyBody">' +
          "No upcoming pop-ups are on the calendar yet. Every confirmed date lands on this page " +
          "first, and we can send you a quick note before the next one.</p>" +
          eventEmailCaptureHTML() +
          '<div class="event-empty-links">' +
          '<a class="event-empty-shop-link" href="shop.html" data-i18n="events.shopFullCollection">' +
          "Shop the full collection online</a>" +
          eventInviteOrganizerHTML() +
          "</div>" +
          "</div>";
        initMarketAlertForm(upcomingEl);
      }
      markReveal(upcomingEl);

      injectEventJsonLd(sortedUpcoming);
      scrollToLinkedEvent();
    }

    if (pastEl) {
      // Sort past events: most recent first
      // Decorate-sort-undecorate: parse each date once (O(n)) instead of
      // allocating two Date objects on every comparison (O(n log n)).
      var sortedPast = past
        .map(function (ev) {
          return { ev: ev, t: new Date(ev.date || "1970-01-01").getTime() };
        })
        .sort(function (a, b) {
          return b.t - a.t;
        })
        .map(function (x) {
          return x.ev;
        });

      function renderPastEventsCarousel() {
        // Slice to top 3 most recent appearances
        var displayPast = sortedPast.slice(0, 3);

        if (displayPast.length) {
          pastEl.innerHTML =
            '<div class="events-carousel-inner">' +
            displayPast
              .map(function (ev, index) {
                var cardHtml = eventCardHTML(ev, { past: true });
                if (index === 0) {
                  return cardHtml.replace(
                    'class="card event-card reveal"',
                    'class="card event-card active"'
                  );
                } else {
                  return cardHtml.replace(
                    'class="card event-card reveal"',
                    'class="card event-card"'
                  );
                }
              })
              .join("") +
            "</div>" +
            '<button type="button" class="carousel-arrow carousel-prev" aria-label="Previous appearance">&#8249;</button>' +
            '<button type="button" class="carousel-arrow carousel-next" aria-label="Next appearance">&#8250;</button>' +
            '<div class="carousel-dots">' +
            displayPast
              .map(function (_, i) {
                return (
                  '<button type="button" class="carousel-dot' +
                  (i === 0 ? " active" : "") +
                  '"' +
                  (i === 0 ? ' aria-current="true"' : "") +
                  ' aria-label="Go to slide ' +
                  (i + 1) +
                  '" data-i18n-tpl-aria-label="tpl.goToSlide"' +
                  i18nVarsAttr({ n: i + 1 }) +
                  ' data-index="' +
                  i +
                  '"></button>'
                );
              })
              .join("") +
            '<button type="button" class="carousel-pause" aria-pressed="false" aria-label="Pause slide rotation">&#10074;&#10074;</button>' +
            "</div>";

          if (sortedPast.length > 3) {
            var btnContainer = document.createElement("div");
            btnContainer.className = "past-events-footer";
            btnContainer.style.textAlign = "center";
            btnContainer.style.marginTop = "32px";
            btnContainer.innerHTML =
              '<button class="btn btn-outline btn-sm" id="toggleAllPastEvents" data-i18n-tpl="tpl.allPastPopups"' +
              i18nVarsAttr({ count: sortedPast.length }) +
              ">See All Past Pop-ups (" +
              sortedPast.length +
              ")</button>";
            pastEl.appendChild(btnContainer);

            btnContainer
              .querySelector("#toggleAllPastEvents")
              .addEventListener("click", function () {
                // Destroy carousel layout and replace with full grid
                pastEl.innerHTML =
                  '<div class="grid grid-3">' +
                  sortedPast
                    .map(function (ev) {
                      return eventCardHTML(ev, { past: true });
                    })
                    .join("") +
                  "</div>" +
                  '<div class="past-events-footer" style="text-align:center; margin-top:32px;">' +
                  '<button class="btn btn-outline btn-sm" id="toggleAllPastEvents">Show Carousel</button>' +
                  "</div>";

                // Bind event to go back to carousel
                pastEl.querySelector("#toggleAllPastEvents").addEventListener("click", function () {
                  renderPastEventsCarousel();
                });

                // Wire up scroll reveal for the new grid cards
                wireReveal(pastEl);
              });
          }

          setupPastEventsRotation(pastEl);
        } else {
          pastEl.innerHTML =
            '<p class="muted center">No past pop-ups logged yet. Check back soon.</p>';
        }
        markReveal(pastEl);
      }

      renderPastEventsCarousel();
    }
  }

  function getWrappedIndex(index, length) {
    return ((index % length) + length) % length;
  }

  function setupCarouselInteraction(container, onPause, onResume) {
    container.addEventListener("mouseenter", onPause);
    container.addEventListener("mouseleave", onResume);
    container.addEventListener("focusin", onPause);
    container.addEventListener("focusout", onResume);
  }

  function setupCarouselNavigation(container, dots, inner, onRelativeNav, onAbsoluteNav) {
    var prev = container.querySelector(".carousel-prev");
    var next = container.querySelector(".carousel-next");
    if (prev) {
      prev.addEventListener("click", function () {
        onRelativeNav(-1);
      });
    }
    if (next) {
      next.addEventListener("click", function () {
        onRelativeNav(1);
      });
    }

    dots.forEach(function (dot) {
      dot.addEventListener("click", function () {
        onAbsoluteNav(parseInt(this.getAttribute("data-index"), 10));
      });
    });

    attachSwipe(
      inner,
      function () {
        onRelativeNav(1); // swipe left (next)
      },
      function () {
        onRelativeNav(-1); // swipe right (prev)
      }
    );
  }

  function createAutoplayManager(onTick, interval) {
    var intervalId;
    return {
      start: function () {
        this.stop();
        intervalId = setInterval(onTick, interval);
      },
      stop: function () {
        if (intervalId) {
          clearInterval(intervalId);
          intervalId = null;
        }
      }
    };
  }

  /* setupPastEventsRotation runs again on every past-events re-render, and
     each run used to add another matchMedia("change") listener that kept a
     closure over the previous, now-detached cards alive. Bound once. */
  var pastEventsMqlBound = false;
  var pastEventsMqlHandler = null;
  var pastEventsActiveAutoplay = null;

  function setupPastEventsRotation(container) {
    var inner = container.querySelector(".events-carousel-inner");
    var cards = container.querySelectorAll(".event-card");
    var dots = container.querySelectorAll(".carousel-dot");
    var pauseBtn = container.querySelector(".carousel-pause");
    if (!inner || cards.length <= 1) return;

    if (pastEventsActiveAutoplay) {
      pastEventsActiveAutoplay.stop();
    }

    var currentIndex = 0;
    var reducedMotion = !!(
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
    var userPaused = reducedMotion;
    var interactionPaused = false;

    var autoplay = createAutoplayManager(function () {
      if (!container.querySelector(".events-carousel-inner")) {
        autoplay.stop();
        return;
      }
      if (!userPaused && !interactionPaused) goToIndex(currentIndex + 1);
    }, 4000);
    pastEventsActiveAutoplay = autoplay;

    function syncPauseButton() {
      if (!pauseBtn) return;
      pauseBtn.setAttribute("aria-pressed", userPaused ? "true" : "false");
      pauseBtn.setAttribute(
        "aria-label",
        userPaused ? "Resume slide rotation" : "Pause slide rotation"
      );
      pauseBtn.textContent = userPaused ? "\u25B6" : "\u275A\u275A";
    }

    function syncSlideState() {
      for (var i = 0; i < cards.length; i++) {
        var isActive = i === currentIndex;
        cards[i].classList.toggle("active", isActive);
        if (isActive) {
          cards[i].removeAttribute("inert");
          cards[i].removeAttribute("aria-hidden");
        } else {
          cards[i].setAttribute("inert", "");
          cards[i].setAttribute("aria-hidden", "true");
        }
      }
      for (var j = 0; j < dots.length; j++) {
        var isDotActive = j === currentIndex;
        dots[j].classList.toggle("active", isDotActive);
        if (isDotActive) {
          dots[j].setAttribute("aria-current", "true");
        } else {
          dots[j].removeAttribute("aria-current");
        }
      }
    }

    function goToIndex(index) {
      if (!container.querySelector(".events-carousel-inner")) return;
      currentIndex = getWrappedIndex(index, cards.length);
      syncSlideState();
      inner.style.transform = "translateX(-" + currentIndex * 100 + "%)";
    }

    function enterCarouselMode() {
      currentIndex = 0;
      inner.style.transform = "translateX(0)";
      syncSlideState();
      if (!userPaused) {
        autoplay.start();
      } else {
        autoplay.stop();
      }
    }

    function exitCarouselMode() {
      autoplay.stop();
      inner.style.transform = "";
      for (var i = 0; i < cards.length; i++) {
        cards[i].classList.remove("active");
        cards[i].removeAttribute("inert");
        cards[i].removeAttribute("aria-hidden");
      }
    }

    var mql = window.matchMedia("(max-width: 768px)");
    pastEventsMqlHandler = function () {
      if (mql.matches) {
        enterCarouselMode();
      } else {
        exitCarouselMode();
      }
    };
    if (!pastEventsMqlBound) {
      pastEventsMqlBound = true;
      mql.addEventListener("change", function () {
        if (pastEventsMqlHandler) pastEventsMqlHandler();
      });
    }

    if (pauseBtn) {
      syncPauseButton();
      pauseBtn.addEventListener("click", function () {
        userPaused = !userPaused;
        syncPauseButton();
        if (userPaused) {
          autoplay.stop();
        } else if (mql.matches) {
          autoplay.start();
        }
      });
    }

    setupCarouselInteraction(
      container,
      function () {
        interactionPaused = true;
      },
      function () {
        interactionPaused = false;
      }
    );

    setupCarouselNavigation(
      container,
      dots,
      inner,
      function (delta) {
        goToIndex(currentIndex + delta);
        if (!userPaused) autoplay.start();
      },
      function (index) {
        goToIndex(index);
        if (!userPaused) autoplay.start();
      }
    );

    if (mql.matches) {
      enterCarouselMode();
    }
  }

  /* ---------- Calendar & Event Utility Functions (Milestone 2) ---------- */
  function getEventDateParts(dateStr) {
    if (!dateStr) return null;
    var dateOnly = String(dateStr).slice(0, 10);
    var parts = dateOnly.split("-").map(Number);
    if (parts.length !== 3 || isNaN(parts[0]) || isNaN(parts[1]) || isNaN(parts[2])) {
      return null;
    }
    var y = String(parts[0]);
    var m = String(parts[1]).padStart(2, "0");
    var d = String(parts[2]).padStart(2, "0");
    return {
      year: parts[0],
      month: parts[1],
      day: parts[2],
      str: y + m + d
    };
  }

  function getNextDayStr(dateStr) {
    var p = getEventDateParts(dateStr);
    if (!p) return "";
    var d = new Date(Date.UTC(p.year, p.month - 1, p.day));
    d.setUTCDate(d.getUTCDate() + 1);
    var y = d.getUTCFullYear();
    var m = String(d.getUTCMonth() + 1).padStart(2, "0");
    var day = String(d.getUTCDate()).padStart(2, "0");
    return "" + y + m + day;
  }

  function getCalendarDates(ev) {
    var startP = getEventDateParts(ev && ev.date);
    var startStr = startP ? startP.str : "";
    var lastDayStr =
      ev && (ev.endDate || ev.date) ? String(ev.endDate || ev.date).slice(0, 10) : "";
    var endStr = lastDayStr ? getNextDayStr(lastDayStr) : startStr;
    return { start: startStr, end: endStr };
  }

  /* Where a calendar entry says the event is: the venue and its street
     address from events.json, so a phone's map can find it. Both exports
     used to send the event name plus the city ("Sip, Sparkle & Create,
     Greenville, SC"), which no map resolves (2026-12 audit). */
  function calendarLocation(ev) {
    if (!ev) return "Landrum, SC";
    var clean = function (p) {
      return typeof p === "string" ? p.trim() : "";
    };
    var venue = clean(ev.venue);
    var address = clean(ev.address);
    var city = clean(ev.location);
    if (!venue && !address) {
      // No venue on file: the event's own name is the best place name there is.
      if (!city) return "Landrum, SC";
      return ev.name ? ev.name + ", " + city : city;
    }
    var where = [venue, address, city].filter(Boolean).join(", ");
    var zip = clean(ev.zip);
    return zip ? where + " " + zip : where;
  }

  /* The start and end of a one-day event as UTC calendar stamps
     ("20261211T233000Z"), or null when the entry has to stay all-day.

     Both exports used to be all-day for every event, on the grounds that the
     hours live only in the free-text dateLabel. But eventStartMs/eventEndMs
     already read that label, to the minute and in Eastern time, for the
     countdown: so a ticketed 6:30pm workshop was counted down to the minute
     in the header and then saved to the shopper's calendar as "all day",
     with no reminder at a useful time (rendered-page audit, 2026-12-11).

     Timed only when the label gives BOTH ends of ONE day. A multi-day market
     ("Sat & Sun, 10am-4pm") stays all-day across its days: one timed block
     from Saturday 10am to Sunday 4pm would be wrong, and a start with no end
     would mean inventing a duration. UTC stamps rather than TZID, which
     needs a VTIMEZONE block that not every client forgives the absence of. */
  function getCalendarTimes(ev) {
    if (!ev || !/^\d{4}-\d{2}-\d{2}$/.test(String(ev.date || ""))) return null;
    if (ev.endDate && String(ev.endDate).slice(0, 10) !== String(ev.date)) return null;
    /* An aside is not the event's hours: "11am-3pm (rain date Dec 12, 1pm)"
       used to export an entry ending at 1pm, the last clock in the label. */
    var plain = {};
    Object.keys(ev).forEach(function (k) {
      plain[k] = ev[k];
    });
    plain.dateLabel = String(ev.dateLabel || "").replace(/\([^)]*\)/g, " ");
    if (!labelStartClock(plain.dateLabel) || !labelEndClock(plain.dateLabel)) return null;
    var startMs = eventStartMs(plain);
    var endMs = eventEndMs(plain);
    if (endMs === null || isNaN(startMs) || isNaN(endMs) || endMs <= startMs) return null;
    var stamp = function (ms) {
      return new Date(ms).toISOString().slice(0, 19).split("-").join("").split(":").join("") + "Z";
    };
    return { start: stamp(startMs), end: stamp(endMs) };
  }

  /* The hours as the organiser wrote them, for the description: a timed
     entry shows them in the reader's own zone, and this line keeps the
     local wording beside it (and is all an all-day entry has). */
  function calendarHoursLine(ev) {
    return ev && typeof ev.dateLabel === "string" && ev.dateLabel.trim()
      ? "When: " + ev.dateLabel.trim() + "\n\n"
      : "";
  }

  function generateGoogleCalendarUrl(ev) {
    if (!ev) return "";
    var dates = getCalendarDates(ev);
    var times = getCalendarTimes(ev);
    var title =
      ev.name && ev.name.indexOf("Y'allternative") !== -1
        ? ev.name
        : "Y'allternative Living at " + (ev.name || "Pop-Up Market");
    var details =
      calendarHoursLine(ev) + (ev.note || "Handmade small-batch apothecary goods & apparel.");
    if (ev.url) {
      details += "\n\nMore info: " + ev.url;
    }
    var location = calendarLocation(ev);

    return (
      "https://calendar.google.com/calendar/render?action=TEMPLATE" +
      "&text=" +
      encodeURIComponent(title) +
      "&dates=" +
      encodeURIComponent(times ? times.start + "/" + times.end : dates.start + "/" + dates.end) +
      "&details=" +
      encodeURIComponent(details) +
      "&location=" +
      encodeURIComponent(location)
    );
  }

  function escapeIcsText(str) {
    if (!str) return "";
    return String(str)
      .replace(/\\/g, "\\\\")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,")
      .replace(/\r?\n/g, "\\n");
  }

  /* RFC 5545 3.1: no content line may exceed 75 octets, and a long one is
     folded by inserting CRLF followed by a single space. Counted in octets,
     not characters -- an accented place name or an em dash is 2-3 bytes -- and
     never split inside a multi-byte character, which would corrupt it. */
  function utf8OctetLength(ch) {
    var code = ch.codePointAt(0);
    if (code < 0x80) return 1;
    if (code < 0x800) return 2;
    if (code < 0x10000) return 3;
    return 4;
  }

  function foldIcsLine(line) {
    var str = String(line == null ? "" : line);
    var out = "";
    var used = 0;
    var isContinuation = false;
    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i);
      var code = str.charCodeAt(i);
      // Keep a surrogate pair together.
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        ch += str.charAt(i + 1);
        i++;
      }
      var octets = utf8OctetLength(ch);
      // A folded line's leading space counts toward its own 75.
      var limit = isContinuation ? 74 : 75;
      if (used + octets > limit) {
        out += "\r\n ";
        used = 1;
        isContinuation = true;
      }
      out += ch;
      used += octets;
    }
    return out;
  }

  function generateIcsContent(ev) {
    if (!ev) return "";
    var dates = getCalendarDates(ev);
    var title =
      ev.name && ev.name.indexOf("Y'allternative") !== -1
        ? ev.name
        : "Y'allternative Living at " + (ev.name || "Pop-Up Market");
    var slug = (ev.id || ev.name || "event")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    var uid = "yl-event-" + (slug || "market") + "-" + dates.start + "@yallternativeliving.com";
    /* Was hardcoded to the day this feature shipped, which made every export
       claim to have been written on 2026-09-01. Derived from the event's own
       date instead: still deterministic (the same event always produces a
       byte-identical file, so re-importing updates rather than duplicates),
       but no longer a lie about when it was produced. */
    var dtstamp = (dates.start || "19700101") + "T000000Z";
    var description =
      calendarHoursLine(ev) +
      (ev.note || "Handmade small-batch apothecary goods & apparel in Landrum, SC.");
    /* events.json is CMS-editable, and this URL is handed to whatever calendar
       client imports the file. Same gate the event card's link uses. */
    var eventUrl = safeUrl(ev.url);
    if (eventUrl) {
      description += " More info: " + eventUrl;
    }
    var location = calendarLocation(ev);
    var icsTimes = getCalendarTimes(ev);

    var lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Y'allternative Living//Pop-Up Calendar//EN",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      "BEGIN:VEVENT",
      "UID:" + uid,
      "DTSTAMP:" + dtstamp,
      icsTimes ? "DTSTART:" + icsTimes.start : "DTSTART;VALUE=DATE:" + dates.start,
      icsTimes ? "DTEND:" + icsTimes.end : "DTEND;VALUE=DATE:" + dates.end,
      "SUMMARY:" + escapeIcsText(title),
      "DESCRIPTION:" + escapeIcsText(description),
      "LOCATION:" + escapeIcsText(location),
      "STATUS:CONFIRMED",
      "END:VEVENT",
      "END:VCALENDAR"
    ];
    return lines.map(foldIcsLine).join("\r\n");
  }

  function generateIcsDataUri(ev) {
    var content = generateIcsContent(ev);
    if (!content) return "";
    return "data:text/calendar;charset=utf-8," + encodeURIComponent(content);
  }

  function getEventIcsFilename(ev) {
    var slug = ((ev && (ev.id || ev.name)) || "event")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    return (slug || "event") + ".ics";
  }

  function formatEventMapDestination(ev) {
    if (!ev) return "Landrum, SC";
    if (ev.coordinates) {
      if (typeof ev.coordinates === "string" && ev.coordinates.trim()) {
        return ev.coordinates.trim();
      }
      if (typeof ev.coordinates === "object" && ev.coordinates !== null) {
        var lat = ev.coordinates.lat != null ? ev.coordinates.lat : ev.coordinates.latitude;
        var lng =
          ev.coordinates.lng != null
            ? ev.coordinates.lng
            : ev.coordinates.lon != null
              ? ev.coordinates.lon
              : ev.coordinates.longitude;
        if (lat != null && lng != null) {
          return lat + "," + lng;
        }
      }
    }
    if (ev.address) {
      var addr = String(ev.address).trim();
      var addrParts = [];
      if (ev.venue && addr.indexOf(ev.venue) === -1) {
        addrParts.push(String(ev.venue).trim());
      }
      addrParts.push(addr);
      if (ev.location && addr.indexOf(ev.location) === -1) {
        addrParts.push(ev.location);
      }
      if (
        ev.zip &&
        addr.indexOf(ev.zip) === -1 &&
        (!ev.location || ev.location.indexOf(ev.zip) === -1)
      ) {
        addrParts.push(ev.zip);
      }
      return addrParts.join(", ");
    }
    if (ev.note && ev.zip && ev.note.indexOf(ev.zip) !== -1) {
      var match = ev.note.match(/^([^.]+?\b\d{5}\b)/);
      if (match) return match[1].trim();
    }
    var parts = [];
    if (ev.venue) {
      parts.push(ev.venue);
    } else if (ev.name) {
      parts.push(ev.name);
    }
    if (ev.location) parts.push(ev.location);
    if (ev.zip && (!ev.location || ev.location.indexOf(ev.zip) === -1)) parts.push(ev.zip);
    return parts.length ? parts.join(", ") : "Landrum, SC";
  }

  function generateGoogleMapsDirUrl(ev) {
    var dest = formatEventMapDestination(ev);
    return "https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent(dest);
  }

  function generateAppleMapsDirUrl(ev) {
    var dest = formatEventMapDestination(ev);
    return "https://maps.apple.com/?daddr=" + encodeURIComponent(dest);
  }

  /* Extracts just the street-address portion (before the first comma) from
     an event note that actually starts with one -- e.g. "575 Fairgrounds
     Rd, Spartanburg, SC 29303. Two-day punk flea market" -> "575
     Fairgrounds Rd". Same "note starts with a street address that contains
     the event's own zip" signal formatEventMapDestination already uses, so
     a venue-name-first note ("NoDa Brewing Company, 150 W 32nd St...")
     correctly yields no street rather than a wrong one. Returns "" when
     the note doesn't start with a street address, so JSON-LD (below) omits
     streetAddress entirely instead of guessing. */
  function getEventStreetAddress(ev) {
    if (ev && ev.address) return String(ev.address).trim();
    if (!ev || !ev.note || !ev.zip) return "";
    var note = String(ev.note);
    if (!/^\d/.test(note.trim())) return "";
    if (note.indexOf(ev.zip) === -1) return "";
    var match = note.match(/^([^.]+?\b\d{5}\b)/);
    if (!match) return "";
    var full = match[1].trim();
    var commaIdx = full.indexOf(",");
    return commaIdx > 0 ? full.slice(0, commaIdx).trim() : full;
  }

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
      var tzPart = parts.find(function (p) {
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

  /* Builds an ISO-8601 value for one of events.json's date fields, used by
     buildEventJsonLd below. The CMS's date widget collects date only (no
     time), so most events have no real start time to report -- those are
     returned as a bare "YYYY-MM-DD" (a valid, if less precise, ISO-8601
     date -- Google's own Event docs accept a date-only value; this never
     fabricates a clock time the shop owner didn't enter). When a date
     string does carry a time (as the seed data does, e.g.
     "2026-10-17T09:00:00-04:00"), the real Eastern offset for that
     specific calendar date is derived fresh via getEasternOffsetForDate
     rather than trusting whatever offset (if any) the source string
     already had -- every event here is a Landrum, SC / local market time
     regardless of what wrote the JSON. */
  function buildEventDateTimeISO(dateStr) {
    if (!dateStr) return null;
    var str = String(dateStr);
    var datePart = str.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return null;
    var timeMatch = /T(\d{2}:\d{2}:\d{2})/.exec(str);
    if (!timeMatch) return { iso: datePart, hasTime: false };

    var p = datePart.split("-").map(Number);
    var noonUtc = new Date(Date.UTC(p[0], p[1] - 1, p[2], 12));
    var offset = getEasternOffsetForDate(noonUtc);
    return {
      iso: datePart + "T" + timeMatch[1] + (offset || ""),
      hasTime: true
    };
  }

  /* location as a schema.org Place/PostalAddress -- never an `organizer`
     (Y'allternative Living is a vendor/exhibitor at these markets, not the
     host: see docs/research-2026-09-01/research-E-local-discovery.md §3 on
     why marking this shop as `organizer` of a market it doesn't run is
     against Google's own content policy) and never an `offers` block
     (there is no ticket to buy) -- for a MARKET. A workshop is the shop's own
     ticketed night and gets both; see buildEventJsonLd. */
  function buildEventJsonLdLocation(ev) {
    var address = { "@type": "PostalAddress", addressCountry: "US" };
    var loc = ev && ev.location ? String(ev.location) : "";
    var locParts = loc.split(",");
    var city = locParts[0] ? locParts[0].trim() : "";
    var region = locParts[1] ? locParts[1].trim() : "";
    if (city) address.addressLocality = city;
    if (region) address.addressRegion = region;
    if (ev && ev.zip) address.postalCode = ev.zip;
    var street = getEventStreetAddress(ev);
    if (street) address.streetAddress = street;
    var place = { "@type": "Place" };
    if (ev && typeof ev.venue === "string" && ev.venue.trim()) {
      place.name = ev.venue.trim();
    }
    place.address = address;
    return place;
  }

  /* One Event JSON-LD object for one upcoming market -- see
     docs/research-2026-09-01/research-E-local-discovery.md §3/§6 for the
     eligibility fields and the organizer/offers omissions. endDate is only
     included for a genuine multi-day event (ev.endDate set, same rule the
     CMS field itself documents: "only for multi-day events") -- a
     single-day market with no known closing time gets a startDate alone
     rather than a fabricated zero-duration endDate equal to its start. */
  function buildEventJsonLd(ev) {
    if (!ev || !ev.name) return null;
    var start = buildEventDateTimeISO(ev.date);
    if (!start) return null;
    var isWorkshop = ev.kind === "workshop";

    var ld = {
      "@context": "https://schema.org",
      "@type": "Event",
      name: isWorkshop ? String(ev.name) : "Y'allternative Living at " + ev.name,
      startDate: start.iso,
      eventStatus: "https://schema.org/EventScheduled",
      eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
      location: buildEventJsonLdLocation(ev)
    };
    if (ev.endDate) {
      var end = buildEventDateTimeISO(ev.endDate);
      if (end) ld.endDate = end.iso;
    }
    if (typeof ev.note === "string" && ev.note.trim()) {
      ld.description = ev.note.trim();
    }
    var rawImg = typeof ev.image === "string" ? ev.image.trim() : "";
    ld.image = /^https:\/\//i.test(rawImg)
      ? rawImg
      : rawImg
        ? "https://yallternativeliving.com/" + rawImg.replace(/^\/+/, "")
        : "https://yallternativeliving.com/assets/img/og-image.jpg";
    ld.performer = {
      "@type": "PerformingGroup",
      name: "Y'allternative Living",
      url: "https://yallternativeliving.com"
    };
    /* A workshop is the shop's OWN ticketed night, not a market it vends at,
       so the two omissions above do not apply to it: it has an organizer
       (this shop), and an offer when tickets are on sale -- here on the site
       or through an outside https link. */
    if (isWorkshop) {
      ld.organizer = {
        "@type": "Organization",
        name: "Y'allternative Living",
        url: "https://yallternativeliving.com"
      };
      var price = Number(ev.price);
      var outside = typeof ev.ticketUrl === "string" ? ev.ticketUrl.trim() : "";
      var ticketHref = /^https:\/\//i.test(outside)
        ? outside
        : ev.ticketId && ev.id
          ? "https://yallternativeliving.com/events.html#" + encodeURIComponent(ev.id)
          : "";
      if (price > 0 && ticketHref) {
        ld.offers = {
          "@type": "Offer",
          price: price.toFixed(2),
          priceCurrency: "USD",
          url: ticketHref
        };
        var availability = workshopOfferAvailability(ev);
        if (availability) ld.offers.availability = availability;
      }
    }
    return ld;
  }

  /* schema.org availability for a workshop's ticket Offer, read the way the
     ticket card reads it (workshopTicketHTML): a live count from
     /api/inventory when there is one, otherwise the CMS's "Tickets
     available", where 0 means sold out. A blank count makes no claim --
     tickets not on sale yet, or sold somewhere this site cannot see. Twin of
     workshopOfferAvailability() in scripts/build-site-data.js, which writes
     the static block; there is no on-sale date in the CMS, so no validFrom
     (red team, 2026-10-09). */
  function workshopOfferAvailability(ev) {
    if (!ev) return null;
    var SOLD_OUT = "https://schema.org/SoldOut";
    var IN_STOCK = "https://schema.org/InStock";
    if (typeof ev.liveSpots === "number" && isFinite(ev.liveSpots)) {
      return ev.liveSpots <= 0 ? SOLD_OUT : IN_STOCK;
    }
    var raw = ev.spots;
    if (raw === undefined || raw === null) return null;
    if (typeof raw === "string" && !raw.trim()) return null;
    var spots = Number(raw);
    if (!Number.isInteger(spots) || spots < 0) return null;
    return spots === 0 ? SOLD_OUT : IN_STOCK;
  }

  /* All upcoming events, JSON-LD-ready. Filters out anything buildEventJsonLd
     can't build a valid startDate for (no name, no parseable date) rather
     than emitting broken structured data for it. */
  function buildEventsJsonLd(events) {
    return (Array.isArray(events) ? events : []).map(buildEventJsonLd).filter(function (ld) {
      return !!ld;
    });
  }

  /* Appends (or updates, on a re-run) a single <script type="application/
     ld+json"> in <head> carrying every upcoming event. Gated on
     site.enableEventJsonLd (admin/config.yml, default true) the same way
     every other content flag in this file is read -- see siteFlagEnabled.
     A page with no upcoming events, or the flag switched off, appends
     nothing rather than an empty/misleading script tag. */
  function injectEventJsonLd(events) {
    if (typeof document === "undefined" || !document.head) return;
    if (!siteFlagEnabled("enableEventJsonLd")) return;
    var ldObjects = buildEventsJsonLd(events);
    var script = byId("yl-event-jsonld");
    if (!ldObjects.length) {
      // The build writes a static block of the events upcoming at build
      // time, and a build only runs on a commit. Once every one of them has
      // ended, leaving that block would tell crawlers past events are still
      // scheduled (2026-12 audit), so it goes.
      if (script && script.parentNode) script.parentNode.removeChild(script);
      return;
    }
    if (!script) {
      script = document.createElement("script");
      script.id = "yl-event-jsonld";
      script.type = "application/ld+json";
      document.head.appendChild(script);
    }
    script.textContent = JSON.stringify(ldObjects.length === 1 ? ldObjects[0] : ldObjects);
  }

  /* "Invite us to your market" -- a plain mailto line under the upcoming
     events list, for market/Pride organizers browsing the page (a
     different audience than shoppers). See
     docs/research-2026-09-01/research-E-local-discovery.md §6 checklist
     item 8. */
  function eventInviteOrganizerHTML() {
    return (
      '<p class="events-invite-organizer"><span data-i18n="events.hostEventCta">' +
      "Run a market, fair, or Pride event and want us at your table?</span> " +
      '<a href="mailto:events@yallternativeliving.com?subject=' +
      encodeURIComponent("Invite Y'allternative Living to your market") +
      '" data-i18n="events.inviteUs">Invite us</a>.</p>'
    );
  }

  /* Event-specific "email me the next market date" capture, distinct from the
     generic footer newsletter form.

     It used to post straight to Kit with fields[interest]=events, which meant
     the thing it promises -- the next market date, in your inbox -- depended on
     somebody remembering to write a Kit broadcast the night before every
     market. It now posts to this site's own Worker (POST /api/market-alerts),
     which stores the address and sends the day-before reminder itself from the
     same events.json this page renders from.

     Still a plain HTML POST, so it works with JavaScript off: the Worker
     answers a form post with a 303 back to ?market-alerts=saved.
     initMarketAlertForm() below upgrades it to a fetch and reads that query
     parameter, so both paths end up telling the visitor the same thing. */
  function eventEmailCaptureHTML() {
    return (
      '<form class="events-market-alert-form" id="eventsMarketAlertForm" action="/api/market-alerts" method="post">' +
      '<p class="events-market-alert-title" id="eventsMarketAlertTitle" data-i18n="events.wantNextMarketDate">Want the next market date in your inbox?</p>' +
      '<label for="events_alert_email" class="sr-only" data-i18n="events.emailForMarketDates">Email address for market dates</label>' +
      '<input type="email" id="events_alert_email" name="email" placeholder="you@email.com" required autocomplete="email" aria-describedby="eventsMarketAlertTitle eventsMarketAlertConsent">' +
      '<button class="btn btn-primary btn-sm" type="submit" data-i18n="events.emailMeNextMarketDate">Email Me the Next Market Date</button>' +
      '<p class="muted events-market-alert-consent" id="eventsMarketAlertConsent" data-i18n="events.marketAlertConsent">' +
      attrEsc(MARKET_ALERT_CONSENT) +
      "</p>" +
      '<p class="muted" id="eventsMarketAlertStatus" role="status" aria-live="polite" hidden></p>' +
      '<div class="form-hp" aria-hidden="true" inert>' +
      '<label for="events_alert_website">Leave this field blank</label>' +
      '<input type="text" id="events_alert_website" name="website_hp" tabindex="-1" autocomplete="section-hp off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" aria-hidden="true">' +
      "</div>" +
      "</form>"
    );
  }

  /* Wires the market-alert form up to fetch, and shows the no-JS round trip's
     result. Deliberately mirrors the birthday-club block in thank-you.js:
     never claim success on a response that did not say so -- the footer
     newsletter form used to show its confirmation for every outcome,
     refusals included, which is how someone ends up believing they signed up
     for something they did not. */
  function initMarketAlertForm(root) {
    var scope = root || document;
    var form = scope.querySelector ? scope.querySelector("#eventsMarketAlertForm") : null;
    var status = scope.querySelector ? scope.querySelector("#eventsMarketAlertStatus") : null;
    if (!status) return;

    function tr(key, fallback) {
      if (typeof window !== "undefined" && typeof window.YL_T === "function") {
        var translated = window.YL_T(key);
        if (translated && translated !== key) return translated;
      }
      return fallback;
    }

    function say(message, isError, i18nKey) {
      if (i18nKey && status.setAttribute) {
        status.setAttribute("data-i18n", i18nKey);
      } else if (status.removeAttribute) {
        status.removeAttribute("data-i18n");
      }
      status.textContent = message;
      status.hidden = false;
      /* A failure has to be announced as one: role="status" is polite and
         does not imply severity. */
      status.setAttribute("role", isError ? "alert" : "status");
    }

    try {
      var landed = new URLSearchParams(window.location.search).get("market-alerts");
      if (landed === "saved") {
        say(
          tr("market.saved", "You're on the list. We'll write the day before each market."),
          false,
          "market.saved"
        );
      } else if (landed === "error") {
        say(
          tr("market.check", "That didn't save. Check the email address and try again."),
          true,
          "market.check"
        );
      }
    } catch {
      /* A URL we cannot parse is not worth breaking the page over. */
    }

    if (!form || !form.addEventListener) return;

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var emailInput = form.querySelector('input[name="email"]');
      var honeypot = form.querySelector('input[name="website_hp"]');
      if (honeypot && honeypot.value) return; /* silent, same as every other form here */

      var email = emailInput ? String(emailInput.value || "").trim() : "";
      if (!email) {
        say(
          tr("market.need", "We need an email address to send the reminder to."),
          true,
          "market.need"
        );
        return;
      }

      var button = form.querySelector('button[type="submit"]');
      var label = button ? button.textContent : "";
      if (button) {
        button.disabled = true;
        button.textContent = tr("market.saving", "Saving...");
      }

      var marketPayload = { email: email };
      waitForFormTurnstile(form)
        .then(function (marketTs) {
          if (marketTs) marketPayload["cf-turnstile-response"] = marketTs;
          return callFetchWithTimeoutJson(form.action, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify(marketPayload)
          });
        })
        .then(function (result) {
          var body =
            result.isJson && result.data && typeof result.data === "object" ? result.data : {};
          resetFormTurnstile(form);
          if (button) {
            button.disabled = false;
            button.textContent = label;
          }
          if (result.ok && body.ok) {
            say(
              body.message ||
                tr("market.saved", "You're on the list. We'll write the day before each market."),
              false,
              body.message ? null : "market.saved"
            );
            if (emailInput) emailInput.value = "";
            /* Confirmed saves only -- never the honeypot branch, never a
               refusal. No properties: the only thing anyone could attach here
               is the address that was just typed in. */
            if (typeof window.plausible === "function") {
              window.plausible("Market Alert Signup");
            }
          } else {
            say(
              body.error || tr("market.error", "That didn't save. Please try again in a moment."),
              true,
              body.error ? null : "market.error"
            );
          }
        })
        .catch(function () {
          resetFormTurnstile(form);
          if (button) {
            button.disabled = false;
            button.textContent = label;
          }
          say(
            tr("market.conn", "That didn't save. Please check your connection and try again."),
            true,
            "market.conn"
          );
        });
    });
  }

  function parsePickupMarketParam(param, events) {
    if (!param) return null;
    var decoded = String(param);
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      /* URLSearchParams.get() already decoded once; keep raw value on bare % */
    }
    decoded = decoded.trim();
    if (!decoded) return null;
    var list = (events && events.upcoming) || [];
    var decodedLower = decoded.toLowerCase();
    for (var i = 0; i < list.length; i++) {
      var ev = list[i];
      if (!ev) continue;
      var label =
        (ev.name || "Pop-up Market") +
        " — " +
        (ev.dateLabel || "") +
        " (" +
        (ev.location || "Landrum, SC") +
        ")";
      if (
        (ev.id && ev.id.toLowerCase() === decodedLower) ||
        (ev.name && ev.name.toLowerCase() === decodedLower) ||
        label.toLowerCase() === decodedLower ||
        (decodedLower.length >= 4 &&
          ev.location &&
          ev.location.toLowerCase().indexOf(decodedLower) !== -1)
      ) {
        return {
          event: ev,
          matchedLabel: label,
          marketName: ev.name || "Pop-up Market"
        };
      }
    }
    /* No upcoming market matched. This used to fall through with the raw
       slug as the "market", so a link from a PAST event card (or any
       hand-typed ?pickup_market=whatever) ticked the pickup box and told the
       shopper "Free Local Pickup pre-selected" for a booth that no longer
       exists -- the Worker (findPickupEvent) only honours upcoming markets,
       so that order would have been charged shipping at Stripe after the
       page promised it was free. Unknown means unknown: do nothing. */
    return null;
  }

  function handlePickupMarketDeepLink() {
    if (typeof window === "undefined" || !window.location || !window.location.search) return;
    var params = new URLSearchParams(window.location.search);
    var pickupParam = params.get("pickup_market") || params.get("pickup");
    if (!pickupParam) return;

    var events = window.YL_EVENTS || { upcoming: [], past: [] };
    var result = parsePickupMarketParam(pickupParam, events);
    if (!result) return;

    var pickupSelect = byId("yl-cart-pickup-select");
    var pickupCheckbox = byId("yl-cart-pickup-checkbox");
    var pickupContainer = byId("yl-cart-pickup-select-container");

    if (pickupCheckbox) {
      pickupCheckbox.checked = true;
      pickupCheckbox.dispatchEvent(new Event("change", { bubbles: true }));
    }
    if (pickupSelect && result.matchedLabel) {
      for (var i = 0; i < pickupSelect.options.length; i++) {
        if (
          pickupSelect.options[i].value === result.matchedLabel ||
          pickupSelect.options[i].text.toLowerCase().indexOf(result.marketName.toLowerCase()) !== -1
        ) {
          pickupSelect.selectedIndex = i;
          pickupSelect.dispatchEvent(new Event("change", { bubbles: true }));
          break;
        }
      }
    }
    if (pickupContainer) {
      pickupContainer.style.display = "block";
    }

    // Catalog scroll & announcement on shop page
    var catalogEl = byId("shop-catalog") || byId("shopGrid");
    if (catalogEl) {
      var bannerId = "pickupMarketBanner";
      if (!byId(bannerId)) {
        var notice = document.createElement("div");
        notice.id = bannerId;
        notice.className = "pickup-market-notice reveal";
        notice.setAttribute("role", "status");
        notice.setAttribute("aria-live", "polite");
        notice.innerHTML =
          '<div class="container">' +
          '<div class="pickup-notice-inner">' +
          '<span><svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px; margin-right:6px;"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"></path><circle cx="12" cy="10" r="3"></circle></svg><strong>Pre-order booth pickup activated:</strong> ' +
          attrEsc(result.marketName) +
          " (Free Local Pickup pre-selected)</span>" +
          '<button type="button" class="btn btn-outline btn-sm" id="dismissPickupNotice" aria-label="Dismiss pickup notice">✕</button>' +
          "</div>" +
          "</div>";
        /* Inside the catalog section as its first child, not as the sibling
           before it. #shop-catalog is the deep link's fragment target, and
           the browser keeps re-aligning a fragment target on every layout
           until the page has loaded -- over any scroll we start -- so
           nothing placed above the section can be on screen at load. Above
           it, the notice sat just out of view: off the top before, under
           the sticky header now (measured 2026-09-04 at 1200px: notice at
           y 36-102 behind a header spanning 38-111, and a tap on its dismiss
           button landed on .nav-cta). #shopGrid, the fallback target, is the
           grid itself, so the notice goes inside only when the target is
           the section. */
        var host = catalogEl.id === "shop-catalog" ? catalogEl : null;
        if (host) {
          host.insertBefore(notice, host.firstChild);
        } else if (catalogEl.parentNode) {
          catalogEl.parentNode.insertBefore(notice, catalogEl);
        }
        if (notice.parentNode) {
          var dismissBtn = notice.querySelector("#dismissPickupNotice");
          if (dismissBtn) {
            dismissBtn.addEventListener("click", function () {
              notice.remove();
            });
          }
          wireReveal(notice);
        }
      }

      /* Land on the catalog the moment the page has loaded, and land
         INSTANTLY. The notice is inside the target, so the catalog's top edge
         is the notice, and scroll-padding-top (styles.css) keeps that edge
         clear of the sticky chrome. Not smooth, and not before load: the
         page's own `scroll-behavior: smooth` turns the browser's #shop-catalog
         fragment scroll into a ~350ms animation that starts at load, and a tap
         during it lands its mousedown and mouseup on different elements as the
         notice slides under the finger, so no click reaches the dismiss button
         (challenger-m2-verification's Playwright pass caught exactly that on
         CI run 33928717814); on a link with no fragment it is the only scroll
         there is.

         `behavior: "instant"` alone did NOT settle it, and the previous note
         here -- that it "cancels that animation and puts the notice where it
         will stay" -- was wrong. It governs only this call. The fragment
         animation is already running when load fires, and it survives: it
         keeps stepping afterwards and finishes wherever it had got to. That
         resting place is FINAL, not transient -- measured by sampling four
         seconds past the miss with the CPU brake released, the page never
         corrects itself.

         Measured at 20x CPU throttle, 2 runs in 8 landed at scrollY 646 and
         674 instead of 380, putting the notice and its dismiss button
         entirely above the viewport -- so the shopper cannot see, let alone
         dismiss, the banner the link was for. The document position of the
         catalog was identical (498) in all 32 runs across four throttle
         levels, which is what rules out a layout shift and pins this on the
         scroll alone.

         So: take smooth off the root for the landing rather than trying to
         out-run it, then hold the position until it stops moving, because
         an animation already in flight can outlive the style change. Any
         real scroll input ends the hold immediately -- a shopper who starts
         scrolling must never be dragged back. Bounded by frame count so it
         can never become a scroll jail. */
      var landOnCatalog = function () {
        var root = document.documentElement;
        var priorBehavior = root.style.scrollBehavior;
        var USER_SCROLL = ["wheel", "touchstart", "keydown", "pointerdown"];
        var live = true;
        var frames = 0;
        var stable = 0;
        var release = function () {
          if (!live) return;
          live = false;
          USER_SCROLL.forEach(function (evt) {
            window.removeEventListener(evt, release);
          });
          root.style.scrollBehavior = priorBehavior;
        };
        var place = function () {
          try {
            catalogEl.scrollIntoView({ behavior: "instant", block: "start" });
            return true;
          } catch (err) {
            // fallback if scrollIntoView options are unsupported
            try {
              catalogEl.scrollIntoView(true);
            } catch (err2) {
              return false;
            }
            return true;
          }
        };
        root.style.scrollBehavior = "auto";
        USER_SCROLL.forEach(function (evt) {
          window.addEventListener(evt, release, { passive: true });
        });
        if (!place() || typeof window.requestAnimationFrame !== "function") {
          release();
          return;
        }
        (function hold() {
          if (!live) return;
          var before = window.scrollY;
          place();
          stable = window.scrollY === before ? stable + 1 : 0;
          // Three identical frames means the animation is over. The 40-frame
          // ceiling (~650ms) outlasts the ~350ms fragment scroll either way.
          if (stable >= 3 || ++frames > 40) {
            release();
            return;
          }
          window.requestAnimationFrame(hold);
        })();
      };
      if (document.readyState === "complete" || typeof window.addEventListener !== "function") {
        landOnCatalog();
      } else {
        window.addEventListener("load", landOnCatalog, { once: true });
      }
    }
  }

  /* Past events bake the hours into dateLabel ("August 29-30, 2026 - Sat &
     Sun, 11am-7pm"); the upcoming one did not, so the only event a shopper
     might actually turn up to was the one that never said what time (live
     audit L10). The time IS in the data -- ev.date is a full ISO stamp with
     the event's own UTC offset, which the countdown already reads. Take the
     clock time from the string literally rather than through Date, so a
     visitor in another timezone is told the market's local hours and not
     their own. */
  function eventStartTimeLabel(isoDate) {
    var m = /T(\d{2}):(\d{2})/.exec(String(isoDate || ""));
    if (!m) return "";
    var hour = parseInt(m[1], 10);
    var minute = m[2];
    if (isNaN(hour)) return "";
    var suffix = hour >= 12 ? "pm" : "am";
    var display = hour % 12;
    if (display === 0) display = 12;
    return display + (minute === "00" ? "" : ":" + minute) + suffix;
  }

  function eventDateLabelWithTime(ev) {
    var label = (ev && ev.dateLabel) || "";
    if (!label) return label;
    // Already carries hours (every past event does) -- leave it alone.
    if (/\d\s*(?:am|pm)/i.test(label)) return label;
    var start = eventStartTimeLabel(ev && ev.date);
    if (!start) return label;
    return label + " \u00b7 from " + start;
  }

  function resolveEventDetails(ev) {
    var venue = ev && ev.venue ? String(ev.venue).trim() : "";
    var street = ev && ev.address ? String(ev.address).trim() : "";
    var rawNote = ev && ev.note ? String(ev.note).trim() : "";
    var note = rawNote;

    if ((!venue || !street) && rawNote) {
      var m = rawNote.match(/^([^.]+?\b(?:[A-Z]{2}\s+\d{5}|\d{5})\b)\.?\s*(.*)$/);
      if (m) {
        var addrPart = m[1].trim();
        var rest = m[2] ? m[2].trim() : "";
        var chunks = addrPart.split(/\s*,\s*/);
        var locStr = ev && ev.location ? ev.location.toLowerCase() : "";
        var zipStr = ev && ev.zip ? String(ev.zip).trim() : "";
        var remaining = [];
        for (var i = 0; i < chunks.length; i++) {
          var c = chunks[i].trim();
          var cLower = c.toLowerCase();
          if (zipStr && c === zipStr) continue;
          if (/^[A-Z]{2}\s+\d{5}$/i.test(c)) continue;
          if (locStr && (locStr.indexOf(cLower) !== -1 || cLower.indexOf(locStr) !== -1)) continue;
          if (/^(?:NC|SC|GA|TN|VA)\b/i.test(c) && /\d{5}/.test(c)) continue;
          remaining.push(c);
        }
        if (!venue && !street) {
          if (remaining.length >= 2) {
            venue = remaining[0];
            street = remaining.slice(1).join(", ");
          } else if (remaining.length === 1) {
            if (/\d/.test(remaining[0])) {
              street = remaining[0];
            } else {
              venue = remaining[0];
            }
          }
        } else if (!street && remaining.length) {
          street = remaining.join(", ");
        }
        note = rest;
      }
    }

    if (street && ev && ev.location) {
      var locParts = ev.location.split(/\s*,\s*/);
      for (var j = 0; j < locParts.length; j++) {
        var lp = locParts[j].trim();
        if (lp && street.indexOf(lp) !== -1) {
          /* `(?!\w)`, not `\b`: after a piece ending in punctuation --
             "Asheville (NC)" -- `\b` needs a word character next, so at the
             end of the street it never matched and the city showed twice.
             Same rule as build-site-data.js's locationPartPattern(). */
          street = street
            .replace(new RegExp(",?\\s*" + escapeRegExp(lp) + "(?!\\w)", "gi"), "")
            .trim();
        }
      }
    }

    return {
      venue: venue,
      street: street,
      note: note
    };
  }

  /* The image a ticket line shows in the cart when the workshop has none. */
  var TICKET_IMAGE = "assets/img/logo.png";

  function formatTicketPrice(price) {
    return (
      "$" + (Math.round(price * 100) % 100 === 0 ? String(Math.round(price)) : price.toFixed(2))
    );
  }

  /* The ticket half of a workshop card -- a workshop from the CMS's
     "Workshops & classes" list, folded into the upcoming calendar by the
     build with kind "workshop" (scripts/build-site-data.js
     mergeWorkshopsIntoUpcoming). Three cases:
       - tickets sold here (`ticketId`): a cart button for that line, which
         workers/checkout.js prices from the same CMS entry
         (workers/state/tickets.js) -- the price on the button is display only;
       - tickets sold elsewhere (`ticketUrl`, e.g. Square): a link out;
       - no price yet: "Tickets coming soon".
     `ev.liveSpots` is the live count from /api/inventory once it has
     answered. The CMS number is where the count STARTED, so it is never shown
     as what is left -- only a live count says "Only 3 spots left" or sells
     out the button (a CMS count of 0 is the one static exception: nothing was
     ever on sale). Returns `{ info, cta }`. */
  function workshopTicketHTML(ev) {
    var ticket = classifyWorkshopTicket(ev, {
      requireId: true,
      lowStock: LOW_STOCK_THRESHOLD,
      safeUrl: safeUrl
    });
    var priceText = ticket.priceText;
    var info = priceText
      ? '<p class="event-price"><strong>' + priceText + "</strong> per person</p>"
      : "";
    if (ticket.state === "sold-out") {
      return {
        info: info + '<p class="event-spots sold-out">Sold out</p>',
        cta: '<button type="button" class="btn btn-primary btn-sm btn-block" disabled>Sold Out</button>'
      };
    }
    if (ticket.state === "low-stock" || ticket.state === "available") {
      if (ticket.state === "low-stock") {
        info +=
          '<p class="event-spots low-stock">Only ' +
          ticket.left +
          (ticket.left === 1 ? " spot" : " spots") +
          " left</p>";
      }
      return {
        info: info,
        cta:
          '<button type="button" class="btn btn-primary btn-sm btn-block yl-add-item event-ticket-btn"' +
          ' data-item-id="' +
          attrEsc(ev.ticketId) +
          '" data-item-name="' +
          attrEsc("Ticket: " + ev.name) +
          '" data-item-price="' +
          attrEsc(String(ticket.price)) +
          '" data-item-image="' +
          attrEsc(ev.image || TICKET_IMAGE) +
          '" data-item-categories="workshops"' +
          (ticket.maxQty !== null ? ' data-item-max-quantity="' + ticket.maxQty + '"' : "") +
          (priceText
            ? ' data-i18n-tpl="tpl.buyTickets"' + i18nVarsAttr({ price: priceText })
            : "") +
          ">Buy Tickets — " +
          priceText +
          "</button>"
      };
    }
    if (ticket.state === "external") {
      return {
        info: info,
        cta:
          '<a class="btn btn-primary btn-sm btn-block" href="' +
          attrEsc(ticket.ticketUrl) +
          '" target="_blank" rel="noopener noreferrer">' +
          (priceText
            ? '<span data-i18n-tpl="tpl.getTickets"' +
              i18nVarsAttr({ price: priceText }) +
              ">Get Tickets — " +
              priceText +
              "</span>"
            : "Get Tickets") +
          '<span class="sr-only"> (opens in new tab)</span></a>'
      };
    }
    return { info: info + '<p class="event-spots">Tickets coming soon</p>', cta: "" };
  }

  /* Fills the Workshops & Classes grid and shows its section only while
     there is one to show, then asks /api/inventory how many spots are left
     for the ones selling tickets here and redraws with the live counts. No
     `reveal` on these cards: the section is un-hidden by script, and a fade
     from opacity 0 there reads as blank space (scripts/reveal-check.js). */
  /* The link a workshop's Share button hands out: its own card on the events
     page. The card carries the id (eventCardHTML), and scrollToLinkedEvent()
     brings it into view once the script has drawn it. */
  function eventShareUrl(ev) {
    var origin =
      window.location && window.location.origin && /^https?:/.test(window.location.origin)
        ? window.location.origin
        : "https://yallternativeliving.com";
    return origin + "/events.html#" + encodeURIComponent(ev.id || "");
  }

  function eventShareText(ev) {
    var bits = [ev.dateLabel || ev.date, ev.venue || ev.location].filter(Boolean);
    var price = Number(ev.price);
    if (ev.kind === "workshop" && isFinite(price) && price > 0) {
      bits.push("tickets " + formatTicketPrice(price));
    }
    return ev.name + (bits.length ? " — " + bits.join(" · ") : "");
  }

  /* Share (every upcoming card): the phone's own share sheet where there is one (Messages,
     Instagram, Facebook...), otherwise the link is copied and the button
     says so; a browser that allows neither shows it to copy by hand. One
     listener for the page, since the cards are redrawn with live counts. */
  function shareEvent(ev, btn) {
    var url = eventShareUrl(ev);
    var text = eventShareText(ev);
    if (typeof window.plausible === "function") {
      window.plausible("Event Shared", { props: { event: ev.id || "" } });
    }
    function copied() {
      if (!btn) return;
      var label = btn.querySelector(".event-share-label");
      var was = label ? label.textContent : "";
      btn.classList.add("is-copied");
      if (label) label.textContent = "Link copied";
      setTimeout(function () {
        btn.classList.remove("is-copied");
        if (label) label.textContent = was;
      }, 2500);
    }
    function copyLink() {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        navigator.clipboard.writeText(url).then(copied, function () {
          prompt("Copy this link to share:", url);
        });
        return;
      }
      prompt("Copy this link to share:", url);
    }
    if (navigator.share) {
      navigator
        .share({ title: ev.name + " · Y'allternative Living", text: text, url: url })
        .catch(function (err) {
          /* Dismissed (AbortError): nothing to do. Anything else -- a
             NotAllowedError in an in-app browser or an iframe, say -- means
             the share sheet never opened, so copy the link instead of
             leaving the button dead (red team, 2026-10-08). */
          if (err && err.name === "AbortError") return;
          copyLink();
        });
      return;
    }
    copyLink();
  }

  function wireEventShare(container, list) {
    if (!container || container.getAttribute("data-share-wired") === "1") return;
    container.setAttribute("data-share-wired", "1");
    container.addEventListener("click", function (e) {
      var btn = e.target && e.target.closest ? e.target.closest(".event-share-btn") : null;
      if (!btn) return;
      var id = btn.getAttribute("data-share-event");
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].id === id) {
          shareEvent(list[i], btn);
          return;
        }
      }
    });
  }

  /* events.html#<id> -- a shared workshop link, or a search result. The
     browser looks for the anchor before main.js has drawn the cards, so it
     lands at the top; scroll to the card once it exists. */
  function scrollToLinkedEvent() {
    var hash = window.location && window.location.hash ? window.location.hash.slice(1) : "";
    if (!hash) return;
    var id;
    try {
      id = decodeURIComponent(hash);
    } catch {
      return;
    }
    var card = byId(id);
    if (card && card.classList && card.classList.contains("event-card") && card.scrollIntoView) {
      card.scrollIntoView({ block: "start" });
    }
  }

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
      typeof window.addEventListener !== "function"
    ) {
      return;
    }
    var touched = false;
    ["wheel", "touchstart", "pointerdown", "keydown"].forEach(function (type) {
      window.addEventListener(
        type,
        function () {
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

  function renderWorkshops(container, list) {
    var section = byId("workshopsSection");
    function draw() {
      container.innerHTML = list
        .map(function (ev) {
          return eventCardHTML(ev, { noReveal: true });
        })
        .join("");
    }
    draw();
    if (section) section.hidden = !list.length;
    wireEventShare(container, list);
    var selling = list.filter(function (ev) {
      return ev && ev.ticketId;
    });
    if (!selling.length || !liveStockEnabled()) return;
    fetch(LIVE_INVENTORY_URL, { headers: { Accept: "application/json" }, cache: "no-store" })
      .then(function (res) {
        return res && res.ok ? res.json() : null;
      })
      .then(function (payload) {
        var live = payload && payload.products;
        if (!live || typeof live !== "object") return;
        var moved = false;
        selling.forEach(function (ev) {
          var row = live[ev.ticketId];
          /* Only a number is a count -- the same rule applyLiveInventory
             keeps for products: a broken answer never sells out a night. */
          if (!row || row.tracked !== true || typeof row.available !== "number") return;
          if (!isFinite(row.available) || row.available < 0) return;
          ev.liveSpots = Math.floor(row.available);
          moved = true;
        });
        if (moved) draw();
      })
      .catch(function () {
        /* The cards stand as drawn. */
      });
  }

  /* A workshop's "What's included" list and "Good to know" line, from the
     CMS fields of the same names. Both optional; blank items are skipped. */
  function workshopDetailsHTML(ev) {
    var items = Array.isArray(ev.includes)
      ? ev.includes
          .map(function (it) {
            return typeof it === "string" ? it.trim() : "";
          })
          .filter(Boolean)
      : [];
    var html = "";
    if (items.length) {
      html +=
        '<p class="event-includes-label">What\'s included</p>' +
        '<ul class="event-includes">' +
        items
          .map(function (it) {
            return "<li>" + attrEsc(it) + "</li>";
          })
          .join("") +
        "</ul>";
    }
    var good = typeof ev.goodToKnow === "string" ? ev.goodToKnow.trim() : "";
    if (good) html += '<p class="event-goodtoknow">' + attrEsc(good) + "</p>";
    return html;
  }

  function eventCardHTML(ev, opts) {
    var isPast = Boolean(opts && opts.past);
    var gCalUrl = generateGoogleCalendarUrl(ev);
    var icsUri = generateIcsDataUri(ev);
    var icsFilename = getEventIcsFilename(ev);
    var gMapsUrl = generateGoogleMapsDirUrl(ev);
    var appleMapsUrl = generateAppleMapsDirUrl(ev);
    var pickupParam = encodeURIComponent(ev.id || ev.name || "Pop-up Market");

    /* Search results deep-link to events.html#<id>, so the card carries it. */
    var idAttr = ev.id ? ' id="' + attrEsc(ev.id) + '"' : "";

    var isWorkshop = ev.kind === "workshop";
    var ticket = isWorkshop && !isPast ? workshopTicketHTML(ev) : { info: "", cta: "" };

    var details = resolveEventDetails(ev);
    var venue = details.venue;
    var street = details.street;
    /* A past card no longer invites anyone to "come find our table"
       (2026-12 audit); build-site-data.js trims the static cards the same way. */
    var note = isPast
      ? String(details.note || "")
          .replace(/\s*Come find our table\.?\s*$/i, "")
          .trim()
      : details.note;

    var venueAddressHtml = "";
    if (venue && street) {
      venueAddressHtml =
        '<p class="event-venue-address">' +
        '<span class="event-place">' +
        attrEsc(venue) +
        '</span> <span class="event-addr-divider" aria-hidden="true">·</span> <span class="event-street">' +
        attrEsc(street) +
        "</span>" +
        "</p>";
    } else if (venue) {
      venueAddressHtml =
        '<p class="event-venue-address"><span class="event-place">' +
        attrEsc(venue) +
        "</span></p>";
    } else if (street) {
      venueAddressHtml =
        '<p class="event-venue-address"><span class="event-street">' +
        attrEsc(street) +
        "</span></p>";
    }

    /* A past market is a record of where the table has been. It gets no
       "Reserve / Pick Up", calendar or RSVP buttons and no directions --
       every one of those used to be rendered for past dates too, offering
       pickup at a booth that had already been packed up. */
    var actionsHtml = isPast
      ? ""
      : '<div class="event-actions-row">' +
        '<div class="event-cta-main">' +
        ticket.cta +
        (safeUrl(ev.url)
          ? '<a class="btn btn-primary btn-sm btn-block" href="' +
            attrEsc(safeUrl(ev.url)) +
            '" target="_blank" rel="noopener noreferrer">More Info / RSVP<span class="sr-only"> (opens in new tab)</span></a>'
          : "") +
        '<a class="btn ' +
        (safeUrl(ev.url) || ticket.cta ? "btn-outline" : "btn-primary") +
        ' btn-sm btn-block" href="shop.html?pickup_market=' +
        pickupParam +
        '#shop-catalog">' +
        '<svg class="yl-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/></svg> ' +
        // A workshop has no booth: the order is picked up at the night itself.
        (ev.kind === "workshop"
          ? "Order Ahead / Pick Up Here"
          : "Reserve / Pick Up at This Booth") +
        "</a>" +
        "</div>" +
        '<div class="event-calendar-row">' +
        '<div class="event-calendar-pills">' +
        '<a class="event-cal-btn" href="' +
        attrEsc(gCalUrl) +
        '" target="_blank" rel="noopener noreferrer" title="Add to Google Calendar">' +
        '<svg class="yl-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg> ' +
        '<span class="cal-btn-visible" aria-hidden="true">Google Calendar</span>' +
        '<span class="sr-only">Add to Google Calendar<span class="sr-only"> (opens in new tab)</span></span>' +
        "</a>" +
        '<a class="event-cal-btn" href="' +
        attrEsc(icsUri) +
        '" download="' +
        attrEsc(icsFilename) +
        '" title="iCal / Apple Calendar (.ics)">' +
        '<svg class="yl-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> ' +
        '<span class="cal-btn-visible" aria-hidden="true">Apple / iCal</span>' +
        '<span class="sr-only">iCal / Apple Calendar (.ics)</span>' +
        "</a>" +
        "</div>" +
        "</div>" +
        "</div>";

    return (
      '<article class="card event-card' +
      (opts && opts.noReveal ? "" : " reveal") +
      '"' +
      idAttr +
      ">" +
      (isPast
        ? ""
        : '<button type="button" class="event-share-btn" data-share-event="' +
          attrEsc(ev.id || "") +
          '" title="Share">' +
          '<svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line></svg>' +
          '<span class="sr-only event-share-label">Share ' +
          attrEsc(ev.name || "this event") +
          "</span>" +
          "</button>") +
      '<div class="card-body">' +
      '<span class="card-cat">' +
      attrEsc(ev.type || (isWorkshop ? "Workshop" : "Pop-Up Market")) +
      "</span>" +
      "<h3>" +
      attrEsc(ev.name) +
      "</h3>" +
      '<p class="event-date"><time datetime="' +
      (attrEsc(ev.date) || "") +
      '">' +
      '<svg class="yl-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg> ' +
      attrEsc(eventDateLabelWithTime(ev)) +
      "</time></p>" +
      (ev.location
        ? '<p class="event-location"><span class="event-venue-name"><svg class="yl-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"></path><circle cx="12" cy="10" r="3"></circle></svg> ' +
          attrEsc(ev.location) +
          "</span></p>"
        : "") +
      venueAddressHtml +
      (isPast || !ev.location
        ? ""
        : '<p class="event-directions-links"><a class="event-map-link" href="' +
          attrEsc(gMapsUrl) +
          '" target="_blank" rel="noopener noreferrer" aria-label="Get directions to ' +
          attrEsc(ev.name) +
          ' on Google Maps" data-i18n-tpl-aria-label="tpl.directionsGoogle"' +
          i18nVarsAttr({ event: ev.name }) +
          '>Google Maps<span class="sr-only"> directions (opens in new tab)</span></a> · <a class="event-map-link" href="' +
          attrEsc(appleMapsUrl) +
          '" target="_blank" rel="noopener noreferrer" aria-label="Get directions to ' +
          attrEsc(ev.name) +
          ' on Apple Maps" data-i18n-tpl-aria-label="tpl.directionsApple"' +
          i18nVarsAttr({ event: ev.name }) +
          '>Apple Maps<span class="sr-only"> directions (opens in new tab)</span></a></p>') +
      (note ? '<p class="event-desc">' + attrEsc(note) + "</p>" : "") +
      (isWorkshop && !isPast ? workshopDetailsHTML(ev) : "") +
      ticket.info +
      actionsHtml +
      "</div>" +
      "</article>"
    );
  }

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

  function buildFilters(row, categories, grid, allProducts, sortSelect, countEl, searchInput) {
    var concerns = (window.YL_PRODUCTS && window.YL_PRODUCTS.concerns) || [];
    var concernRow = byId("concernFilterRow");

    var pills = [
      '<button class="filter-pill active" type="button" data-filter="all" aria-pressed="true">All</button>'
    ].concat(
      categories.map(function (c) {
        return (
          '<button class="filter-pill" type="button" data-filter="' +
          attrEsc(c.id) +
          '" aria-pressed="false">' +
          attrEsc(c.label) +
          "</button>"
        );
      })
    );
    row.innerHTML = pills.join("");

    if (concernRow && concerns.length) {
      var concernPills = [
        '<button class="concern-pill active" type="button" data-concern="all" aria-pressed="true">All Vibes</button>'
      ].concat(
        concerns.map(function (c) {
          return (
            '<button class="concern-pill" type="button" data-concern="' +
            attrEsc(c.id) +
            '" aria-pressed="false">' +
            (c.icon
              ? '<span class="concern-icon" aria-hidden="true">' + attrEsc(c.icon) + "</span> "
              : "") +
            attrEsc(c.name) +
            "</button>"
          );
        })
      );
      concernRow.innerHTML = concernPills.join("");
    }

    var catLabel = {};
    categories.forEach(function (c) {
      catLabel[c.id] = c.label;
    });
    var concernLabel = {};
    concerns.forEach(function (c) {
      concernLabel[c.id] = c.name;
    });

    var state = {
      filter: "all",
      concern: "all",
      sort: sortSelect ? sortSelect.value : "featured",
      query: "",
      scent: "all",
      tags: [],
      excl: [],
      inStock: false,
      lastResultCount: 0
    };

    var siteCfg = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
    var attrWrap = byId("attributeFiltersWrap");
    var tagRow = byId("tagFilterRow");
    var allergenRow = byId("allergenFilterRow");
    var inStockBtn = byId("inStockToggleBtn");
    if (attrWrap && siteCfg.enableAllergenFilters === false) attrWrap.hidden = true;
    function syncBtns(root, attr, list) {
      if (!root) return;
      root.querySelectorAll("[" + attr + "]").forEach(function (b) {
        var on = list.indexOf(b.getAttribute(attr)) !== -1;
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }
    function syncAttrButtons() {
      syncBtns(tagRow, "data-tag", state.tags);
      syncBtns(allergenRow, "data-exclude-allergen", state.excl);
      if (inStockBtn) {
        inStockBtn.classList.toggle("active", state.inStock);
        inStockBtn.setAttribute("aria-pressed", state.inStock ? "true" : "false");
      }
    }

    /* ---------- Scent filter ----------
       Driven entirely by the optional `scent` field on each product (editable
       per product in the CMS). Nothing is hardcoded: the options are the set
       of scents actually in use. Hidden unless the shop owner has switched it
       on AND at least two distinct scents exist -- a filter offering a single
       choice, or none, is just noise.
       Rendered as a compact <select> next to Sort rather than its own row of
       pills -- with search, category pills, and sort already stacked above
       the grid, a whole extra pill row for one secondary facet read as
       clutter. A select keeps the same functionality in a single control. */
    var scentWrap = byId("scentFieldWrap");
    var scentSelect = byId("scentSelect");
    if (scentWrap && scentSelect) {
      // Collect distinct scents with a Set (O(1) membership) instead of
      // Array.indexOf on every product (which made this O(n^2)).
      var seenScents = new Set();
      allProducts.forEach(function (p) {
        var s = (p.scent || "").trim();
        if (s) seenScents.add(s);
      });
      var scents = Array.from(seenScents);
      scents.sort(function (a, b) {
        // "Unscented" is a fallback rather than a scent -- keep it last.
        if (a === "Unscented") return 1;
        if (b === "Unscented") return -1;
        return a.localeCompare(b);
      });

      if (siteCfg.enableScentFilter === false || scents.length < 2) {
        scentWrap.hidden = true;
        scentSelect.innerHTML = '<option value="all">Any</option>';
      } else {
        scentWrap.hidden = false;
        scentSelect.innerHTML =
          '<option value="all">Any</option>' +
          scents
            .map(function (s) {
              return '<option value="' + attrEsc(s) + '">' + attrEsc(s) + "</option>";
            })
            .join("");

        scentSelect.addEventListener("change", function () {
          state.scent = scentSelect.value;
          renderFromUser();
        });
      }
    }
    // Only the very first render of this grid can plausibly be showing
    // cards that are actually above the fold on initial page load -- every
    // render after that was triggered by a deliberate filter/sort click,
    // well after LCP, so it should always load lazily.
    var isFirstRender = true;

    // 2-Tier FLIR-Style Semantic & Intent Search Ontology
    var STOPWORDS = new Set([
      "a",
      "an",
      "and",
      "are",
      "as",
      "at",
      "be",
      "by",
      "for",
      "from",
      "has",
      "he",
      "in",
      "is",
      "it",
      "its",
      "of",
      "on",
      "that",
      "the",
      "to",
      "was",
      "were",
      "will",
      "with",
      "i",
      "me",
      "my",
      "we",
      "our",
      "you",
      "your",
      "them",
      "some",
      "any",
      "can",
      "do",
      "does",
      "give",
      "help",
      "need",
      "looking",
      "want",
      "find",
      "good",
      "best",
      "something"
    ]);

    /* SYNONYM_GROUPS holds single-word clusters only (botanical/INCI names,
       misspellings, plurals, one-word concern terms). expandQuery() below
       tokenizes the query on whitespace before ever consulting SYNONYM_MAP,
       so a multi-word member here (e.g. "facial hair") can only ever be
       *reached* as an expansion sibling of some other single-word member in
       its own group (typing "beard" pulls in "facial" and "hair" as bonus
       tokens) -- it can never itself be the trigger a shopper typed, because
       the tokenized query never contains a space. Phrase-level triggers
       ("sore muscles", "gift for him") belong in CATEGORY_TERMS instead,
       which matches against the raw, unsplit query string.
       Every group is query-side vocabulary only: it widens what a shopper's
       words match against, it never appears in product copy. A LAY symptom or
       sensory word may sit in a group so that a shopper's own wording finds a
       real cosmetic product -- "itchy", "cracked", "restless", "sore", "tired
       legs" -- and the product's own name/blurb/keywords still claim nothing.

       A NAMED DISEASE MAY NOT, and stopped on 2026-09-04. "insomnia",
       "anxiety", "arthritis", "pain" and "eczema" left these two tables that
       day, together with the CATEGORY_TERMS keys of the same names and
       "stress relief" (the "relief" in it is a 21 CFR 347/358 monograph verb).
       CATEGORY_TERMS is the sharper half of the problem: it maps a typed
       phrase straight onto PRODUCT IDS, so `eczema: ["shea-butter", ...]` was
       a literal disease-to-product mapping in a shipped file -- brief section
       7(b), and Case C-657/11 para 58, which holds that it is "irrelevant"
       that such a mapping is invisible to the user. Those words are surface 4
       now: the router above recognises them, strips them out of the query, and
       answers with the note. Recognising a condition is lawful; wiring it to a
       jar is the thing that is not.

       scripts/global-search.test.js pins both tables against
       MEDICAL_QUERY_TERMS, read from scripts/lib/search-enrichment-rules.js
       rather than re-typed, so the two lists cannot drift back together. */
    var SYNONYM_GROUPS = [
      // ---- Tier 1: botanicals, INCI names, misspellings & plurals ----
      ["lavender", "lavandula", "lavendula", "lavendar", "lavenders"],
      ["frankincense", "boswellia", "olibanum", "frankinsense", "frankencense"],
      ["arnica", "arnika"],
      ["calendula", "marigold", "calendual"],
      ["shea", "karite", "butyrospermum", "sheas"],
      ["cedarwood", "cedar"],
      ["eucalyptus", "eucalypt", "eucalyptis"],
      ["peppermint", "mentha", "mint", "pepermint", "peppermints"],
      ["chamomile", "camomile", "matricaria"],
      ["magnesium", "mag", "epsom", "magnesium sulfate"],
      ["beeswax", "cera", "wax"],
      ["witchhazel", "hamamelis"],
      ["patchouli", "patchouly"],
      ["palo", "santo"],
      // ---- Tier 2: sleep, calm & wind-down intent ----
      [
        "sleep",
        "insomniac",
        "bedtime",
        "nighttime",
        "slumber",
        "restless",
        "unwind",
        "relax",
        "relaxing",
        "relaxation",
        "calm",
        "calming",
        "wind-down",
        "anxious",
        "stressed",
        "stress",
        "sleepy",
        "drowsy"
      ],
      // ---- Tier 2: soreness, tension & recovery intent ----
      [
        "sore",
        "sores",
        "ache",
        "aches",
        "aching",
        "muscles",
        "muscle",
        "joint",
        "joints",
        "stiff",
        "stiffness",
        "sprain",
        "bruise",
        "bruises",
        "tension",
        "tight",
        "tightness",
        "cramp",
        "cramps",
        "knots",
        "workout",
        "recovery"
      ],
      // ---- Tier 2: dry / rough / irritated skin intent ----
      [
        "dry",
        "chapped",
        "cracked",
        "flaky",
        "flaking",
        "ashy",
        "rough",
        "hydration",
        "hydrating",
        "hydrate",
        "moisturizer",
        "moisturizing",
        "moisturize",
        "itchy",
        "itch",
        "windburn",
        "cuticles",
        "peeling",
        "dehydrated"
      ],
      /* ---- Tier 2: bug / outdoor-defense intent ----
         No pest and no bite. FIFRA is not the FD&C Act: 7 USC 136(u) makes an
         article a pesticide when it is intended for "repelling ... any pest",
         and 40 CFR 152.15 reaches the claim "(by labeling or otherwise)", so
         naming the pest IS the claim and there is no lay register that escapes
         it. "mosquito"/"mosquitoes"/"mosquitos"/"tick"/"ticks"/"bites"/"bite"
         went to the router on 2026-09-04, where "repellent" already was; brief
         7(g), the bug-spray paragraph. "bug" and "insect" stay: they name no
         pest and no effect, and "bug spray" is the shop's own product form. */
      [
        "bug",
        "bugs",
        "chiggers",
        "chigger",
        "gnat",
        "gnats",
        "insects",
        "insect",
        "camping",
        "hiking",
        "outdoors",
        "trail"
      ],
      // ---- Tier 2: witchy / cleansing / protection intent ----
      [
        "smudge",
        "cleansing",
        "cleanse",
        "energy",
        "smoke-free",
        "aura",
        "protection",
        "banishing",
        "banish",
        "witchy",
        "witch",
        "spell",
        "spells",
        "ritual",
        "amulet",
        "amulets",
        "talisman",
        "talismans",
        "warding"
      ],
      // ---- Tier 2: shimmer / glow intent ----
      [
        "shimmer",
        "glow",
        "glitter",
        "sparkle",
        "radiance",
        "highlight",
        "highlighter",
        "bronzer",
        "illuminator"
      ],
      // ---- Tier 2: beard / facial-hair grooming intent ----
      ["beard", "mustache", "stubble", "grooming", "beards"],
      // ---- Tier 2: bath / soak intent ----
      ["bath", "soak", "soaking", "tub", "epsom", "salts", "soaks"],
      // ---- Tier 2: exfoliation intent ----
      ["scrub", "scrubs", "exfoliant", "exfoliate", "exfoliating", "polish"],
      // ---- Tier 2: fragrance-free / sensitive-skin intent ----
      // No "hypoallergenic"/"baby-safe": substantiation claims (brief 7(g)),
      // refused in the build's table for the same reason.
      ["unscented", "fragrance-free", "sensitive", "gentle", "allergy"],
      // ---- Tier 2: gifting intent ----
      [
        "gift",
        "gifts",
        "voucher",
        "vouchers",
        "present",
        "presents",
        "certificate",
        "birthday",
        "gifting"
      ],
      // ---- Tier 2: pride / queer / Southern-goth brand vocabulary ----
      ["pride", "queer", "lgbtq", "rainbow", "stag"],
      // ---- Tier 2: scent-family vocabulary (matches the p.scent field) ----
      ["bourbon", "vanilla"],
      ["citrus", "bright", "citrusy"],
      ["woodsy", "herbal", "woods"],
      ["fresh", "crisp"]
    ];

    /* CATEGORY_TERMS maps a query phrase (checked against the *raw* query
       string, so multi-word phrases work here even though they can't as
       SYNONYM_GROUPS members) straight to product ids, adding a flat
       hypernym bonus in matchesQuery() regardless of what text happens to be
       in that product's blurb/keywords. Every id below is validated against
       assets/data/products.json by scripts/semantic-search.test.js -- a
       stale id here is a silent no-op in the browser (matchesQuery only
       ever bonuses ids present in the current product list), so the test
       exists to catch that before a shopper does. */
    var CATEGORY_TERMS = {
      // ---- deodorant ----
      deodorant: ["cream-deodorant"],
      "aluminum free": ["cream-deodorant"],
      underarm: ["cream-deodorant"],
      // ---- sleep / wind-down ----
      sleep: ["sleep-salve", "lavender-soak", "bath-tea"],
      bedtime: ["sleep-salve", "lavender-soak", "bath-tea"],
      relax: ["sleep-salve", "lavender-soak", "bath-tea"],
      relaxation: ["sleep-salve", "lavender-soak", "bath-tea"],
      calm: ["sleep-salve", "lavender-soak", "bath-tea"],
      // ---- sore muscles / joints / recovery ----
      "sore muscles": ["miracle-balm", "backroad-soak", "frankincense-salve"],
      muscle: ["miracle-balm", "backroad-soak", "frankincense-salve"],
      joint: ["miracle-balm", "backroad-soak", "frankincense-salve"],
      workout: ["backroad-soak", "miracle-balm", "frankincense-salve"],
      "post workout": ["backroad-soak", "miracle-balm", "frankincense-salve"],
      gym: ["backroad-soak", "miracle-balm", "frankincense-salve"],
      // ---- dry / rough / chapped skin ----
      "dry skin": [
        "shea-butter",
        "whipped-body-butter",
        "hand-scrub",
        "sugar-scrub",
        "frankincense-salve"
      ],
      chapped: [
        "shea-butter",
        "whipped-body-butter",
        "hand-scrub",
        "sugar-scrub",
        "frankincense-salve"
      ],
      moisturizer: [
        "shea-butter",
        "whipped-body-butter",
        "hand-scrub",
        "sugar-scrub",
        "frankincense-salve"
      ],
      hydration: [
        "shea-butter",
        "whipped-body-butter",
        "hand-scrub",
        "sugar-scrub",
        "frankincense-salve"
      ],
      "hand cream": ["hand-scrub", "miracle-balm", "shea-butter"],
      "hand lotion": ["miracle-balm", "shea-butter"],
      cuticles: ["frankincense-salve", "miracle-balm"],
      windburn: ["frankincense-salve"],
      // ---- exfoliation ----
      exfoliate: ["sugar-scrub", "hand-scrub"],
      exfoliant: ["sugar-scrub", "hand-scrub"],
      scrub: ["sugar-scrub", "hand-scrub"],
      // ---- bug / outdoor defense ----
      bug: ["bug-spray", "miracle-balm"],
      insect: ["bug-spray", "miracle-balm"],
      camping: ["bug-spray"],
      hiking: ["bug-spray"],
      outdoor: ["bug-spray"],
      // ---- witchy / cleansing / protection ----
      smudge: ["cleansing-spray", "porch-sweep-spray", "protection-keychain"],
      energy: ["cleansing-spray", "porch-sweep-spray", "protection-keychain"],
      clearing: ["cleansing-spray", "porch-sweep-spray", "protection-keychain"],
      witchy: ["protection-keychain", "cleansing-spray", "porch-sweep-spray"],
      ritual: ["protection-keychain", "cleansing-spray", "porch-sweep-spray"],
      spell: ["protection-keychain", "cleansing-spray", "porch-sweep-spray"],
      // ---- beard / grooming ----
      beard: ["beard-salve"],
      grooming: ["beard-salve"],
      mustache: ["beard-salve"],
      "beard oil": ["beard-salve"],
      "beard balm": ["beard-salve"],
      // ---- shimmer / glow (single-word "glow" stays shimmer-only on
      //      purpose -- "daily glow" below is the broader concern-based
      //      phrase so it doesn't dilute that directional precision) ----
      shimmer: ["shimmer-oil"],
      glow: ["shimmer-oil"],
      glitter: ["shimmer-oil"],
      highlighter: ["shimmer-oil"],
      "daily glow": [
        "miracle-balm",
        "beard-salve",
        "shimmer-oil",
        "sugar-scrub",
        "whipped-body-butter"
      ],
      // ---- fragrance-free / sensitive skin ----
      unscented: ["miracle-balm"],
      "fragrance free": ["miracle-balm"],
      "sensitive skin": ["miracle-balm"],
      hypoallergenic: ["miracle-balm"],
      // ---- vegan / plant-based (tag-based, not a haystack field, so this
      //      hypernym bonus is the only way these queries reach every
      //      vegan-tagged product) ----
      vegan: [
        "shimmer-oil",
        "hand-scrub",
        "lavender-soak",
        "backroad-soak",
        "bug-spray",
        "sugar-scrub",
        "whipped-body-butter",
        "cleansing-spray",
        "bath-tea",
        "porch-sweep-spray"
      ],
      woodsy: ["frankincense-salve", "beard-salve"],
      // ---- gifting ----
      gift: ["yallternative-gift-card"],
      voucher: ["yallternative-gift-card"],
      "gift for him": ["beard-salve", "hand-scrub", "yallternative-gift-card"],
      "gift for her": [
        "shea-butter",
        "shimmer-oil",
        "sugar-scrub",
        "whipped-body-butter",
        "yallternative-gift-card"
      ],
      "stocking stuffer": [
        "miracle-balm",
        "beard-salve",
        "protection-keychain",
        "yallternative-gift-card"
      ],
      "self care gift": ["sleep-salve", "lavender-soak", "shea-butter", "yallternative-gift-card"],
      "bridesmaid gift": ["shimmer-oil", "sugar-scrub", "shea-butter"],
      "hostess gift": ["cleansing-spray", "porch-sweep-spray", "bath-tea"],
      // ---- pride / queer apparel ----
      pride: ["tank-top", "unisex-tshirt", "sugar-scrub", "whipped-body-butter"],
      queer: ["tank-top", "unisex-tshirt", "sugar-scrub", "whipped-body-butter"],
      lgbtq: ["tank-top", "unisex-tshirt", "sugar-scrub", "whipped-body-butter"],
      // ---- apparel ----
      shirt: ["unisex-tshirt", "tank-top"],
      tshirt: ["unisex-tshirt", "tank-top"],
      tank: ["tank-top"]
    };

    var SYNONYM_MAP = new Map();
    SYNONYM_GROUPS.forEach(function (group) {
      group.forEach(function (term) {
        var termNorm = term.toLowerCase().trim();
        if (!SYNONYM_MAP.has(termNorm)) {
          SYNONYM_MAP.set(termNorm, new Set());
        }
        group.forEach(function (sibling) {
          if (sibling !== term) {
            SYNONYM_MAP.get(termNorm).add(sibling.toLowerCase().trim());
          }
        });
      });
    });

    /* Bilingual Spanish -> English apothecary aliases (accent-stripped).
       Kept inside the STOPWORDS..matchesQuery slice so the standalone unit
       harness in scripts/challenger-search-scoring.test.js executes the exact
       same closure without extra globals. Runs strictly AFTER medicalQueryRoute. */
    /**
     * Tokenise and widen a query -- and route it first.
     *
     * THE ROUTER LIVES HERE NOW, not in render(). It ran in the UI layer until
     * 2026-09-05, which meant the shop grid and the modal each stripped the
     * medical tokens themselves before calling in, and a caller who used the
     * engine directly got a disease word matched against the catalogue. Nothing
     * a shopper could reach did that, but "nothing reaches it" is a claim about
     * today's call sites, and the whole point of surface 4 is that a disease
     * word maps to no product -- which is a property of the engine or it is not
     * a property at all.
     *
     * The detection result rides along on the context rather than being
     * re-derived: `medical` is what renderMedicalNote() needs, and
     * `medicalOnly` is the case where the shopper typed nothing BUT medical
     * words. That second flag is load-bearing -- an empty query means "match
     * everything" to matchesQuery(), so without it one disease word would show
     * the entire catalogue -- and it is enforced inside matchesQuery() for the
     * same reason the stripping moved here.
     *
     * @param {string} rawQuery what the shopper typed, untouched.
     * @return {{exact: string, tokens: !Array<string>, expandedTokens: !Set,
     *           hypernymTargets: !Set, medical: ?Object, medicalOnly: boolean}}
     */
    function expandQuery(rawQuery) {
      var medical = medicalQueryRoute(rawQuery);
      var routed = medical ? medical.strippedQuery : rawQuery;
      var q = normalizeSearchDiacritics(typeof routed === "string" ? routed : "")
        .toLowerCase()
        .trim();
      if (!q)
        return {
          exact: "",
          tokens: [],
          expandedTokens: new Set(),
          hypernymTargets: new Set(),
          medical: medical,
          medicalOnly: !!medical
        };

      var rawTokens = q
        .replace(/[^\w\s-]/g, " ")
        .split(/\s+/)
        .filter(Boolean);
      var phraseReplaced = replaceSpanishSearchPhrases(rawTokens);
      var effectiveQ = phraseReplaced.changed ? phraseReplaced.tokens.join(" ") : q;
      var tokens = phraseReplaced.tokens.filter(function (w) {
        return w.length > 1 && !STOPWORDS.has(w);
      });
      var expandedTokens = new Set(tokens);
      var hypernymTargets = new Set();

      var directAndSpanishTokens = tokens.slice();
      tokens.forEach(function (t) {
        if (Object.prototype.hasOwnProperty.call(SPANISH_SEARCH_ALIASES, t)) {
          SPANISH_SEARCH_ALIASES[t].split(" ").forEach(function (enTok) {
            expandedTokens.add(enTok);
            if (directAndSpanishTokens.indexOf(enTok) === -1) directAndSpanishTokens.push(enTok);
          });
        }
      });

      directAndSpanishTokens.forEach(function (t) {
        if (SYNONYM_MAP.has(t)) {
          SYNONYM_MAP.get(t).forEach(function (syn) {
            syn.split(/\s+/).forEach(function (st) {
              expandedTokens.add(st);
            });
          });
        }
      });

      Object.keys(CATEGORY_TERMS).forEach(function (cat) {
        if (effectiveQ.indexOf(cat) !== -1 || directAndSpanishTokens.includes(cat)) {
          CATEGORY_TERMS[cat].forEach(function (targetId) {
            hypernymTargets.add(targetId);
          });
        }
      });

      return {
        exact: effectiveQ,
        tokens: tokens,
        expandedTokens: expandedTokens,
        hypernymTargets: hypernymTargets,
        medical: medical,
        medicalOnly: false
      };
    }

    function matchesQuery(p, qContext) {
      /* A query that was ONLY router words matches nothing -- not "everything",
         which is what an empty `exact` means one line below. The note above the
         grid is the answer; a product is not. */
      if (qContext && qContext.medicalOnly) return { matched: false, score: 0 };
      if (!qContext || !qContext.exact) return { matched: true, score: 1.0 };
      var q = qContext.exact;
      var concernNames = Array.isArray(p.concerns)
        ? p.concerns
            .map(function (cid) {
              return concernLabel[cid] || cid;
            })
            .join(" ")
        : "";
      /* Boolean substring filter, not a ranking, so the bot's keywords widen
         what the shop box finds without being able to reorder anything. */
      var keywordList = (Array.isArray(p.keywords) ? p.keywords : [])
        .concat(Array.isArray(p.autoKeywords) ? p.autoKeywords : [])
        .join(" ");
      var ingredientList = Array.isArray(p.ingredients) ? p.ingredients.join(" ") : "";
      var haystack = (
        p.name +
        " " +
        p.blurb +
        " " +
        (catLabel[p.category] || p.category) +
        " " +
        (p.scent || "") +
        " " +
        concernNames +
        " " +
        keywordList +
        " " +
        ingredientList
      ).toLowerCase();

      var score = 0;
      var isExact = false;
      var onSale = !(p.comingSoon || p.stock === 0);

      // 1. Exact Substring Match Guarantee (Floored >= 2.0, Ranked Top)
      if (haystack.indexOf(q) !== -1) {
        isExact = true;
        score += 2.0;
        /* More than any pile of synonyms can add: typing a product's own
           name put another product first (live audit 2026-12-11). One word
           of it only does that for something on sale today, so "spell" still
           leads with the one that can be bought. */
        if (p.name && p.name.toLowerCase().indexOf(q) !== -1) {
          score += onSale || q.indexOf(" ") !== -1 ? 20 : 3;
        }
      }

      // 2. Tier 2 Hypernym Target
      if (qContext.hypernymTargets.has(p.id)) {
        score += 1.8;
      }

      // 3. Token & Synonym Coverage
      var matchedTokens = 0;
      qContext.expandedTokens.forEach(function (tok) {
        if (haystack.indexOf(tok) !== -1) {
          matchedTokens++;
          score += 0.5;
          if (p.name && p.name.toLowerCase().indexOf(tok) !== -1) score += 1.0;
          if (keywordList.indexOf(tok) !== -1) score += 0.8;
        }
      });

      /* A single expanded token found only in an ingredient list used to
         qualify a product ("eczema" returned the keychain and both room
         mists). A match now needs an exact hit, a hypernym target, or at
         least one token that landed in the name, the keywords, or two
         places -- i.e. a score of 1.0 or more. */
      var passed =
        isExact || qContext.hypernymTargets.has(p.id) || (matchedTokens > 0 && score >= 1.0);

      // 4. Bounded typo-tolerant fallback (strictly after exact/synonym + medical routing)
      if (!passed && Array.isArray(qContext.tokens) && qContext.tokens.length) {
        var ownerFields = (
          (p.name || "") +
          " " +
          (p.scent || "") +
          " " +
          (catLabel[p.category] || p.category || "") +
          " " +
          (Array.isArray(p.keywords) ? p.keywords.join(" ") : "")
        )
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, " ")
          .split(/\s+/)
          .filter(function (w) {
            return w.length >= 4 && w.length <= 24;
          });
        var fuzzyTokens = qContext.tokens.slice(0, 6);
        var bestFuzzy = 0;
        for (var fi = 0; fi < fuzzyTokens.length; fi++) {
          var qTok = fuzzyTokens[fi];
          if (qTok.length < 4 || qTok.length > 24) continue;
          var maxDist = qTok.length <= 6 ? 1 : 2;
          for (var ci = 0; ci < ownerFields.length; ci++) {
            var dist = damerauLevenshtein(qTok, ownerFields[ci], maxDist);
            if (dist <= maxDist) {
              bestFuzzy = Math.max(bestFuzzy, dist === 1 ? 0.45 : 0.25);
              break;
            }
          }
        }
        if (bestFuzzy > 0) {
          return { matched: true, score: bestFuzzy, isExact: false };
        }
      }

      return {
        matched: passed && score > 0,
        score: score,
        isExact: isExact
      };
    }

    function render() {
      syncShopUrl();
      var pMap = getProductMap();
      /* expandQuery() routes the query itself and hands back what it found, so
         this reads the answer rather than working it out a second time. "wound
         salve" is matched as "salve", "cure for itchy skin" as "itchy skin",
         and `medicalOnly` is the case where nothing ordinary was typed at all
         -- which matchesQuery() enforces, and which the bundle branch below
         still has to honour on its own because bundles never go through it. */
      var qCtx = expandQuery(state.query);
      var medical = qCtx.medical;
      var medicalOnly = qCtx.medicalOnly;
      var q = qCtx.exact;
      var bundlesSection = qs(".bundles-section");
      renderMedicalNote(grid, medical, "shopMedicalNote");
      setMedicalNoindex("shop", !!medical);
      /* An empty grid normally means "still loading" and draws the skeleton
         shimmer (see #shopGrid:empty in styles.css). A medical-only query
         leaves it empty on purpose, and a shimmer there would promise a
         catalogue that is never coming. */
      if (grid && grid.classList) grid.classList.toggle("yl-grid-answered", medicalOnly);

      if (state.filter === "gift-sets") {
        var filteredBundles = filterBundlesList(
          window.YL_PRODUCTS.bundles,
          pMap,
          q,
          state.concern,
          state.scent,
          state.tags,
          state.excl,
          qCtx.expandedTokens
        );

        if (typeof sortProducts === "function" && state.sort && state.sort !== "featured") {
          filteredBundles = sortProducts(
            filteredBundles.map(function (b) {
              var full = (b.productIds || []).reduce(function (sum, id) {
                var p = pMap ? pMap.get(id) : null;
                return sum + (p ? p.originalPrice || p.price || 0 : 0);
              }, 0);
              var bundlePrice = bundlePriceFor(b, full, 0);
              return Object.assign({}, b, { price: bundlePrice });
            }),
            state.sort
          );
        }
        /* Same guard as the product grid below: a query that was only medical
           words has nothing ordinary left to match on, and an empty query here
           would mean "every set". */
        if (medicalOnly) filteredBundles = [];

        if (filteredBundles.length || medicalOnly) {
          grid.innerHTML = bundlesHTML(filteredBundles, pMap);
          wireReveal(grid);
        } else {
          /* Nothing was drawn here, so the empty grid went on shimmering
             like a page still loading (live audit 2026-12-11). */
          renderCards(grid, []);
        }
        state.lastResultCount = filteredBundles.length;

        if (bundlesSection) bundlesSection.style.display = "none";

        if (countEl) {
          if (!filteredBundles.length) {
            sayNoMatch(countEl, "No gift sets match", q && !medical);
          } else {
            setTpl(
              countEl,
              "Showing " +
                filteredBundles.length +
                " of " +
                window.YL_PRODUCTS.bundles.length +
                " gift sets",
              "tpl.shopSetCount",
              { shown: filteredBundles.length, total: window.YL_PRODUCTS.bundles.length }
            );
          }
        }
      } else {
        var filtered =
          state.filter === "all"
            ? allProducts
            : allProducts.filter(function (p) {
                return p.category === state.filter;
              });

        if (state.concern && state.concern !== "all") {
          filtered = filtered.filter(function (p) {
            return Array.isArray(p.concerns) && p.concerns.includes(state.concern);
          });
        }

        if (state.scent && state.scent !== "all") {
          filtered = filtered.filter(function (p) {
            return (p.scent || "") === state.scent;
          });
        }

        if (state.tags.length || state.excl.length || state.inStock) {
          filtered = filtered.filter(function (p) {
            return (
              (!state.inStock ||
                !(p.comingSoon === true || p.stock === 0 || p.inStock === false)) &&
              matchList(p.tags, state.tags) &&
              matchList(p.allergens, state.excl, 1)
            );
          });
        }

        var scoredList = [];
        filtered.forEach(function (p) {
          var res = matchesQuery(p, qCtx);
          if (res.matched) {
            scoredList.push({ product: p, score: res.score });
          }
        });

        var sortedProducts;
        if (q && (!state.sort || state.sort === "featured" || state.sort === "default")) {
          scoredList.sort(function (a, b) {
            return b.score - a.score;
          });
          sortedProducts = scoredList.map(function (item) {
            return item.product;
          });
        } else {
          var matchedProds = scoredList.map(function (item) {
            return item.product;
          });
          sortedProducts = sortProducts(matchedProds, state.sort);
        }

        if (medicalOnly) {
          /* Zero tiles, and NOT the "No Apothecary Items Found" panel: that
             panel is the right answer to a search that failed, and this search
             did not fail. It was answered, by the note directly above the
             empty grid. matchesQuery() has already returned nothing for every
             product, so this branch exists for the grid markup, not the list. */
          grid.innerHTML = "";
        } else if (
          isFirstRender &&
          state.filter === "all" &&
          state.concern === "all" &&
          state.scent === "all" &&
          !state.tags.length &&
          !state.excl.length &&
          !state.inStock &&
          !q &&
          (!state.sort || state.sort === "featured" || state.sort === "default") &&
          canHydrateStaticCards(grid, sortedProducts)
        ) {
          hydrateStaticCards(grid, sortedProducts);
        } else {
          renderCards(grid, sortedProducts, { eagerFirst: isFirstRender });
        }
        isFirstRender = false;
        state.lastResultCount = sortedProducts.length;

        if (!medicalOnly && state.filter === "all") {
          renderBundles(window.YL_PRODUCTS, q, state.concern, state.scent, state.tags, state.excl);
        } else {
          if (bundlesSection) bundlesSection.style.display = "none";
        }

        if (countEl) {
          if (medicalOnly) {
            /* Deliberately empty. Every other branch here quotes the shopper's
               own words back at her, and the one thing this page must never
               render is the disease word she typed -- a rendered label is what
               FDA and the CJEU actually cite. The note above the grid is a
               live region of its own, so nothing is lost to a screen reader. */
            setTpl(countEl, "");
          } else if (!sortedProducts.length) {
            /* "that criteria" is one criterion, "--" is not a dash the rest
               of the site uses, and the copy told the shopper to reset with
               no control in the filter bar to reset with. The control does
               exist -- #resetFiltersBtn, rendered by renderCards() in the
               empty grid immediately below this line -- so say where it is
               (live audit L3). The query is quoted back only when the router
               did not recognise a medical word in it. */
            sayNoMatch(countEl, "No goods match", q && !medical);
          } else {
            var label = state.filter === "all" ? "goods" : catLabel[state.filter] || "goods";
            var concernNote =
              state.concern !== "all"
                ? " for " + (concernLabel[state.concern] || state.concern).toLowerCase()
                : "";
            /* Denominator is the size of the thing being counted, not the
               whole catalog: "Showing 3 of 20 salves & balms" counted salves
               against every product on the site, while the gift-set branch
               above correctly counted sets against sets, and the mismatch
               read as a bug (live audit nit). */
            var categoryTotal =
              state.filter === "all"
                ? allProducts.length
                : allProducts.filter(function (p) {
                    return p && p.category === state.filter;
                  }).length;
            setTpl(
              countEl,
              "Showing " +
                sortedProducts.length +
                " of " +
                categoryTotal +
                " " +
                label.toLowerCase() +
                concernNote,
              "tpl.shopCount",
              { shown: sortedProducts.length, total: categoryTotal }
            );
          }
        }
      }
      var eyebrowProductCount = byId("eyebrowProductCount");
      if (eyebrowProductCount) {
        var activeHandmade = allProducts.filter(function (p) {
          return !p.comingSoon && p.id !== "yallternative-gift-card";
        }).length;
        eyebrowProductCount.textContent = activeHandmade;
      }
      renderActiveFilters(medical);
      syncSheetApplyCount();
    }

    /* ---------- Re-anchor after a filter the SHOPPER applied ----------
       The phone's search / Filter / Sort row is sticky, so it can be used
       from anywhere in the grid. Typing "deodorant" at scrollY 9000 left the
       count reading "Showing 1 of 22 goods" with the one result 8,000px above
       the screen and the reviews section on it (2026-12 shop audit). After a
       render the shopper asked for, when the top of the grid is above the
       sticky stack, jump (instantly: a smooth scroll across 8,000px is its
       own bug, and reduced-motion shoppers must not get one) so the result
       count sits just under that stack.
       NOT called for the first render, for a hashchange (applyHashFilter
       scrolls on its own) or on a Back / bfcache restore, none of which come
       through these handlers: the browser's own scroll restoration there is
       exact and must stay that way. And a no-op whenever the grid's top is
       already on screen, which is every desktop case, where the toolbar is
       not sticky and sits right above the grid. */
    function stickyStackBottom() {
      var bottom = 0;
      var header = qs(".site-header");
      if (header) {
        var hRect = header.getBoundingClientRect();
        if (hRect.bottom > 0) bottom = hRect.bottom;
      }
      var controls = byId("shopControls");
      if (controls && window.getComputedStyle(controls).position === "sticky") {
        bottom += controls.getBoundingClientRect().height;
      }
      return Math.round(bottom);
    }

    function anchorResults() {
      if (!grid || typeof grid.getBoundingClientRect !== "function") return;
      var stack = stickyStackBottom();
      if (grid.getBoundingClientRect().top >= stack) return;
      var chips = byId("shopActiveFilters");
      var anchor = chips && !chips.hidden && chips.offsetParent !== null ? chips : countEl || grid;
      var y = window.scrollY + anchor.getBoundingClientRect().top - stack - 8;
      try {
        window.scrollTo({ top: Math.max(0, y), left: 0, behavior: "instant" });
      } catch {
        window.scrollTo(0, Math.max(0, y));
      }
    }

    /* While the phone's filter sheet is open the page behind it is not
       where the shopper is looking, and body.shop-sheet-open un-sticks the
       header and the toolbar (measured: the sticky stack read 62px instead
       of 172px and the results landed under the header). The jump waits for
       the sheet to close, however it is closed. */
    var anchorWhenSheetCloses = false;
    /* What the grid holds, in order. Tapping Soaks and then All in the sheet
       ends where it began; the page jumped 2,100px anyway because any render
       armed the anchor. The jump is for a result that changed. */
    function gridSignature() {
      if (!grid || typeof grid.querySelectorAll !== "function") return "";
      return Array.from(grid.querySelectorAll("article.card[data-id]"), function (card) {
        return card.getAttribute("data-id");
      }).join("|");
    }
    var gridWhenSheetOpened = null;
    function noteSheetOpened() {
      gridWhenSheetOpened = gridSignature();
      anchorWhenSheetCloses = false;
    }
    function renderFromUser() {
      render();
      if (document.body.classList.contains("shop-sheet-open")) {
        anchorWhenSheetCloses = gridSignature() !== gridWhenSheetOpened;
        return;
      }
      anchorResults();
    }

    /* The sheet's primary button says what closing it will show: filters
       apply live, so a bare "Apply" promised a step that does not exist. The
       CMS word stays (shop.filterUi.applyButton) and the count follows it:
       "Apply (5 results)". */
    function sayNoMatch(el, lead, quoteIt) {
      var tail = " \u2014 try resetting your filters with the button below.";
      var typed = state.query.trim();
      if (quoteIt)
        setTpl(el, lead + ' "' + typed + '"' + tail, "tpl.shopNoMatch", { query: typed });
      else setTpl(el, lead + " those filters" + tail, "tpl.shopNoMatchFilters", {});
    }

    var sheetApplyCount = byId("shopSheetApplyCount");
    function syncSheetApplyCount() {
      if (!sheetApplyCount) return;
      var n = Number(state.lastResultCount) || 0;
      setTpl(
        sheetApplyCount,
        "(" + n + (n === 1 ? " result)" : " results)"),
        n === 1 ? "tpl.sheetResultsOne" : "tpl.sheetResultsOther",
        { count: n }
      );
    }

    /* ---------- Active-filter chips + phone Filter badge ----------
       One chip per non-default control (category, concern, scent, search),
       each removable on its own, plus "Clear all". Rendered on every
       render() so the chips, the badge on the phone Filter button and the
       URL (syncShopUrl) can never disagree about what is applied. Removing
       a chip goes through the control it mirrors -- a click on the "All"
       pill, a change on the select -- so the pills' own aria-pressed state
       and every listener attached to them stay the single source of truth.
       The markup is static in shop.html (hidden on desktop, where the full
       toolbar is always visible), so this is a no-op off the shop page. */
    var activeFiltersWrap = byId("shopActiveFilters");
    var activeFiltersList = byId("shopActiveFiltersList");
    var filterCountBadge = byId("shopFilterCount");
    var filterOpenBtn = byId("shopFilterOpenBtn");

    function btnLabel(container, attr, val) {
      var el = container ? container.querySelector("[" + attr + '="' + val + '"]') : null;
      return el ? el.textContent.trim() : val;
    }

    function renderActiveFilters(medical) {
      var chips = [];
      if (state.filter !== "all") {
        chips.push({ kind: "category", label: catLabel[state.filter] || state.filter });
      }
      if (state.concern !== "all") {
        chips.push({ kind: "concern", label: concernLabel[state.concern] || state.concern });
      }
      if (state.scent !== "all") chips.push({ kind: "scent", label: state.scent });
      state.tags.forEach(function (t) {
        chips.push({ kind: "tag", value: t, label: btnLabel(tagRow, "data-tag", t) });
      });
      state.excl.forEach(function (a) {
        chips.push({
          kind: "allergen",
          value: a,
          label: btnLabel(allergenRow, "data-exclude-allergen", a)
        });
      });
      if (state.inStock) {
        chips.push({
          kind: "instock",
          label: inStockBtn ? inStockBtn.textContent.trim() : "In-Stock Only"
        });
      }
      var q = String((medical ? medical.strippedQuery : state.query) || "").trim();
      if (q) chips.push({ kind: "q", label: "“" + q + "”" });
      /* The badge counts filters, not the search: the search box is always
         on screen next to the button, so its own text is its indicator. */
      var filterCount = chips.filter(function (c) {
        return c.kind !== "q";
      }).length;
      if (filterCountBadge) {
        filterCountBadge.textContent = String(filterCount);
        filterCountBadge.hidden = filterCount === 0;
      }
      if (filterOpenBtn) {
        if (filterCount > 0) {
          filterOpenBtn.setAttribute("aria-describedby", "shopActiveFiltersLabel shopFilterCount");
        } else {
          filterOpenBtn.removeAttribute("aria-describedby");
        }
      }
      if (!activeFiltersWrap || !activeFiltersList) return;
      activeFiltersWrap.hidden = chips.length === 0;
      activeFiltersList.innerHTML = chips
        .map(function (c) {
          var id = "shopChipLabel-" + c.kind + (c.value ? "-" + c.value : "");
          /* aria-labelledby: the hidden shared "Remove" span first, then the
             chip's own label -- "Remove Salves & Balms" -- with no string
             assembled in JS, so both halves stay translatable text nodes. */
          return (
            '<button type="button" class="shop-chip" data-chip="' +
            c.kind +
            '"' +
            (c.value ? ' data-chip-value="' + attrEsc(c.value) + '"' : "") +
            ' aria-labelledby="shopChipRemoveLabel ' +
            id +
            '"><span id="' +
            id +
            '">' +
            attrEsc(c.label) +
            '</span><span class="shop-chip-x" aria-hidden="true">×</span></button>'
          );
        })
        .join("");
    }

    function clearOneFilter(kind, value) {
      var allPill;
      if (kind === "category") {
        allPill = row.querySelector('.filter-pill[data-filter="all"]');
        if (allPill) allPill.click();
      } else if (kind === "concern" && concernRow) {
        allPill = concernRow.querySelector('.concern-pill[data-concern="all"]');
        if (allPill) allPill.click();
      } else if (kind === "scent" && scentSelect) {
        scentSelect.value = "all";
        scentSelect.dispatchEvent(new Event("change"));
      } else if (kind === "tag" || kind === "allergen" || kind === "instock") {
        if (kind === "tag") toggleListValue(state.tags, value);
        else if (kind === "allergen") toggleListValue(state.excl, value);
        else state.inStock = false;
        syncAttrButtons();
        renderFromUser();
      } else if (kind === "q") {
        if (searchInput) searchInput.value = "";
        state.query = "";
        renderFromUser();
      }
    }

    if (activeFiltersList) {
      activeFiltersList.addEventListener("click", function (e) {
        var chip = e.target.closest(".shop-chip[data-chip]");
        if (!chip) return;
        clearOneFilter(chip.getAttribute("data-chip"), chip.getAttribute("data-chip-value"));
        /* The chip just clicked is gone; keep the keyboard somewhere useful. */
        var next = activeFiltersList.querySelector(".shop-chip");
        (next || filterOpenBtn || searchInput || row).focus();
      });
    }

    row.addEventListener("click", function (e) {
      var btn = e.target.closest(".filter-pill");
      if (!btn) return;
      state.filter = btn.getAttribute("data-filter");
      syncBtns(row, "data-filter", [state.filter]);
      renderFromUser();
    });

    if (concernRow) {
      concernRow.addEventListener("click", function (e) {
        var btn = e.target.closest(".concern-pill");
        if (!btn) return;
        state.concern = btn.getAttribute("data-concern");
        syncBtns(concernRow, "data-concern", [state.concern]);
        renderFromUser();
      });
    }

    function toggleListValue(list, val) {
      var idx = list.indexOf(val);
      if (idx === -1) list.push(val);
      else list.splice(idx, 1);
    }
    if (tagRow) {
      tagRow.addEventListener("click", function (e) {
        var b = e.target.closest("[data-tag],#inStockToggleBtn");
        if (!b) return;
        if (b === inStockBtn) state.inStock = !state.inStock;
        else toggleListValue(state.tags, b.getAttribute("data-tag"));
        syncAttrButtons();
        renderFromUser();
      });
    }
    if (allergenRow) {
      allergenRow.addEventListener("click", function (e) {
        var b = e.target.closest("[data-exclude-allergen]");
        if (!b) return;
        toggleListValue(state.excl, b.getAttribute("data-exclude-allergen"));
        syncAttrButtons();
        renderFromUser();
      });
    }

    function selectHasOption(select, value) {
      return Array.from(select.options || []).some(function (o) {
        return o.value === value;
      });
    }

    /* Mirror the toolbar into the address bar (replaceState: no history
       spam) so "Soaks + Dry Skin + Price: Low to High" can be shared, saved
       and returned to with Back -- until 2026-09-09 every click here left
       the URL at plain /shop.html. Only this toolbar's own keys are touched;
       anything else on the query string (?lang=, ?market-alerts=) is kept.
       A category hash (#soaks) is dropped once a category is chosen here,
       because the hash would win over ?category= on the next load. */
    var urlSyncReady = false;
    function syncShopUrl() {
      if (!urlSyncReady || typeof history === "undefined" || !history.replaceState) return;
      try {
        var params = new URLSearchParams(window.location.search);
        params.delete("filter");
        params.delete("vibe");
        var setOrDrop = function (key, value, isDefault) {
          if (value && !isDefault) params.set(key, value);
          else params.delete(key);
        };
        setOrDrop("category", state.filter, state.filter === "all");
        setOrDrop("concern", state.concern, state.concern === "all");
        setOrDrop("scent", state.scent, state.scent === "all");
        setOrDrop("tags", state.tags.join(","), !state.tags.length);
        setOrDrop("exclude", state.excl.join(","), !state.excl.length);
        setOrDrop("inStock", "1", !state.inStock);
        setOrDrop("sort", state.sort, !sortSelect || state.sort === sortSelect.options[0].value);
        setOrDrop("q", String(state.query || "").trim(), !String(state.query || "").trim());
        var hash = window.location.hash.replace("#", "");
        var hashIsCategory = categories.some(function (c) {
          return c.id === hash;
        });
        var hashIsConcern = concerns.some(function (c) {
          return c.id === hash;
        });
        var query = params.toString();
        var next =
          window.location.pathname +
          (query ? "?" + query : "") +
          (hash && !hashIsCategory && !hashIsConcern ? "#" + hash : "");
        var current = window.location.pathname + window.location.search + window.location.hash;
        if (next !== current) history.replaceState(history.state, "", next);
      } catch {
        /* a URL that cannot be written is not worth breaking the shop for */
      }
    }

    function handleResetFilters() {
      clearFilters();
      renderFromUser();
    }

    function clearFilters() {
      state.filter = "all";
      state.concern = "all";
      state.scent = "all";
      state.tags = [];
      state.excl = [];
      state.inStock = false;
      state.query = "";
      var shopSearchEl = searchInput || document.getElementById("shopSearch");
      if (shopSearchEl) shopSearchEl.value = "";
      var scentSelectEl = scentSelect || byId("scentSelect");
      if (scentSelectEl) scentSelectEl.value = "all";
      syncBtns(row, "data-filter", ["all"]);
      syncBtns(concernRow, "data-concern", ["all"]);
      syncAttrButtons();
    }

    if (grid) {
      grid.addEventListener("click", function (e) {
        var btn = e.target.closest("#resetFiltersBtn");
        if (btn) {
          handleResetFilters();
        }
      });
    }

    var resetBtn = byId("resetFiltersBtn");
    if (resetBtn) {
      resetBtn.addEventListener("click", handleResetFilters);
    }

    if (sortSelect) {
      sortSelect.addEventListener("change", function () {
        state.sort = sortSelect.value;
        renderFromUser();
      });
    }

    function warmShopSearch() {
      if (window.YL_SEARCH_INDEX) return;
      ensureSearchIndexLoaded().then(function () {
        if (window.YL_SEARCH_INDEX && state.query.trim()) render();
      });
    }

    if (searchInput) {
      // Light debounce -- purely a courtesy against re-rendering on every
      // keystroke of a fast typist; even with ~20 products it's imperceptible
      // either way, but it's free and it's the right habit.
      var debounceTimer;
      var analyticsTimer;
      var lastTrackedQuery = "";
      searchInput.addEventListener("focus", warmShopSearch);
      searchInput.addEventListener("input", function () {
        warmShopSearch();
        clearTimeout(debounceTimer);
        clearTimeout(analyticsTimer);
        var value = searchInput.value;

        // Fast debounce for UI updates
        debounceTimer = setTimeout(function () {
          state.query = value;
          renderFromUser();
        }, 150);

        // Slow debounce for analytics (wait until they finish typing)
        analyticsTimer = setTimeout(function () {
          if (
            value.trim().length > 2 &&
            value !== lastTrackedQuery &&
            typeof window.plausible === "function"
          ) {
            /* The raw query used to be sent as an event property. Shop
               search is where people type "eczema on my toddler", their own
               name, or an order number -- none of which belongs in an
               analytics dashboard. The two things worth measuring are how
               much they typed and whether the catalogue had an answer. */
            window.plausible("Site Search", {
              props: {
                length: value.trim().length,
                hasResults: state.lastResultCount > 0
              }
            });
            lastTrackedQuery = value;
          }
        }, 1500);
      });
      searchInput.addEventListener("search", function () {
        warmShopSearch();
        clearTimeout(debounceTimer);
        state.query = searchInput.value;
        renderFromUser();
      });
      /* The FORM, not the input. This used to look up "shopSearch" -- the
         <input> -- and listen for `submit` on it; inputs never receive
         submit, so preventDefault() never ran and Enter reloaded shop.html
         as ?q=..., throwing away every other filter (and the WebMCP
         agentInvoked branch below was dead). Red team, 2026-10-09. */
      var searchForm = byId("shopSearchForm") || searchInput.form;
      if (searchForm) {
        searchForm.addEventListener("submit", function (e) {
          e.preventDefault();
          warmShopSearch();
          // Enter filters now rather than waiting out the input debounce.
          clearTimeout(debounceTimer);
          state.query = searchInput.value;
          renderFromUser();
          // For WebMCP agents: respond immediately with the filtered state
          if (e.agentInvoked && typeof e.respondWith === "function") {
            e.respondWith(
              Promise.resolve(
                "Search complete. The shop catalog is now filtered to show matching products."
              )
            );
          }
        });
      }
    }

    // Deep-linking: URL search params (?vibe=... / ?concern=... / ?category=...) and hash #apparel / #sore-muscles
    function readUrlFilters() {
      try {
        var searchParams = new URLSearchParams(window.location.search);
        /* `vibe` means two different things. The shop's own filter uses the
         catalog's concern ids (sleep-relaxation, dry-skin, ...), but the
         apothecary quiz's FIRST QUESTION is also called `vibe`, with its own
         vocabulary (gothic-calm, ritual-rest, ...). A link built from a quiz
         answer therefore matched nothing and silently showed the whole
         catalog (live audit, 2026-09-16).
         Each first-question answer now carries `shopConcern` in quiz.json
         naming the shelf it opens (quizVibeShopConcern), so `?vibe=` honours
         both vocabularies. It is CMS data, not a table in here, so the shop
         owner can retarget a vibe without a developer. Only `?vibe=` is
         remapped -- `?concern=` is always a shelf id -- and an unknown or
         misspelled value simply falls through to the old no-op rather than
         filtering to the wrong shelf. */
        var urlVibe = searchParams.get("vibe");
        var urlConcern =
          quizVibeShopConcern(urlVibe, window.YL_CONTENT && window.YL_CONTENT.quiz) ||
          urlVibe ||
          searchParams.get("concern");
        if (
          urlConcern &&
          concerns.some(function (c) {
            return c.id === urlConcern;
          })
        ) {
          state.concern = urlConcern;
          syncBtns(concernRow, "data-concern", [urlConcern]);
        }

        var urlCat = searchParams.get("category") || searchParams.get("filter");
        if (
          urlCat &&
          categories.some(function (c) {
            return c.id === urlCat;
          })
        ) {
          state.filter = urlCat;
          syncBtns(row, "data-filter", [urlCat]);
        }
        /* The rest of the toolbar state, so a filtered view survives a share,
         a bookmark and the back button (syncShopUrl below writes these).
         Each value is validated against the control's own options. */
        var urlSort = searchParams.get("sort");
        if (urlSort && sortSelect && selectHasOption(sortSelect, urlSort)) {
          sortSelect.value = urlSort;
          state.sort = urlSort;
        }
        var urlScent = searchParams.get("scent");
        if (urlScent && scentSelect && selectHasOption(scentSelect, urlScent)) {
          scentSelect.value = urlScent;
          state.scent = urlScent;
        }
        var readListParam = function (key, root, attr, dest) {
          var raw = searchParams.get(key);
          if (!raw || !root) return;
          raw.split(",").forEach(function (v) {
            v = v.trim();
            if (v && root.querySelector("[" + attr + '="' + v + '"]') && dest.indexOf(v) === -1)
              dest.push(v);
          });
        };
        readListParam("tags", tagRow, "data-tag", state.tags);
        readListParam("exclude", allergenRow, "data-exclude-allergen", state.excl);
        if (searchParams.get("inStock") === "1") state.inStock = true;
        syncAttrButtons();
        /* ?q= is also the SearchAction target index.html's WebSite JSON-LD
         advertises to search engines. */
        var urlQuery = searchParams.get("q");
        if (urlQuery && searchInput) {
          searchInput.value = String(urlQuery).slice(0, 120);
          state.query = searchInput.value;
          if (state.query.trim()) warmShopSearch();
        }
      } catch {
        /* Ignore search param parsing failure */
      }
    }
    readUrlFilters();

    /* Reads #salves / #sleep-and-calm style hashes into the filters. Run on
       load and again on hashchange: the footer's category links on shop.html
       itself only change the hash, and with no listener they changed the URL
       and nothing else (2026-12 audit). */
    function applyHashFilter() {
      var hash = window.location.hash.replace("#", "");
      var hashIsCategory =
        hash &&
        categories.some(function (c) {
          return c.id === hash;
        });
      var hashIsConcern =
        hash &&
        concerns.some(function (c) {
          return c.id === hash;
        });

      if (hashIsCategory) {
        state.filter = hash;
        syncBtns(row, "data-filter", [hash]);
      } else if (hashIsConcern) {
        state.concern = hash;
        syncBtns(concernRow, "data-concern", [hash]);
      }

      if (hashIsCategory || hashIsConcern) {
        /* No element carries the category or vibe id, so the browser cannot scroll to
           it; bring the filtered grid into view ourselves. */
        var catalogAnchor = byId("shop-catalog") || row;
        window.requestAnimationFrame(function () {
          try {
            catalogAnchor.scrollIntoView({ block: "start" });
          } catch {
            /* older engines: leave the page where it is */
          }
        });
      }
      return !!(hashIsCategory || hashIsConcern);
    }
    applyHashFilter();
    window.addEventListener("hashchange", function () {
      if (applyHashFilter()) render();
      showSetFromHash();
    });
    /* Back and Forward change the query, not the hash (syncShopUrl turns
       #soaks into ?category=soaks), so the URL went back and the products
       stayed where they were (live audit 2026-12-11). */
    window.addEventListener("popstate", function () {
      clearFilters();
      if (sortSelect) {
        sortSelect.selectedIndex = 0;
        state.sort = sortSelect.value;
      }
      readUrlFilters();
      applyHashFilter();
      render();
    });

    /* #set-<id>: one gift set, from a quiz match. The link used to open the
       whole list of sets and leave the shopper to find theirs. */
    function showSetFromHash() {
      var wanted = /^#set-([a-z0-9-]+)$/.exec(window.location.hash);
      if (!wanted) return;
      var find = function () {
        return Array.from(qsa('[data-bundle-id="' + wanted[1] + '"]')).filter(function (el) {
          return el.offsetParent !== null;
        })[0];
      };
      var card = find();
      if (!card) {
        clearFilters();
        state.filter = "gift-sets";
        render();
        card = find();
      }
      if (!card) return;
      card.setAttribute("tabindex", "-1");
      card.focus({ preventScroll: true });
      card.scrollIntoView({ block: "center" });
    }
    window.addEventListener("load", showSetFromHash);

    /* ---------- Phone bottom sheet (<=767px) ----------
       The toolbar above the grid was a 520px wall of pills at 375px wide,
       with the first product 1535px down the page. On phones the SAME
       nodes -- #filterRow, #concernFilterWrap, .shop-sort (scent + sort) and
       the Track Order button -- are moved into #shopFilterSheet and a slot
       below the policy note, and moved back to their original places when
       the viewport grows. Moving rather than cloning keeps every id, class,
       data-attribute and listener (the delegated click handlers above are
       on `row` and `concernRow` themselves), so a script or a test that
       calls .click() on a hidden pill still filters the grid exactly as
       before; only what a shopper SEES changes. */
    function initShopFilterSheet() {
      var sheet = byId("shopFilterSheet");
      var controls = byId("shopControls");
      var sortOpenBtn = byId("shopSortOpenBtn");
      var closeBtn = byId("shopFilterSheetClose");
      var applyBtn = byId("shopSheetApplyBtn");
      var sheetClearBtn = byId("shopSheetClearBtn");
      var chipsClearBtn = byId("shopClearFiltersBtn");
      if (!sheet || !controls || !filterOpenBtn) return;

      /* Both Clear buttons say the same CMS word; the chips-row one carries
         the marker (build-data fills a marker once per page). */
      if (sheetClearBtn && chipsClearBtn && chipsClearBtn.textContent.trim()) {
        sheetClearBtn.textContent = chipsClearBtn.textContent.trim();
      }
      if (chipsClearBtn) chipsClearBtn.addEventListener("click", handleResetFilters);
      if (sheetClearBtn) sheetClearBtn.addEventListener("click", handleResetFilters);

      var moves = [
        { node: byId("filterRow"), slot: "shopSheetCategorySlot" },
        { node: qs("#shopControls .shop-sort"), slot: "shopSheetSortSlot" },
        { node: byId("shopCount"), slot: "shopMobileCountSlot" }
      ].filter(function (m) {
        return m.node && byId(m.slot);
      });
      moves.forEach(function (m) {
        m.home = m.node.parentNode;
        m.next = m.node.nextSibling;
      });
      var phoneMQ = window.matchMedia("(max-width: 767px)");
      var onPhone = false;

      function moveIn() {
        if (onPhone) return;
        onPhone = true;
        moves.forEach(function (m) {
          byId(m.slot).appendChild(m.node);
        });
      }
      function moveOut() {
        if (!onPhone) return;
        onPhone = false;
        if (sheet.open) closeSheet();
        moves.forEach(function (m) {
          if (m.next && m.next.parentNode === m.home) m.home.insertBefore(m.node, m.next);
          else m.home.appendChild(m.node);
        });
      }

      var lastShopBarTop = -1;
      function applyBarTop(bottom) {
        if (!phoneMQ.matches) return;
        if (bottom > 0 && bottom < 200 && bottom !== lastShopBarTop) {
          lastShopBarTop = bottom;
          controls.style.setProperty("--shop-bar-top", bottom + "px");
        }
      }

      function applyViewport() {
        if (phoneMQ.matches) {
          moveIn();
          if (hdrBottom >= 0) {
            applyBarTop(hdrBottom);
            scheduleHeaderBottom();
          }
        } else {
          moveOut();
        }
      }

      var lastTrigger = null;
      var isOpen = false;

      function setExpanded(open) {
        [filterOpenBtn, sortOpenBtn].forEach(function (b) {
          if (b) b.setAttribute("aria-expanded", open ? "true" : "false");
        });
      }

      function openSheet(trigger, focusTarget) {
        lastTrigger = trigger || document.activeElement;
        if (typeof sheet.showModal === "function") {
          if (!sheet.open) sheet.showModal();
        } else {
          sheet.setAttribute("open", "");
        }
        isOpen = true;
        noteSheetOpened();
        document.body.classList.add("shop-sheet-open");
        setExpanded(true);
        var target = focusTarget && !focusTarget.hidden ? focusTarget : closeBtn;
        if (target && typeof target.focus === "function") {
          try {
            target.focus({ preventScroll: true });
          } catch {
            target.focus();
          }
          /* The sheet body scrolls; a control below the fold (Sort sits under
             the category and concern groups) would be focused but unseen. */
          if (target !== closeBtn && typeof target.scrollIntoView === "function") {
            try {
              target.scrollIntoView({ block: "center" });
            } catch {
              /* older engines: the focus alone is still correct */
            }
          }
        }
      }

      function afterClose() {
        if (!isOpen) return;
        isOpen = false;
        document.body.classList.remove("shop-sheet-open");
        setExpanded(false);
        var back = lastTrigger;
        lastTrigger = null;
        /* The phone triggers are display:none at desktop widths, so after a
           rotate-with-sheet-open the trigger cannot take focus; the search
           box (always visible) is the nearest sensible landing. */
        if (
          back &&
          typeof back.focus === "function" &&
          document.contains(back) &&
          back.offsetParent !== null
        ) {
          /* preventScroll: handing focus back to the sticky Filter button
             walked the page 6px (scroll-padding) every time the sheet
             closed, changed or not. */
          try {
            back.focus({ preventScroll: true });
          } catch {
            back.focus();
          }
        } else {
          var landing = byId("shopSearch");
          if (landing && typeof landing.focus === "function")
            landing.focus({ preventScroll: true });
        }
        if (anchorWhenSheetCloses) {
          anchorWhenSheetCloses = false;
          anchorResults();
        }
      }

      function closeSheet() {
        if (typeof sheet.close === "function" && sheet.open) {
          sheet.close();
        } else {
          sheet.removeAttribute("open");
          afterClose();
        }
      }

      /* Escape fires `cancel` then `close`; close() fires `close`; either
         way the one `close` handler restores scroll and focus. */
      sheet.addEventListener("close", afterClose);
      sheet.addEventListener("click", function (e) {
        /* A click on the dialog element itself is a click on the backdrop:
           every real control is inside the header/body/footer wrappers. */
        if (e.target === sheet) closeSheet();
      });
      if (closeBtn) closeBtn.addEventListener("click", closeSheet);
      if (applyBtn) applyBtn.addEventListener("click", closeSheet);

      filterOpenBtn.addEventListener("click", function () {
        if (sheet.open) {
          closeSheet();
          return;
        }
        openSheet(filterOpenBtn, closeBtn);
      });
      if (sortOpenBtn) {
        sortOpenBtn.addEventListener("click", function () {
          if (sheet.open) {
            closeSheet();
            return;
          }
          openSheet(sortOpenBtn, sortSelect);
        });
      }

      watchHeaderBottom(applyBarTop);
      applyViewport();
      phoneMQ.addEventListener("change", applyViewport);
    }
    initShopFilterSheet();

    /* On a phone the hero intro is clamped to two lines (styles.css) so the
       first products make the first screen; this is the way to the rest of
       it. One-way: once open it stays open, and focus moves to the text so
       the button's disappearance does not drop the keyboard on <body>. The
       full text is in the DOM either way, so a screen reader and a crawler
       always get all of it. */
    var ledeMoreBtn = byId("shopLedeMoreBtn");
    var ledeEl = byId("shopLede");
    if (ledeMoreBtn && ledeEl) {
      ledeMoreBtn.addEventListener("click", function () {
        ledeEl.classList.add("is-expanded");
        ledeMoreBtn.hidden = true;
        ledeEl.setAttribute("tabindex", "-1");
        try {
          ledeEl.focus({ preventScroll: true });
        } catch {
          ledeEl.focus();
        }
      });
    }

    render();
    /* Armed only now: the first render must not rewrite the URL the shopper
       arrived on (a #category link, a shared ?concern= link) -- from here on
       every toolbar change is mirrored. */
    urlSyncReady = true;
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
      function () {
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
    hdrListeners.forEach(function (fn) {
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
        if (typeof sSeg.insertBefore === "function") sSeg.insertBefore(sSep, sSeg.firstChild);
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
        if (typeof seg.insertBefore === "function") seg.insertBefore(sep, seg.firstChild);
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
          if (typeof window.plausible === "function") window.plausible("App Updated");
          window.location.reload();
        });
        toast.appendChild(updateBtn);

        var dismissBtn = document.createElement("button");
        dismissBtn.type = "button";
        dismissBtn.className = "btn btn-sm btn-outline";
        dismissBtn.style.marginLeft = "6px";
        dismissBtn.setAttribute("aria-label", "Dismiss");
        dismissBtn.textContent = "\u00d7";
        dismissBtn.addEventListener("click", function () {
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
        .map(function (post) {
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
              '  <svg class="yl-icon" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg> ' +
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

          return (
            /* A <div>, not an <article>: role="listitem" is not a valid role
               override for <article>, so each card announced itself as a
               stray article instead of as item N of the surrounding
               role="list" feed (axe aria-allowed-role). */
            '<div class="ugc-card reveal" role="listitem">' +
            '  <div class="ugc-card-media">' +
            '    <img src="' +
            attrEsc(safeImageSrc(post.image)) +
            '" alt="' +
            attrEsc(altText) +
            '" loading="lazy" decoding="async" width="400" height="400">' +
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
        .then(function (res) {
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
            .map(function (p) {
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
            .filter(function (post) {
              return Boolean(post.image);
            });
          renderCards(normalized.slice(0, 6));
        })
        .catch(function () {
          fallbackToStaticFeed();
        });
    } else {
      fallbackToStaticFeed();
    }
  }

  renderUgcFeed(socialFeedGrid, homeSocialFeedSection);
  renderUgcFeed(shopSocialFeedGrid, shopSocialFeedSection);

  /* ---------- Journal Helpers & Component Renderers ---------- */
  function getReadingTime(post) {
    if (!post) return "1 min read";
    if (post.readingTime) return post.readingTime;
    var text = (post.content || "") + " " + (post.excerpt || "");
    var words = text
      .replace(/<[^>]*>/g, "")
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
    var mins = Math.max(1, Math.ceil(words / 200));
    return mins + " min read";
  }

  /* "2026-07-15" -> "July 15, 2026", the form the static journal/<slug>.html
     pages print; the in-page list showed the raw ISO string (2026-12 audit).
     UTC, because a bare date parses as UTC midnight and a US-local format
     would print the day before. Anything unparseable passes through. */
  function formatPostDate(iso) {
    var d = new Date(String(iso || "") + (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? "T00:00:00Z" : ""));
    if (isNaN(d.getTime())) return String(iso || "");
    return d.toLocaleDateString("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC"
    });
  }

  function renderClockIconSvg() {
    return '<svg class="journal-clock-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
  }

  function renderJournalTagsHtml(tags) {
    if (!Array.isArray(tags) || !tags.length) return "";
    return (
      /* role="group": aria-label is prohibited on the generic role a bare
         <div> gets, so this label was being dropped by most screen readers
         (audit C, finding M7). These are real buttons, so a group is the
         right wrapper. */
      '<div class="journal-tags" role="group" aria-label="Article topics">' +
      tags
        .map(function (t) {
          return (
            '<button type="button" class="journal-tag journal-tag-pill" data-tag="' +
            attrEsc(t) +
            '">' +
            attrEsc(t) +
            "</button>"
          );
        })
        .join("") +
      "</div>"
    );
  }

  /* ---------- journal.html card grid ----------
     The SAME template as renderJournalCardHtml / renderJournalListHtml in
     scripts/build-site-data.js, which writes the list into journal.html at
     build time. The two must return the same string for the same post:
     scripts/journal-engine.test.js compares them for every post, so change
     both or `npm test` fails. post.cardImage is resolved by the build from
     the image manifest and shipped in journal-data.js. */
  var JOURNAL_CARD_SIZES = "(max-width: 600px) 92vw, (max-width: 980px) 46vw, 400px";

  function renderJournalCardHtml(post, index) {
    var url = "/journal/" + encodeURIComponent(post.id) + ".html";
    var image = post.cardImage || (post.image ? { src: rootAbsImage(post.image) } : null);
    var media = "";
    if (image && image.src) {
      var sizesAttr = ' sizes="' + JOURNAL_CARD_SIZES + '"';
      media =
        '<div class="card-media"><picture>' +
        (image.avif
          ? '<source type="image/avif" srcset="' + attrEsc(image.avif) + '"' + sizesAttr + ">"
          : "") +
        (image.webp
          ? '<source type="image/webp" srcset="' + attrEsc(image.webp) + '"' + sizesAttr + ">"
          : "") +
        '<img src="' +
        attrEsc(image.src) +
        '" alt="" width="400" height="340"' +
        (index === 0 ? ' fetchpriority="high"' : ' loading="lazy"') +
        ' decoding="async">' +
        "</picture></div>";
    }
    return (
      '<article class="card journal-card reveal">' +
      media +
      '<div class="card-body">' +
      '<div class="journal-card-meta">' +
      '<span class="card-cat">Published ' +
      attrEsc(formatPostDate(post.date)) +
      "</span>" +
      '<span class="journal-reading-time">' +
      renderClockIconSvg() +
      " " +
      attrEsc(post.readingTime || post.readTime || getReadingTime(post)) +
      "</span>" +
      "</div>" +
      '<h3><a class="journal-card-link" href="' +
      attrEsc(url) +
      '">' +
      attrEsc(post.title) +
      "</a></h3>" +
      renderJournalTagsHtml(post.tags) +
      "<p>" +
      attrEsc(post.excerpt) +
      "</p>" +
      '<div class="card-foot">' +
      '<div class="card-foot-row">' +
      '<a href="' +
      attrEsc(url) +
      '" class="btn btn-outline btn-sm" tabindex="-1" aria-hidden="true">Read Post →</a>' +
      "</div>" +
      "</div>" +
      "</div>" +
      "</article>"
    );
  }

  function renderJournalListHtml(posts, published) {
    var list = (published && Array.isArray(posts) && posts) || [];
    if (!list.length) {
      return (
        '<div class="section-head reveal">' +
        "  <h2>Journal Coming Soon</h2>" +
        "  <p>Savanna is stirring up some stories. Check back soon for herbal folklore, batch updates, and behind-the-scenes thoughts.</p>" +
        "</div>"
      );
    }
    return (
      '<h2 class="sr-only">Latest Articles</h2>' +
      '<div class="grid grid-3 stagger">' +
      list.map(renderJournalCardHtml).join("") +
      "</div>"
    );
  }

  function findFeaturedProduct(productId) {
    if (!productId) return null;
    var products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
    if (!products.length) return null;

    var direct = products.find(function (p) {
      return p.id === productId;
    });
    if (direct) return direct;

    var aliases = {
      "magnesium-body-butter": "sleep-salve",
      "pine-tar-salve": "frankincense-salve",
      "magnesium-salve": "sleep-salve",
      "lavender-butter": "shea-butter"
    };
    if (aliases[productId]) {
      var mapped = products.find(function (p) {
        return p.id === aliases[productId];
      });
      if (mapped) return mapped;
    }

    return (
      products.find(function (p) {
        return (
          p.id.indexOf(productId) !== -1 ||
          productId.indexOf(p.id) !== -1 ||
          (p.name &&
            p.name.toLowerCase().indexOf(productId.toLowerCase().replace(/-/g, " ")) !== -1)
        );
      }) || null
    );
  }

  function renderFeaturedProductCardHtml(productId) {
    var featProd = findFeaturedProduct(productId);
    if (!featProd) return "";

    var priceFormatted = formatMoney(featProd.price);
    /* cart.js parses data-item-price: keep the machine value at two decimals. */
    var priceAttr =
      typeof featProd.price === "number"
        ? featProd.price.toFixed(2)
        : String(featProd.price || "0.00");
    var scentBadgeHtml = featProd.scent
      ? '<span class="journal-featured-scent">' + attrEsc(featProd.scent) + "</span>"
      : "";
    var categoryBadgeHtml = featProd.category
      ? '<span class="journal-featured-cat">' + attrEsc(featProd.category) + "</span>"
      : "";

    return (
      '<aside class="journal-featured-card reveal" aria-labelledby="journalFeaturedHeading">' +
      '  <div class="journal-featured-inner">' +
      '    <div class="journal-featured-header">' +
      '      <span class="journal-featured-pill">Featured in this Article</span>' +
      '      <h4 id="journalFeaturedHeading">Small-Batch Botanical Care</h4>' +
      "    </div>" +
      '    <div class="journal-featured-body">' +
      '      <img class="journal-featured-thumb" src="' +
      attrEsc(featProd.image) +
      '" alt="' +
      attrEsc(featProd.name) +
      '" width="100" height="100" loading="lazy">' +
      '      <div class="journal-featured-details">' +
      '        <div class="journal-featured-badges">' +
      categoryBadgeHtml +
      scentBadgeHtml +
      "        </div>" +
      '        <h5 class="journal-featured-title"><a href="/products/' +
      attrEsc(featProd.id) +
      '.html">' +
      attrEsc(featProd.name) +
      "</a></h5>" +
      '        <p class="journal-featured-blurb">' +
      attrEsc(featProd.blurb || featProd.description || "") +
      "</p>" +
      '        <div class="journal-featured-action">' +
      '          <span class="journal-featured-price">' +
      priceFormatted +
      "</span>" +
      (function () {
        if (featProd.id === "yallternative-gift-card") {
          return '<a href="/shop.html#gift-cards" class="btn btn-sm btn-outline">Configure Card</a>';
        }
        if (featProd.comingSoon || featProd.inStock === false || featProd.stock === 0) {
          return (
            '<a href="/products/' +
            attrEsc(featProd.id) +
            '.html" class="btn btn-sm btn-outline">Notify me</a>'
          );
        }
        var varAttrs = "";
        if (
          featProd.variants &&
          Array.isArray(featProd.variants.options) &&
          featProd.variants.options.length
        ) {
          var openOpt = featProd.variants.options.find(function (o) {
            return o && !o.soldOut;
          });
          if (openOpt) {
            var optStr = featProd.variants.options
              .map(function (o) {
                var d = Number(o.priceDelta) || 0;
                return o.label + (d !== 0 ? "[" + (d > 0 ? "+" : "") + d.toFixed(2) + "]" : "");
              })
              .join("|");
            varAttrs =
              ' data-item-custom1-name="' +
              attrEsc(featProd.variants.name || "Option") +
              '" data-item-custom1-options="' +
              attrEsc(optStr) +
              '" data-item-custom1-value="' +
              attrEsc(openOpt.label) +
              '"';
          }
        }
        var maxAttr =
          typeof featProd.stock === "number" && featProd.stock > 0
            ? ' data-item-max-quantity="' + featProd.stock + '"'
            : "";
        return (
          '          <button type="button" class="btn btn-sm btn-primary yl-add-item" ' +
          '            data-item-id="' +
          attrEsc(featProd.id) +
          '" ' +
          '            data-item-name="' +
          attrEsc(featProd.name) +
          '" ' +
          '            data-item-price="' +
          priceAttr +
          '" ' +
          '            data-item-image="' +
          attrEsc(featProd.image) +
          '" ' +
          '            data-item-categories="' +
          attrEsc(featProd.category || "") +
          '"' +
          varAttrs +
          maxAttr +
          ">" +
          '            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/></svg> ' +
          "            + Add to Cart" +
          "          </button>"
        );
      })() +
      "        </div>" +
      "      </div>" +
      "    </div>" +
      "  </div>" +
      "</aside>"
    );
  }

  // 3. Render Journal (Blog) Page
  var journalApp = byId("journalApp");
  if (journalApp && window.YL_JOURNAL) {
    var journalPosts = window.YL_JOURNAL.posts || [];
    var currentJournalTagFilter = null;
    var journalListRendered = false;

    function renderJournalList() {
      /* Switched off, or on with nothing written yet: both get the same
         "coming soon" notice. The page is kept out of the nav, out of
         sitemap.xml and out of llms.txt while the flag is off and carries a
         noindex tag, so the only way to see this is to already know the URL. */
      if (!enableJournal || journalPosts.length === 0) {
        journalListRendered = true;
        journalApp.innerHTML = renderJournalListHtml([], false);
        wireReveal(journalApp);
        return;
      }

      var filteredPosts = currentJournalTagFilter
        ? journalPosts.filter(function (p) {
            return Array.isArray(p.tags) && p.tags.indexOf(currentJournalTagFilter) !== -1;
          })
        : journalPosts;

      var filterBannerHtml = currentJournalTagFilter
        ? '<div class="journal-filter-banner reveal">' +
          "  <span>Showing articles tagged with: <strong>" +
          attrEsc(currentJournalTagFilter) +
          "</strong></span>" +
          '  <button type="button" class="btn btn-xs btn-outline" id="journalClearFilter">Clear Filter ✕</button>' +
          "</div>"
        : "";

      /* The build already wrote this exact list into the page (see
         renderJournalListHtml in scripts/build-site-data.js). With no filter
         on, adopt it: replacing it would re-request the images and is how
         the footer used to jump. Anything else -- a filter, a list this
         script has already replaced, the "coming soon" notice still in the
         page -- is rendered here from the same template. */
      var staticCards = journalApp.querySelectorAll("article.journal-card");
      var adoptStatic =
        !currentJournalTagFilter &&
        !journalListRendered &&
        staticCards.length === journalPosts.length;
      journalListRendered = true;
      if (!adoptStatic) {
        /* A topic nobody has written under yet (a hand-typed #tag=) keeps
           the banner and its Clear button over an empty grid, not the
           "coming soon" notice an empty Journal gets. */
        journalApp.innerHTML =
          filterBannerHtml +
          (filteredPosts.length
            ? renderJournalListHtml(filteredPosts, true)
            : '<h2 class="sr-only">Latest Articles</h2><div class="grid grid-3 stagger"></div>');
      }

      journalApp.querySelectorAll(".journal-tag").forEach(function (btn) {
        btn.addEventListener("click", function (e) {
          e.preventDefault();
          e.stopPropagation();
          var tag = btn.getAttribute("data-tag");
          currentJournalTagFilter = currentJournalTagFilter === tag ? null : tag;
          renderJournalList();
        });
      });

      var clearBtn = byId("journalClearFilter");
      if (clearBtn) {
        clearBtn.addEventListener("click", function () {
          currentJournalTagFilter = null;
          renderJournalList();
        });
      }

      wireReveal(journalApp);
    }

    function renderJournalDetail(postId) {
      var post = journalPosts.find(function (p) {
        return p.id === postId;
      });
      if (!post) {
        renderJournalList();
        return;
      }

      // Markdown-aware and escape-first (see renderMarkdown above). A post
      // written as plain blank-line-separated text -- which is every post
      // published before the CMS grew a formatting toolbar -- still renders
      // as exactly the same <p> blocks it always did.
      var body = renderMarkdown(post.content);
      var readTime = getReadingTime(post);
      var tagsHtml = renderJournalTagsHtml(post.tags);
      var featuredCardHtml = post.featuredProductId
        ? renderFeaturedProductCardHtml(post.featuredProductId)
        : "";

      journalApp.innerHTML =
        '<div class="journal-detail">' +
        '  <div class="back-link reveal" id="journalBackBtn">← Back to Journal</div>' +
        '  <h2 class="reveal">' +
        attrEsc(post.title) +
        "</h2>" +
        '  <div class="meta reveal">' +
        '    <span class="journal-detail-date">Published on ' +
        attrEsc(formatPostDate(post.date)) +
        "</span>" +
        '    <span class="journal-meta-sep">·</span>' +
        '    <span class="journal-reading-time">' +
        renderClockIconSvg() +
        " " +
        attrEsc(readTime) +
        "</span>" +
        "  </div>" +
        (tagsHtml ? '  <div class="journal-detail-tags reveal">' + tagsHtml + "</div>" : "") +
        (post.image
          ? '  <img class="reveal" src="' +
            attrEsc(post.image) +
            '" alt="' +
            attrEsc(post.title) +
            '">'
          : "") +
        '  <div class="content reveal">' +
        body +
        "</div>" +
        featuredCardHtml +
        "</div>";

      byId("journalBackBtn").addEventListener("click", function () {
        window.location.hash = "";
      });

      journalApp.querySelectorAll(".journal-tag").forEach(function (btn) {
        btn.addEventListener("click", function (e) {
          e.preventDefault();
          var tag = btn.getAttribute("data-tag");
          currentJournalTagFilter = tag;
          window.location.hash = "";
        });
      });

      wireReveal(journalApp);
    }

    /* Every published post has its own static page at /journal/<slug>.html
       (built by scripts/build-site-data.js), which is what the cards, the
       feed, the sitemap and the JSON-LD all link to. The old in-page
       `#post-<slug>` address is kept alive for anyone who bookmarked or
       shared one: a hash naming a published post is replaced with the
       page's real URL (replace, not assign, so Back does not bounce through
       the fragment). Only a hash for a post that has no page -- a typo, or a
       post that no longer exists -- is rendered here, and that path shows
       the list. `#tag=<topic>` is the address the static pages' topic pills
       link to; it opens the list already filtered. */
    function decodeHashPart(part) {
      // A malformed escape ("%E0") throws; treat it as the literal text.
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    }

    function staticPostUrl(postId) {
      var post = journalPosts.find(function (p) {
        return p.id === postId;
      });
      return post && enableJournal ? "/journal/" + encodeURIComponent(post.id) + ".html" : "";
    }

    function routeJournal() {
      var hash = window.location.hash || "";
      if (hash.indexOf("#post-") === 0) {
        var postId = decodeHashPart(hash.replace("#post-", ""));
        var target = staticPostUrl(postId);
        if (target) {
          window.location.replace(target);
          return;
        }
        renderJournalDetail(postId);
      } else if (hash.indexOf("#tag=") === 0) {
        var tag = decodeHashPart(hash.slice("#tag=".length));
        currentJournalTagFilter = tag || null;
        renderJournalList();
      } else {
        renderJournalList();
      }
    }

    window.addEventListener("hashchange", routeJournal);
    routeJournal();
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
    (list || []).forEach(function (evt) {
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
    return units.map(function (u, i) {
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
        .map(function (p, i) {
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
      .map(function (p) {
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
        : '<svg class="yl-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg> ';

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
          '  <p class="event-timer-clock" style="font-size: 1.1rem; margin: 0.2rem 0 0.4rem;"><svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 14 14"></polyline></svg> <strong>' +
          timeStr +
          "</strong> until " +
          nextKindWord +
          "</p>" +
          '  <p class="event-location" style="font-size: 0.85rem; color: var(--paper-dim); margin: 0;"><svg class="yl-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"></path><circle cx="12" cy="10" r="3"></circle></svg> ' +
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
      var holder = [tickerContainer, bannerContainer].filter(function (region) {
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

  if (shopTools && siteFlagEnabled("enableApothecaryQuiz")) shopTools.initApothecaryQuiz();
  /* ==================== GLOBAL SEARCH SUITE ==================== */
  var searchIndexCache = null;

  function escapeSearchHtml(str) {
    if (!str) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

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
      if (seedTokens.indexOf(norm) === -1) seedTokens.push(norm);
      if (Object.prototype.hasOwnProperty.call(SPANISH_SEARCH_ALIASES, norm)) {
        tokenizeQuery(SPANISH_SEARCH_ALIASES[norm]).forEach(function (enTok) {
          expanded.add(enTok);
          if (seedTokens.indexOf(enTok) === -1) seedTokens.push(enTok);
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

    var result = Array.from(expanded);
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
      } else if (tok.length > 2 && lower.indexOf(tok) !== -1) {
        score += directWeight;
      }
    });

    expandedTokens.forEach(function (tok) {
      if (!tok || queryTokens.includes(tok)) return;
      if (lower === tok) {
        score += synWeight * 3;
      } else if (targetTokens.includes(tok)) {
        score += synWeight * 2;
      } else if (tok.length > 2 && lower.indexOf(tok) !== -1) {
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
      if (prod.comingSoon && expandedTokens.indexOf("soon") !== -1) {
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
          return eventKeywords.split(" ").indexOf(tok) !== -1;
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
          '"><svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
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
      '  <svg class="yl-icon search-empty-icon" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' +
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

    var input = byId("globalSearchInput");
    var clearBtn = byId("globalSearchClearBtn");
    var closeBtn = byId("globalSearchCloseBtn");
    var chipsSection = byId("globalSearchChipsSection");
    var resultsList = byId("globalSearchResultsList");
    var resultCount = byId("globalSearchResultCount");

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

    function closeModal() {
      if (typeof modal.close === "function") {
        modal.close();
      } else {
        modal.removeAttribute("open");
      }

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

      if (lastFocusedElement && typeof lastFocusedElement.focus === "function") {
        lastFocusedElement.focus();
      }
    }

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
          '    <span role="gridcell"><svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg> Products</span>';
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
          '    <span role="gridcell"><svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg> ' +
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
            '    <div class="search-faq-icon" aria-hidden="true"><svg class="yl-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg></div>';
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
          '    <span role="gridcell"><svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg> Markets &amp; Events</span>';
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
          '    <span role="gridcell"><svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg> FAQ &amp; Help</span>';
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
            '    <div class="search-faq-icon" aria-hidden="true"><svg class="yl-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg></div>';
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
        var summaryVars = {
          products: results.products.length,
          journal: hasJournal ? results.journal.length : 0,
          events: results.events.length,
          faqs: results.faq.length,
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
              results.products.length +
              " products, " +
              (hasJournal ? results.journal.length + " articles, " : "") +
              results.events.length +
              " events, and " +
              results.faq.length +
              " FAQs for " +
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

    modal.addEventListener("click", function (e) {
      if (e.target === modal) {
        closeModal();
      }
    });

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
              var allOpenActions = resultsList.querySelectorAll(".search-item-action.is-expanded");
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
  }
  initGlobalSearchModal();

  /* ==================== SPECULATIVE HOVER PREFETCH CONTROLLER (M3) ==================== */
  function initHoverPrefetch() {
    if (typeof document === "undefined" || typeof window === "undefined") {
      return {
        prefetchUrl: function () {},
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

    var prefetchedUrls = new Set();
    var hoverTimer = null;
    var currentCandidateUrl = null;
    var DEBOUNCE_MS = 65;

    function canPrefetch() {
      var conn = navigator.connection;
      if (conn) {
        if (conn.saveData === true) return false;
        var et = String(conn.effectiveType || "").toLowerCase();
        if (et === "slow-2g" || et === "2g" || et === "3g") return false;
      }
      return true;
    }

    function getCleanCandidateUrl(linkEl) {
      if (!linkEl) return null;
      var href = linkEl.getAttribute("href");
      if (!href || typeof href !== "string") return null;
      var trimmed = href.trim();
      if (
        !trimmed ||
        trimmed.startsWith("#") ||
        trimmed.startsWith("javascript:") ||
        trimmed.startsWith("mailto:") ||
        trimmed.startsWith("tel:") ||
        trimmed.startsWith("blob:") ||
        trimmed.startsWith("data:")
      ) {
        return null;
      }
      if (linkEl.getAttribute("rel") && linkEl.getAttribute("rel").includes("nofollow")) {
        return null;
      }
      if (linkEl.hasAttribute("download") || linkEl.hasAttribute("data-no-prefetch")) {
        return null;
      }

      try {
        var resolved = new URL(linkEl.href, window.location.href);
        if (resolved.origin !== window.location.origin) return null;
        if (
          resolved.pathname.startsWith("/api/") ||
          resolved.pathname.startsWith("/admin") ||
          resolved.pathname.startsWith("/.netlify/")
        ) {
          return null;
        }
        if (
          resolved.pathname === window.location.pathname &&
          resolved.search === window.location.search
        ) {
          return null;
        }
        return resolved.pathname + resolved.search;
      } catch {
        return null;
      }
    }

    function prefetchUrl(url) {
      if (!url || typeof url !== "string" || prefetchedUrls.has(url) || !canPrefetch()) {
        return false;
      }
      prefetchedUrls.add(url);

      try {
        /* Always <link rel=prefetch>, never a per-URL inline speculationrules
           script: the hash-based CSP refuses that (Chrome ignores
           'inline-speculation-rules' once hashes are listed), every refusal
           posted a CSP report -- one per hovered or focused link -- and the
           prefetch never happened (2026-12 audit). The page's own hashed
           document rules still cover speculation-capable browsers. */
        var link = document.createElement("link");
        link.rel = "prefetch";
        link.href = url;
        link.as = "document";
        document.head.appendChild(link);
        return true;
      } catch {
        return false;
      }
    }

    function onPointerEnter(e) {
      if (!e.target || typeof e.target.closest !== "function") return;
      var link = e.target.closest("a[href]");
      if (!link) return;
      var url = getCleanCandidateUrl(link);
      if (!url || prefetchedUrls.has(url)) return;

      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
      currentCandidateUrl = url;
      hoverTimer = setTimeout(function () {
        if (currentCandidateUrl === url) {
          prefetchUrl(url);
        }
      }, DEBOUNCE_MS);
    }

    function onPointerLeave(e) {
      if (!e.target || typeof e.target.closest !== "function") return;
      var link = e.target.closest("a[href]");
      if (link) {
        if (hoverTimer) {
          clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        currentCandidateUrl = null;
      }
    }

    document.addEventListener("pointerenter", onPointerEnter, { capture: true, passive: true });
    document.addEventListener("pointerleave", onPointerLeave, { capture: true, passive: true });
    document.addEventListener("focusin", onPointerEnter, { capture: true, passive: true });
    document.addEventListener("focusout", onPointerLeave, { capture: true, passive: true });

    return {
      prefetchUrl: prefetchUrl,
      getPrefetchedUrls: function () {
        return Array.from(prefetchedUrls);
      },
      isPrefetched: function (url) {
        return prefetchedUrls.has(url);
      },
      clearPrefetchCache: function () {
        prefetchedUrls.clear();
        if (hoverTimer) {
          clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        currentCandidateUrl = null;
      },
      _canPrefetch: canPrefetch,
      _getCleanCandidateUrl: getCleanCandidateUrl
    };
  }

  /* ---------- Recently Viewed Products (localStorage + scroll-snap carousel) ---------- */
  var RECENTLY_VIEWED_KEY = "yl-recently-viewed";
  var MAX_RECENTLY_VIEWED = 8;
  var recentlyViewedCache = null;

  /**
   * Retrieves the current list of recently viewed product objects from cache / localStorage.
   *
   * @return {!Array<!Object>} Array of recently viewed product objects.
   */
  function getRecentlyViewed() {
    if (recentlyViewedCache !== null) return recentlyViewedCache;
    try {
      var raw = localStorage.getItem(RECENTLY_VIEWED_KEY);
      recentlyViewedCache = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(recentlyViewedCache)) recentlyViewedCache = [];
    } catch {
      recentlyViewedCache = [];
    }
    return recentlyViewedCache;
  }

  /**
   * Records a product visit in localStorage["yl-recently-viewed"].
   * Deduplicates by product ID, unshifts to index 0, caps at 8 items.
   * Handles private browsing mode / storage quota errors safely.
   *
   * @param {!Object} product The product details to record.
   * @return {!Array<!Object>} The updated list of recently viewed items.
   */
  function recordRecentlyViewed(product) {
    if (!product || typeof product !== "object" || !product.id) {
      return getRecentlyViewed();
    }
    var list = getRecentlyViewed().slice();
    list = list.filter(function (item) {
      return item && item.id !== product.id;
    });
    var entry = {
      id: String(product.id),
      name: product.name ? String(product.name) : String(product.id),
      price: typeof product.price === "number" ? product.price : parseFloat(product.price) || 0,
      image: product.image ? String(product.image).replace(/^\.\.\//, "") : "",
      category: product.category ? String(product.category) : "",
      timestamp: typeof product.timestamp === "number" ? product.timestamp : Date.now()
    };
    if (product.priceRange) {
      entry.priceRange = String(product.priceRange);
    }
    list.unshift(entry);
    if (list.length > MAX_RECENTLY_VIEWED) {
      list = list.slice(0, MAX_RECENTLY_VIEWED);
    }
    recentlyViewedCache = list;
    try {
      localStorage.setItem(RECENTLY_VIEWED_KEY, JSON.stringify(list));
    } catch {
      /* storage unavailable or quota exceeded */
    }
    return list;
  }

  /**
   * Renders the Recently Viewed Carousel into #recently-viewed-section (shop.html)
   * or #pdpRecentlyViewedSection (PDP pages) if >= 2 items are available.
   */
  function renderRecentlyViewedCarousel() {
    var shopSection = byId("recently-viewed-section");
    var pdpSection = byId("pdpRecentlyViewedSection");
    if (!shopSection && !pdpSection) return;

    var isPdp =
      (typeof document !== "undefined" &&
        document.body &&
        document.body.classList.contains("pdp-page")) ||
      (!!pdpSection && !shopSection);
    var currentPdpId = "";
    if (
      isPdp &&
      typeof window !== "undefined" &&
      window.location &&
      typeof window.location.pathname === "string"
    ) {
      currentPdpId = window.location.pathname
        .split("/")
        .pop()
        .replace(".html", "")
        .replace(/^[#/]/, "");
    }

    /* Every id here becomes "products/<id>.html" below. The list comes out
       of localStorage, which another script on the origin (or the visitor)
       can write, so an id is only usable if it looks like the product slugs
       the build actually emits. Anything else is dropped, not escaped into a
       link that goes nowhere. */
    var list = getRecentlyViewed().filter(function (item) {
      return item && typeof item.id === "string" && /^[a-z0-9-]+$/.test(item.id);
    });
    var displayList = list;
    if (isPdp && currentPdpId) {
      displayList = list.filter(function (item) {
        return item && item.id !== currentPdpId;
      });
    }

    var targetSection = isPdp ? pdpSection || shopSection : shopSection;
    if (!targetSection) return;

    var track =
      targetSection.querySelector(".recently-viewed-track") ||
      targetSection.querySelector("#recentlyViewedTrack") ||
      targetSection.querySelector("#pdpRecentlyViewedTrack");

    if (displayList.length < 2) {
      targetSection.hidden = true;
      targetSection.setAttribute("hidden", "");
      if (track) track.innerHTML = "";
      return;
    }

    targetSection.hidden = false;
    targetSection.removeAttribute("hidden");
    if (!track) return;

    var catLabels = {
      apparel: "Apparel",
      salves: "Salves & Balms",
      body: "Body & Skin",
      soaks: "Soaks",
      potions: "Potions & Spellwork",
      ritual: "Ritual & Home",
      "gift-cards": "Gift Cards"
    };

    var html = displayList
      .map(function (item) {
        var cat = catLabels[item.category] || item.category || "Handmade";
        var imgSrc = item.image || "assets/img/logo.png";
        if (
          isPdp &&
          !imgSrc.startsWith("http") &&
          !imgSrc.startsWith("../") &&
          !imgSrc.startsWith("/")
        ) {
          imgSrc = "../" + imgSrc;
        }
        var pdpUrl = (isPdp ? "" : "products/") + attrEsc(item.id) + ".html";
        var priceDisplay = item.priceRange ? attrEsc(item.priceRange) : formatMoney(item.price);

        var liveRvMap = getProductMap();
        var liveRvProd = liveRvMap ? liveRvMap.get(item.id) : null;
        var trustedImg = liveRvProd && liveRvProd.image ? liveRvProd.image : safeImageSrc(imgSrc);
        return (
          '<div class="card recently-viewed-card" data-id="' +
          attrEsc(item.id) +
          '">' +
          '  <div class="recently-viewed-media">' +
          '    <a href="' +
          pdpUrl +
          '" tabindex="-1" aria-hidden="true">' +
          '      <img class="recently-viewed-img" src="' +
          attrEsc(rootAbsImage(trustedImg)) +
          '" alt="' +
          attrEsc(item.name) +
          '" width="240" height="240" loading="lazy">' +
          "    </a>" +
          "  </div>" +
          '  <div class="recently-viewed-body">' +
          '    <span class="recently-viewed-cat">' +
          attrEsc(cat) +
          "</span>" +
          '    <h3 class="recently-viewed-title"><a href="' +
          pdpUrl +
          '">' +
          attrEsc(item.name) +
          "</a></h3>" +
          '    <div class="recently-viewed-foot">' +
          '      <span class="price">' +
          priceDisplay +
          "</span>" +
          '      <a href="' +
          pdpUrl +
          '" class="btn btn-outline btn-sm recently-viewed-btn">View</a>' +
          "    </div>" +
          "  </div>" +
          "</div>"
        );
      })
      .join("");

    track.innerHTML = html;
  }

  /**
   * Initializes recently viewed recording on PDP and renders carousels.
   */
  function initRecentlyViewed() {
    if (typeof document === "undefined") return;

    var isPdp =
      (document.body && document.body.classList.contains("pdp-page")) || !!qs(".pdp-layout");

    if (isPdp) {
      var pathId = "";
      if (
        typeof window !== "undefined" &&
        window.location &&
        typeof window.location.pathname === "string"
      ) {
        pathId = window.location.pathname
          .split("/")
          .pop()
          .replace(".html", "")
          .replace(/^[#/]/, "");
      }
      /* Product View: fires once per PDP load, with the product id so a
         real dashboard can build a "viewed but never added to cart" funnel
         step alongside the existing Add to Cart / Checkout Start / Purchase
         events. window.plausible is the Umami adapter defined at the top of
         this file -- always present once main.js has run, guarded here the
         same way every other call site is (absent under file://, or with an
         ad/tracker blocker) so a missing adapter never throws or blocks the
         page. */
      if (pathId && typeof window.plausible === "function") {
        window.plausible("Product View", { props: { product: pathId } });
      }

      var pMap = getProductMap();
      var prod = pMap.get(pathId);
      if (!prod && window.YL_SEARCH_INDEX && Array.isArray(window.YL_SEARCH_INDEX.products)) {
        prod = window.YL_SEARCH_INDEX.products.find(function (p) {
          return p && p.id === pathId;
        });
      }
      if (prod) {
        recordRecentlyViewed(prod);
      } else if (pathId) {
        var titleEl = qs(".pdp-title") || qs("h1");
        var priceEl = qs(".pdp-price");
        var imgEl = qs(".pdp-main-image");
        var catEl = qs(".pdp-details .eyebrow");
        var domProduct = {
          id: pathId,
          name: titleEl ? titleEl.textContent.trim() : pathId,
          price: priceEl ? parseFloat(priceEl.textContent.replace(/[^0-9.]/g, "")) || 0 : 0,
          image: imgEl ? imgEl.getAttribute("src") : "",
          category: catEl ? catEl.textContent.trim().toLowerCase() : ""
        };
        recordRecentlyViewed(domProduct);
      }
    }

    renderRecentlyViewedCarousel();
  }

  /**
   * Milestone 4 / R2: "Complete the Ritual" Smart Cross-Sells
   * Renders compact modal ritual bundle HTML for the shop quick-view / photo viewer.
   */
  function renderModalRitualHtml(product, pMap) {
    if (!product || !Array.isArray(product.pairsWith) || !product.pairsWith.length) {
      return "";
    }
    /* The current product is part of the ritual's "Add All": a coming-soon
       or sold-out product must not be sold through the side door. */
    if (product.comingSoon || product.stock === 0) return "";
    var map = pMap || getProductMap();
    var pairedItems = product.pairsWith
      .map(function (id) {
        return map ? map.get(id) : null;
      })
      .filter(function (p) {
        /* Never offer something that cannot be bought: "Add All" used to
           drop a Coming-Soon product into the cart. */
        return p && !p.comingSoon && p.stock !== 0;
      });
    if (!pairedItems.length) return "";

    function resolveModalOption(p, preferredLabel) {
      if (!p || !p.variants || !Array.isArray(p.variants.options) || !p.variants.options.length) {
        return null;
      }
      if (preferredLabel) {
        var match = p.variants.options.find(function (o) {
          return o && o.label === preferredLabel && !o.soldOut;
        });
        if (match) return match;
      }
      return (
        p.variants.options.find(function (o) {
          return o && !o.soldOut;
        }) || null
      );
    }

    function modalRitualVariantHtml(p, preferredLabel) {
      if (!p || !p.variants || !Array.isArray(p.variants.options) || !p.variants.options.length) {
        return "";
      }
      var vName = p.variants.name || "Option";
      var chosen = resolveModalOption(p, preferredLabel);
      var chosenLabel = chosen ? chosen.label : null;
      var optionsHtml = p.variants.options
        .map(function (o) {
          var delta = Number(o.priceDelta) || 0;
          var deltaSuffix =
            delta > 0
              ? " (+" + formatMoney(delta) + ")"
              : delta < 0
                ? " (-" + formatMoney(Math.abs(delta)) + ")"
                : "";
          var stateAttrs = o.soldOut
            ? " disabled"
            : chosenLabel && o.label === chosenLabel
              ? " selected"
              : "";
          var soldOutSuffix = o.soldOut ? " \u2014 sold out" : "";
          return (
            '<option value="' +
            attrEsc(o.label) +
            '" data-delta="' +
            delta +
            '"' +
            stateAttrs +
            ">" +
            attrEsc(o.label + deltaSuffix + soldOutSuffix) +
            "</option>"
          );
        })
        .join("");

      /* Enclosing <label> names the <select> without needing an id or for
         attribute, preserving the zero-duplicate-ID invariant in the modal. */
      return (
        '<label class="pdp-ritual-variant-wrap">' +
        '<span class="pdp-ritual-variant-label">' +
        attrEsc(vName) +
        "</span>" +
        '<select class="pdp-ritual-variant-select" name="ritual_variant_' +
        attrEsc(p.id) +
        '" data-product-id="' +
        attrEsc(p.id) +
        '">' +
        optionsHtml +
        "</select>" +
        "</label>"
      );
    }

    var preferredMainLabel = null;
    if (
      typeof document !== "undefined" &&
      document.body &&
      document.body.classList &&
      document.body.classList.contains("pdp-page")
    ) {
      var pageRitual = byId("pdpRitualSection");
      var pageThisCb = pageRitual
        ? pageRitual.querySelector(".pdp-ritual-checkbox[disabled]")
        : null;
      var pageThisRow =
        pageThisCb && pageThisCb.closest ? pageThisCb.closest(".pdp-ritual-item") : null;
      var pagePid = pageThisRow ? pageThisRow.getAttribute("data-product-id") : null;
      if (pagePid === product.id) {
        var pdpRadio = qs('.pdp-variant-group input[type="radio"]:checked');
        if (pdpRadio && pdpRadio.value) preferredMainLabel = pdpRadio.value;
      }
    }

    var mainOpt = resolveModalOption(product, preferredMainLabel);
    var mainPrice = Math.max(
      0,
      (typeof product.price === "number" ? product.price : 0) +
        (mainOpt ? Number(mainOpt.priceDelta) || 0 : 0)
    );
    var total = mainPrice;
    var pairedPrices = pairedItems.map(function (it) {
      var opt = resolveModalOption(it, null);
      var pr = Math.max(
        0,
        (typeof it.price === "number" ? it.price : 0) + (opt ? Number(opt.priceDelta) || 0 : 0)
      );
      total += pr;
      return pr;
    });

    var allIds = [product.id]
      .concat(
        pairedItems.map(function (p) {
          return p.id;
        })
      )
      .join(",");

    /* No ids and no `for` in here. This markup is rendered into the photo
       lightbox ON TOP OF a product page whose own ritual section already
       carries id="ritual-item-<id>" (and pdpRitualTotalPrice and friends):
       the copies duplicated every id, and a lightbox label's `for` resolved
       to the FIRST match -- the hidden page checkbox -- so tapping an item in
       the lightbox toggled the page's box and left the lightbox total wrong
       (red team, 2026-10-09). Outer tiles are <div> containers so tapping
       the inline <select> never toggles the checkbox, each checkbox carries
       its own aria-label, each variant <select> is wrapped in its own <label>,
       and initPdpRitualSection() finds controls by class within the section. */
    var itemsHtml =
      '<div class="pdp-ritual-item is-checked" data-product-id="' +
      attrEsc(product.id) +
      '">' +
      '<div class="pdp-ritual-item-body">' +
      '<div class="pdp-ritual-item-head">' +
      '<div class="pdp-ritual-item-thumb">' +
      /* Through the manifest, like every other photo on the site. A bare
         <img> here pointed at the 1400px original to paint a 44px square
         (live audit 2026-09-02, H-2); `single` picks the smallest generated
         variant, which is all a 44px box can use. */
      pictureHTML(product, {
        single: true,
        alt: "",
        width: 44,
        height: 44,
        loading: "lazy"
      }) +
      "</div>" +
      '<input type="checkbox" name="ritual_item_' +
      attrEsc(product.id) +
      '" class="pdp-ritual-checkbox" checked disabled aria-label="Include ' +
      attrEsc(product.name) +
      ' (Current product)" data-price="' +
      mainPrice.toFixed(2) +
      '">' +
      "</div>" +
      '<div class="pdp-ritual-item-details">' +
      '<span class="pdp-ritual-item-tag">This Item</span>' +
      '<span class="pdp-ritual-item-name">' +
      attrEsc(product.name) +
      "</span>" +
      '<span class="pdp-ritual-item-price">' +
      formatMoney(mainPrice) +
      "</span>" +
      "</div>" +
      "</div>" +
      modalRitualVariantHtml(product, preferredMainLabel) +
      "</div>";

    pairedItems.forEach(function (p, idx) {
      var pPrice = pairedPrices[idx];
      itemsHtml +=
        '<span class="pdp-ritual-plus" aria-hidden="true">+</span>' +
        '<div class="pdp-ritual-item is-checked" data-product-id="' +
        attrEsc(p.id) +
        '">' +
        '<div class="pdp-ritual-item-body">' +
        '<div class="pdp-ritual-item-head">' +
        '<div class="pdp-ritual-item-thumb">' +
        pictureHTML(p, {
          single: true,
          alt: "",
          width: 44,
          height: 44,
          loading: "lazy"
        }) +
        "</div>" +
        '<input type="checkbox" name="ritual_item_' +
        attrEsc(p.id) +
        '" class="pdp-ritual-checkbox" checked aria-label="Include ' +
        attrEsc(p.name) +
        '" data-price="' +
        pPrice.toFixed(2) +
        '">' +
        "</div>" +
        '<div class="pdp-ritual-item-details">' +
        '<span class="pdp-ritual-item-tag">Pairing ' +
        (idx + 1) +
        "</span>" +
        '<span class="pdp-ritual-item-name">' +
        attrEsc(p.name) +
        "</span>" +
        '<span class="pdp-ritual-item-price">' +
        formatMoney(pPrice) +
        "</span>" +
        "</div>" +
        "</div>" +
        modalRitualVariantHtml(p, null) +
        "</div>";
    });

    var rawModalShip =
      window.YL_PRODUCTS && window.YL_PRODUCTS.shop
        ? window.YL_PRODUCTS.shop.freeShippingThreshold
        : undefined;
    var modalShipThresh =
      rawModalShip === null || rawModalShip === undefined || rawModalShip === ""
        ? 40
        : isFinite(Number(rawModalShip))
          ? Number(rawModalShip)
          : 40;
    var unlocksFreeShipping = modalShipThresh > 0 && total >= modalShipThresh;
    var ritualDefaults =
      (window.YL_CONTENT && window.YL_CONTENT.site && window.YL_CONTENT.site.ritualDefaults) || {};
    var defaultTitle = ritualDefaults.title || "Botanical Pairing";
    var defaultSubtitle =
      ritualDefaults.subtitle ||
      "Pair this item with complementary botanicals crafted to work together.";
    var title = product.ritualTitle || defaultTitle;

    return (
      '<div class="pdp-ritual-section pdp-ritual-compact" id="modalRitualSection">' +
      '<div class="pdp-ritual-header">' +
      '<span class="eyebrow">Complete the Ritual</span>' +
      '<h4 class="pdp-ritual-title" data-i18n-tpl="tpl.completeTheRitual" data-i18n-vars="' +
      i18nVarsAttr({ ritual: title }) +
      '">Complete the Ritual: ' +
      attrEsc(title) +
      "</h4>" +
      (defaultSubtitle ? '<p class="pdp-ritual-sub">' + attrEsc(defaultSubtitle) + "</p>" : "") +
      "</div>" +
      '<div class="pdp-ritual-card">' +
      '<div class="pdp-ritual-items-grid">' +
      itemsHtml +
      "</div>" +
      '<div class="pdp-ritual-footer">' +
      '<div class="pdp-ritual-total-wrap">' +
      '<span class="pdp-ritual-total-label">Selected Total:</span>' +
      '<span class="pdp-ritual-total-price">' +
      formatMoney(total) +
      "</span>" +
      '<span class="pdp-ritual-shipping-badge"' +
      (unlocksFreeShipping ? "" : ' hidden=""') +
      ">✓ Unlocks Free Tracked Shipping!</span>" +
      "</div>" +
      '<button type="button" class="btn btn-primary btn-sm pdp-ritual-add-btn" data-ritual-ids="' +
      attrEsc(allIds) +
      '">' +
      '<svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/></svg>' +
      '<span>Add All to Cart · <span class="ritual-btn-price">' +
      formatMoney(total) +
      "</span></span>" +
      "</button>" +
      "</div>" +
      "</div>" +
      "</div>"
    );
  }

  /**
   * Initializes PDP and modal ritual sections, dynamic bundle pricing, and 1-click add to cart.
   */
  /* A cart line for a ritual/cross-sell add. Reads the tile's inline variant
     <select> first so shoppers confirm sizes, scents, or blends directly inside
     the ritual card; falls back to the checked PDP variant radio on the
     product's own page, or the first in-stock option. */
  function ritualCartLine(product, section) {
    var line = {
      id: product.id,
      name: product.name,
      price: product.price,
      image: product.image,
      category: product.category,
      qty: 1
    };
    if (typeof product.stock === "number" && product.stock > 0) {
      line.maxQty = product.stock;
    }
    var variants = product.variants;
    if (!variants || !Array.isArray(variants.options) || !variants.options.length) return line;
    var chosen = null;
    var tileRow = null;
    if (section && typeof section.querySelectorAll === "function") {
      var rows = section.querySelectorAll(".pdp-ritual-item");
      for (var ri = 0; ri < rows.length; ri++) {
        if (rows[ri].getAttribute("data-product-id") === product.id) {
          tileRow = rows[ri];
          break;
        }
      }
    }
    var inlineSelect = tileRow ? tileRow.querySelector(".pdp-ritual-variant-select") : null;
    if (inlineSelect && inlineSelect.value) {
      var selectLabel = inlineSelect.value;
      chosen = variants.options.find(function (o) {
        return o && o.label === selectLabel && !o.soldOut;
      });
    }
    if (!chosen) {
      var thisItem = section ? section.querySelector(".pdp-ritual-checkbox[disabled]") : null;
      var thisRow = thisItem && thisItem.closest ? thisItem.closest(".pdp-ritual-item") : null;
      var current = thisRow ? thisRow.getAttribute("data-product-id") : null;
      var radio = qs('.pdp-variant-group input[type="radio"]:checked');
      if (radio && document.body.classList.contains("pdp-page") && current === product.id) {
        var radioLabel = radio.value;
        chosen = variants.options.find(function (o) {
          return o && o.label === radioLabel && !o.soldOut;
        });
      }
    }
    if (!chosen) {
      chosen = variants.options.find(function (o) {
        return o && !o.soldOut;
      });
    }
    if (!chosen) return line;
    var delta = Number(chosen.priceDelta) || 0;
    line.variantName = variants.name || "Option";
    line.variantLabel = chosen.label;
    line.variantDelta = delta;
    /* Keep base product.price because cart.js computes unitPrice as
       item.price + item.variantDelta; adding delta here would double-apply it. */
    line.price = product.price;
    return line;
  }

  var pdpRitualRefresh = null;

  function initPdpRitualSection(containerEl) {
    if (typeof document === "undefined") return;
    var section = containerEl || byId("pdpRitualSection");
    if (!section) return;

    var checkboxes = section.querySelectorAll(".pdp-ritual-checkbox");
    var variantSelects = section.querySelectorAll(".pdp-ritual-variant-select");
    var totalPriceEl =
      section.querySelector("#pdpRitualTotalPrice") ||
      section.querySelector(".pdp-ritual-total-price");
    var btnPriceEl = section.querySelector(".ritual-btn-price");
    var addBtn =
      section.querySelector("#pdpRitualAddBtn") || section.querySelector(".pdp-ritual-add-btn");
    var shippingBadge =
      section.querySelector("#pdpRitualShippingBadge") ||
      section.querySelector(".pdp-ritual-shipping-badge");

    function syncThisItemSelectFromPdp() {
      if (containerEl || !document.body.classList.contains("pdp-page")) return;
      var thisCb = section.querySelector(".pdp-ritual-checkbox[disabled]");
      var thisRow = thisCb && thisCb.closest ? thisCb.closest(".pdp-ritual-item") : null;
      var thisSelect = thisRow ? thisRow.querySelector(".pdp-ritual-variant-select") : null;
      if (!thisSelect) return;
      var radio = qs('.pdp-variant-group input[type="radio"]:checked');
      if (radio && radio.value && thisSelect.value !== radio.value) {
        thisSelect.value = radio.value;
      }
    }

    /* Prices come from the line Add All would put in the cart, so the size on
       screen is the size in the total: the block quoted $30 and added $38
       after a size picked in the sticky bar, and the photo viewer always
       quoted the default size (live audit 2026-12-11). A partner that has
       sold out leaves the block; if this product has, the block goes. */
    function priceItems() {
      var pMap = getProductMap();
      checkboxes = Array.from(checkboxes).filter(function (cb) {
        var row = cb.closest(".pdp-ritual-item");
        var product = row && pMap ? pMap.get(row.getAttribute("data-product-id")) : null;
        if (!product) return true;
        if (product.comingSoon || product.inStock === false || product.stock === 0) {
          if (cb.disabled) {
            section.hidden = true;
            return true;
          }
          var plus = row.previousElementSibling;
          if (plus && plus.classList.contains("pdp-ritual-plus")) plus.remove();
          row.remove();
          return false;
        }
        var line = ritualCartLine(product, section);
        var price = Math.max(0, (Number(line.price) || 0) + (Number(line.variantDelta) || 0));
        var priceEl = row.querySelector(".pdp-ritual-item-price");
        cb.setAttribute("data-price", price.toFixed(2));
        if (priceEl) priceEl.textContent = formatMoney(price);
        return true;
      });
      if (checkboxes.length < 2) section.hidden = true;
    }

    function updateTotals() {
      var sum = 0;
      var count = 0;
      syncThisItemSelectFromPdp();
      priceItems();
      var totalAvailable = checkboxes.length;
      checkboxes.forEach(function (cb) {
        var tile = cb.closest(".pdp-ritual-item");
        var tileSelect = tile ? tile.querySelector(".pdp-ritual-variant-select") : null;
        if (cb.checked) {
          sum += parseFloat(cb.getAttribute("data-price")) || 0;
          count++;
          if (tile) tile.classList.add("is-checked");
          if (tileSelect) tileSelect.disabled = false;
        } else {
          if (tile) tile.classList.remove("is-checked");
          if (tileSelect) tileSelect.disabled = true;
        }
      });

      if (totalPriceEl) totalPriceEl.textContent = formatMoney(sum);
      if (btnPriceEl) btnPriceEl.textContent = formatMoney(sum);

      if (addBtn) {
        var iconSvg =
          '<svg class="yl-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/></svg>';
        if (count === totalAvailable) {
          addBtn.innerHTML =
            iconSvg +
            '<span>Add All to Cart · <span class="ritual-btn-price">' +
            formatMoney(sum) +
            "</span></span>";
        } else if (count > 1) {
          addBtn.innerHTML =
            iconSvg +
            "<span>Add Selected (" +
            count +
            ') to Cart · <span class="ritual-btn-price">' +
            formatMoney(sum) +
            "</span></span>";
        } else if (count === 1) {
          addBtn.innerHTML =
            iconSvg +
            '<span>Add Item to Cart · <span class="ritual-btn-price">' +
            formatMoney(sum) +
            "</span></span>";
        } else {
          addBtn.innerHTML =
            iconSvg + '<span>Select Items · <span class="ritual-btn-price">$0</span></span>';
        }
        addBtn.disabled = count === 0;
      }

      if (shippingBadge) {
        var rawShipThresh =
          window.YL_PRODUCTS && window.YL_PRODUCTS.shop
            ? window.YL_PRODUCTS.shop.freeShippingThreshold
            : undefined;
        var shipThresh =
          rawShipThresh === null || rawShipThresh === undefined || rawShipThresh === ""
            ? 40
            : isFinite(Number(rawShipThresh))
              ? Number(rawShipThresh)
              : 40;
        if (shipThresh > 0 && sum >= shipThresh) {
          shippingBadge.hidden = false;
          shippingBadge.removeAttribute("hidden");
        } else {
          shippingBadge.hidden = true;
          shippingBadge.setAttribute("hidden", "");
        }
      }
    }

    checkboxes.forEach(function (cb) {
      cb.addEventListener("change", updateTotals);
    });

    variantSelects.forEach(function (sel) {
      sel.addEventListener("change", function () {
        var row = sel.closest ? sel.closest(".pdp-ritual-item") : null;
        var isThisItem = Boolean(row && row.querySelector(".pdp-ritual-checkbox[disabled]"));
        if (isThisItem && !containerEl && document.body.classList.contains("pdp-page")) {
          var radios = qsa('.pdp-variant-group input[type="radio"]');
          for (var i = 0; i < radios.length; i++) {
            if (radios[i].value === sel.value) {
              if (!radios[i].checked) {
                radios[i].checked = true;
                radios[i].dispatchEvent(new Event("change", { bubbles: true }));
              }
              return;
            }
          }
          var mainSelect = qs(".pdp-details .variant-select");
          if (mainSelect && mainSelect.value !== sel.value) {
            mainSelect.value = sel.value;
            mainSelect.dispatchEvent(new Event("change", { bubbles: true }));
            return;
          }
        }
        updateTotals();
      });
    });

    /* The page's own block follows the size picker, the sticky bar's picker
       (syncVariant, which fires no event) and the live count. The photo
       viewer's is built fresh each time it opens. */
    if (!containerEl) {
      pdpRitualRefresh = updateTotals;
      stockListeners.push(updateTotals);
      qsa('.pdp-variant-group input[type="radio"]').forEach(function (radio) {
        radio.addEventListener("change", updateTotals);
      });
    }

    if (addBtn) {
      addBtn.addEventListener("click", function () {
        var itemsToAdd = [];
        var pMap = getProductMap();
        checkboxes.forEach(function (cb) {
          if (cb.checked) {
            var itemLabel = cb.closest(".pdp-ritual-item");
            var prodId = itemLabel ? itemLabel.getAttribute("data-product-id") : null;
            if (!prodId && cb.hasAttribute("data-product-id")) {
              prodId = cb.getAttribute("data-product-id");
            }
            var product = pMap ? pMap.get(prodId) : null;
            if (
              !product &&
              window.YL_SEARCH_INDEX &&
              Array.isArray(window.YL_SEARCH_INDEX.products)
            ) {
              product = window.YL_SEARCH_INDEX.products.find(function (p) {
                return p && p.id === prodId;
              });
            }
            if (
              product &&
              !product.comingSoon &&
              product.inStock !== false &&
              product.stock !== 0
            ) {
              itemsToAdd.push(ritualCartLine(product, section));
            }
          }
        });

        if (itemsToAdd.length) {
          if (window.YLCart && typeof window.YLCart.addItems === "function") {
            window.YLCart.addItems(itemsToAdd);
          } else if (window.YLCart && typeof window.YLCart.addItem === "function") {
            itemsToAdd.forEach(function (item) {
              window.YLCart.addItem(item);
            });
          }
        }
      });
    }

    updateTotals();
  }

  /**
   * Initializes Mobile Sticky Add-to-Cart Bottom Bar on PDPs (R1).
   * Observes primary purchase CTA container via IntersectionObserver to toggle sticky bar visibility,
   * provides two-way variant selection and price synchronization, and interfaces with cart.js.
   */
  function initPdpStickyBar() {
    if (typeof document === "undefined") return;
    var stickyBar = byId("pdpStickyBar");
    if (!stickyBar) return;
    /* The bar is 65-141px tall depending on its variant control; the body
       reserve was a fixed 72px, so on narrow phones the bar sat over the last
       footer line for good. Measure it instead. */
    function syncStickyReserve() {
      var h = stickyBar.offsetHeight || 0;
      /* At >=768px the bar is display:none, so its height is 0 -- and the
         reserve measured on a phone stayed on the body after a rotate or a
         window resize, leaving ~100px of dead space under every PDP footer.
         Zero height means no bar, so no reserve. */
      if (!h) {
        document.body.style.paddingBottom = "";
        document.documentElement.style.removeProperty("--pdp-sticky-h");
        return;
      }
      document.body.style.paddingBottom = h + 12 + "px";
      /* For whatever else is pinned to the bottom edge (styles.css lifts the
         compare tray and the update toast, and reserves root scroll-padding-bottom,
         using this measured height). */
      document.documentElement.style.setProperty("--pdp-sticky-h", h + "px");
    }

    /* The bar is on screen whenever the page's own buy button is not: below
       the fold as well as above it. It used to wait until the shopper had
       scrolled PAST the buy box (`boundingClientRect.top < 0`), and the buy
       box starts below the first screen on every phone, so from the first
       paint down to the button there was no way to add the thing on screen
       at all (first .is-visible at scrollY 1550 on frankincense-salve;
       rendered audit 2026-12-11).

       What is watched is the button, not the .pdp-actions row around it: a
       sliver of that row (the wishlist heart, say) can be in view while the
       button itself is not. "On screen" means at least 60% of the button,
       measured below the sticky header that would otherwise count a button
       hidden behind it as visible. One state for the two never to double up:
       the real button showing means no bar, anything else means the bar. */
    var stickyAddLink = stickyBar.querySelector(".pdp-sticky-add-btn");
    var isGiftCardAnchor =
      !!stickyAddLink &&
      typeof stickyAddLink.getAttribute === "function" &&
      stickyAddLink.getAttribute("href") === "#giftCardConfigurator";

    function findPrimaryCta() {
      if (isGiftCardAnchor) {
        var configurator = byId("giftCardConfigurator");
        if (configurator) return configurator;
      }
      return (
        qs(".pdp-actions .pdp-cta-btn:not([hidden])") ||
        qs(".pdp-actions .pdp-cta-btn") ||
        qs(".pdp-actions") ||
        qs(".pdp-cta-btn") ||
        qs(".pdp-details")
      );
    }
    var primaryCta = findPrimaryCta();
    var ctaObserver = null;
    var observedHeaderBottom = -1;

    function setStickyVisible(show) {
      if (show) {
        stickyBar.classList.add("is-visible");
        syncStickyReserve();
        stickyBar.setAttribute("aria-hidden", "false");
      } else {
        stickyBar.classList.remove("is-visible");
        stickyBar.setAttribute("aria-hidden", "true");
      }
    }

    function observePrimaryCta(headerBottom) {
      if (!primaryCta || typeof IntersectionObserver === "undefined") return;
      if (typeof headerBottom !== "number" || headerBottom < 0) {
        headerBottom = hdrBottom >= 0 ? hdrBottom : 0;
      }
      if (ctaObserver && headerBottom === observedHeaderBottom) return;
      if (ctaObserver) ctaObserver.disconnect();
      observedHeaderBottom = headerBottom;
      var useConfiguratorThreshold =
        isGiftCardAnchor && primaryCta && primaryCta.id === "giftCardConfigurator";
      ctaObserver = new IntersectionObserver(
        function (entries) {
          var replaced = false;
          entries.forEach(function (entry) {
            /* applyLiveStockToPdp swaps a sold-out page's button for an inert
               one. The observer would go on reporting the detached button as
               off screen for ever, so pick up the one that replaced it. */
            if (entry.target && entry.target.isConnected === false) {
              replaced = true;
              return;
            }
            var isMobile = typeof window !== "undefined" ? window.innerWidth < 768 : true;
            var ctaOnScreen = useConfiguratorThreshold
              ? entry.isIntersecting
              : entry.isIntersecting && entry.intersectionRatio >= 0.6;
            setStickyVisible(isMobile && !ctaOnScreen);
          });
          if (replaced) {
            primaryCta = findPrimaryCta();
            observedHeaderBottom = -1;
            observePrimaryCta(hdrBottom >= 0 ? hdrBottom : 0);
          }
        },
        {
          threshold: useConfiguratorThreshold ? 0 : [0, 0.6],
          rootMargin: "-" + headerBottom + "px 0px 0px 0px"
        }
      );
      ctaObserver.observe(primaryCta);
    }
    watchHeaderBottom(observePrimaryCta);
    /* Selling out swaps the page's button. If the old one was off screen the
       observer had nothing more to report, and the bar stayed up over the new
       one: two "Sold Out" at once (live audit 2026-12-11). */
    pdpCtaRewatch = function () {
      var next = findPrimaryCta();
      if (primaryCta && primaryCta.isConnected && primaryCta === next) return;
      primaryCta = next;
      observedHeaderBottom = -1;
      observePrimaryCta(hdrBottom >= 0 ? hdrBottom : 0);
    };

    window.addEventListener(
      "resize",
      function () {
        syncStickyReserve();
      },
      { passive: true }
    );

    var stickySelect = stickyBar.querySelector(".pdp-sticky-variant-select");
    /* The page's own picker is a radio group (buttons beat a <select> for
       size/scent on a phone); older markup used a <select>. Both sync. */
    var mainSelect = qs(".pdp-details .variant-select");
    var mainGroup = qs(".pdp-details .pdp-variant-group");
    var variantCurrent = byId("pdpVariantCurrent");

    function syncVariant(selectedOpt, selectEl, targetSelect) {
      if (!selectedOpt) return;
      var val = selectedOpt.value;
      var delta = parseFloat(selectedOpt.getAttribute("data-delta")) || 0;
      var basePrice = parseFloat(selectEl.getAttribute("data-base-price")) || 0;
      var newPrice = basePrice + delta;

      if (targetSelect && targetSelect.value !== val) {
        targetSelect.value = val;
      }
      if (mainGroup) {
        mainGroup.querySelectorAll('input[type="radio"]').forEach(function (r) {
          if (r.value === val && !r.checked) r.checked = true;
        });
      }
      updatePdpVariantDom(
        val,
        newPrice,
        basePrice,
        selectedOpt.getAttribute ? selectedOpt.getAttribute("data-image") : "",
        isVariantElSoldOut(selectedOpt),
        true
      );
      if (pdpStockRefresh) pdpStockRefresh();
      if (pdpRitualRefresh) pdpRitualRefresh();
    }

    if (stickySelect) {
      stickySelect.addEventListener("change", function () {
        var opt = stickySelect.options[stickySelect.selectedIndex];
        syncVariant(opt, stickySelect, mainSelect);
      });
    }

    if (mainSelect) {
      mainSelect.addEventListener("change", function () {
        var opt = mainSelect.options[mainSelect.selectedIndex];
        syncVariant(opt, mainSelect, stickySelect);
      });
    }

    if (mainGroup) {
      mainGroup.addEventListener("change", function (e) {
        var radio = e.target;
        if (!radio || radio.type !== "radio" || !radio.checked) return;
        syncVariant(radio, mainGroup, stickySelect);
      });
      var checked = mainGroup.querySelector('input[type="radio"]:checked');
      if (checked && variantCurrent) variantCurrent.textContent = ": " + checked.value;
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
        /* Clear of the bar, which is on screen from the first paint now and
           is taller than its usual 61px where it wraps or the phone reports a
           bottom safe-area inset. */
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

  /* ---------- PDP ?variant= deep-linking & URL sync ---------- */
  function matchVariantOption(options, rawParam) {
    if (!Array.isArray(options) || !rawParam || typeof rawParam !== "string") return null;
    var target = rawParam.trim().toLowerCase();
    if (!target) return null;
    for (var i = 0; i < options.length; i++) {
      var opt = options[i];
      if (!opt || opt.disabled) continue;
      var label =
        typeof opt.value === "string"
          ? opt.value
          : typeof opt.label === "string"
            ? opt.label
            : typeof opt.getAttribute === "function"
              ? opt.getAttribute("data-variant-value") || ""
              : "";
      if (label.trim().toLowerCase() === target) {
        return opt;
      }
    }
    return null;
  }

  function syncPdpVariantUrl(val) {
    if (!val || typeof window === "undefined" || !window.history || !window.history.replaceState) {
      return;
    }
    try {
      var params = new URLSearchParams(window.location.search || "");
      if (params.get("variant") === val) return;
      params.set("variant", val);
      var qs = params.toString();
      var nextUrl = window.location.pathname + (qs ? "?" + qs : "") + (window.location.hash || "");
      window.history.replaceState(window.history.state, "", nextUrl);
    } catch {
      /* ignore history restriction */
    }
  }

  function updatePdpVariantDom(val, newPrice, basePrice, optImg, soldOut, updateUrl) {
    var doc = document;
    var formattedPrice = formatMoney(newPrice);
    var variantCurrent = doc.getElementById("pdpVariantCurrent");
    if (variantCurrent) variantCurrent.textContent = ": " + val;
    var mainPrice =
      doc.querySelector(".pdp-details .pdp-price") || doc.querySelector(".pdp-price-row .price");
    if (mainPrice) {
      var priceVal = mainPrice.querySelector(".pdp-price-value");
      if (priceVal) priceVal.textContent = formattedPrice.slice(1);
      else mainPrice.textContent = formattedPrice;
    }
    var stickyBar = doc.getElementById("pdpStickyBar");
    var stickyPrice = stickyBar && stickyBar.querySelector(".pdp-sticky-price");
    if (stickyPrice) stickyPrice.textContent = formattedPrice;
    var stickySelect = stickyBar && stickyBar.querySelector(".pdp-sticky-variant-select");
    if (stickySelect && stickySelect.value !== val) stickySelect.value = val;
    var mainAddBtn =
      doc.getElementById("pdpAddToCart") || doc.querySelector(".pdp-details .yl-add-item");
    var stickyAddBtn = stickyBar && stickyBar.querySelector(".pdp-sticky-add-btn");
    var btns = [mainAddBtn, stickyAddBtn].concat(
      Array.from(doc.querySelectorAll(".pdp-details .yl-buy-now, .pdp-actions .yl-buy-now"))
    );
    btns.forEach(function (btn) {
      if (!btn) return;
      if (btn === stickyAddBtn && btn.classList && !btn.classList.contains("yl-add-item")) return;
      btn.setAttribute("data-item-custom1-value", val);
      if (basePrice > 0) btn.setAttribute("data-item-price", basePrice.toFixed(2));
    });
    if (optImg) {
      var mainImgEl = doc.getElementById("pdpMainImage");
      if (mainImgEl) mainImgEl.src = optImg;
    }
    syncPdpVariantActions(val, Boolean(soldOut));
    var pdpWishBtn =
      typeof doc.querySelector === "function" ? doc.querySelector(".pdp-wish-btn[data-id]") : null;
    if (pdpWishBtn) syncWishButtons(pdpWishBtn.getAttribute("data-id"));
    if (updateUrl) syncPdpVariantUrl(val);
  }

  function initPdpVariantDeepLink() {
    if (typeof document === "undefined" || typeof window === "undefined") return false;
    var mainGroup = qs(".pdp-details .pdp-variant-group");
    var mainSelect = qs(".pdp-details .variant-select");
    var variantButtons = Array.from(qsa(".pdp-details [data-variant-value]"));

    function applyChosenVariant(val, delta, basePrice, optImg, updateUrl, soldOut) {
      updatePdpVariantDom(val, basePrice + delta, basePrice, optImg, soldOut, updateUrl);
    }

    /* Even if a PDP lacks #pdpStickyBar, variant changes still update price, CTA, and ?variant=. */
    if (!byId("pdpStickyBar")) {
      if (mainGroup) {
        mainGroup.addEventListener("change", function (e) {
          var r = e.target;
          if (!r || r.type !== "radio" || !r.checked) return;
          var base = parseFloat(mainGroup.getAttribute("data-base-price")) || 0;
          var delta = parseFloat(r.getAttribute("data-delta")) || 0;
          applyChosenVariant(
            r.value,
            delta,
            base,
            r.getAttribute("data-image") || "",
            true,
            isVariantElSoldOut(r)
          );
        });
      }
      if (mainSelect) {
        mainSelect.addEventListener("change", function () {
          var opt = mainSelect.options[mainSelect.selectedIndex];
          if (!opt) return;
          var base = parseFloat(mainSelect.getAttribute("data-base-price")) || 0;
          var delta = parseFloat(opt.getAttribute("data-delta")) || 0;
          applyChosenVariant(
            opt.value,
            delta,
            base,
            opt.getAttribute("data-image") || "",
            true,
            isVariantElSoldOut(opt)
          );
        });
      }
    }

    var rawParam;
    try {
      rawParam = new URLSearchParams(window.location.search || "").get("variant") || "";
    } catch {
      rawParam = "";
    }
    if (!rawParam) return false;

    if (mainGroup) {
      var radios = Array.from(mainGroup.querySelectorAll('input[type="radio"]'));
      var matchedRadio = matchVariantOption(radios, rawParam);
      if (matchedRadio) {
        matchedRadio.checked = true;
        var baseG = parseFloat(mainGroup.getAttribute("data-base-price")) || 0;
        var deltaG = parseFloat(matchedRadio.getAttribute("data-delta")) || 0;
        applyChosenVariant(
          matchedRadio.value,
          deltaG,
          baseG,
          matchedRadio.getAttribute("data-image") || "",
          false,
          isVariantElSoldOut(matchedRadio)
        );
        try {
          matchedRadio.dispatchEvent(new Event("change", { bubbles: true }));
        } catch {
          /* ignore */
        }
        return true;
      }
    }

    if (mainSelect && mainSelect.options) {
      var opts = Array.from(mainSelect.options);
      var matchedOpt = matchVariantOption(opts, rawParam);
      if (matchedOpt) {
        mainSelect.value = matchedOpt.value;
        var baseS = parseFloat(mainSelect.getAttribute("data-base-price")) || 0;
        var deltaS = parseFloat(matchedOpt.getAttribute("data-delta")) || 0;
        applyChosenVariant(
          matchedOpt.value,
          deltaS,
          baseS,
          matchedOpt.getAttribute("data-image") || "",
          false,
          isVariantElSoldOut(matchedOpt)
        );
        try {
          mainSelect.dispatchEvent(new Event("change", { bubbles: true }));
        } catch {
          /* ignore */
        }
        return true;
      }
    }

    if (variantButtons.length) {
      var matchedBtn = matchVariantOption(variantButtons, rawParam);
      if (matchedBtn && typeof matchedBtn.click === "function") {
        matchedBtn.click();
        return true;
      }
    }

    return false;
  }

  /* ---------- Product Comparison Tray & Modal (Shop & PDP) ---------- */
  var COMPARE_STORAGE_KEY = "yl-compare";
  var COMPARE_MAX = 3;

  function getCompareIds() {
    try {
      var raw =
        typeof sessionStorage !== "undefined" ? sessionStorage.getItem(COMPARE_STORAGE_KEY) : null;
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      var unique = [];
      parsed.forEach(function (id) {
        if (typeof id === "string" && id.trim() && unique.indexOf(id.trim()) === -1) {
          unique.push(id.trim());
        }
      });
      return unique.slice(0, COMPARE_MAX);
    } catch {
      return [];
    }
  }

  function saveCompareIds(ids) {
    var clean = Array.isArray(ids) ? ids.slice(0, COMPARE_MAX) : [];
    try {
      if (typeof sessionStorage !== "undefined") {
        if (clean.length) sessionStorage.setItem(COMPARE_STORAGE_KEY, JSON.stringify(clean));
        else sessionStorage.removeItem(COMPARE_STORAGE_KEY);
      }
    } catch {
      /* sessionStorage unavailable */
    }
    return clean;
  }

  function isInCompare(id) {
    return getCompareIds().indexOf(id) !== -1;
  }

  function toggleCompareId(id) {
    var cleanId = String(id || "").trim();
    if (!cleanId) return { ids: getCompareIds(), added: false, full: false };
    var ids = getCompareIds();
    var idx = ids.indexOf(cleanId);
    if (idx !== -1) {
      ids.splice(idx, 1);
      saveCompareIds(ids);
      return { ids: ids, added: false, full: false };
    }
    if (ids.length >= COMPARE_MAX) {
      return { ids: ids, added: false, full: true };
    }
    ids.push(cleanId);
    saveCompareIds(ids);
    return { ids: ids, added: true, full: false };
  }

  function clearCompareIds() {
    saveCompareIds([]);
  }

  function renderCompareTableHtml(products) {
    var list = (Array.isArray(products) ? products : []).filter(Boolean).slice(0, COMPARE_MAX);
    if (!list.length) return "<p>Select at least 2 products to compare.</p>";

    function row(label, cellFn) {
      return (
        '<tr><th scope="row">' +
        attrEsc(label) +
        "</th>" +
        list
          .map(function (p) {
            return "<td>" + cellFn(p) + "</td>";
          })
          .join("") +
        "</tr>"
      );
    }

    var headerCols = list
      .map(function (p) {
        var href = rootAbsLink("products/" + p.id + ".html");
        return (
          '<th scope="col">' +
          '  <div class="yl-compare-col-head">' +
          '    <a href="' +
          attrEsc(href) +
          '"><img src="' +
          attrEsc(rootAbsImage(p.image || "")) +
          '" alt="' +
          attrEsc(p.name) +
          '" width="80" height="80" loading="lazy"></a>' +
          '    <a class="yl-compare-prod-name" href="' +
          attrEsc(href) +
          '">' +
          attrEsc(p.name) +
          "</a>" +
          '    <button type="button" class="btn btn-outline btn-sm yl-compare-remove-btn" data-compare-remove="' +
          attrEsc(p.id) +
          '" aria-label="Remove ' +
          attrEsc(p.name) +
          ' from comparison">Remove</button>' +
          "  </div>" +
          "</th>"
        );
      })
      .join("");

    var bodyRows =
      row("Price", function (p) {
        return priceHTML(p);
      }) +
      row("Size / Variants", function (p) {
        if (p.variants && Array.isArray(p.variants.options) && p.variants.options.length) {
          return attrEsc(
            p.variants.options
              .map(function (o) {
                return o.label + (o.soldOut ? " (Sold out)" : "");
              })
              .join(", ")
          );
        }
        return "Standard";
      }) +
      row("Scent Profile", function (p) {
        if (
          p.scentProfile &&
          p.scentProfile.intensity &&
          p.scentProfile.intensity !== "Unscented"
        ) {
          var notes = [p.scentProfile.top, p.scentProfile.heart, p.scentProfile.base]
            .filter(function (n) {
              return n && n !== "None";
            })
            .join(" · ");
          return (
            "<strong>" +
            attrEsc(p.scent || p.scentProfile.intensity) +
            "</strong>" +
            (notes ? '<div class="yl-compare-notes">' + attrEsc(notes) + "</div>" : "")
          );
        }
        return attrEsc(p.scent || "Unscented / N/A");
      }) +
      row("Key Botanicals & Ingredients", function (p) {
        if (Array.isArray(p.ingredients) && p.ingredients.length) {
          return attrEsc(p.ingredients.slice(0, 6).join(", "));
        }
        return "See product page";
      }) +
      row("Rating", function (p) {
        if (p.rating && p.rating.count > 0) {
          return (
            '<span class="stars" aria-hidden="true">★</span> ' +
            Number(p.rating.value).toFixed(1) +
            " (" +
            p.rating.count +
            " " +
            (p.rating.count === 1 ? "review" : "reviews") +
            ")"
          );
        }
        return "—";
      }) +
      row("Action", function (p) {
        var href = rootAbsLink("products/" + p.id + ".html");
        var hasVariants =
          p.variants && Array.isArray(p.variants.options) && p.variants.options.length > 0;
        var buyable = !p.comingSoon && p.inStock !== false && p.stock !== 0;
        if (buyable && !hasVariants && p.id !== "yallternative-gift-card") {
          return (
            '<div class="yl-compare-actions">' +
            '<button type="button" class="btn btn-primary btn-sm yl-add-item" data-item-id="' +
            attrEsc(p.id) +
            '" data-item-name="' +
            attrEsc(p.name) +
            '" data-item-price="' +
            (Number(p.price) || 0).toFixed(2) +
            '" data-item-image="' +
            attrEsc(rootAbsImage(p.image || "")) +
            '" data-item-categories="' +
            attrEsc(p.category || "") +
            '">Add to Cart</button>' +
            '<a class="btn btn-outline btn-sm" href="' +
            attrEsc(href) +
            '">View</a></div>'
          );
        }
        return '<a class="btn btn-outline btn-sm" href="' + attrEsc(href) + '">View Product</a>';
      });

    return (
      '<div class="yl-compare-table-wrap">' +
      '<table class="yl-compare-table">' +
      '<thead><tr><th scope="col"><span class="sr-only">Feature</span></th>' +
      headerCols +
      "</tr></thead>" +
      "<tbody>" +
      bodyRows +
      "</tbody>" +
      "</table>" +
      "</div>"
    );
  }

  function initProductCompare() {
    if (typeof document === "undefined" || !document.body) return;
    var compareBar = null;
    var compareSummaryEl = null;
    var compareOpenBtnEl = null;
    var compareModal = null;
    var compareModalOpener = null;

    function resolveCompareProducts() {
      var pMap = getProductMap();
      return getCompareIds()
        .map(function (id) {
          return pMap ? pMap.get(id) : null;
        })
        .filter(Boolean);
    }

    function syncCompareButtons() {
      var ids = getCompareIds();
      qsa(".card-compare-btn").forEach(function (btn) {
        var id = btn.getAttribute("data-compare-id") || btn.getAttribute("data-id");
        var active = ids.indexOf(id) !== -1;
        btn.classList.toggle("is-comparing", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
        var span = btn.querySelector("span");
        if (span) span.textContent = active ? "Comparing" : "Compare";
      });
    }

    function updateCompareLiveText(text) {
      if (!compareSummaryEl) return;
      if (a11y && a11y.updateLiveRegion) a11y.updateLiveRegion(compareSummaryEl, text);
      else if (compareSummaryEl.textContent !== text) compareSummaryEl.textContent = text;
    }

    function ensureCompareBar() {
      if (compareBar) return compareBar;
      compareBar = document.createElement("div");
      compareBar.className = "yl-compare-bar";
      compareBar.id = "ylCompareBar";
      compareBar.setAttribute("role", "region");
      compareBar.setAttribute("aria-label", "Product comparison tray");
      compareBar.hidden = true;
      compareBar.innerHTML =
        '<span class="yl-compare-bar-summary" role="status" aria-live="polite" aria-atomic="true"></span>' +
        '<div class="yl-compare-bar-actions">' +
        '  <button type="button" class="btn btn-primary btn-sm yl-compare-open-btn"></button>' +
        '  <button type="button" class="btn btn-outline btn-sm yl-compare-clear-btn">Clear</button>' +
        "</div>";
      compareSummaryEl = compareBar.querySelector(".yl-compare-bar-summary");
      compareOpenBtnEl = compareBar.querySelector(".yl-compare-open-btn");
      document.body.appendChild(compareBar);

      compareBar.addEventListener("click", function (e) {
        if (e.target.closest(".yl-compare-open-btn")) {
          openCompareModal();
          return;
        }
        if (e.target.closest(".yl-compare-clear-btn")) {
          var wasInBar = !!(document.activeElement && compareBar.contains(document.activeElement));
          clearCompareIds();
          syncCompareUI();
          if (wasInBar) focusElementFallback(".card-compare-btn");
        }
      });
      return compareBar;
    }

    function restoreCompareModalFocus() {
      var opener = compareModalOpener;
      compareModalOpener = null;
      if (a11y && a11y.restoreFocus) {
        a11y.restoreFocus(opener, { fallback: [".yl-compare-open-btn", ".card-compare-btn"] });
      } else {
        focusElementFallback([opener, ".yl-compare-open-btn", ".card-compare-btn"]);
      }
    }

    function closeCompareModal() {
      if (!compareModal) return;
      if (typeof compareModal.close === "function") {
        if (compareModal.open || compareModal.hasAttribute("open")) compareModal.close();
      } else {
        compareModal.removeAttribute("open");
      }
      restoreCompareModalFocus();
    }

    function ensureCompareModal() {
      if (compareModal) return compareModal;
      compareModal = document.createElement("dialog");
      compareModal.className = "yl-compare-modal";
      compareModal.id = "ylCompareModal";
      compareModal.setAttribute("aria-labelledby", "ylCompareModalTitle");
      compareModal.setAttribute("closedby", "any");
      compareModal.innerHTML =
        '<div class="yl-compare-modal-inner">' +
        '  <div class="yl-compare-modal-head">' +
        '    <h2 id="ylCompareModalTitle">Compare Products</h2>' +
        '    <button type="button" class="yl-compare-modal-close yl-compare-close-btn" aria-label="Close comparison">&times;</button>' +
        "  </div>" +
        '  <div class="yl-compare-modal-body" id="ylCompareModalBody"></div>' +
        "</div>";
      document.body.appendChild(compareModal);

      compareModal.addEventListener("close", function () {
        restoreCompareModalFocus();
      });

      compareModal.addEventListener("click", function (e) {
        if (e.target === compareModal || e.target.closest(".yl-compare-close-btn")) {
          closeCompareModal();
          return;
        }
        var removeBtn = e.target.closest("[data-compare-remove]");
        if (removeBtn) {
          var currentRemoveBtns = Array.from(
            compareModal.querySelectorAll("[data-compare-remove]")
          );
          var removedIdx = currentRemoveBtns.indexOf(removeBtn);
          toggleCompareId(removeBtn.getAttribute("data-compare-remove"));
          syncCompareUI();
          var remaining = resolveCompareProducts();
          if (remaining.length < 2) {
            closeCompareModal();
          } else {
            var body = compareModal.querySelector("#ylCompareModalBody");
            if (body) body.innerHTML = renderCompareTableHtml(remaining);
            var nextRemoveBtns = compareModal.querySelectorAll("[data-compare-remove]");
            var nextTarget =
              nextRemoveBtns.length > 0
                ? nextRemoveBtns[
                    Math.min(removedIdx >= 0 ? removedIdx : 0, nextRemoveBtns.length - 1)
                  ]
                : null;
            focusElementFallback([nextTarget, compareModal.querySelector(".yl-compare-close-btn")]);
          }
        }
      });
      return compareModal;
    }

    function openCompareModal() {
      var products = resolveCompareProducts();
      if (products.length < 2) return;
      compareModalOpener =
        document.activeElement &&
        document.activeElement !== document.body &&
        document.activeElement !== document.documentElement
          ? document.activeElement
          : null;
      var modal = ensureCompareModal();
      var body = modal.querySelector("#ylCompareModalBody");
      if (body) body.innerHTML = renderCompareTableHtml(products);
      if (typeof modal.showModal === "function") modal.showModal();
      else modal.setAttribute("open", "");
    }

    function syncCompareUI(full) {
      syncCompareButtons();
      var ids = getCompareIds();
      if (ids.length < 2) {
        if (compareBar) {
          var wasInBar = !!(document.activeElement && compareBar.contains(document.activeElement));
          compareBar.hidden = true;
          updateCompareLiveText("");
          if (wasInBar) {
            focusElementFallback(".card-compare-btn");
          }
        }
        return;
      }
      var bar = ensureCompareBar();
      bar.hidden = false;
      if (compareOpenBtnEl) {
        compareOpenBtnEl.textContent = "Compare (" + ids.length + "/" + COMPARE_MAX + ")";
      }
      updateCompareLiveText(
        full ? "3 is the most you can compare. Take one out first." : ids.length + " picked"
      );
    }

    document.addEventListener("click", function (e) {
      var btn = e.target && e.target.closest ? e.target.closest(".card-compare-btn") : null;
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      var id = btn.getAttribute("data-compare-id") || btn.getAttribute("data-id");
      if (!id) return;
      syncCompareUI(toggleCompareId(id).full);
    });

    syncCompareUI();
  }

  /* ---------- Shared-Element View Transition Trigger ---------- */
  var activeTransitionImg = null;

  function initViewTransitionTrigger() {
    if (typeof document === "undefined") return;
    document.addEventListener("click", function (e) {
      var link =
        e.target && e.target.closest ? e.target.closest(".card-title-link, .card-media a") : null;
      if (!link) return;
      var card = typeof link.closest === "function" ? link.closest(".card") : null;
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

  /* ---------- Product page: quantity, gallery, dispatch promise ---------- */
  function initPdpPage() {
    /* The PDP heart is static markup (aria-pressed="false"); reflect the
       saved state on load or the first tap silently un-saves the item. */
    if (typeof syncWishButtons === "function") syncWishButtons();
    if (typeof document === "undefined") return;
    var layout = qs(".pdp-layout");
    if (!layout) return;

    // Quantity stepper -> the add button's data-item-quantity (cart.js reads it).
    var qtyInput = byId("pdpQty");
    var addBtn = byId("pdpAddToCart");
    function clampQty(n) {
      var max = parseInt(qtyInput && qtyInput.getAttribute("max"), 10) || 10;
      if (!isFinite(n) || n < 1) n = 1;
      if (n > max) n = max;
      return n;
    }
    function applyQty(n) {
      var q = clampQty(n);
      if (qtyInput) qtyInput.value = String(q);
      if (addBtn) addBtn.setAttribute("data-item-quantity", String(q));
      /* The sticky bar's Add is the same purchase: with the stepper at 2 it
         added 1. */
      document
        .querySelectorAll("#pdpStickyBar .pdp-sticky-add-btn.yl-add-item")
        .forEach(function (stickyBtn) {
          stickyBtn.setAttribute("data-item-quantity", String(q));
        });
      document
        .querySelectorAll(".pdp-details .yl-buy-now, .pdp-actions .yl-buy-now")
        .forEach(function (buyBtn) {
          buyBtn.setAttribute("data-item-quantity", String(q));
        });
    }
    if (qtyInput) {
      qtyInput.addEventListener("change", function () {
        applyQty(parseInt(qtyInput.value, 10));
      });
      qsa(".pdp-qty-btn[data-qty-step]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          applyQty(
            (parseInt(qtyInput.value, 10) || 1) + parseInt(btn.getAttribute("data-qty-step"), 10)
          );
        });
      });
    }

    /* "Size & fit guide" beside an apparel page's size pills. The link is a
       real in-page anchor, so it lands on the fit notes with no script at
       all; this opens the accordion it lands on (it ships closed) and moves
       focus there, so a keyboard or screen-reader user arrives at the notes
       and not at the top of a collapsed widget. */
    var sizeGuideLink = qs(".pdp-size-guide-link");
    if (sizeGuideLink) {
      sizeGuideLink.addEventListener("click", function (e) {
        var targetId = (sizeGuideLink.getAttribute("href") || "").replace(/^#/, "");
        var target = targetId ? byId(targetId) : null;
        if (!target) return;
        e.preventDefault();
        if (target.tagName === "DETAILS") target.open = true;
        var reduce =
          typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        if (typeof target.scrollIntoView === "function") {
          target.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
        }
        var focusEl = target.tagName === "DETAILS" ? target.querySelector("summary") : target;
        if (focusEl && typeof focusEl.focus === "function") {
          if (focusEl.tagName !== "SUMMARY" && !focusEl.hasAttribute("tabindex")) {
            focusEl.setAttribute("tabindex", "-1");
          }
          try {
            focusEl.focus({ preventScroll: true });
          } catch {
            /* focus fallback */
          }
        }
      });
    }

    // Gallery: thumbnails swap the main photo; the main photo opens the lightbox.
    var gallery = qs(".pdp-gallery");
    var mainImg = byId("pdpMainImage");
    if (gallery && mainImg) {
      var productId = gallery.getAttribute("data-product-id");
      var product = getProductMap().get(productId);
      var thumbs = gallery.querySelectorAll(".pdp-thumb");
      thumbs.forEach(function (thumb) {
        thumb.addEventListener("click", function () {
          var src = thumb.getAttribute("data-image");
          if (!src) return;
          var picture = mainImg.closest("picture");
          if (product) {
            var idx = parseInt(thumb.getAttribute("data-idx"), 10) || 0;
            var alt =
              thumb.getAttribute("data-alt") ||
              (idx > 0
                ? product.name + ", photo " + (idx + 1)
                : (product.imageAlt && String(product.imageAlt).trim()) || product.name);
            var html = pictureHTML(product, {
              imagePath: src.replace(/^\//, ""),
              width: 800,
              height: 800,
              loading: "eager",
              sizes: "(max-width: 820px) 100vw, 50vw",
              alt: alt
            });
            var wrap = document.createElement("div");
            wrap.innerHTML = html;
            var fresh = wrap.firstElementChild;
            var freshImg = fresh.tagName === "IMG" ? fresh : fresh.querySelector("img");
            if (freshImg) {
              freshImg.id = "pdpMainImage";
              freshImg.className = "pdp-main-image";
            }
            (picture || mainImg).replaceWith(fresh);
            mainImg = freshImg || fresh;
          } else {
            mainImg.src = src;
          }
          thumbs.forEach(function (t) {
            var active = t === thumb;
            t.classList.toggle("is-active", active);
            t.setAttribute("aria-pressed", active ? "true" : "false");
          });
        });
      });
      /* Step to the next/previous photo by activating its thumbnail, so the
         main image, the pressed state and the lightbox's "chosen" photo all
         move together. Until 2026-09-09 the only way to change the photo
         on a phone was to hit the 120px thumbnails. */
      function stepGallery(delta, focus) {
        if (!thumbs.length) return;
        var activeIdx = 0;
        thumbs.forEach(function (t, i) {
          if (t.classList.contains("is-active")) activeIdx = i;
        });
        var next = (activeIdx + delta + thumbs.length) % thumbs.length;
        thumbs[next].click();
        if (focus) thumbs[next].focus();
      }
      var thumbStrip = gallery.querySelector(".pdp-thumbs");
      if (thumbStrip && thumbs.length > 1) {
        thumbStrip.addEventListener("keydown", function (e) {
          if (!e.target.closest(".pdp-thumb")) return;
          if (e.key === "ArrowRight" || e.key === "ArrowDown") {
            e.preventDefault();
            stepGallery(1, true);
          } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
            e.preventDefault();
            stepGallery(-1, true);
          } else if (e.key === "Home") {
            e.preventDefault();
            thumbs[0].click();
            thumbs[0].focus();
          } else if (e.key === "End") {
            e.preventDefault();
            thumbs[thumbs.length - 1].click();
            thumbs[thumbs.length - 1].focus();
          }
        });
      }
      var openBtn = byId("pdpGalleryOpen");
      if (openBtn && thumbs.length > 1) {
        attachSwipe(
          openBtn,
          function () {
            stepGallery(1, false);
          },
          function () {
            stepGallery(-1, false);
          }
        );
      }
      if (openBtn) {
        openBtn.addEventListener("click", function () {
          var all = (gallery.getAttribute("data-images") || "").split("|").filter(Boolean);
          var current = (byId("pdpMainImage") || {}).currentSrc || all[0];
          var activeThumb = gallery.querySelector(".pdp-thumb.is-active");
          var chosen = activeThumb ? activeThumb.getAttribute("data-image") : all[0];
          if (typeof window.openLightbox === "function" && all.length) {
            window.openLightbox(all, chosen || current, productId);
          }
        });
      }
    }

    // Delivery promise, the same one the shop cards and cart drawer make.
    var dispatch = byId("pdpDispatch");
    var pdpProduct = getProductMap().get(
      (qs(".pdp-gallery") || {}).getAttribute
        ? qs(".pdp-gallery").getAttribute("data-product-id")
        : ""
    );
    if (dispatch && pdpProduct) {
      dispatch.innerHTML = getDispatchBadgeHTML(pdpProduct);
    }
  }
  initPdpPage();

  /* The PDP's live count: the page's own product, found by its add button. */
  (function () {
    if (typeof document === "undefined" || !qs(".pdp-layout")) return;
    var addBtn = byId("pdpAddToCart");
    var notifyBtn = qs(".pdp-cta-btn[data-notify-for]");
    var pdpId = addBtn
      ? addBtn.getAttribute("data-item-id")
      : notifyBtn && notifyBtn.getAttribute("data-notify-for");
    var products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
    if (!pdpId || !products.length) return;
    fetchLiveInventory(products, function () {
      applyLiveStockToPdp(getProductMap().get(pdpId));
      if (pdpCtaRewatch) pdpCtaRewatch();
      // "You might also like" is built with the page: mark what has since gone.
      qsa(".related-card").forEach(function (card) {
        var p = getProductMap().get(card.getAttribute("data-id"));
        var body = card.querySelector(".card-body");
        if (!p || p.stock !== 0 || !body || card.querySelector(".stock-badge")) return;
        body.insertAdjacentHTML("beforeend", '<span class="stock-badge sold-out">Sold Out</span>');
      });
    });
    /* Sizes counted separately: "Only 1 left" and the quantity cap belong to
       the size on screen, so they are re-read whenever another is picked
       (a tap, or the sticky bar's select, which checks the radio through
       syncVariant and reaches here by pdpStockRefresh). */
    var pdpProduct = getProductMap().get(pdpId);
    if (pdpProduct && pdpProduct.stockByOption === true) {
      pdpStockRefresh = function () {
        applyLiveStockToPdp(getProductMap().get(pdpId));
      };
      document.addEventListener("change", function (e) {
        var t = e && e.target;
        if (t && t.matches && t.matches('.pdp-variant-group input[type="radio"]')) {
          pdpStockRefresh();
        }
      });
    }
  })();

  initRecentlyViewed();
  initPdpRitualSection();
  initPdpStickyBar();
  initPdpVariantDeepLink();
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

  /* ---------- Node.js / Unit Test Export ---------- */
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      formatPostDate,
      bundlePriceFor,
      bundleMembersAvailable,
      getWishlist: getWishlist,
      saveWishlist: saveWishlist,
      attrEsc: attrEsc,
      cssAttrEsc: cssAttrEsc,
      syncVariantSelection: syncVariantSelection,
      quizVibeShopConcern: quizVibeShopConcern,
      quizParamName: quizParamName,
      rankQuizItems: shopTools.rankQuizItems,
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
      trapDialogTabFocus: trapDialogTabFocus,
      getEventDateParts: getEventDateParts,
      getNextDayStr: getNextDayStr,
      getCalendarDates: getCalendarDates,
      getCalendarTimes: getCalendarTimes,
      generateGoogleCalendarUrl: generateGoogleCalendarUrl,
      escapeIcsText: escapeIcsText,
      foldIcsLine: foldIcsLine,
      todayInEastern: todayInEastern,
      generateIcsContent: generateIcsContent,
      generateIcsDataUri: generateIcsDataUri,
      getEventIcsFilename: getEventIcsFilename,
      formatEventMapDestination: formatEventMapDestination,
      generateGoogleMapsDirUrl: generateGoogleMapsDirUrl,
      generateAppleMapsDirUrl: generateAppleMapsDirUrl,
      getEventStreetAddress: getEventStreetAddress,
      getEasternOffsetForDate: getEasternOffsetForDate,
      buildEventDateTimeISO: buildEventDateTimeISO,
      buildEventJsonLdLocation: buildEventJsonLdLocation,
      buildEventJsonLd: buildEventJsonLd,
      workshopOfferAvailability: workshopOfferAvailability,
      buildEventsJsonLd: buildEventsJsonLd,
      countdownParts: countdownParts,
      countdownHeroHtml: countdownHeroHtml,
      countdownBannerTime: countdownBannerTime,
      injectEventJsonLd: injectEventJsonLd,
      eventInviteOrganizerHTML: eventInviteOrganizerHTML,
      eventEmailCaptureHTML: eventEmailCaptureHTML,
      initMarketAlertForm: initMarketAlertForm,
      MARKET_ALERT_CONSENT: MARKET_ALERT_CONSENT,
      parsePickupMarketParam: parsePickupMarketParam,
      handlePickupMarketDeepLink: handlePickupMarketDeepLink,
      eventCardHTML: eventCardHTML,
      shareEvent: shareEvent,
      getReadingTime: getReadingTime,
      renderClockIconSvg: renderClockIconSvg,
      renderJournalTagsHtml: renderJournalTagsHtml,
      renderJournalCardHtml: renderJournalCardHtml,
      renderJournalListHtml: renderJournalListHtml,
      findFeaturedProduct: findFeaturedProduct,
      renderFeaturedProductCardHtml: renderFeaturedProductCardHtml,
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
      matchVariantOption: matchVariantOption,
      syncPdpVariantUrl: syncPdpVariantUrl,
      initPdpVariantDeepLink: initPdpVariantDeepLink,
      sanitizeOrderRef: sanitizeOrderRef,
      prefillContactOrderRef: prefillContactOrderRef,
      getCompareIds: getCompareIds,
      toggleCompareId: toggleCompareId,
      clearCompareIds: clearCompareIds,
      renderCompareTableHtml: renderCompareTableHtml,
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
      renderModalRitualHtml: renderModalRitualHtml,
      initPdpRitualSection: initPdpRitualSection,
      initPdpStickyBar: initPdpStickyBar,
      announcementBar: announcementBar,
      instagramPermalink: instagramPermalink,
      shouldFetchLiveSocialFeed: shouldFetchLiveSocialFeed,
      renderUgcFeed: renderUgcFeed,
      initApothecaryQuiz: shopTools.initApothecaryQuiz,
      analyticsBeforeSend: analyticsBeforeSend,
      analyticsAllowedQuery: analyticsAllowedQuery,
      setupPastEventsRotation: setupPastEventsRotation,
      validateReviewPhotos: validateReviewPhotos,
      formatReviewPhotoSize: formatReviewPhotoSize,
      mergeReviewPhotos: mergeReviewPhotos,
      buildReviewFormData: buildReviewFormData,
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
        if (typeof utils.resetProductMapCache === "function") utils.resetProductMapCache();
        searchIndexCache = null;
        recentlyViewedCache = null;
        if (tokenQueryCache) tokenQueryCache.clear();
        if (expandCache) expandCache.clear();
        if (searchResultCache) searchResultCache.clear();
        if (pastEventsActiveAutoplay) {
          pastEventsActiveAutoplay.stop();
          pastEventsActiveAutoplay = null;
        }
        pastEventsMqlBound = false;
        pastEventsMqlHandler = null;
      }
    };
  }
})();
