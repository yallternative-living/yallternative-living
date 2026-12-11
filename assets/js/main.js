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
       concern ........ which skin concern they landed on (?concern=eczema).
                        Both are a fixed vocabulary from the shop's own nav, so
                        they cannot carry anything a shopper typed, and they are
                        the difference between "a lot of people land on /shop"
                        and "a lot of people land on /shop looking for eczema".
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
  var toggle = document.getElementById("themeToggle");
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
    var allToggles = document.querySelectorAll(".theme-toggle");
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
  var skipTarget = document.getElementById("main-content");
  if (skipTarget && !skipTarget.hasAttribute("tabindex")) {
    skipTarget.setAttribute("tabindex", "-1");
  }

  /* ---------- Mobile nav ---------- */
  var navToggle = document.querySelector(".nav-toggle");
  var navLinks = document.querySelector(".nav-links");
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
      Array.prototype.forEach.call(bodyChildren, function (el) {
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
      var viewportH = window.innerHeight || (root && root.clientHeight) || 0;
      /* The drawer hangs from the header's padding box (top: 100%), which
         ends above its 1px bottom border; measuring to the border box left
         the drawer 1px short of the screen's bottom edge. */
      var headerBorder = 0;
      if (typeof window.getComputedStyle === "function") {
        headerBorder = parseFloat(window.getComputedStyle(header).borderBottomWidth) || 0;
      }
      var room = Math.round(viewportH - header.getBoundingClientRect().bottom + headerBorder);
      if (room > 120) {
        navLinks.style.minHeight = room + "px";
        navLinks.style.maxHeight = room + "px";
      }
    }
    if (typeof window.addEventListener === "function") {
      window.addEventListener(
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
  var yearEl = document.getElementById("year");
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
  var signupForms = document.querySelectorAll(".footer-signup-form");
  signupForms.forEach(function (form) {
    form.addEventListener("submit", function (e) {
      var hp = form.querySelector('input[name="footer_website"]');
      if (hp && hp.value) {
        e.preventDefault();
        return;
      }

      /* Kit/ConvertKit isn't wired up yet. Same reasoning as the contact form
         above: showing the subscribed-confirmation state here would tell the
         visitor they're on the list when no request was ever made, so they'd
         never think to sign up again. Be honest instead. */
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

      fetch(form.action, {
        method: "POST",
        body: new FormData(form),
        headers: { Accept: "application/json" }
      })
        .then(function (res) {
          if (!res.ok) throw new Error("Signup rejected: " + res.status);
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
  var welcomeCodeEl = document.getElementById("welcomeCode");
  if (welcomeCodeEl) {
    var welcomeSite = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
    var welcomeCode = welcomeSite.welcomeCode;
    var codeIsReal = !!welcomeCode && welcomeCode !== "YOUR_WELCOME_CODE";
    var codeCard = document.getElementById("welcomeCodeCard");
    var noCode = document.getElementById("welcomeNoCode");

    if (codeIsReal) {
      welcomeCodeEl.textContent = welcomeCode;
      if (codeCard) codeCard.hidden = false;
    } else if (noCode) {
      noCode.hidden = false;
    }
  }

  /* ---------- Newsletter signup: post-redirect confirmation ----------
     The actual subscribe is a real, un-intercepted POST straight to
     the email provider (see the form's real action URL once it's set
     up -- README has the steps). Its dashboard's "redirect after
     subscribing" setting is configured to send visitors back here
     with ?subscribed=1 in the URL. This just swaps the footer signup
     box over to a thank-you state if that flag shows up on load, then
     cleans the flag out of the address bar. */
  if (window.location.search.indexOf("subscribed=1") !== -1) {
    var signupBoxes = document.querySelectorAll(".footer-signup");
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
  var giftModal = document.getElementById("giftCardModal");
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
          var first =
            giftModal.querySelector("[data-amount]") ||
            document.getElementById("closeGiftModalBtn");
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
    var closeBtn = document.getElementById("closeGiftModalBtn");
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
  var reviewForms = document.querySelectorAll(".review-form");
  if (window.location.search.indexOf("review-sent=1") !== -1) {
    reviewForms.forEach(function (form) {
      var wrap = form.closest(".review-form-wrap");
      if (wrap) wrap.classList.add("is-submitted");
    });
    if (window.history && window.history.replaceState) {
      window.history.replaceState({}, "", window.location.pathname + window.location.hash);
    }
  }
  reviewForms.forEach(function (form) {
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
          return fetch(form.action, {
            method: "POST",
            body: new FormData(form),
            headers: { Accept: "application/json" }
          });
        })
        .then(function (res) {
          return res
            .json()
            .catch(function () {
              return null;
            })
            .then(function (body) {
              /* Success is the Worker SAYING so ({ ok: true, sent: true }), not
                 merely a 200: a proxy or edge page that answers 200 with
                 HTML used to wipe the form and thank the shopper for a
                 message that went nowhere. */
              if (res.ok && body && body.sent === true) {
                var oldFallback = form.querySelector(".form-fallback-note");
                if (oldFallback) oldFallback.remove();
                if (wrap) {
                  wrap.classList.add("is-submitted");
                  if (typeof wrap.scrollIntoView === "function") {
                    wrap.scrollIntoView({ behavior: "smooth", block: "nearest" });
                  }
                  focusConfirmation(wrap.querySelector(".review-form-confirm"));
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
                    "Could not send your review right now. Please email it directly to ",
                  "shop@yallternativeliving.com"
                );
              }
            });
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
    Array.prototype.forEach.call(forms, function (form) {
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

  var contactForms = document.querySelectorAll(".contact-form");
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
          return fetch(form.action, {
            method: "POST",
            body: new FormData(form),
            headers: { Accept: "application/json" }
          });
        })
        .then(function (res) {
          return res
            .json()
            .catch(function () {
              return null;
            })
            .then(function (body) {
              /* Success is the Worker SAYING so ({ ok: true, sent: true }), not
                 merely a 200: a proxy or edge page that answers 200 with
                 HTML used to wipe the form and thank the shopper for a
                 message that went nowhere. */
              if (res.ok && body && body.sent === true) {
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
            });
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

  /**
   * Returns today's calendar date in America/New_York as YYYY-MM-DD.
   * @return {string} ISO date string (YYYY-MM-DD).
   */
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
    } catch (e) {
      void e;
    }
    /* An engine without full ICU (or without America/New_York) falls back to
       UTC, which is what this used to do everywhere. */
    return new Date().toISOString().slice(0, 10);
  }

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

  /* ---------- shared: escape a value for safe use inside an HTML attribute ---------- */

  /**
   * Escapes characters for safe inclusion inside HTML attributes.
   * @param {*} str Raw input value.
   * @return {string} HTML-escaped string representation.
   */
  function attrEsc(str) {
    if (str == null) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;")
      .replace(/`/g, "&#96;");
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

  /* Serializes vars for a data-i18n-vars attribute (see the "TEMPLATES"
     section of translator.js's file header): JSON.stringify, then attrEsc so
     the quotes JSON needs -- and anything in a product name, like the
     apostrophe in "Y'all Means All" -- can't break out of the attribute. */

  /**
   * Serializes variables for a data-i18n-vars attribute as escaped JSON.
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
   * Accepts a permalink only when it is an https Instagram URL.
   * @param {?string} url Candidate permalink from the feed.
   * @return {string} The URL, or empty string when it is not on instagram.com.
   */
  function instagramPermalink(url) {
    var cleaned = safeLinkUrl(url);
    if (!cleaned) return "";
    return /^https:\/\/(?:www\.)?instagram\.com\//i.test(cleaned) ? cleaned : "";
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

  /**
   * Refuses unsafe schemes (e.g. javascript:) and control characters from links.
   * @param {?string} url Raw URL.
   * @return {string} Clean URL or empty string.
   */
  function safeLinkUrl(url) {
    if (!url) return "";
    var raw = String(url);
    var cleaned = "";
    for (var i = 0; i < raw.length; i++) {
      var code = raw.charCodeAt(i);
      // Everything at or below 0x20 is a space or a control character, and
      // 0x7F is DEL -- none of them belong inside a URL.
      if (code > 32 && code !== 127) cleaned += raw.charAt(i);
    }
    if (!cleaned) return "";
    var scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(cleaned);
    if (scheme) {
      var name = scheme[1].toLowerCase();
      if (name !== "http" && name !== "https" && name !== "mailto") return "";
      return cleaned;
    }
    // No scheme at all -- "shop.html", "/journal.html", "#gift-cards",
    // "//example.com". A relative reference can't execute.
    return cleaned;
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
   * Converts an image path to a root-absolute path for consistency across nested routes.
   * @param {?string} src Raw image path.
   * @return {string} Root-absolute or unmodified URL.
   */
  function rootAbsImage(src) {
    var s = String(src || "").trim();
    if (!s) return "";
    if (/^(?:[a-z]+:)?\/\//i.test(s) || s.charAt(0) === "/" || s.indexOf("data:") === 0) return s;
    return "/" + s.replace(/^(?:\.\.\/)+/, "").replace(/^\.\//, "");
  }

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
    var alt = attrEsc(opts.alt !== undefined ? opts.alt : p.name);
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
  function cardGalleryHTML(p, opts) {
    opts = opts || {};
    // eager: true is only ever passed for the first handful of cards on
    // an initial, unfiltered page load (see renderCards) -- those are the
    // ones actually above the fold and likely to be the page's real LCP
    // element, so they should never be loading="lazy" (which hides them
    // from the browser's preload scanner until JS finishes running).
    var firstSlideOpts = opts.eager
      ? { width: 600, height: 510, loading: "eager", fetchpriority: "high" }
      : { width: 600, height: 510 };
    firstSlideOpts.sizes = CARD_IMAGE_SIZES;
    var extra = Array.isArray(p.images) ? p.images : [];
    var allImages = [p.image].concat(extra);
    /* The photo is a link to the product's own page (2026-12 shop audit:
       a tap on the photo opened a lightbox, and the only way to the product
       was an 18px-tall title). It is the SAME destination as the title link
       right below it, so it is kept out of the tab order and hidden from
       assistive tech: one tab stop and one announced link per product, the
       title, whose text is the product's name. A mouse or a finger gets the
       whole photo; the lightbox lives on the product page's own gallery. */
    var linkOpen =
      '<a class="card-media-link" href="products/' +
      attrEsc(p.id) +
      '.html" tabindex="-1" aria-hidden="true">';
    if (allImages.length <= 1) {
      return linkOpen + pictureHTML(p, firstSlideOpts) + "</a>";
    }
    var slides = allImages
      .map(function (imgPath, i) {
        if (i === 0) {
          var o = Object.assign({}, firstSlideOpts, { imagePath: imgPath });
          return (
            '<div class="card-gallery-slide active" data-idx="0">' + pictureHTML(p, o) + "</div>"
          );
        }
        return (
          '<div class="card-gallery-slide" data-idx="' +
          i +
          '" data-image="' +
          attrEsc(imgPath) +
          '"></div>'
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
   * Generates the "Add to Cart" button markup with data-item-* attributes.
   * @param {!Object} p Product catalog item object.
   * @param {string=} extraClass Optional additional CSS class names for the button.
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
        (document.getElementById("giftCardModal")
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
    if (availableOptions.length) {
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
        attrEsc(availableOptions[0].label) +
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

    if (p.stock === 0 || p.inStock === false || everyVariantSoldOut) {
      notifyBtn = enableAlerts
        ? '<button type="button" class="btn btn-ghost btn-sm yl-notify-toggle" data-notify-for="' +
          attrEsc(p.id) +
          '" aria-expanded="false">Notify Me When in Stock</button>'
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
    var capLeft = sizeStockLeft(p, availableOptions.length ? availableOptions[0].label : null);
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
  function getVolumePricingRules() {
    if (window.YL_PRODUCTS && Array.isArray(window.YL_PRODUCTS.volumePricing)) {
      return window.YL_PRODUCTS.volumePricing.filter(function (r) {
        return r && r.enabled !== false;
      });
    }
    if (
      window.YL_PRODUCTS &&
      window.YL_PRODUCTS.shop &&
      Array.isArray(window.YL_PRODUCTS.shop.volumePricing)
    ) {
      return window.YL_PRODUCTS.shop.volumePricing.filter(function (r) {
        return r && r.enabled !== false;
      });
    }
    return [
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
  }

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
     build-site-data.js's `sale: {label}`; "bestseller" is the product tag of
     that name in products.json, which the card used to print as a raw
     lower-case pill. Low stock is not here on purpose: it follows the size the
     shopper has picked, so it sits by the price (stockBadgeHTML below). */
  function cardFlagHTML(p) {
    if (!p) return "";
    if (p.comingSoon) return '<span class="card-flag card-flag-soon">Coming Soon</span>';
    if (isSoldOutProduct(p)) return '<span class="card-flag card-flag-sold-out">Sold out</span>';
    if (p.sale && p.sale.label) {
      return '<span class="card-flag card-flag-sale">' + attrEsc(p.sale.label) + "</span>";
    }
    if (Array.isArray(p.tags) && p.tags.indexOf("bestseller") !== -1) {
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
    return '<span class="stock-badge low-stock">Only ' + n + " left</span>";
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

  /* The product page of a product whose sizes are counted separately: a size
     the live count has just sold out is greyed out like one the page was
     built with, and if it was the size selected, the first size still on
     sale takes its place (firing `change`, so the price, the add buttons and
     the sticky bar follow as they do for a tap). */
  function syncPdpSoldOutOptions(p) {
    var group = document.querySelector(".pdp-details .pdp-variant-group");
    if (!group || !p || !p.variants || !Array.isArray(p.variants.options)) return;
    var radios = group.querySelectorAll('input[type="radio"]');
    var displaced = false;
    Array.prototype.forEach.call(radios, function (radio) {
      var opt = null;
      p.variants.options.forEach(function (o) {
        if (o && o.label === radio.value) opt = o;
      });
      if (!opt || !opt.soldOut || radio.disabled) return;
      radio.disabled = true;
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
    var next = group.querySelector('input[type="radio"]:not([disabled])');
    if (!next) return;
    next.checked = true;
    var evt;
    if (typeof Event === "function") {
      evt = new Event("change", { bubbles: true });
    } else {
      evt = document.createEvent("Event");
      evt.initEvent("change", true, false);
    }
    next.dispatchEvent(evt);
  }

  /* What the page's stock badge and quantity cap count: the size selected
     where sizes are counted separately, else the product. */
  function pdpStockLeft(p) {
    if (!p || p.stockByOption !== true || !p.variants) return p ? p.stock : undefined;
    var radio = document.querySelector(
      '.pdp-details .pdp-variant-group input[type="radio"]:checked'
    );
    return sizeStockLeft(p, radio ? radio.value : null);
  }

  function liveStockEnabled() {
    var siteCfg = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
    if (siteCfg.showLiveStock === false) return false;
    if (typeof fetch !== "function") return false;
    if (window.location && window.location.protocol === "file:") return false;
    return true;
  }

  /** One fetch per page load; `onChanged(ids)` only when a count moved. */
  function fetchLiveInventory(products, onChanged) {
    if (!liveStockEnabled()) return;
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
          if (!payload) return;
          var changed = applyLiveInventory(payload, products);
          if (changed.length && typeof onChanged === "function") onChanged(changed);
        })
        .catch(function () {
          /* Second failure: the static catalog stands. */
          if (attempt === 0) setTimeout(read, LIVE_INVENTORY_RETRY_MS, 1);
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
      var cards = document.querySelectorAll('article.card[data-id="' + cssAttrEsc(id) + '"]');
      Array.prototype.forEach.call(cards, function (old) {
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
          var again = null;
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
    var buttons = document.querySelectorAll("#pdpAddToCart, .pdp-sticky-add-btn.yl-add-item");
    var qtyInput = document.getElementById("pdpQty");
    var actions = document.querySelector(".pdp-actions");
    if (left <= 0) {
      Array.prototype.forEach.call(buttons, function (btn) {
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
      Array.prototype.forEach.call(document.querySelectorAll(".pdp-qty-btn"), function (b) {
        b.disabled = true;
      });
      /* Buy Now was left live beside a disabled "Sold Out": it posts straight
         to checkout, which refuses the line, so the shopper got an error
         after "Redirecting..." (live audit 2026-12-09, cream deodorant). A
         page the BUILD knows is sold out offers the restock list in that
         spot; a page the LEDGER says is sold out now does the same. */
      var buyNow = document.getElementById("pdpBuyNow");
      if (buyNow && buyNow.parentNode && p.id) {
        var notify = document.createElement("button");
        notify.type = "button";
        notify.className = "btn btn-outline btn-lg pdp-buy-now-btn yl-notify-toggle";
        notify.setAttribute("data-notify-for", String(p.id));
        notify.textContent = "Notify me when it is back";
        buyNow.parentNode.replaceChild(notify, buyNow);
      }
    } else {
      /* Two numbers, kept apart on purpose. The LINE's cap is the shelf:
         what the cart may hold of this product (or this size), the same
         number a shop card, a reload (cart.js sanitizeStoredItems) and the
         Worker use. The stepper's 10 is only how many one tap adds; it used
         to be written onto the button as the line cap too, so a line added
         here stopped at 10 and the same line after a reload went to 173. */
      var cap = Math.min(left, 10);
      Array.prototype.forEach.call(buttons, function (btn) {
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
    Array.prototype.forEach.call(
      document.querySelectorAll(".pdp-details .stock-badge.low-stock"),
      function (staticBadge) {
        if (!staticBadge.closest(".pdp-live-stock") && staticBadge.parentNode) {
          staticBadge.parentNode.removeChild(staticBadge);
        }
      }
    );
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

  function cardPriceHTML(p) {
    var opt = cardDefaultOption(p);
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

  /* ---------- Global Product Map Index (O(1) lookups) ---------- */
  var productMapCache = null;

  function getProductMap() {
    var products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
    var bundles = (window.YL_PRODUCTS && window.YL_PRODUCTS.bundles) || [];
    var expectedCount = products.length + bundles.length * 2;
    if (!productMapCache || productMapCache.size !== expectedCount) {
      productMapCache = new Map();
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

  /* ---------- Wishlist / "Saved For Later" (localStorage + in-memory cache) ---------- */
  var wishCache = null;
  var wishSet = null;

  /**
   * Retrieves the current wishlist array from in-memory cache / localStorage.
   *
   * @return {!Array<string>} An array of product ID strings.
   */
  function getWishlist() {
    if (wishCache === null) {
      try {
        var raw = localStorage.getItem(WISH_KEY);
        wishCache = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(wishCache)) wishCache = [];
      } catch {
        wishCache = [];
      }
      wishSet = new Set(wishCache);
    }
    return wishCache;
  }

  /**
   * Saves the current wishlist array to localStorage and updates UI.
   *
   * @param {!Array<string>} list An array of product ID strings.
   */
  function saveWishlist(list) {
    wishCache = Array.isArray(list) ? list : [];
    wishSet = new Set(wishCache);
    try {
      localStorage.setItem(WISH_KEY, JSON.stringify(wishCache));
    } catch {
      /* storage unavailable -- badge/drawer below still reflect this
         session's in-memory state, it just won't persist on reload */
    }
    updateWishBadge();
    renderWishDrawer();
  }

  /**
   * Checks if a product ID is currently present in the wishlist via O(1) Set lookup.
   *
   * @param {string} id The product ID string.
   * @return {boolean} True if the product is in the wishlist, false otherwise.
   */
  function isWished(id) {
    if (wishSet === null) {
      getWishlist();
    }
    return wishSet.has(id);
  }

  function syncWishButtons(id) {
    var buttons = id
      ? document.querySelectorAll('.wish-btn[data-id="' + cssAttrEsc(id) + '"]')
      : document.querySelectorAll(".wish-btn[data-id]");

    buttons.forEach(function (btn) {
      var itemID = btn.getAttribute("data-id");
      var active = isWished(itemID);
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
   * Toggles the presence of a product ID in the wishlist and updates UI states.
   *
   * @param {string} id The product ID string.
   */
  function toggleWish(id) {
    var list = getWishlist().slice();
    var i = list.indexOf(id);
    var added = i === -1;
    if (added) list.push(id);
    else list.splice(i, 1);
    saveWishlist(list);
    syncWishButtons(id);
    /* Only the add half. A wishlist save is the strongest "I want this but not
       today" signal the shop gets, and it is the natural companion to Product
       View in a "looked, saved, never bought" report. The product id only --
       no list contents, nothing that would describe this shopper. */
    if (added && id && typeof window.plausible === "function") {
      window.plausible("Wishlist Add", { props: { product: id } });
    }
  }

  /**
   * Updates the text content of the header wishlist count badge.
   */
  function updateWishBadge() {
    var badge = document.getElementById("wishCount");
    var count = getWishlist().length;
    if (badge) badge.textContent = count > 0 ? String(count) : "";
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
    var navCta = document.querySelector(".nav-cta");
    if (!navCta || document.getElementById("wishToggle")) return;
    var btn = document.createElement("button");
    btn.className = "wish-toggle";
    btn.id = "wishToggle";
    btn.type = "button";
    btn.setAttribute("aria-label", "Open your saved items");
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-controls", "wishDrawer");
    btn.innerHTML = wishHeartSVG + '<span class="badge" id="wishCount" aria-live="polite"></span>';
    navCta.insertBefore(btn, navCta.firstChild);
    btn.addEventListener("click", openWishDrawer);
    updateWishBadge();
  }
  function ensureWishDrawer() {
    if (document.getElementById("wishDrawer")) return;
    var backdrop = document.createElement("div");
    backdrop.className = "wish-backdrop";
    backdrop.id = "wishBackdrop";
    var drawer = document.createElement("aside");
    drawer.className = "wish-drawer";
    drawer.id = "wishDrawer";
    drawer.setAttribute("aria-label", "Saved items");
    /* Same off-canvas-but-still-in-the-DOM issue as the mobile nav below:
       closed just moves the drawer off-screen via transform, so its
       close/checkout/remove buttons stay tabbable and screen-reader-
       visible unless explicitly made inert while closed. */
    drawer.setAttribute("inert", "");
    drawer.innerHTML =
      '<div class="wish-drawer-head"><h3>Saved For Later</h3>' +
      '<button class="wish-drawer-close" id="wishClose" type="button" aria-label="Close saved items">&times;</button></div>' +
      '<div class="wish-drawer-body" id="wishBody"></div>' +
      '<div class="wish-drawer-foot">' +
      '<button class="btn btn-primary btn-block" type="button" data-yl-cart-open>View Cart &amp; Checkout</button>' +
      '<p class="muted">Saved items live in this browser only. Tap "Add to Cart" on anything above, then check out securely right here.</p>' +
      "</div>";
    document.body.appendChild(backdrop);
    document.body.appendChild(drawer);
    backdrop.addEventListener("click", closeWishDrawer);
    document.getElementById("wishClose").addEventListener("click", closeWishDrawer);
  }

  document.addEventListener("keydown", function (e) {
    var drawer = document.getElementById("wishDrawer");
    if (!drawer) return;
    if (e.key === "Escape") {
      closeWishDrawer();
      return;
    }
    // Focus trap: while open, Tab/Shift+Tab should cycle only through
    // the drawer's own controls, not escape into the rest of the page
    // (which a keyboard user would otherwise have to tab all the way
    // through -- header, hero, every product card -- to get back).
    if (e.key !== "Tab" || !drawer.classList.contains("open")) return;
    var focusable = drawer.querySelectorAll(
      'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
    );
    if (!focusable.length) return;
    var first = focusable[0],
      last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
  function openWishDrawer() {
    ensureWishDrawer();
    renderWishDrawer();
    var backdrop = document.getElementById("wishBackdrop");
    if (backdrop) backdrop.classList.add("open");
    var d = document.getElementById("wishDrawer");
    d.classList.add("open");
    d.removeAttribute("inert");
    var wishToggle = document.getElementById("wishToggle");
    if (wishToggle) wishToggle.setAttribute("aria-expanded", "true");
    var closeBtn = document.getElementById("wishClose");
    if (closeBtn) closeBtn.focus();
  }
  function closeWishDrawer() {
    var b = document.getElementById("wishBackdrop"),
      d = document.getElementById("wishDrawer");
    var wasOpen = !!(d && d.classList.contains("open"));
    if (b) b.classList.remove("open");
    if (d) {
      d.classList.remove("open");
      d.setAttribute("inert", "");
    }
    var wishToggle = document.getElementById("wishToggle");
    if (wishToggle) wishToggle.setAttribute("aria-expanded", "false");
    // Setting `inert` blurs focus out from under a keyboard user if it was
    // inside the drawer (e.g. pressing Escape mid-tab) -- send it somewhere
    // sensible instead of letting it fall back to <body>. Only do this if
    // the drawer was actually open, since Escape is listened for globally.
    if (wasOpen) {
      var trigger = document.getElementById("wishToggle");
      if (trigger) trigger.focus();
    }
  }
  function renderWishDrawer() {
    var body = document.getElementById("wishBody");
    if (!body) return;
    var ids = getWishlist();
    var pMap = getProductMap();
    var items = ids
      .map(function (id) {
        return pMap.get(id);
      })
      .filter(Boolean);
    if (!items.length) {
      body.innerHTML =
        '<div class="wish-empty"><span class="glyph" aria-hidden="true"><svg class="yl-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg></span>Nothing saved yet. Tap the heart on anything in the shop to keep it here.</div>';
      return;
    }
    body.innerHTML = items
      .map(function (p) {
        return (
          '<div class="wish-item">' +
          pictureHTML(p, { single: true, width: 64, height: 64 }) +
          '<div class="wish-item-body">' +
          "<h4>" +
          attrEsc(p.name) +
          "</h4>" +
          /* The price of the option Add to Cart adds, as on the card: this
             row said "From $14" beside a button that added the $20 jar. */
          cardPriceHTML(p) +
          '<div class="wish-item-actions">' +
          addToCartHTML(p) +
          '<button class="wish-remove" type="button" aria-label="Remove ' +
          attrEsc(p.name) +
          ' from saved items" data-id="' +
          attrEsc(p.id) +
          '">Remove</button>' +
          "</div>" +
          "</div></div>"
        );
      })
      .join("");
  }
  document.addEventListener("click", function (e) {
    var btn = e.target.closest(".wish-btn");
    var removeBtn = e.target.closest(".wish-remove");
    if (btn) {
      e.preventDefault();
      toggleWish(btn.getAttribute("data-id"));
    } else if (removeBtn) {
      toggleWish(removeBtn.getAttribute("data-id"));
    }
  });
  initWishNavButton();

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
    var alt = idx > 0 && total > 1 ? p.name + ", photo " + (idx + 1) + " of " + total : p.name;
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
      var alt = currentProduct
        ? currentProduct.name + (total > 1 ? ", photo " + (currentIndex + 1) + " of " + total : "")
        : "Enlarged product image";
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

    window.openLightbox = function (images, startSrc, productId) {
      currentImages = images || [];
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

  /* ---------- Build-Your-Own Box ----------
     Shopper picks their own mix of eligible goods for a configured discount.
     Everything here is display only: the authoritative price is recomputed
     server-side in workers/checkout.js (resolveCustomBoxCents) from the same
     products.json and the same shop.customBox rules, so a tampered client
     can't invent a cheap box. Sizes, discount and eligible categories all
     come from the CMS. */
  function initCustomBox() {
    var section = document.getElementById("custom-box-section");
    var card = document.getElementById("customBoxCard");
    if (!section || !card) return;

    var site = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
    var data = window.YL_PRODUCTS || {};
    var cfg = (data.shop && data.shop.customBox) || null;
    if (site.enableCustomBoxBuilder === false || !cfg) {
      section.hidden = true;
      return;
    }

    var minItems = cfg.minItems || 3;
    var maxItems = cfg.maxItems || 5;
    var pct = cfg.discountPercent || 0;
    var eligibleCats = cfg.eligibleCategories || [];
    /* A product sold in scents, blends or sizes goes in a box with one of
       them picked (2026-12 rendered audit: the box used to take Shimmer Oil
       with no scent, so fulfilment had to guess). Only the options priced
       the same as the product itself are offered: workers/checkout.js
       resolveCustomBoxCents prices a box from each member's base price and
       adds no option delta, so the 8 oz shea or the 24 oz soak would go in
       at the small size's price. cart.js resolveBoxChoices applies the same
       rule and refuses a box that breaks it. */
    function boxOptions(p) {
      var opts = p && p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
      return opts.filter(function (o) {
        return o && typeof o.label === "string" && o.label && !(Number(o.priceDelta) || 0);
      });
    }
    function boxOpenOptions(p) {
      return boxOptions(p).filter(function (o) {
        return !o.soldOut;
      });
    }
    function hasVariants(p) {
      return !!(p && p.variants && Array.isArray(p.variants.options) && p.variants.options.length);
    }
    var eligible = (data.products || []).filter(function (p) {
      if (p.comingSoon || p.inStock === false || p.stock === 0) return false;
      if (p.id === "yallternative-gift-card") return false;
      // Nothing left on sale at the box price: it cannot go in a box.
      if (hasVariants(p) && !boxOpenOptions(p).length) return false;
      return !eligibleCats.length || eligibleCats.indexOf(p.category) !== -1;
    });
    if (eligible.length < minItems) {
      section.hidden = true;
      return;
    }
    section.hidden = false;

    var chosen = [];
    // productId -> the option label picked for it (scent, blend or size).
    var choices = {};
    var eligibleMap = new Map(
      eligible.map(function (x) {
        return [x.id, x];
      })
    );

    function fullPrice() {
      return chosen.reduce(function (sum, id) {
        var p = eligibleMap.get(id);
        return sum + (p ? p.price : 0);
      }, 0);
    }
    function boxPrice() {
      return Math.round(fullPrice() * (1 - pct / 100) * 100) / 100;
    }

    /* One field per chosen product that comes in more than one option: a
       <select> with "Choose scent…" first, like a gift set's picker. A
       product with a single option at the box price says which one it is,
       so the shopper knows the box holds the 4 oz shea, not the 8 oz. */
    function choicesHTML() {
      var fields = chosen
        .map(function (id) {
          var p = eligibleMap.get(id);
          if (!hasVariants(p)) return "";
          var variantName = p.variants.name || "Option";
          var open = boxOpenOptions(p);
          if (open.length === 1) {
            return (
              '<p class="custom-box-choice-fixed">' +
              attrEsc(p.name) +
              " \u2014 " +
              attrEsc(variantName) +
              ": <strong>" +
              attrEsc(open[0].label) +
              "</strong></p>"
            );
          }
          var selectId = "custom-box-choice-" + attrEsc(p.id);
          var options = boxOptions(p)
            .map(function (o) {
              return (
                '<option value="' +
                attrEsc(o.label) +
                '"' +
                (o.soldOut ? " disabled" : "") +
                (!o.soldOut && choices[p.id] === o.label ? " selected" : "") +
                ">" +
                attrEsc(o.label + (o.soldOut ? " \u2014 sold out" : "")) +
                "</option>"
              );
            })
            .join("");
          return (
            '<div class="bundle-variant-field">' +
            '<label class="bundle-variant-label" for="' +
            selectId +
            '" data-i18n-tpl="tpl.bundleVariantLabel" data-i18n-vars="' +
            i18nVarsAttr({ product: p.name, variant: variantName }) +
            '">' +
            attrEsc(p.name) +
            " \u2014 " +
            attrEsc(variantName) +
            "</label>" +
            '<select class="bundle-variant-select custom-box-choice-select" id="' +
            selectId +
            '" data-product-id="' +
            attrEsc(p.id) +
            '" required aria-required="true">' +
            '<option value="">Choose ' +
            attrEsc(variantName.toLowerCase()) +
            "\u2026</option>" +
            options +
            "</select>" +
            "</div>"
          );
        })
        .join("");
      if (!fields) return "";
      return (
        '<div class="bundle-variants custom-box-choices">' +
        fields +
        '<p class="bundle-variant-error custom-box-choice-error" role="alert" hidden></p>' +
        "</div>"
      );
    }

    /* The first chosen product still waiting on a pick, or null. */
    function missingChoice() {
      for (var i = 0; i < chosen.length; i++) {
        var p = eligibleMap.get(chosen[i]);
        if (!hasVariants(p) || boxOpenOptions(p).length === 1) continue;
        var picked = choices[p.id];
        var ok = boxOpenOptions(p).some(function (o) {
          return o.label === picked;
        });
        if (!ok) return p;
      }
      return null;
    }

    /* Every pick that goes on the cart line, single-option members included. */
    function boxChoices() {
      var out = {};
      chosen.forEach(function (id) {
        var p = eligibleMap.get(id);
        if (!hasVariants(p)) return;
        var open = boxOpenOptions(p);
        if (open.length === 1) out[id] = open[0].label;
        else if (choices[id]) out[id] = choices[id];
      });
      return out;
    }

    function render() {
      var count = chosen.length;
      var ready = count >= minItems && count <= maxItems;
      var saving = Math.round((fullPrice() - boxPrice()) * 100) / 100;
      var chosenSet = new Set(chosen);

      // Build slot visualizer items
      var trackerHtml = "";
      for (var s = 0; s < maxItems; s++) {
        var isFilled = s < count;
        var isRequired = s < minItems;
        if (isFilled) {
          var chosenId = chosen[s];
          var chosenProd = eligibleMap.get(chosenId);
          var itemThumb =
            (chosenProd && (chosenProd.image || (chosenProd.images && chosenProd.images[0]))) || "";
          trackerHtml +=
            '<span class="custom-box-slot is-filled">' +
            (itemThumb
              ? pictureHTML(chosenProd || { image: itemThumb }, {
                  imagePath: itemThumb,
                  alt: "",
                  single: true,
                  width: 20,
                  height: 20
                }) + " "
              : '<svg class="yl-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg> ') +
            attrEsc(chosenProd ? chosenProd.name.split(" ")[0] : "Item") +
            "</span>";
        } else {
          trackerHtml +=
            '<span class="custom-box-slot' +
            (isRequired ? " is-required" : " is-optional") +
            '">' +
            (isRequired ? "+ Item " + (s + 1) : "+ Optional") +
            "</span>";
        }
      }

      card.innerHTML =
        '<div class="custom-box-head">' +
        '<span class="eyebrow custom-box-badge">Build Your Own Box</span>' +
        '<h2 id="customBoxHeading">Pick &amp; Mix Your Box</h2>' +
        '<p class="muted">Choose any ' +
        minItems +
        (maxItems > minItems ? "&ndash;" + maxItems : "") +
        " handcrafted goods and unlock " +
        pct +
        "% off your entire custom bundle." +
        "</p>" +
        /* role="group", not a bare <div>: ARIA 1.2 prohibits aria-label on
           the generic role, so "Box progress" was announced to nobody
           (audit C, finding M7). Deliberately NOT role="status": this
           whole card re-renders on every pick, and a live region here
           would re-read the entire slot list on each click. */
        '<div class="custom-box-tracker" role="group" aria-label="Box progress">' +
        trackerHtml +
        "</div>" +
        "</div>" +
        '<ul class="custom-box-options" aria-labelledby="customBoxHeading">' +
        eligible
          .map(function (p) {
            var isOn = chosenSet.has(p.id);
            var atLimit = !isOn && count >= maxItems;
            var imgUrl = p.image || (p.images && p.images[0]) || "";
            var catLabel = p.category ? p.category.toUpperCase() : "";
            var boxItemId = "custom-box-item-" + attrEsc(p.id);
            return (
              '<li><label class="custom-box-option' +
              (isOn ? " is-chosen" : "") +
              (atLimit ? " is-disabled" : "") +
              '" for="' +
              boxItemId +
              '">' +
              '<div class="custom-box-option-img-wrap">' +
              /* These render at 46-48 CSS px. A bare <img src="*.jpg">
                 pulled the 1000-1450px original for every one of the
                 twelve options (live audit H5); pictureHTML's `single`
                 mode serves the smallest AVIF/WebP variant in the
                 manifest instead -- tens of KB rather than hundreds. */
              (imgUrl
                ? pictureHTML(p, {
                    imagePath: imgUrl,
                    alt: "",
                    single: true,
                    width: 48,
                    height: 48
                  })
                : '<div class="custom-box-option-img-placeholder" aria-hidden="true"></div>') +
              "</div>" +
              '<div class="custom-box-option-body">' +
              '<span class="custom-box-option-name">' +
              attrEsc(p.name) +
              "</span>" +
              (catLabel
                ? '<span class="custom-box-option-cat">' + attrEsc(catLabel) + "</span>"
                : "") +
              "</div>" +
              '<div class="custom-box-option-meta">' +
              '<span class="custom-box-option-price">' +
              formatMoney(p.price) +
              "</span>" +
              '<div class="custom-box-checkbox-wrap">' +
              '<input type="checkbox" id="' +
              boxItemId +
              '" name="custom_box_items" value="' +
              attrEsc(p.id) +
              '" aria-label="Include ' +
              attrEsc(p.name) +
              '"' +
              (isOn ? " checked" : "") +
              (atLimit ? " disabled" : "") +
              ">" +
              '<span class="custom-box-check-badge" aria-hidden="true">' +
              '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>' +
              "</span>" +
              "</div>" +
              "</div>" +
              "</label></li>"
            );
          })
          .join("") +
        "</ul>" +
        choicesHTML() +
        '<div class="custom-box-foot">' +
        '<div class="custom-box-summary-block">' +
        '<p class="custom-box-summary" role="status">' +
        (count
          ? '<span class="custom-box-count-pill">' +
            count +
            " of " +
            maxItems +
            " chosen</span> " +
            (count >= minItems
              ? '<span class="custom-box-price-tag"><s class="custom-box-full-price">' +
                formatMoney(fullPrice()) +
                "</s> <strong>" +
                formatMoney(boxPrice()) +
                "</strong></span>" +
                (saving > 0
                  ? ' <span class="custom-box-saving">Save ' +
                    formatMoney(saving) +
                    " (" +
                    pct +
                    "% off)</span>"
                  : "")
              : '<span class="custom-box-price-tag"><strong>' +
                formatMoney(fullPrice()) +
                "</strong></span>" +
                ' <span class="custom-box-saving">Pick ' +
                (minItems - count) +
                " more to unlock " +
                pct +
                "% off</span>")
          : '<span class="custom-box-empty-msg">Nothing picked yet. Select at least ' +
            minItems +
            " items to unlock discount.</span>") +
        "</p>" +
        "</div>" +
        '<button type="button" class="btn btn-primary custom-box-btn' +
        (ready ? " is-ready" : "") +
        '" id="customBoxAdd"' +
        (ready ? "" : ' disabled aria-disabled="true"') +
        '><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg> Add Box to Cart</button>' +
        "</div>";
    }

    card.addEventListener("change", function (e) {
      var pick = e.target.closest(".custom-box-choice-select");
      if (pick) {
        // No re-render: the price does not move, and re-rendering would
        // take focus off the select the shopper is using.
        var pid = pick.getAttribute("data-product-id");
        if (pick.value) choices[pid] = pick.value;
        else delete choices[pid];
        var pickErr = card.querySelector(".custom-box-choice-error");
        if (pickErr && !missingChoice()) {
          pickErr.textContent = "";
          pickErr.hidden = true;
        }
        return;
      }
      var cb = e.target.closest('input[type="checkbox"]');
      if (!cb) return;
      var id = cb.value;
      var i = chosen.indexOf(id);
      if (cb.checked && i === -1) chosen.push(id);
      else if (!cb.checked && i !== -1) chosen.splice(i, 1);
      if (!cb.checked) delete choices[id];
      render();
      // Re-rendering blows away focus; put it back on the control just used.
      var again = card.querySelector('input[value="' + cssAttrEsc(id) + '"]');
      if (again) again.focus();
    });

    card.addEventListener("click", function (e) {
      if (!e.target.closest("#customBoxAdd")) return;
      if (chosen.length < minItems || chosen.length > maxItems) return;
      if (!window.YLCart || typeof window.YLCart.addCustomBox !== "function") return;
      var waiting = missingChoice();
      if (waiting) {
        /* Refuse and say which pick is outstanding, as Add Set does. */
        var err = card.querySelector(".custom-box-choice-error");
        var sel = card.querySelector(
          '.custom-box-choice-select[data-product-id="' + cssAttrEsc(waiting.id) + '"]'
        );
        if (err) {
          err.textContent =
            "Choose " +
            waiting.name +
            " \u2014 " +
            (waiting.variants.name || "an option") +
            " before adding this box.";
          err.hidden = false;
        }
        if (sel) sel.focus();
        return;
      }
      var added = window.YLCart.addCustomBox({
        productIds: chosen.slice(),
        price: boxPrice(),
        count: chosen.length,
        choices: boxChoices()
      });
      if (added === false) return;
      chosen = [];
      choices = {};
      render();
    });

    render();
  }
  initCustomBox();

  /* ---------- Restock / Launch Alert Modal Controller ---------- */
  function openRestockModal(productId, state) {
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

    var prodIdInput = document.getElementById("restockProductId");
    var prodNameInput = document.getElementById("restockProductNameInput");
    var nameHeading = document.getElementById("restockProductName");
    var badge = document.getElementById("restockProductBadge");
    var img = document.getElementById("restockProductImg");

    var productName = p ? p.name : productId;
    if (prodIdInput) prodIdInput.value = productId;
    if (prodNameInput) prodNameInput.value = productName;
    if (nameHeading) nameHeading.textContent = productName;

    if (badge) {
      if (p && p.comingSoon) {
        badge.textContent = "Coming Soon";
        badge.className = "stock-badge coming-soon";
      } else {
        badge.textContent = "Sold Out";
        badge.className = "stock-badge sold-out";
      }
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
      var focusables = Array.prototype.filter.call(
        state.modal.querySelectorAll(
          'button:not([disabled]):not([tabindex="-1"]), input:not([type="hidden"]):not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])'
        ),
        function (el) {
          return !el.closest("[hidden]");
        }
      );
      if (!focusables.length) return;
      var first = focusables[0];
      var last = focusables[focusables.length - 1];

      if (e.shiftKey) {
        if (document.activeElement === first) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }
  }

  function handleRestockFormSubmit(e, state) {
    e.preventDefault();

    // Honeypot check
    var hp = document.getElementById("restock-hp-field");
    if (hp && hp.value.trim() !== "") {
      state.form.hidden = true;
      if (state.successMsg) state.successMsg.hidden = false;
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
        return fetch(restockEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(restockPayload)
        });
      })
      .then(function (res) {
        if (!res.ok) throw new Error("Signup failed");
        resetFormTurnstile(state.form);
        state.form.hidden = true;
        if (state.successMsg) state.successMsg.hidden = false;
        /* Restock Alert: fires only on a real, confirmed Formspree submit --
           never on the honeypot's fake-success branch above, and never when
           the form isn't connected yet (handled by the early return above
           this fetch). */
        if (typeof window.plausible === "function") {
          var prodIdInput = document.getElementById("restockProductId");
          window.plausible("Restock Alert", {
            props: { product: prodIdInput ? prodIdInput.value : "unknown" }
          });
        }
      })
      .catch(function () {
        resetFormTurnstile(state.form);
        if (state.submitBtn) {
          state.submitBtn.disabled = false;
          var btnSpan = state.submitBtn.querySelector("span");
          if (btnSpan) btnSpan.textContent = "Notify Me When in Stock";
          else state.submitBtn.textContent = "Notify Me When in Stock";
        }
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
        if (productId) openRestockModal(productId, state);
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
    var modal = document.getElementById("restock-alert-modal");
    if (!modal) return;

    var state = {
      modal: modal,
      lastFocusedElement: null,
      form: document.getElementById("restockAlertForm"),
      emailInput: document.getElementById("restock-email-input"),
      errorSpan: document.getElementById("restockEmailError"),
      successMsg: document.getElementById("restockSuccessMessage"),
      submitBtn: document.getElementById("restockSubmitBtn")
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
    var dots = Array.prototype.filter.call(
      dot.parentNode.querySelectorAll(".card-gallery-dot"),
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
     "paid". That fires from thank-you.html (the Stripe success redirect
     target, see workers/checkout.js's success_url) rather than from here --
     unlike Snipcart's in-page cart.confirmed event, Stripe Checkout is a
     full-page navigation away and back, so there's no in-page event to
     listen for. See thank-you.html's own inline script. */

  /* ---------- Tag pills HTML ---------- */
  var TAG_LABELS = {
    vegan:
      '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"></path><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"></path></svg>Vegan',
    unscented:
      '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.7 7.7a2.5 2.5 0 1 1 1.8 4.3H2"/><path d="M9.6 4.6A2 2 0 1 1 11 8H2"/><path d="M12.6 19.4A2 2 0 1 0 14 16H2"/></svg>Unscented',
    "essential-oil-free":
      '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/></svg>EO-Free',
    "sensitive-safe":
      '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>Sensitive Safe',
    "cruelty-free":
      '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>Cruelty-Free',
    organic:
      '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 3.5 1 9.8a7 7 0 0 1-9 8.2Z"/><path d="M19 2c-2.26 4.33-5.27 7.14-8 10"/></svg>Organic',
    "locally-sourced":
      '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>Locally Sourced',
    "instant-delivery":
      '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>Instant delivery'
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
      terms: ["insomnia", "anxiety"]
    },
    {
      concern: "sore-muscles",
      invitation: "If you're looking for something kind to a body that worked hard today, ",
      terms: ["pain", "inflammation", "anti-inflammatory", "arthritis", "migraine"]
    },
    {
      concern: "outdoor-defense",
      invitation: "If you're looking for something kind to porch nights and trail days, ",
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
      href: shelf ? "shop.html?concern=" + shelf.concern : MEDICAL_QUERY_DEFAULT_SHELF.href
    };
  }

  /* The note's markup. One <p>, plain text, one link whose text is never a
     condition name and whose href never carries one either. */
  function medicalNoteHtml(route) {
    return (
      '<p class="yl-medical-note-text">' +
      MEDICAL_NOTE_LEDE +
      " " +
      route.invitation +
      '<a class="yl-medical-note-link" href="' +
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
    var host = document.getElementById(id);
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
  var shopGrid = document.getElementById("shopGrid");
  var featuredGrid = document.getElementById("featuredGrid");
  var filterRow = document.getElementById("filterRow");
  var sortSelect = document.getElementById("sortSelect");
  var shopCount = document.getElementById("shopCount");
  var shopSearch = document.getElementById("shopSearch");

  if (shopGrid || featuredGrid) {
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

  /* ---------- Bundles / gift sets (shop.html only) ----------
     Real component products at a computed discount -- see products-data.js
     "bundles" array for the full rationale. Each bundle checks out as its
     own single cart line item (id "bundle-<id>"), priced by
     scripts/build-site-data.js from the same real product prices this
     function reads, so the on-page math and the checkout price can never
     disagree. */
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
  function bundlePriceFor(bundle, baseSum, deltaSum) {
    var deltas = Number(deltaSum) || 0;
    var fixed = bundle && bundle.price;
    if (typeof fixed === "number" && isFinite(fixed) && fixed > 0) {
      return Math.round((fixed + deltas) * 100) / 100;
    }
    var pct = (bundle && bundle.discountPercent) || 0;
    return Math.round(((Number(baseSum) || 0) + deltas) * (1 - pct / 100) * 100) / 100;
  }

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

  /* A gift set whose member is sold out, out of tracked stock or not yet
     released is not on sale: the Worker refuses it (assertBundleMembersAvailable
     in workers/checkout.js), so the shop must not offer it. Same three fields
     the product cards read, and the same rule cart.js applies to a saved set. */
  function bundleMembersAvailable(b, pMap) {
    if (!b || !Array.isArray(b.productIds)) return true;
    return b.productIds.every(function (id) {
      var p = pMap && typeof pMap.get === "function" ? pMap.get(id) : null;
      return !p || !(p.comingSoon === true || p.stock === 0 || p.inStock === false);
    });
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
    Array.prototype.forEach.call(selects, function (sel) {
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

  /* Upgrading a member (the 4 oz hand scrub, the 24 oz soak) genuinely costs
     more, so the set's price moves with the choice instead of selling an $8
     upgrade for nothing. resolveBundlePriceDollars() in workers/checkout.js
     does the identical arithmetic and is what actually charges. */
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

  function renderBundles(data, query, concern, scent) {
    var bundlesList = document.getElementById("bundlesList");
    var bundlesSection = document.querySelector(".bundles-section");
    if (!bundlesList) return;
    if (!data.bundles || !data.bundles.length) {
      if (bundlesSection) bundlesSection.style.display = "none";
      return;
    }
    var pMap = getProductMap();
    var q = (query || "").trim().toLowerCase();
    var c = (concern || "all").trim();
    var filteredBundles = data.bundles.filter(function (b) {
      if (!bundleMembersAvailable(b, pMap)) return false;
      if (!bundleMatchesScent(b, scent, pMap)) return false;
      if (c !== "all") {
        if (!Array.isArray(b.concerns) || !b.concerns.includes(c)) return false;
      }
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
      return haystack.indexOf(q) !== -1;
    });

    if (!filteredBundles.length) {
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

  function getLoyaltyConfig() {
    var site = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
    return {
      name: site.loyaltyPointsName || "Alt-Points",
      singular: site.loyaltyPointsSingular || "Alt-Point",
      rate: Number(site.loyaltyPointsPerDollar) > 0 ? Number(site.loyaltyPointsPerDollar) : 1,
      emoji: site.loyaltyBadgeEmoji || "★",
      enabled: site.enableLoyaltyPoints !== false
    };
  }

  function getDispatchBadgeHTML(p) {
    var site = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
    if (site.enableDispatchCountdown === false) return "";
    if (p.id === "yallternative-gift-card" || p.comingSoon) return "";

    var now = new Date();
    var formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour12: false,
      hour: "numeric",
      minute: "numeric",
      weekday: "short"
    });
    var parts = formatter.formatToParts(now);
    var partMap = {};
    parts.forEach(function (pt) {
      partMap[pt.type] = pt.value;
    });

    var hour = parseInt(partMap.hour, 10) % 24;
    var minute = parseInt(partMap.minute, 10);
    var weekdayIndex = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
      String(partMap.weekday || "").slice(0, 3)
    );
    var isBusinessDay = weekdayIndex >= 1 && weekdayIndex <= 5;

    /* Landrum, SC 2:00 PM (14:00) ET cutoff -- the same promise cart.js
       makes (calculateDispatchStatus). This badge used to say "for dispatch
       tomorrow" at the very moment the cart drawer beside it said "to ship
       today", and counted down to a Saturday cutoff that does not exist. */
    var zapIcon =
      '<svg class="yl-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>';
    /* The cutoff is editable in /admin (site.dispatch.cutoffHour / cutoffMinute,
       Eastern); 2:00 PM when unset, matching cart.js dispatchCutoff(). */
    var dispatchCfg = site.dispatch || {};
    var cutoffHour = Number(dispatchCfg.cutoffHour);
    var cutoffMinute = Number(dispatchCfg.cutoffMinute);
    if (!isFinite(cutoffHour) || cutoffHour < 0 || cutoffHour > 23) cutoffHour = 14;
    if (!isFinite(cutoffMinute) || cutoffMinute < 0 || cutoffMinute > 59) cutoffMinute = 0;
    var cutoffMinutes = cutoffHour * 60 + cutoffMinute;
    var cutoffLabel =
      (cutoffHour % 12 === 0 ? 12 : cutoffHour % 12) +
      (cutoffMinute ? ":" + (cutoffMinute < 10 ? "0" : "") + cutoffMinute : "") +
      " " +
      (cutoffHour >= 12 ? "PM" : "AM") +
      " ET";
    var text;
    if (isBusinessDay && hour * 60 + minute < cutoffMinutes) {
      var diffMins = cutoffMinutes - (hour * 60 + minute);
      var h = Math.floor(diffMins / 60);
      var m = diffMins % 60;
      text = "Order within " + h + "h " + m + "m to ship today";
    } else {
      var nextDay =
        weekdayIndex === 5 || weekdayIndex === 6 || weekdayIndex === 0 ? "Monday" : "tomorrow";
      text = "Ships " + nextDay + " · Order by " + cutoffLabel;
    }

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
    var wished = isWished(p.id);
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
      '<h3><a class="card-title-link" href="products/' +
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

  /* First-4-cards-eager applies only when the grid is showing its default,
     unfiltered order (state.filter === "all" in buildFilters, or the plain
     renderCards(shopGrid, data.products) call with no filter UI at all) --
     that's the only time "first N cards" reliably means "the ones actually
     above the fold on initial load." A filtered/sorted re-render already
     happened after a deliberate user interaction, well after LCP, so it
     always renders lazy. */
  var EAGER_CARD_COUNT = 4;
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
          var searchInput =
            document.getElementById("shopSearch") || document.getElementById("shopSearch");
          if (searchInput) {
            searchInput.value = "";
            searchInput.dispatchEvent(new Event("input"));
          }
          var allPill = document.querySelector('.filter-pill[data-filter="all"]');
          if (allPill) {
            allPill.click();
          }
          var allConcernPill = document.querySelector('.concern-pill[data-concern="all"]');
          if (allConcernPill) {
            allConcernPill.click();
          }
          var scentSelect = document.getElementById("scentSelect");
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

  /* ---------- Customer Reviews Engine & Filter Helpers (reviews.html & shop.html) ---------- */
  function formatReviewDate(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || "")) return "";
    var d = new Date(iso + "T00:00:00");
    return isNaN(d.getTime())
      ? ""
      : d.toLocaleDateString("en-US", { month: "short", year: "numeric" });
  }

  function filterReviews(reviews, query, rating, productsById) {
    if (!Array.isArray(reviews)) return [];
    var q = (query || "").trim().toLowerCase();
    var rTarget = rating && rating !== "all" ? parseInt(rating, 10) : null;
    productsById = productsById || {};

    return reviews.filter(function (r) {
      if (!r) return false;
      if (rTarget !== null && Math.round(r.rating) !== rTarget) {
        return false;
      }
      if (q) {
        var textMatch = (r.text || "").toLowerCase().indexOf(q) !== -1;
        var nameMatch = (r.name || "").toLowerCase().indexOf(q) !== -1;
        var product = r.productId && productsById[r.productId];
        var prodNameMatch = product && (product.name || "").toLowerCase().indexOf(q) !== -1;
        var prodCatMatch = product && (product.category || "").toLowerCase().indexOf(q) !== -1;
        if (!textMatch && !nameMatch && !prodNameMatch && !prodCatMatch) {
          return false;
        }
      }
      return true;
    });
  }

  function renderReviewCardHtml(r, product) {
    if (!r) return "";
    var full = Math.max(0, Math.min(5, Math.round(r.rating || 0)));
    var stars = "";
    for (var i = 0; i < 5; i++) stars += i < full ? "★" : "☆";

    /* "Verified buyer" only ever renders when there's real evidence behind
       it: either a matched order reference (orderRef, set once a Formspree
       submission's email is checked against a real D1 order) or an
       explicit verifiedBuyer: true set after that same check. A review
       with neither gets no badge at all -- never a badge asserted on
       nothing, which is its own FTC violation (16 CFR 465.4). See
       docs/research-2026-09-01/research-K-reviews-ugc.md §3/§6. */
    var isVerified = Boolean(r.orderRef) || r.verifiedBuyer === true;
    var verifiedBadgeHtml = isVerified
      ? '<span class="badge badge-verified" title="Verified Customer">' +
        '<svg class="icon-badge-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2l3.09 2.22 3.79-.37 1.83 3.32 3.24 1.98-.79 3.72.79 3.72-3.24 1.98-1.83 3.32-3.79-.37L12 22l-3.09-2.22-3.79.37-1.83-3.32-3.24-1.98.79-3.72-.79-3.72 3.24-1.98 1.83-3.32 3.79.37L12 2z"/><polyline points="9 12 11 14 15 10"/></svg>' +
        " Verified buyer</span>"
      : "";

    /* The product a review is about is one tap away. All 25 cards on
       reviews.html named a product and none of them linked to it
       (rendered-page audit, 2026-12-11). Linked only when the id is a plain
       slug, which is what every generated products/<id>.html is named. */
    var productLabel = "";
    if (product) {
      productLabel =
        typeof product.id === "string" && /^[a-z0-9][a-z0-9-]*$/.test(product.id)
          ? '<a class="review-product-link" href="' +
            attrEsc(rootAbsLink("products/" + product.id + ".html")) +
            '">' +
            attrEsc(product.name) +
            "</a>"
          : attrEsc(product.name);
    }
    var byline =
      attrEsc(r.name || "A customer") +
      (productLabel ? " · " + productLabel : "") +
      (r.date ? " · " + formatReviewDate(r.date) : "");

    /* Owner replies are optional, CMS-authored copy (admin/config.yml's
       reviews.ownerReply) -- never generated, always clearly attributed so
       it reads as a reply, not a second customer review. */
    var ownerReplyHtml = r.ownerReply
      ? '<div class="review-owner-reply"><p class="review-owner-reply-label">Reply from Savanna</p><p>' +
        attrEsc(r.ownerReply) +
        "</p></div>"
      : "";

    return (
      '<div class="quote-card review-card reveal">' +
      '<div class="review-card-top">' +
      '<span class="stars" aria-hidden="true">' +
      stars +
      "</span>" +
      '<span class="sr-only" data-i18n-tpl="tpl.reviewRatedSr" data-i18n-vars="' +
      i18nVarsAttr({ value: String(r.rating) }) +
      '">Rated ' +
      attrEsc(r.rating) +
      " out of 5 stars.</span>" +
      verifiedBadgeHtml +
      "</div>" +
      "<p>&ldquo;" +
      attrEsc(r.text || "") +
      "&rdquo;</p>" +
      "<footer>" +
      byline +
      "</footer>" +
      ownerReplyHtml +
      "</div>"
    );
  }

  /* Star-distribution summary (5-star down to 1-star, with counts), shown
     above the review grid. Computed once from the on-page pool of site
     reviews itself -- never from the Etsy 4.9/32 figure, which is kept
     structurally separate everywhere else on this site (see shop.html's
     own note above #siteReviewsList). Baymard's research found an unbroken
     wall of 5-stars reads as less credible than a visible distribution,
     even at small review counts, and about half of shoppers actively hunt
     for the low end first -- see docs/research-2026-09-01/research-K-
     reviews-ugc.md §3. Deliberately static (computed once from the full
     on-page pool, not recomputed against an active search/rating filter):
     a distribution that changes shape every time someone filters by 5★
     would just show "100% five-star" and defeat the point. */
  function reviewDistributionHTML(reviews) {
    var list = Array.isArray(reviews) ? reviews : [];
    var counts = [0, 0, 0, 0, 0]; // index 0 = 1-star ... index 4 = 5-star
    var total = 0;
    list.forEach(function (r) {
      var v = Math.round((r && r.rating) || 0);
      if (v >= 1 && v <= 5) {
        counts[v - 1]++;
        total++;
      }
    });
    if (!total) return "";

    var rows = "";
    var summaryParts = [];
    for (var star = 5; star >= 1; star--) {
      var count = counts[star - 1];
      var pct = Math.round((count / total) * 100);
      summaryParts.push(count + " " + star + (star === 1 ? "-star" : "-star"));
      rows +=
        '<div class="review-dist-row">' +
        '<span class="review-dist-label">' +
        star +
        "★</span>" +
        '<span class="review-dist-track"><span class="review-dist-fill" style="width:' +
        pct +
        '%"></span></span>' +
        '<span class="review-dist-count">' +
        count +
        "</span>" +
        "</div>";
    }

    return (
      '<div class="review-distribution" role="img" aria-label="Rating breakdown out of ' +
      total +
      " " +
      (total === 1 ? "review" : "reviews") +
      ": " +
      attrEsc(summaryParts.join(", ")) +
      '">' +
      '<div aria-hidden="true">' +
      rows +
      "</div>" +
      "</div>"
    );
  }

  function initReviewsEngine() {
    var reviewsGrid =
      document.getElementById("reviewsGrid") || document.getElementById("siteReviewsList");
    if (!reviewsGrid) return;

    var searchInput = document.getElementById("reviewSearchInput");
    var ratingChips = document.querySelectorAll(".review-rating-chips button");
    var countBanner = document.getElementById("reviewsCountBanner");
    var emptyState = document.getElementById("reviewsEmptyState");
    var resetBtn = document.getElementById("reviewsResetBtn");

    var productsById = {};
    ((window.YL_PRODUCTS && window.YL_PRODUCTS.products) || []).forEach(function (p) {
      productsById[p.id] = p;
    });

    var allReviews = (window.YL_SITE_REVIEWS || []).slice().sort(function (a, b) {
      return (b.date || "").localeCompare(a.date || "");
    });

    /* The static chips offered "5 / 4 / 3 star only" and stopped there: 3
       stars was permanently empty (0 of 22) and there was no 2- or 1-star
       chip at all, which to a skeptical shopper reads as curation (live
       audit L2). Render every level from the real data, with its real count,
       and disable the ones nothing sits in -- an honest zero says far more
       than a missing chip. Counts come from the same pool the distribution
       bar is computed from; nothing about the reviews themselves changes. */
    var chipRow = document.querySelector(".review-rating-chips");
    if (chipRow) {
      var starCounts = [0, 0, 0, 0, 0];
      allReviews.forEach(function (r) {
        var v = Math.round((r && r.rating) || 0);
        if (v >= 1 && v <= 5) starCounts[v - 1]++;
      });
      var chipHtml =
        '<button class="filter-pill active" type="button" data-rating="all" aria-pressed="true">All ratings (' +
        allReviews.length +
        ")</button>";
      for (var star = 5; star >= 1; star--) {
        var starCount = starCounts[star - 1];
        chipHtml +=
          '<button class="filter-pill" type="button" data-rating="' +
          star +
          '" aria-pressed="false"' +
          (starCount === 0 ? ' disabled aria-disabled="true"' : "") +
          ' aria-label="' +
          star +
          " star, " +
          starCount +
          (starCount === 1 ? " review" : " reviews") +
          '">' +
          star +
          "\u2605 (" +
          starCount +
          ")</button>";
      }
      chipRow.innerHTML = chipHtml;
      ratingChips = document.querySelectorAll(".review-rating-chips button");
    }

    /* Distribution bar goes above the grid, computed once from the full
       on-page pool (see reviewDistributionHTML's own comment for why it
       does not track the search/rating filters below). */
    var distHtml = reviewDistributionHTML(allReviews);
    if (distHtml) {
      var distContainer = document.getElementById("reviewsDistribution");
      if (!distContainer) {
        distContainer = document.createElement("div");
        distContainer.id = "reviewsDistribution";
        if (reviewsGrid.parentNode) {
          reviewsGrid.parentNode.insertBefore(distContainer, reviewsGrid);
        }
      }
      distContainer.innerHTML = distHtml;
    }

    var currentRating = "all";
    var currentQuery = "";

    function updateView() {
      var filtered = filterReviews(allReviews, currentQuery, currentRating, productsById);

      if (countBanner) {
        var countText =
          "Showing " + filtered.length + (filtered.length === 1 ? " review" : " reviews");
        var q = currentQuery.trim();
        if (q) {
          countText += ' matching "' + q + '"';
        }
        if (currentRating !== "all") {
          countText += " (" + currentRating + "★ only)";
        }
        countBanner.textContent = countText;
      }

      if (filtered.length === 0) {
        reviewsGrid.innerHTML = "";
        if (emptyState) emptyState.hidden = false;
      } else {
        if (emptyState) emptyState.hidden = true;
        reviewsGrid.innerHTML = filtered
          .map(function (r) {
            var product = r.productId && productsById[r.productId];
            return renderReviewCardHtml(r, product);
          })
          .join("");
        wireReveal(reviewsGrid);
      }

      var legacyEmpty = document.getElementById("siteReviewsEmpty");
      if (legacyEmpty) {
        legacyEmpty.style.display = filtered.length ? "none" : "block";
      }
    }

    if (searchInput) {
      searchInput.addEventListener("input", function () {
        currentQuery = searchInput.value;
        updateView();
      });
    }

    if (ratingChips && ratingChips.length) {
      ratingChips.forEach(function (btn) {
        btn.addEventListener("click", function () {
          ratingChips.forEach(function (b) {
            b.classList.remove("active");
            b.setAttribute("aria-pressed", "false");
          });
          btn.classList.add("active");
          btn.setAttribute("aria-pressed", "true");
          currentRating = btn.getAttribute("data-rating") || "all";
          updateView();
        });
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener("click", function () {
        currentQuery = "";
        currentRating = "all";
        if (searchInput) searchInput.value = "";
        if (ratingChips && ratingChips.length) {
          ratingChips.forEach(function (b) {
            var isAll = (b.getAttribute("data-rating") || "") === "all";
            b.classList.toggle("active", isAll);
            b.setAttribute("aria-pressed", isAll ? "true" : "false");
          });
        }
        updateView();
      });
    }

    // Initial render
    updateView();

    // Product picker for review form
    var reviewProductSelect = document.getElementById("review_product");
    if (reviewProductSelect && window.YL_PRODUCTS && window.YL_PRODUCTS.products) {
      window.YL_PRODUCTS.products.forEach(function (p) {
        var opt = document.createElement("option");
        opt.value = p.id;
        opt.textContent = p.name;
        reviewProductSelect.appendChild(opt);
      });
    }
  }
  initReviewsEngine();

  /* ---------- Milestone 6: Dedicated Order Status Page Controller ---------- */
  function maskEmail(email) {
    var parts = String(email).split("@");
    if (parts.length !== 2) return email;
    var user = parts[0];
    var domain = parts[1];
    var maskedUser = user.length > 2 ? user[0] + "***" + user.slice(-1) : user + "*";
    var dParts = domain.split(".");
    var dName = dParts[0];
    var dExt = dParts.slice(1).join(".");
    var maskedDomain =
      (dName.length > 2 ? dName[0] + "***" + dName.slice(-1) : dName) + (dExt ? "." + dExt : "");
    return maskedUser + "@" + maskedDomain;
  }

  function parseOrderStatusQuery(val) {
    var str = String(val || "").trim();
    if (!str) return null;
    var isSessionId = /^cs_[a-zA-Z0-9_]+/i.test(str);
    var isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str);
    var isOrderRef = /^(YL-|ORD-)[a-zA-Z0-9_-]+/i.test(str);
    if (!isSessionId && !isEmail && !isOrderRef) return null;
    return {
      query: str,
      isSessionId: isSessionId,
      isEmail: isEmail,
      isOrderRef: isOrderRef,
      displayId: isEmail ? maskEmail(str) : str.length > 28 ? str.substring(0, 28) + "..." : str
    };
  }

  /* ---------- Order status: the real lookup ----------
     History. The page used to answer any syntactically plausible string with
     "Order Confirmed, payment processed securely via Stripe", a four-step
     fulfilment timeline, a hardcoded two-item order and a printable packing
     slip -- none of it fetched from anywhere, all of it fabricated for
     whatever the visitor typed (audit H-6). That was replaced by an honest
     "we look this one up by hand" contact route, which is still the answer
     whenever the lookup cannot speak.

     What exists now. workers/routes/order-status.js is a real endpoint:
     POST /api/order-status {sessionId, email} against the Stripe Checkout
     Session, same-origin through the Netlify /api/* proxy, answered
     no-store. So the page asks it, and reports exactly what comes back.

     AUTHORISATION IS THE WORKER'S JOB. The email is not "verified" here and
     never was -- this side only checks that the two fields are the right
     SHAPE before spending a request. The Worker compares the email against
     `customer_details.email` on the session and answers a byte-identical
     404 for a wrong email and for a session that does not exist, so nothing
     on this page can be used to test whether a `cs_...` is real.

     RENDERING. Everything the Worker sends is written with textContent (or
     an attribute set through safeLinkUrl), never innerHTML -- a line item
     name comes from Stripe, which takes it from the catalog, and the
     tracking URL comes from merchant-typed PaymentIntent metadata. See
     renderOrderStatusResult below; scripts/order-status-engine.test.js
     greps its source to keep it that way. */
  var ORDER_STATUS_ENDPOINT = "/api/order-status";

  /* The reference printed on the thank-you page. Stripe's own shape, pinned
     tighter than the Worker's `cs_[A-Za-z0-9_]{8,255}` so a half-pasted id
     is caught before it costs a request. */
  function isStripeSessionId(value) {
    return /^cs_(live|test)_[A-Za-z0-9]+$/.test(String(value == null ? "" : value).trim());
  }

  /* Deliberately a shape check, not a validity check: the only authority on
     whether this address belongs to the order is Stripe, and it is asked. */
  function isLookupEmail(value) {
    var str = String(value == null ? "" : value).trim();
    return str.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str);
  }

  /**
   * Client-side gate on the two fields. Returns the request body on success,
   * or the field to focus and the message to show on failure.
   */
  function validateOrderLookup(reference, email) {
    var ref = String(reference == null ? "" : reference).trim();
    var mail = String(email == null ? "" : email).trim();
    if (!ref && !mail) {
      return {
        ok: false,
        field: "reference",
        message: "Enter the reference from your confirmation page and the email you ordered with."
      };
    }
    if (!ref) {
      return {
        ok: false,
        field: "reference",
        message: "Enter the reference from your confirmation page (it starts with cs_)."
      };
    }
    /* "#A1B2C3D4" is the short number our confirmation email leads with
       (the last 8 characters of the reference). The lookup needs the whole
       reference, and the email's own button already carries it, so point
       there rather than call the shopper's number wrong (2026-12 audit). */
    if (/^#?[A-Za-z0-9]{8}$/.test(ref)) {
      return {
        ok: false,
        field: "reference",
        message:
          "That's the short order number from our email. Use the email's " +
          "\u201cCheck your order status\u201d button, or enter the full reference " +
          "(it starts with cs_) from your confirmation page."
      };
    }
    if (!isStripeSessionId(ref)) {
      return {
        ok: false,
        field: "reference",
        message:
          "That doesn't look like an order reference. It starts with cs_ and is on your " +
          "confirmation page and receipt email."
      };
    }
    if (!mail) {
      return { ok: false, field: "email", message: "Enter the email you used at checkout." };
    }
    if (!isLookupEmail(mail)) {
      return {
        ok: false,
        field: "email",
        message: "Enter the email address you used at checkout."
      };
    }
    return { ok: true, sessionId: ref, email: mail };
  }

  /**
   * Stripe's `status`/`payment_status` and the merchant's fulfilment key, in
   * plain words. Deliberately coarse: four sentences a customer can act on,
   * rather than repeating an API enum at them.
   */
  function orderStatusPlainWords(order) {
    var o = order || {};
    var session = String(o.status || "").toLowerCase();
    var payment = String(o.paymentStatus || "").toLowerCase();
    var fulfilment = String((o.fulfillment || {}).status || "").toLowerCase();
    var delivery = String(o.delivery || "").toLowerCase();
    if (session === "expired") return "Expired / not completed";
    if (payment !== "paid" && payment !== "no_payment_required") return "Payment pending";
    /* The money going back outranks where the parcel is. */
    if (String(o.refund || "").toLowerCase() === "full") return "Refunded";
    /* A payment the card issuer is reviewing is not "being packed", and
       promising it a ship date was wrong. Once it has shipped, where the
       parcel is remains the useful answer. */
    if (
      o.disputed === true &&
      fulfilment !== "delivered" &&
      fulfilment !== "shipped" &&
      fulfilment !== "fulfilled"
    ) {
      return "On hold";
    }
    /* orders.html says "Delivered" for this status; this page said "Shipped"
       for the same order. */
    if (fulfilment === "delivered") return "Delivered";
    if (fulfilment === "shipped" || fulfilment === "fulfilled") {
      return delivery === "pickup" ? "Picked up" : delivery === "digital" ? "Sent" : "Shipped";
    }
    if (delivery === "pickup") return "Paid, market pick-up";
    if (delivery === "digital") return "Paid, delivered by email";
    return "Paid, being packed";
  }

  /**
   * The sentence under the status heading: what happens next, in the terms
   * the rest of the site already promises (the FAQ and shipping policy's
   * "1-3 business days", the refund policy's "5-10 business days"). "" when
   * there is nothing true to add. The heading alone ("Paid, being packed")
   * left a shopper to guess whether that meant today or next week.
   */
  function orderStatusNextStep(order) {
    var o = order || {};
    var words = orderStatusPlainWords(o);
    var market = typeof o.pickupMarket === "string" ? o.pickupMarket.trim() : "";
    if (words === "Refunded") {
      return "This order was refunded. Refunds usually land back on the way you paid within 5\u201310 business days.";
    }
    if (words === "On hold") {
      return "This payment is under review with the card issuer, so the order is on hold. Email orders@yallternativeliving.com and a person will sort it out.";
    }
    var next = "";
    if (words === "Paid, market pick-up") {
      next =
        (market ? "Pick-up at " + market + ". " : "") +
        "We'll have it packed and waiting at our table, no shipping needed.";
    } else if (words === "Paid, delivered by email") {
      next =
        "Nothing to ship: this order is delivered by email. Check the inbox, and the spam folder if it is hiding.";
    } else if (words === "Paid, being packed") {
      next =
        "Most orders ship in 1\u20133 business days. We'll email tracking the moment it leaves Landrum.";
    }
    /* Said in every state, not only when nothing else is: a part refund on
       an order still being packed went unmentioned. */
    if (String(o.refund || "").toLowerCase() === "partial") {
      next = (next ? next + " " : "") + "Part of this order was refunded.";
    }
    return next;
  }

  /** Cents + ISO currency -> "$42" / "$42.50" for USD (formatMoney, like every other
      price on the site); Intl for other currencies, with a plain fallback when Intl
      has no data for the code. */
  function formatOrderAmount(cents, currency) {
    var value = Number(cents);
    if (!isFinite(value)) return "";
    var code = String(currency || "usd").toUpperCase();
    if (code === "USD") return formatMoney(value / 100);
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency: code }).format(
        value / 100
      );
    } catch (e) {
      void e;
      return code + " " + (value / 100).toFixed(2);
    }
  }

  /** Stripe sends `created` as Unix seconds. Rendered in the visitor's zone. */
  function formatOrderPlacedAt(placedAt) {
    var seconds = Number(placedAt);
    if (!isFinite(seconds) || seconds <= 0) return "";
    var date = new Date(seconds * 1000);
    if (isNaN(date.getTime())) return "";
    try {
      return date.toLocaleDateString(undefined, {
        year: "numeric",
        month: "long",
        day: "numeric"
      });
    } catch (e) {
      void e;
      return date.toISOString().slice(0, 10);
    }
  }

  /**
   * Writes the Worker's answer into `container`.
   *
   * NOTHING HERE MAY USE innerHTML. Every string below originates on the
   * other side of a network boundary -- line item names come from Stripe,
   * which takes them from the catalog, and `trackingUrl` from PaymentIntent
   * metadata a human types -- so each one is set with textContent and the
   * single href goes through safeLinkUrl, which drops `javascript:` (and its
   * whitespace-obfuscated cousins) to "". scripts/order-status-engine.test.js
   * asserts on the source of this function that the string does not appear.
   */
  function renderOrderStatusResult(container, order) {
    if (!container) return null;
    var doc = container.ownerDocument || document;
    container.textContent = "";

    var card = doc.createElement("div");
    card.className = "order-status-result";
    card.setAttribute("role", "status");

    var heading = doc.createElement("h2");
    heading.className = "order-status-result-heading";
    heading.textContent = orderStatusPlainWords(order);
    card.appendChild(heading);

    var nextStep = orderStatusNextStep(order);
    if (nextStep) {
      var nextP = doc.createElement("p");
      nextP.className = "order-status-next";
      nextP.textContent = nextStep;
      card.appendChild(nextP);
    }

    var rawTracking = (order && order.fulfillment && order.fulfillment.trackingUrl) || "";
    var trackingUrl = safeLinkUrl(rawTracking);
    if (trackingUrl) {
      var trackP = doc.createElement("p");
      var trackA = doc.createElement("a");
      trackA.className = "btn btn-primary";
      trackA.setAttribute("href", trackingUrl);
      trackA.setAttribute("rel", "noopener noreferrer");
      trackA.setAttribute("target", "_blank");
      trackA.textContent = "Track this shipment";
      trackP.appendChild(trackA);
      card.appendChild(trackP);
    }

    var placed = formatOrderPlacedAt(order && order.placedAt);
    if (placed) {
      var placedP = doc.createElement("p");
      placedP.className = "order-status-placed";
      placedP.textContent = "Placed " + placed;
      card.appendChild(placedP);
    }

    var items = (order && order.items) || [];
    if (items.length) {
      var itemsHeading = doc.createElement("h3");
      itemsHeading.textContent = "What's in it";
      card.appendChild(itemsHeading);
      var list = doc.createElement("ul");
      list.className = "order-status-items";
      for (var i = 0; i < items.length; i++) {
        var item = items[i] || {};
        var qty = Number(item.quantity);
        var li = doc.createElement("li");
        li.textContent =
          String(item.name == null ? "Item" : item.name) +
          " × " +
          (isFinite(qty) && qty > 0 ? qty : 1);
        list.appendChild(li);
      }
      card.appendChild(list);
    }

    var total = formatOrderAmount(
      order && (order.amountTotalCents != null ? order.amountTotalCents : order.amountTotal),
      order && order.currency
    );
    if (total) {
      var totalP = doc.createElement("p");
      totalP.className = "order-status-total";
      totalP.textContent = "Order total: " + total;
      card.appendChild(totalP);
    }

    /* City and state only. The Worker never sends the street or the phone,
       and this must not start implying that it does. */
    var shipping = (order && order.shipping) || null;
    if (shipping && (shipping.city || shipping.state)) {
      var where = [shipping.city, shipping.state]
        .filter(function (part) {
          return !!part;
        })
        .join(", ");
      var shipP = doc.createElement("p");
      shipP.className = "order-status-shipping";
      shipP.textContent = "Shipping to " + where;
      card.appendChild(shipP);
    }

    container.appendChild(card);
    return card;
  }

  /** The request itself, shared by the dedicated page and the modal. */
  function orderStatusLookupRequest(sessionId, email, fetchImpl) {
    var doFetch =
      fetchImpl ||
      (typeof window !== "undefined" && typeof window.fetch === "function"
        ? function () {
            return window.fetch.apply(window, arguments);
          }
        : null);
    if (!doFetch) return Promise.reject(new Error("fetch unavailable"));
    /* POSTed, never GETed: a reference in the query string is kept in
       history, sent on in Referer and logged by every proxy in the path. */
    return doFetch(ORDER_STATUS_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ sessionId: sessionId, email: email })
    }).then(function (res) {
      var status = res && typeof res.status === "number" ? res.status : 0;
      if (!res || typeof res.json !== "function") return { status: status, data: null };
      return res.json().then(
        function (data) {
          return { status: status, data: data };
        },
        function () {
          return { status: status, data: null };
        }
      );
    });
  }

  /**
   * Drives one lookup end to end for whichever controller owns the fields.
   *
   * @param {object} ctx referenceInput, emailInput, errorEl, resultContainer,
   *   resultSection, submitBtn, submitLabel, fetchImpl.
   * @returns {Promise<string>} the branch taken -- "invalid", "found",
   *   "not_found", "rate_limited" or "unavailable" -- so callers and tests
   *   can assert on it without reading the DOM back.
   */
  function runOrderStatusLookup(ctx) {
    var opts = ctx || {};
    var referenceInput = opts.referenceInput || null;
    var emailInput = opts.emailInput || null;
    var errorEl = opts.errorEl || null;
    var container = opts.resultContainer || null;
    var section = opts.resultSection || null;
    var btn = opts.submitBtn || null;
    var btnLabel = opts.submitLabel || (btn && btn.textContent) || "";
    // The button carries an icon; restoring only its text wiped the SVG
    // after the first lookup (2026-12 audit).
    /* The page's own caller passes submitLabel, which used to switch this
       off and so wiped the icon anyway; the label is now only the fallback
       for a button with no markup to keep (or one caught mid-lookup). */
    var btnMarkup = btn && !btn.disabled && typeof btn.innerHTML === "string" ? btn.innerHTML : "";

    /* `field` is the input the message is about, when it is about one: it
       gets aria-invalid so the red border and the screen reader agree with
       the words. A Worker's 400 names no field, so none is marked. */
    function showError(message, field) {
      if (errorEl) {
        errorEl.textContent = message;
        errorEl.hidden = false;
      }
      if (field && typeof field.setAttribute === "function") {
        field.setAttribute("aria-invalid", "true");
        /* ...and the message becomes part of the field's description, so it
           is read with the field and not only once as an alert. */
        if (errorEl && errorEl.id && typeof field.getAttribute === "function") {
          var described = String(field.getAttribute("aria-describedby") || "");
          if ((" " + described + " ").indexOf(" " + errorEl.id + " ") === -1) {
            field.setAttribute("aria-describedby", (described + " " + errorEl.id).trim());
          }
        }
      }
    }
    function clearInvalid() {
      [referenceInput, emailInput].forEach(function (input) {
        if (input && typeof input.removeAttribute === "function") {
          input.removeAttribute("aria-invalid");
          if (errorEl && errorEl.id && typeof input.getAttribute === "function") {
            var kept = String(input.getAttribute("aria-describedby") || "")
              .split(/\s+/)
              .filter(function (id) {
                return id && id !== errorEl.id;
              })
              .join(" ");
            if (kept) input.setAttribute("aria-describedby", kept);
            else input.removeAttribute("aria-describedby");
          }
        }
      });
    }

    function reveal() {
      if (section) section.hidden = false;
      if (container) container.hidden = false;
    }

    /* The result sits under the form AND a paragraph, so on a 1280x800
       screen and on every phone it rendered entirely below the fold:
       pressing "Look up this order" appeared to do nothing. The first fix
       scrolled the section into view with block:"nearest" BEFORE anything
       was rendered into it, which brought an empty box's top edge to the
       bottom of the screen -- one pixel of the answer (rendered-page audit,
       2026-12-11). So: render first, then bring the answer's TOP to the top
       (html's scroll-padding keeps it clear of the sticky header) and put
       focus on its first line, which is also what gets it read out. */
    function land() {
      var shown = section || container;
      if (!shown) return;
      if (typeof shown.scrollIntoView === "function") shown.scrollIntoView({ block: "start" });
      var first =
        container && typeof container.querySelector === "function"
          ? container.querySelector("h2, p")
          : null;
      if (first && typeof first.focus === "function") {
        if (typeof first.setAttribute === "function") first.setAttribute("tabindex", "-1");
        try {
          first.focus({ preventScroll: true });
        } catch (_e) {
          /* focus is a courtesy here; the answer is on screen either way */
        }
      }
    }

    function containerDoc() {
      return (container && container.ownerDocument) || document;
    }

    /* Everything the visitor typed stays theirs: the reference is echoed
       into the mail subject exactly as entered, and the email they gave is
       never written back to the screen at all. */
    function handOff(reference) {
      reveal();
      if (container) container.innerHTML = orderStatusFallbackHTML(reference || "");
      land();
    }

    var typedReference = referenceInput ? String(referenceInput.value || "").trim() : "";

    var check = validateOrderLookup(
      referenceInput ? referenceInput.value : "",
      emailInput ? emailInput.value : ""
    );
    clearInvalid();
    if (!check.ok) {
      var focusTarget = check.field === "email" ? emailInput : referenceInput;
      showError(check.message, focusTarget);
      if (focusTarget && typeof focusTarget.focus === "function") focusTarget.focus();
      return Promise.resolve("invalid");
    }
    if (errorEl) errorEl.hidden = true;

    if (btn) {
      btn.disabled = true;
      btn.textContent = "Looking up…";
    }
    function restoreButton() {
      if (btn) {
        btn.disabled = false;
        if (btnMarkup) btn.innerHTML = btnMarkup;
        else btn.textContent = btnLabel;
      }
    }

    return orderStatusLookupRequest(check.sessionId, check.email, opts.fetchImpl).then(
      function (out) {
        restoreButton();
        var status = out ? out.status : 0;
        var data = (out && out.data) || null;

        if (status === 200 && data && data.found === true) {
          reveal();
          renderOrderStatusResult(container, data);
          land();
          return "found";
        }
        if (status === 404) {
          reveal();
          if (container) {
            var doc = containerDoc();
            container.textContent = "";
            var miss = doc.createElement("p");
            miss.className = "order-status-not-found";
            miss.textContent = "We couldn't find an order with that reference and email.";
            container.appendChild(miss);
            var wrap = doc.createElement("div");
            container.appendChild(wrap);
            wrap.innerHTML = orderStatusNotFoundHelpHTML(typedReference);
          }
          land();
          return "not_found";
        }
        if (status === 429) {
          reveal();
          if (container) {
            var rateDoc = containerDoc();
            container.textContent = "";
            var rateP = rateDoc.createElement("p");
            rateP.className = "order-status-rate-limited";
            rateP.setAttribute("role", "status");
            rateP.textContent = "Too many lookups; try again in a minute.";
            container.appendChild(rateP);
          }
          land();
          return "rate_limited";
        }
        /* A 400 is the Worker refusing what was typed, and it says why:
           show that instead of claiming the order system is unreachable. */
        if (status === 400 && data && typeof data.error === "string" && data.error.trim()) {
          showError(data.error.trim());
          return "invalid";
        }
        /* 500, 503, a proxy that answered HTML, a body that was not JSON:
           the site cannot say anything true about the order, so it says so
           and hands over to a person. */
        handOff(typedReference);
        return "unavailable";
      },
      function () {
        restoreButton();
        handOff(typedReference);
        return "unavailable";
      }
    );
  }

  /* ---------- Order status: the contact hand-off ----------
     Shown whenever the lookup cannot speak -- the switch is off, the Worker
     is unreachable, or it answered something this page cannot read. The
     reference is pre-filled into the mail subject so the customer does not
     have to retype it, and the reply window is stated up front. */
  function orderStatusMailtoHref(reference) {
    var subject = reference ? "Order status: " + reference : "Order status request";
    return "mailto:orders@yallternativeliving.com?subject=" + attrEsc(encodeURIComponent(subject));
  }

  /* A 404 is an answer, not an outage: the Worker looked and nothing
     matched that reference AND that email. The most likely cause is the
     email (a different address from the one typed at checkout comes back
     as not found on purpose), so say that -- the "we couldn't reach the
     order system" hand-off below used to render here too and told the
     shopper the lookup was down when it had just worked. */
  function orderStatusNotFoundHelpHTML(reference) {
    var safeRef = attrEsc(reference || "");
    return (
      '<div class="order-lookup-help" role="status">' +
      "<h2>Double-check and try again</h2>" +
      "<p>The reference starts with <code>cs_live_</code> and is on your confirmation page; " +
      "the &ldquo;Check your order status&rdquo; button in our order email fills it in for you. " +
      "The email address has to be the one typed at checkout &mdash; a different " +
      "address, even your own, comes back as not found.</p>" +
      "<p>Still stuck? " +
      (safeRef ? "Send us <strong>" + safeRef + "</strong> " : "Send us your order reference ") +
      "and the email you paid with, and a real person will check where it stands " +
      "<strong>within two business days</strong>.</p>" +
      '<p><a class="btn btn-primary" href="' +
      orderStatusMailtoHref(reference) +
      '">Email us about this order</a></p>' +
      "</div>"
    );
  }

  function orderStatusFallbackHTML(reference) {
    var safeRef = attrEsc(reference || "");
    return (
      '<div class="order-lookup-unavailable" role="status">' +
      "<h2>We look this one up by hand</h2>" +
      "<p>We couldn&rsquo;t reach the order system just now &mdash; every batch is made and boxed " +
      "by one person, and that same person can check on it directly. " +
      (safeRef ? "Send us <strong>" + safeRef + "</strong> " : "Send us your order reference ") +
      "and we&rsquo;ll check where it stands and write back " +
      "<strong>within two business days</strong>.</p>" +
      '<p><a class="btn btn-primary" href="' +
      orderStatusMailtoHref(reference) +
      '">Email us about this order</a></p>' +
      '<p class="muted">Prefer to write it yourself? We\'re at ' +
      '<a href="mailto:orders@yallternativeliving.com">orders@yallternativeliving.com</a>.</p>' +
      "</div>"
    );
  }

  function initOrderStatusPage() {
    var form = document.getElementById("orderStatusPageForm");
    var input = document.getElementById("orderQueryInput");
    var emailInput = document.getElementById("orderEmailInput");
    var errorDiv = document.getElementById("orderStatusError");
    var resultSection = document.getElementById("orderStatusResultSection");
    var lookupCard = document.getElementById("orderStatusLookupCard");
    var timelineContainer = document.getElementById("orderTimelineContainer");

    if (!form && !timelineContainer) return;

    /* content.json's switch used to be read by nothing at all, so turning the
       tool off in /admin left it fully working. Off now means: no form, and
       the contact route shown in its place rather than a dead page. */
    if (!siteFlagEnabled("enableOrderStatusLookup")) {
      if (lookupCard) {
        lookupCard.hidden = true;
        lookupCard.setAttribute("hidden", "");
      }
      if (resultSection) resultSection.hidden = false;
      if (timelineContainer) timelineContainer.innerHTML = orderStatusFallbackHTML("");
      return;
    }

    if (form) {
      /* Shipped disabled: with JavaScript off the form would GET itself and
         put the shopper's email in the URL (verify-D M-1). */
      var pageSubmitBtn = document.getElementById("orderLookupSubmitBtn");
      if (pageSubmitBtn) pageSubmitBtn.disabled = false;
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        runOrderStatusLookup({
          referenceInput: input,
          emailInput: emailInput,
          errorEl: errorDiv,
          resultContainer: timelineContainer,
          resultSection: resultSection,
          submitBtn: document.getElementById("orderLookupSubmitBtn"),
          submitLabel: "Look up this order"
        });
      });
    }

    /* Only the Stripe session id may pre-fill, and it never submits -- the
       email is the other half of the credential and has to be typed by
       whoever has it. `?email=` and `?q=` used to be reflected into the
       field and looked up on load, which put a customer's address on screen
       (and into any screenshot or shared link) without them typing it. */
    try {
      if (typeof window !== "undefined" && window.location && window.location.search) {
        var urlParams = new URLSearchParams(window.location.search);
        var sessionParam = urlParams.get("session_id");
        if (sessionParam && input && /^cs_[a-zA-Z0-9_]+$/.test(sessionParam)) {
          input.value = sessionParam;
        }
      }
    } catch (e) {
      void e;
    }
  }
  initOrderStatusPage();

  /* ---------- Events page: render from events-data.js ---------- */
  var upcomingEl = document.getElementById("upcomingEvents");
  var pastEl = document.getElementById("pastEvents");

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
      if (evCutoff && evCutoff < todayStr) {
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
      var workshopsEl = document.getElementById("upcomingWorkshops");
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
          "<h3>New Pop-Ups Land Here As Soon As They're Booked</h3>" +
          "<p>We keep this page current the second a market or Pride date is locked in. In the meantime, " +
          "follow along on Instagram or TikTok where every table gets announced first.</p>" +
          '<div class="hero-actions" style="justify-content:center;">' +
          '<a class="btn btn-primary" href="https://www.instagram.com/yallternativeliving" target="_blank" rel="noopener noreferrer">Instagram ↗<span class="sr-only"> (opens in new tab)</span></a>' +
          '<a class="btn btn-outline" href="https://www.tiktok.com/@yallternativeliving" target="_blank" rel="noopener noreferrer">TikTok ↗<span class="sr-only"> (opens in new tab)</span></a>' +
          "</div>" +
          "</div>";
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
            '<button class="carousel-arrow carousel-prev" aria-label="Previous appearance">&#8249;</button>' +
            '<button class="carousel-arrow carousel-next" aria-label="Next appearance">&#8250;</button>' +
            '<div class="carousel-dots">' +
            displayPast
              .map(function (_, i) {
                return (
                  '<button class="carousel-dot' +
                  (i === 0 ? " active" : "") +
                  '" aria-label="Go to slide ' +
                  (i + 1) +
                  '" data-index="' +
                  i +
                  '"></button>'
                );
              })
              .join("") +
            "</div>";

          if (sortedPast.length > 3) {
            var btnContainer = document.createElement("div");
            btnContainer.className = "past-events-footer";
            btnContainer.style.textAlign = "center";
            btnContainer.style.marginTop = "32px";
            btnContainer.innerHTML =
              '<button class="btn btn-outline btn-sm" id="toggleAllPastEvents">See All Past Pop-ups (' +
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

  function setupPastEventsRotation(container) {
    var inner = container.querySelector(".events-carousel-inner");
    var cards = container.querySelectorAll(".event-card");
    var dots = container.querySelectorAll(".carousel-dot");
    if (!inner || cards.length <= 1) return;

    var currentIndex = 0;
    var paused = false;

    var autoplay = createAutoplayManager(function () {
      if (!container.querySelector(".events-carousel-inner")) {
        autoplay.stop();
        return;
      }
      if (!paused) goToIndex(currentIndex + 1);
    }, 4000);

    function goToIndex(index) {
      if (!container.querySelector(".events-carousel-inner")) return;
      cards[currentIndex].classList.remove("active");
      if (dots[currentIndex]) dots[currentIndex].classList.remove("active");

      currentIndex = getWrappedIndex(index, cards.length);

      cards[currentIndex].classList.add("active");
      if (dots[currentIndex]) dots[currentIndex].classList.add("active");
      inner.style.transform = "translateX(-" + currentIndex * 100 + "%)";
    }

    function enterCarouselMode() {
      currentIndex = 0;
      inner.style.transform = "translateX(0)";
      for (var i = 0; i < cards.length; i++) cards[i].classList.remove("active");
      cards[0].classList.add("active");
      for (var j = 0; j < dots.length; j++) dots[j].classList.remove("active");
      if (dots[0]) dots[0].classList.add("active");
      autoplay.start();
    }

    function exitCarouselMode() {
      autoplay.stop();
      inner.style.transform = "";
      for (var i = 0; i < cards.length; i++) cards[i].classList.remove("active");
    }

    var mql = window.matchMedia("(max-width: 768px)");
    if (!pastEventsMqlBound) {
      pastEventsMqlBound = true;
      mql.addEventListener("change", function () {
        if (mql.matches) {
          enterCarouselMode();
        } else {
          exitCarouselMode();
        }
      });
    }

    setupCarouselInteraction(
      container,
      function () {
        paused = true;
      },
      function () {
        paused = false;
      }
    );

    setupCarouselNavigation(
      container,
      dots,
      inner,
      function (delta) {
        goToIndex(currentIndex + delta);
        autoplay.start();
      },
      function (index) {
        goToIndex(index);
        autoplay.start();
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
    var script = document.getElementById("yl-event-jsonld");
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
      '<p class="events-invite-organizer">Run a market, fair, or Pride event and want us at ' +
      'your table? <a href="mailto:events@yallternativeliving.com?subject=' +
      encodeURIComponent("Invite Y'allternative Living to your market") +
      '">Invite us</a>.</p>'
    );
  }

  /* The sentence shown under the input, and the promise the shop is making.
     workers/routes/market-alerts.js stores this EXACT string on every row as
     `consent_text`, so a subscriber's record always says what they were told
     -- CONSENT_TEXT there and this constant are asserted equal by
     scripts/worker-market-alerts.test.js. Change one, change the other. */
  var MARKET_ALERT_CONSENT = "One email the day before each market. Unsubscribe any time.";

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
      '<p class="events-market-alert-title" id="eventsMarketAlertTitle">Want the next market date in your inbox?</p>' +
      '<label for="events_alert_email" class="sr-only">Email address for market dates</label>' +
      '<input type="email" id="events_alert_email" name="email" placeholder="you@email.com" required autocomplete="email" aria-describedby="eventsMarketAlertTitle eventsMarketAlertConsent">' +
      '<button class="btn btn-outline btn-sm" type="submit">Email Me the Next Market Date</button>' +
      '<p class="muted events-market-alert-consent" id="eventsMarketAlertConsent">' +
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

    function say(message, isError) {
      status.textContent = message;
      status.hidden = false;
      /* A failure has to be announced as one: role="status" is polite and
         does not imply severity. */
      status.setAttribute("role", isError ? "alert" : "status");
    }

    try {
      var landed = new URLSearchParams(window.location.search).get("market-alerts");
      if (landed === "saved") {
        say("You're on the list. We'll write the day before each market.", false);
      } else if (landed === "error") {
        say("That didn't save. Check the email address and try again.", true);
      }
    } catch {
      /* A URL we cannot parse is not worth breaking the page over. */
    }

    if (!form || typeof fetch !== "function" || !form.addEventListener) return;

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var emailInput = form.querySelector('input[name="email"]');
      var honeypot = form.querySelector('input[name="website_hp"]');
      if (honeypot && honeypot.value) return; /* silent, same as every other form here */

      var email = emailInput ? String(emailInput.value || "").trim() : "";
      if (!email) {
        say("We need an email address to send the reminder to.", true);
        return;
      }

      var button = form.querySelector('button[type="submit"]');
      var label = button ? button.textContent : "";
      if (button) {
        button.disabled = true;
        button.textContent = "Saving...";
      }

      var marketPayload = { email: email };
      waitForFormTurnstile(form)
        .then(function (marketTs) {
          if (marketTs) marketPayload["cf-turnstile-response"] = marketTs;
          return fetch(form.action, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify(marketPayload)
          }).then(function (res) {
            return res.json().then(function (body) {
              return { ok: res.ok, body: body || {} };
            });
          });
        })
        .then(function (result) {
          resetFormTurnstile(form);
          if (button) {
            button.disabled = false;
            button.textContent = label;
          }
          if (result.ok && result.body.ok) {
            say(
              result.body.message || "You're on the list. We'll write the day before each market.",
              false
            );
            if (emailInput) emailInput.value = "";
            /* Confirmed saves only -- never the honeypot branch, never a
               refusal. No properties: the only thing anyone could attach here
               is the address that was just typed in. */
            if (typeof window.plausible === "function") {
              window.plausible("Market Alert Signup");
            }
          } else {
            say(result.body.error || "That didn't save. Please try again in a moment.", true);
          }
        })
        .catch(function () {
          resetFormTurnstile(form);
          if (button) {
            button.disabled = false;
            button.textContent = label;
          }
          say("That didn't save. Please check your connection and try again.", true);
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

    var pickupSelect = document.getElementById("yl-cart-pickup-select");
    var pickupCheckbox = document.getElementById("yl-cart-pickup-checkbox");
    var pickupContainer = document.getElementById("yl-cart-pickup-select-container");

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
    var catalogEl = document.getElementById("shop-catalog") || document.getElementById("shopGrid");
    if (catalogEl) {
      var bannerId = "pickupMarketBanner";
      if (!document.getElementById(bannerId)) {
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
    var price = Number(ev.price);
    var priceText = isFinite(price) && price > 0 ? formatTicketPrice(price) : "";
    var info = priceText
      ? '<p class="event-price"><strong>' + priceText + "</strong> per person</p>"
      : "";
    /* A blank "Tickets available" (null or "") is not 0 spots -- it is not
       on sale yet. The build gives such a workshop no ticketId
       (workshopSpotsGiven) and the Worker will not sell it
       (workers/state/tickets.js spotsGiven); this keeps an entry that
       carries a ticketId anyway from reading Number(null) as "Sold out". */
    var spotsBlank =
      ev.spots === null ||
      ev.spots === undefined ||
      (typeof ev.spots === "string" && ev.spots.trim() === "");
    if (ev.ticketId && priceText && !spotsBlank) {
      var cmsSpots = Number(ev.spots);
      var left = typeof ev.liveSpots === "number" ? ev.liveSpots : cmsSpots === 0 ? 0 : null;
      if (left === 0) {
        return {
          info: info + '<p class="event-spots sold-out">Sold out</p>',
          cta: '<button type="button" class="btn btn-primary btn-sm btn-block" disabled>Sold Out</button>'
        };
      }
      if (left !== null && left <= LOW_STOCK_THRESHOLD) {
        info +=
          '<p class="event-spots low-stock">Only ' +
          left +
          (left === 1 ? " spot" : " spots") +
          " left</p>";
      }
      var maxQty = left !== null ? left : Number.isInteger(cmsSpots) ? cmsSpots : null;
      return {
        info: info,
        cta:
          '<button type="button" class="btn btn-primary btn-sm btn-block yl-add-item event-ticket-btn"' +
          ' data-item-id="' +
          attrEsc(ev.ticketId) +
          '" data-item-name="' +
          attrEsc("Ticket: " + ev.name) +
          '" data-item-price="' +
          attrEsc(String(price)) +
          '" data-item-image="' +
          attrEsc(ev.image || TICKET_IMAGE) +
          '" data-item-categories="workshops"' +
          (maxQty !== null ? ' data-item-max-quantity="' + maxQty + '"' : "") +
          ">Buy Tickets — " +
          priceText +
          "</button>"
      };
    }
    var outside = safeUrl(ev.ticketUrl);
    if (outside) {
      return {
        info: info,
        cta:
          '<a class="btn btn-primary btn-sm btn-block" href="' +
          attrEsc(outside) +
          '" target="_blank" rel="noopener noreferrer">Get Tickets' +
          (priceText ? " — " + priceText : "") +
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
    var card = document.getElementById(id);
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
      var target = document.getElementById(id);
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
    var section = document.getElementById("workshopsSection");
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
          ' on Google Maps">Google Maps<span class="sr-only"> directions (opens in new tab)</span></a> · <a class="event-map-link" href="' +
          attrEsc(appleMapsUrl) +
          '" target="_blank" rel="noopener noreferrer" aria-label="Get directions to ' +
          attrEsc(ev.name) +
          ' on Apple Maps">Apple Maps<span class="sr-only"> directions (opens in new tab)</span></a></p>') +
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
    var concernRow = document.getElementById("concernFilterRow");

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
      lastResultCount: 0
    };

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
    var scentWrap = document.getElementById("scentFieldWrap");
    var scentSelect = document.getElementById("scentSelect");
    if (scentWrap && scentSelect) {
      var siteCfg = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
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
    var SHOP_ES_ALIASES = {
      dormir: ["sleep"],
      pomada: ["salve", "balm"],
      unguento: ["salve", "balm"],
      balsamo: ["salve", "balm"],
      bano: ["bath", "soak"],
      sales: ["bath", "soak"],
      lavanda: ["lavender"],
      desodorante: ["deodorant"],
      exfoliante: ["scrub"],
      manteca: ["butter"],
      crema: ["butter"],
      insectos: ["bug", "spray"],
      mosquitos: ["bug", "spray"],
      repelente: ["bug", "spray"],
      barba: ["beard"],
      camiseta: ["tshirt", "shirt"],
      playera: ["tshirt", "shirt"],
      regalo: ["gift", "card"],
      tarjeta: ["gift", "card"],
      eventos: ["events"],
      mercado: ["events"],
      envio: ["shipping"],
      devoluciones: ["returns"],
      incienso: ["frankincense"],
      proteccion: ["protection"],
      botella: ["spell", "bottle"],
      hechizo: ["spell", "bottle"],
      aceite: ["shimmer", "oil"],
      brillo: ["shimmer", "oil"],
      te: ["tea"],
      spray: ["spray"],
      rocio: ["spray"]
    };

    function shopStripAccents(str) {
      var s = String(str || "");
      return typeof s.normalize === "function"
        ? s.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        : s;
    }

    function shopFuzzyDist(a, b, maxDist) {
      if (a === b) return 0;
      var al = a.length;
      var bl = b.length;
      if (Math.abs(al - bl) > maxDist) return maxDist + 1;
      var prev2 = null;
      var prev = new Array(bl + 1);
      var curr = new Array(bl + 1);
      for (var j = 0; j <= bl; j++) prev[j] = j;
      for (var i = 1; i <= al; i++) {
        curr[0] = i;
        var rowMin = i;
        var ai = a.charCodeAt(i - 1);
        for (var k = 1; k <= bl; k++) {
          var cost = ai === b.charCodeAt(k - 1) ? 0 : 1;
          var v = Math.min(prev[k] + 1, curr[k - 1] + 1, prev[k - 1] + cost);
          if (
            prev2 &&
            i > 1 &&
            k > 1 &&
            ai === b.charCodeAt(k - 2) &&
            a.charCodeAt(i - 2) === b.charCodeAt(k - 1)
          ) {
            v = Math.min(v, prev2[k - 2] + 1);
          }
          curr[k] = v;
          if (v < rowMin) rowMin = v;
        }
        if (rowMin > maxDist) return maxDist + 1;
        prev2 = prev;
        prev = curr;
        curr = new Array(bl + 1);
      }
      return prev[bl];
    }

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
      var q = shopStripAccents(typeof routed === "string" ? routed : "")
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

      var tokens = q
        .replace(/[^\w\s-]/g, " ")
        .split(/\s+/)
        .filter(function (w) {
          return w.length > 1 && !STOPWORDS.has(w);
        });
      var expandedTokens = new Set(tokens);
      var hypernymTargets = new Set();

      var directAndSpanishTokens = tokens.slice();
      tokens.forEach(function (t) {
        if (Object.prototype.hasOwnProperty.call(SHOP_ES_ALIASES, t)) {
          SHOP_ES_ALIASES[t].forEach(function (enTok) {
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
        if (q.indexOf(cat) !== -1 || directAndSpanishTokens.includes(cat)) {
          CATEGORY_TERMS[cat].forEach(function (targetId) {
            hypernymTargets.add(targetId);
          });
        }
      });

      return {
        exact: q,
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

      // 1. Exact Substring Match Guarantee (Floored >= 2.0, Ranked Top)
      if (haystack.indexOf(q) !== -1) {
        isExact = true;
        score += 2.0;
        if (p.name && p.name.toLowerCase().indexOf(q) !== -1) score += 3.0;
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
            var dist = shopFuzzyDist(qTok, ownerFields[ci], maxDist);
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
      var bundlesSection = document.querySelector(".bundles-section");
      renderMedicalNote(grid, medical, "shopMedicalNote");
      setMedicalNoindex("shop", !!medical);
      /* An empty grid normally means "still loading" and draws the skeleton
         shimmer (see #shopGrid:empty in styles.css). A medical-only query
         leaves it empty on purpose, and a shimmer there would promise a
         catalogue that is never coming. */
      if (grid && grid.classList) grid.classList.toggle("yl-grid-answered", medicalOnly);

      if (state.filter === "gift-sets") {
        var filteredBundles = (window.YL_PRODUCTS.bundles || []).filter(function (b) {
          if (!bundleMembersAvailable(b, pMap)) return false;
          if (!bundleMatchesScent(b, state.scent, pMap)) return false;
          if (state.concern !== "all") {
            if (!Array.isArray(b.concerns) || !b.concerns.includes(state.concern)) return false;
          }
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
          var hasToken = false;
          qCtx.expandedTokens.forEach(function (tok) {
            if (haystack.indexOf(tok) !== -1) hasToken = true;
          });
          return hasToken;
        });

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

        grid.innerHTML = bundlesHTML(filteredBundles, pMap);
        wireReveal(grid);
        state.lastResultCount = filteredBundles.length;

        if (bundlesSection) bundlesSection.style.display = "none";

        if (countEl) {
          if (!filteredBundles.length) {
            countEl.textContent =
              "No gift sets match" +
              (q && !medical
                ? ' "' + state.query.trim() + '"'
                : q
                  ? " that search"
                  : " those filters") +
              " — try a different filter or clear the search.";
          } else {
            countEl.textContent =
              "Showing " +
              filteredBundles.length +
              " of " +
              window.YL_PRODUCTS.bundles.length +
              " gift sets";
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
        } else {
          renderCards(grid, sortedProducts, { eagerFirst: isFirstRender });
        }
        isFirstRender = false;
        state.lastResultCount = sortedProducts.length;

        if (!medicalOnly && state.filter === "all") {
          renderBundles(window.YL_PRODUCTS, q, state.concern, state.scent);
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
            countEl.textContent = "";
          } else if (!sortedProducts.length) {
            /* "that criteria" is one criterion, "--" is not a dash the rest
               of the site uses, and the copy told the shopper to reset with
               no control in the filter bar to reset with. The control does
               exist -- #resetFiltersBtn, rendered by renderCards() in the
               empty grid immediately below this line -- so say where it is
               (live audit L3). The query is quoted back only when the router
               did not recognise a medical word in it. */
            countEl.textContent =
              "No goods match" +
              (q && !medical ? ' "' + state.query.trim() + '"' : " those filters") +
              " \u2014 try resetting your filters with the button below.";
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
            countEl.textContent =
              "Showing " +
              sortedProducts.length +
              " of " +
              categoryTotal +
              " " +
              label.toLowerCase() +
              concernNote;
          }
        }
      }
      var eyebrowProductCount = document.getElementById("eyebrowProductCount");
      if (eyebrowProductCount) {
        var activeHandmade = allProducts.filter(function (p) {
          return !p.comingSoon && p.id !== "yallternative-gift-card";
        }).length;
        eyebrowProductCount.textContent = activeHandmade;
      }
      renderActiveFilters();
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
      var header = document.querySelector(".site-header");
      if (header) {
        var hRect = header.getBoundingClientRect();
        if (hRect.bottom > 0) bottom = hRect.bottom;
      }
      var controls = document.getElementById("shopControls");
      if (controls && window.getComputedStyle(controls).position === "sticky") {
        bottom += controls.getBoundingClientRect().height;
      }
      return Math.round(bottom);
    }

    function anchorResults() {
      if (!grid || typeof grid.getBoundingClientRect !== "function") return;
      var stack = stickyStackBottom();
      if (grid.getBoundingClientRect().top >= stack) return;
      var chips = document.getElementById("shopActiveFilters");
      var anchor = chips && !chips.hidden && chips.offsetParent !== null ? chips : countEl || grid;
      var y = window.pageYOffset + anchor.getBoundingClientRect().top - stack - 8;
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
      return Array.prototype.map
        .call(grid.querySelectorAll("article.card[data-id]"), function (card) {
          return card.getAttribute("data-id");
        })
        .join("|");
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
    var sheetApplyCount = document.getElementById("shopSheetApplyCount");
    function syncSheetApplyCount() {
      if (!sheetApplyCount) return;
      var n = Number(state.lastResultCount) || 0;
      sheetApplyCount.textContent = "(" + n + (n === 1 ? " result)" : " results)");
      sheetApplyCount.setAttribute(
        "data-i18n-tpl",
        n === 1 ? "tpl.sheetResultsOne" : "tpl.sheetResultsOther"
      );
      sheetApplyCount.setAttribute("data-i18n-vars", JSON.stringify({ count: String(n) }));
      /* Fresh English every render: clear the translator's cached original
         so it re-reads this text before translating (see syncWishButtons). */
      sheetApplyCount.__ylOriginalText = undefined;
      if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.translateNode === "function") {
        window.YL_TRANSLATOR.translateNode(
          sheetApplyCount,
          window.YL_TRANSLATOR.getCurrentLanguage()
        );
      }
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
    var activeFiltersWrap = document.getElementById("shopActiveFilters");
    var activeFiltersList = document.getElementById("shopActiveFiltersList");
    var filterCountBadge = document.getElementById("shopFilterCount");
    var filterOpenBtn = document.getElementById("shopFilterOpenBtn");

    function activeChips() {
      var chips = [];
      if (state.filter !== "all") {
        chips.push({ kind: "category", label: catLabel[state.filter] || state.filter });
      }
      if (state.concern !== "all") {
        chips.push({ kind: "concern", label: concernLabel[state.concern] || state.concern });
      }
      if (state.scent !== "all") chips.push({ kind: "scent", label: state.scent });
      var q = String(state.query || "").trim();
      if (q) chips.push({ kind: "q", label: "“" + q + "”" });
      return chips;
    }

    function renderActiveFilters() {
      var chips = activeChips();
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
          var id = "shopChipLabel-" + c.kind;
          /* aria-labelledby: the hidden shared "Remove" span first, then the
             chip's own label -- "Remove Salves & Balms" -- with no string
             assembled in JS, so both halves stay translatable text nodes. */
          return (
            '<button type="button" class="shop-chip" data-chip="' +
            c.kind +
            '" aria-labelledby="shopChipRemoveLabel ' +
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

    function clearOneFilter(kind) {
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
        var kind = chip.getAttribute("data-chip");
        clearOneFilter(kind);
        /* The chip just clicked is gone; keep the keyboard somewhere useful. */
        var next = activeFiltersList.querySelector(".shop-chip");
        (next || filterOpenBtn || searchInput || row).focus();
      });
    }

    row.addEventListener("click", function (e) {
      var btn = e.target.closest(".filter-pill");
      if (!btn) return;
      row.querySelectorAll(".filter-pill").forEach(function (b) {
        var isActive = b === btn;
        b.classList.toggle("active", isActive);
        b.setAttribute("aria-pressed", isActive ? "true" : "false");
      });
      state.filter = btn.getAttribute("data-filter");
      renderFromUser();
    });

    if (concernRow) {
      concernRow.addEventListener("click", function (e) {
        var btn = e.target.closest(".concern-pill");
        if (!btn) return;
        concernRow.querySelectorAll(".concern-pill").forEach(function (b) {
          var isActive = b === btn;
          b.classList.toggle("active", isActive);
          b.setAttribute("aria-pressed", isActive ? "true" : "false");
        });
        state.concern = btn.getAttribute("data-concern");
        renderFromUser();
      });
    }

    function selectHasOption(select, value) {
      return Array.prototype.some.call(select.options || [], function (o) {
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
      state.filter = "all";
      state.concern = "all";
      state.scent = "all";
      state.query = "";
      if (searchInput) searchInput.value = "";
      var shopSearchEl =
        document.getElementById("shopSearch") || document.getElementById("shopSearch");
      if (shopSearchEl) shopSearchEl.value = "";
      if (scentSelect) scentSelect.value = "all";
      var scentSelectEl = document.getElementById("scentSelect");
      if (scentSelectEl) scentSelectEl.value = "all";
      row.querySelectorAll(".filter-pill").forEach(function (b) {
        var isActive = b.getAttribute("data-filter") === "all";
        b.classList.toggle("active", isActive);
        b.setAttribute("aria-pressed", isActive ? "true" : "false");
      });
      if (concernRow) {
        concernRow.querySelectorAll(".concern-pill").forEach(function (b) {
          var isActive = b.getAttribute("data-concern") === "all";
          b.classList.toggle("active", isActive);
          b.setAttribute("aria-pressed", isActive ? "true" : "false");
        });
      }
      renderFromUser();
    }

    if (grid) {
      grid.addEventListener("click", function (e) {
        var btn = e.target.closest("#resetFiltersBtn");
        if (btn) {
          handleResetFilters();
        }
      });
    }

    var resetBtn = document.getElementById("resetFiltersBtn");
    if (resetBtn) {
      resetBtn.addEventListener("click", handleResetFilters);
    }

    if (sortSelect) {
      sortSelect.addEventListener("change", function () {
        state.sort = sortSelect.value;
        renderFromUser();
      });
    }

    if (searchInput) {
      // Light debounce -- purely a courtesy against re-rendering on every
      // keystroke of a fast typist; at 13 products it's imperceptible
      // either way, but it's free and it's the right habit.
      var debounceTimer;
      var analyticsTimer;
      var lastTrackedQuery = "";
      searchInput.addEventListener("input", function () {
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
        clearTimeout(debounceTimer);
        state.query = searchInput.value;
        renderFromUser();
      });
      /* The FORM, not the input. This used to look up "shopSearch" -- the
         <input> -- and listen for `submit` on it; inputs never receive
         submit, so preventDefault() never ran and Enter reloaded shop.html
         as ?q=..., throwing away every other filter (and the WebMCP
         agentInvoked branch below was dead). Red team, 2026-10-09. */
      var searchForm = document.getElementById("shopSearchForm") || searchInput.form;
      if (searchForm) {
        searchForm.addEventListener("submit", function (e) {
          e.preventDefault();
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
        if (concernRow) {
          concernRow.querySelectorAll(".concern-pill").forEach(function (b) {
            var isActive = b.getAttribute("data-concern") === urlConcern;
            b.classList.toggle("active", isActive);
            b.setAttribute("aria-pressed", isActive ? "true" : "false");
          });
        }
      }

      var urlCat = searchParams.get("category") || searchParams.get("filter");
      if (
        urlCat &&
        categories.some(function (c) {
          return c.id === urlCat;
        })
      ) {
        state.filter = urlCat;
        row.querySelectorAll(".filter-pill").forEach(function (b) {
          var isActive = b.getAttribute("data-filter") === urlCat;
          b.classList.toggle("active", isActive);
          b.setAttribute("aria-pressed", isActive ? "true" : "false");
        });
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
      /* ?q= is also the SearchAction target index.html's WebSite JSON-LD
         advertises to search engines. */
      var urlQuery = searchParams.get("q");
      if (urlQuery && searchInput) {
        searchInput.value = String(urlQuery).slice(0, 120);
        state.query = searchInput.value;
      }
    } catch {
      /* Ignore search param parsing failure */
    }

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
        row.querySelectorAll(".filter-pill").forEach(function (b) {
          var isActive = b.getAttribute("data-filter") === hash;
          b.classList.toggle("active", isActive);
          b.setAttribute("aria-pressed", isActive ? "true" : "false");
        });
      } else if (hashIsConcern) {
        state.concern = hash;
        if (concernRow) {
          concernRow.querySelectorAll(".concern-pill").forEach(function (b) {
            var isActive = b.getAttribute("data-concern") === hash;
            b.classList.toggle("active", isActive);
            b.setAttribute("aria-pressed", isActive ? "true" : "false");
          });
        }
      }

      if (hashIsCategory || hashIsConcern) {
        /* No element carries the category or vibe id, so the browser cannot scroll to
           it; bring the filtered grid into view ourselves. */
        var catalogAnchor = document.getElementById("shop-catalog") || row;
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
    });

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
      var sheet = document.getElementById("shopFilterSheet");
      var controls = document.getElementById("shopControls");
      var sortOpenBtn = document.getElementById("shopSortOpenBtn");
      var closeBtn = document.getElementById("shopFilterSheetClose");
      var applyBtn = document.getElementById("shopSheetApplyBtn");
      var sheetClearBtn = document.getElementById("shopSheetClearBtn");
      var chipsClearBtn = document.getElementById("shopClearFiltersBtn");
      if (!sheet || !controls || !filterOpenBtn) return;

      /* Both Clear buttons say the same CMS word; the chips-row one carries
         the marker (build-data fills a marker once per page). */
      if (sheetClearBtn && chipsClearBtn && chipsClearBtn.textContent.trim()) {
        sheetClearBtn.textContent = chipsClearBtn.textContent.trim();
      }
      if (chipsClearBtn) chipsClearBtn.addEventListener("click", handleResetFilters);
      if (sheetClearBtn) sheetClearBtn.addEventListener("click", handleResetFilters);

      var moves = [
        { node: document.getElementById("filterRow"), slot: "shopSheetCategorySlot" },
        { node: document.getElementById("concernFilterWrap"), slot: "shopSheetConcernSlot" },
        { node: document.querySelector(".shop-toolbar .shop-sort"), slot: "shopSheetSortSlot" },
        { node: document.getElementById("openOrderStatusBtn"), slot: "shopOrderStatusSlot" }
      ].filter(function (m) {
        return m.node && document.getElementById(m.slot);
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
          document.getElementById(m.slot).appendChild(m.node);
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

      /* The row sticks just under the site header; the header's height is
         measured, not assumed, because it changes with the announcement bar
         and with the language a shopper picks. */
      function syncBarTop() {
        var header = document.querySelector(".site-header");
        if (!header) return;
        /* Where the header's bottom edge sits once it is STUCK, which is not
           where it is now: on a phone the announcement bar scrolls away, so
           at load the header is 46px lower than it will be when this row
           sticks under it. Its sticky inset plus its height is the same
           number in both states. */
        var stuckTop = 0;
        if (typeof window.getComputedStyle === "function") {
          stuckTop = parseFloat(window.getComputedStyle(header).top) || 0;
        }
        var height = header.offsetHeight || header.getBoundingClientRect().height || 0;
        var bottom = Math.max(0, Math.round(stuckTop + height));
        if (bottom > 0 && bottom < 200) controls.style.setProperty("--shop-bar-top", bottom + "px");
      }

      function applyViewport() {
        if (phoneMQ.matches) {
          moveIn();
          syncBarTop();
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
        if (!phoneMQ.matches) return;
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
          var landing = document.getElementById("shopSearch");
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

      applyViewport();
      phoneMQ.addEventListener("change", applyViewport);
      var barTopTimer;
      window.addEventListener(
        "resize",
        function () {
          clearTimeout(barTopTimer);
          barTopTimer = setTimeout(function () {
            if (phoneMQ.matches) syncBarTop();
          }, 120);
        },
        { passive: true }
      );
      /* The announcement bar is measured by main.js after fonts settle and
         the header can grow with it; re-read once everything has loaded. */
      window.addEventListener("load", function () {
        if (phoneMQ.matches) syncBarTop();
      });
    }
    initShopFilterSheet();

    /* On a phone the hero intro is clamped to two lines (styles.css) so the
       first products make the first screen; this is the way to the rest of
       it. One-way: once open it stays open, and focus moves to the text so
       the button's disappearance does not drop the keyboard on <body>. The
       full text is in the DOM either way, so a screen reader and a crawler
       always get all of it. */
    var ledeMoreBtn = document.getElementById("shopLedeMoreBtn");
    var ledeEl = document.getElementById("shopLede");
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
  function updateAnnouncementCrowding() {
    var bar = document.getElementById("yl-countdown-ticker");
    if (!bar) return;
    var segEl = bar.querySelector(".announcement-segment");
    if (!segEl) return; // nothing folded in on this page -- nothing to crowd
    var contentEl = bar.querySelector(".announcement-content");
    if (!contentEl) return;
    // Measure from a clean, uncrowded state each time: the event name may
    // have gotten SHORTER since the last check (a countdown reaching single
    // digits, or a soft-nav to a different upcoming event).
    /* Like against like. The first version compared bar.scrollHeight (which
       carries the bar's min-height and padding) with the bare 14px line box
       of .announcement-content, so 38 > 18 was always true and the segment
       was hidden at every width on the home page (live audit 2026-09-03).
       The one-line baseline is the BAR's own height with the segment hidden
       -- the countdown alone always fits one line above 1100px -- and the
       question is whether showing the segment makes the bar taller. */
    bar.classList.add("is-crowded");
    var oneLineHeight = bar.offsetHeight;
    bar.classList.remove("is-crowded");
    // A few px of slack for sub-pixel rounding between the two measurements,
    // not a magic line-height guess.
    if (oneLineHeight > 0 && bar.scrollHeight > oneLineHeight + 4) {
      bar.classList.add("is-crowded");
    }
    void contentEl;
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

  /* The header sticks directly BELOW the bar (`.announcement-bar + .site-header
     { top: var(--announcement-h) }` in styles.css), so the token has to be the
     bar's real rendered height, not a per-breakpoint guess: the bar's height
     follows how its copy wraps, and the same 375px viewport renders it at 38px
     on shop.html (one line of the shipping message) and 61px on index.html
     (the countdown wraps). A guess either shows a strip of page between bar
     and header or hides the bar's last line under the header -- measured
     2026-09-04 with the 61px literal on shop.html at 375px: bar 0-38, header
     from 61, a 23px gap. The literals in styles.css stay as the fallback for
     no-JS visitors and for the blank strip on pages that have no bar, where
     there is nothing to measure. */
  function syncAnnouncementHeight(bar) {
    var root = document.documentElement;
    if (!bar || !bar.offsetHeight || !root || !root.style || !root.style.setProperty) return;
    root.style.setProperty("--announcement-h", bar.offsetHeight + "px");
  }
  function watchAnnouncementHeight(bar) {
    if (!bar) return;
    syncAnnouncementHeight(bar);
    /* Re-measure whenever the bar's box changes: a resize, the crowding
       class hiding a segment, the countdown copy getting longer or shorter,
       the web font arriving. ResizeObserver sees all of those; the resize
       event is the fallback where it does not exist. */
    if ("ResizeObserver" in window) {
      new ResizeObserver(function () {
        syncAnnouncementHeight(bar);
      }).observe(bar);
    } else {
      window.addEventListener(
        "resize",
        function () {
          syncAnnouncementHeight(bar);
        },
        { passive: true }
      );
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
    var existing = document.getElementById("yl-countdown-ticker");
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

    var header = document.querySelector(".site-header");
    var skip = document.querySelector(".skip-link");
    if (header) {
      header.parentNode.insertBefore(bar, header);
    } else if (skip && skip.nextSibling) {
      document.body.insertBefore(bar, skip.nextSibling);
    } else {
      document.body.insertBefore(bar, document.body.firstChild);
    }
  }
  announcementBar();
  watchAnnouncementHeight(document.querySelector(".announcement-bar"));

  /* A Snipcart-specific cart-drawer enhancement (injecting a shipping-
     progress bar and a cross-sell suggestion into Snipcart's own DOM via
     a MutationObserver on window.Snipcart.store) used to live here.
     Removed as part of the Stripe migration: assets/js/cart.js now owns
     the entire drawer and implements both of these natively (see its
     buildProgressHTML-equivalent shipping meter and upsellHTML()), so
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
      var toast = document.getElementById("sw-update-toast");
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
        (document.querySelector("main") || document.body).appendChild(toast);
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
        var card = document.querySelector('.card[data-id="' + cssAttrEsc(possibleProdId) + '"]');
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
            [matchedItem.image].concat(matchedItem.images || []).filter(Boolean),
            matchedItem.image
          );
        }
      }, 400);
    }
  }

  // 2. Render Social Feed (UGC Community Gallery) if enabled
  var socialFeedGrid = document.getElementById("socialFeedGrid");
  var homeSocialFeedSection = document.getElementById("homeSocialFeed");
  var shopSocialFeedGrid = document.getElementById("shopSocialFeedGrid");
  var shopSocialFeedSection = document.getElementById("shopSocialFeed");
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
    var host = "";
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
          var postLink = safeUrl(post.url);
          var linkHtml = postLink
            ? '<a href="' +
              attrEsc(postLink) +
              '" target="_blank" rel="noopener noreferrer" class="ugc-post-link" aria-label="View Post by ' +
              attrEsc(post.handle || "@yallternativeliving") +
              ' (opens in new tab)">View Post &#8599;<span class="sr-only"> (opens in new tab)</span></a>'
            : "";

          var isReel = Boolean(post.isReel || post.mediaType === "VIDEO");
          var badgeLabel = isReel ? "Reel" : post.badge || "Instagram";
          var badgeIcon = isReel
            ? '<svg class="yl-icon" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="6 3 20 12 6 21 6 3"/></svg>'
            : '<svg class="yl-icon" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.2" cy="6.8" r="1"/></svg>';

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
            '    <div class="ugc-media-badge">' +
            badgeIcon +
            "      <span>" +
            attrEsc(badgeLabel) +
            "</span>" +
            "    </div>" +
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

    if (feedId && typeof fetch === "function" && shouldFetchLiveSocialFeed()) {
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
  var journalApp = document.getElementById("journalApp");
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

      var clearBtn = document.getElementById("journalClearFilter");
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

      document.getElementById("journalBackBtn").addEventListener("click", function () {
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
    var tickerContainer = document.getElementById("yl-countdown-ticker");
    var bannerContainer = document.getElementById("eventsCountdownBanner");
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
        var timerEl = document.getElementById("heroCountdownTimer");
        if (timerEl) {
          timerEl.textContent =
            "Stay tuned for new confirmed market dates! | Handcrafted in Landrum, SC";
        }
      }
      if (bannerContainer) {
        bannerContainer.innerHTML =
          '<p class="muted center">Check back soon for upcoming market appearances!</p>';
      }
      updateAnnouncementCrowding();
      return;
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
      var timerEl = tickerContainer ? document.getElementById("heroCountdownTimer") : null;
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
      var tickerMounted =
        !!tickerContainer && document.getElementById("yl-countdown-ticker") === tickerContainer;
      var bannerMounted =
        !!bannerContainer && document.getElementById("eventsCountdownBanner") === bannerContainer;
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

  /* ---------- R2: Order Status Lookup Modal Controller ---------- */
  function initOrderStatusModal() {
    var modal = document.getElementById("order-status-modal");
    if (!modal) return;

    var lastFocusedElement = null;

    function openModal() {
      lastFocusedElement = document.activeElement;
      if (typeof modal.showModal === "function") {
        modal.showModal();
      } else {
        modal.setAttribute("open", "");
      }
      setTimeout(function () {
        var input = document.getElementById("order-id-input");
        if (input) input.focus();
      }, 50);
    }

    function closeModal() {
      if (typeof modal.close === "function") {
        modal.close();
      } else {
        modal.removeAttribute("open");
      }
      if (lastFocusedElement && typeof lastFocusedElement.focus === "function") {
        lastFocusedElement.focus();
      }
    }

    document.addEventListener("click", function (e) {
      var trigger = e.target.closest(
        '[data-action="open-order-status"], #openOrderStatusBtn, a[href="#order-status"]'
      );
      if (trigger) {
        e.preventDefault();
        /* The build hides the trigger with CSS when the switch is off, but a
           page built before the switch flipped still ships the button. Refuse
           to open rather than trust the stylesheet. */
        if (siteFlagEnabled("enableOrderStatusLookup")) openModal();
      }
      var closeBtn = e.target.closest(
        '[data-action="close-order-status"], #closeOrderStatusModalBtn'
      );
      if (closeBtn) {
        e.preventDefault();
        closeModal();
      }
    });

    modal.addEventListener("click", function (e) {
      if (e.target === modal) {
        closeModal();
      }
    });

    modal.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeModal();
        return;
      }
      if (e.key === "Tab") {
        var focusables = modal.querySelectorAll(
          'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])'
        );
        if (!focusables.length) return;
        var first = focusables[0];
        var last = focusables[focusables.length - 1];

        if (e.shiftKey) {
          if (document.activeElement === first) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    });

    var form = document.getElementById("orderStatusForm");
    var resultsContainer = document.getElementById("order-timeline-container");
    var errorSpan = document.getElementById("orderLookupError");

    if (form) {
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        /* One lookup function, two mounts. The modal and the dedicated page
           differ only in which elements they hand over -- validation, the
           request, the four response branches and the escaping rules are all
           runOrderStatusLookup's, so the two can never drift into saying
           different things about the same order. */
        runOrderStatusLookup({
          referenceInput: document.getElementById("order-id-input"),
          emailInput: document.getElementById("order-email-input"),
          errorEl: errorSpan,
          resultContainer: resultsContainer,
          submitBtn: document.getElementById("order-lookup-btn"),
          submitLabel: "Look Up Order"
        });
      });
    }
  }
  initOrderStatusModal();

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

  /**
   * Scores every catalogue item against the shopper's quiz answers and sorts
   * them best first. Pure: no DOM, so scripts/quiz-outcomes.test.js can walk
   * every answer combination of the shipped quiz through the code the shop
   * runs.
   *
   * An answer fits an item or it does not, and scores its weight ONCE. Each
   * rule used to add the weight again, so an item named by two rules of one
   * answer counted double: Shimmer Oil is both in "Treat Myself"'s list and
   * featured (+6, beating the Sleep Salve a "Southern Gothic Calm" shopper
   * picked). 2026-12 rendered audit.
   *
   * @param {Array<Object>} questions quiz.questions.
   * @param {Array<?string>} answers The chosen answer key per question; a
   *     missing one falls back to that question's first answer.
   * @param {Array<Object>} items Products, then bundles marked `isBundle`.
   * @return {Array<{item: Object, score: number, fitsPurpose: number,
   *     available: number}>}
   */
  function rankQuizItems(questions, answers, items) {
    var chosen = questions.map(function (q, qIdx) {
      var given = answers ? answers[qIdx] : null;
      var val =
        given !== null && given !== undefined
          ? given
          : q.options && q.options[0]
            ? q.options[0].value
            : null;
      return (
        (q.options &&
          q.options.find(function (o) {
            return o.value === val;
          })) ||
        null
      );
    });
    var scored = items.map(function (item) {
      var score = 0;
      var fitsPurpose = 0;
      chosen.forEach(function (opt, qIdx) {
        if (!opt) return;
        var hasWeight = typeof opt.scoreWeight === "number";
        var weight = hasWeight ? opt.scoreWeight : 5;
        var fit = 0;
        /* Products and gift sets an answer names. They are two lists because
           the CMS picks them from two places (the product catalogue, and the
           gift bundles under Shop & Catalog Settings); a set id in the
           products list still counts, as it always has. */
        if (
          (Array.isArray(opt.recommendedProductIds) &&
            opt.recommendedProductIds.indexOf(item.id) !== -1) ||
          (Array.isArray(opt.recommendedBundleIds) &&
            opt.recommendedBundleIds.indexOf(item.id) !== -1)
        ) {
          fit = Math.max(fit, weight);
        }
        if (Array.isArray(opt.categories) && opt.categories.indexOf(item.category) !== -1) {
          fit = Math.max(fit, weight);
        }
        /* "Also suggest gift bundles" (admin/config.yml) means the gift
           SETS. The gift card and the keychain used to be hard-wired in
           here too; an answer that wants them lists them by id. */
        if (opt.matchBundles && item.isBundle) fit = Math.max(fit, hasWeight ? weight : 6);
        /* `item.featured` alone, never a hardcoded id: the CMS owns which
           product is featured. A gift card is the one exception. It is
           featured for the homepage, not as a self-care pick, so "also
           suggest featured products" never suggests one: nobody treats
           themself to a gift card. An answer that wants it lists it by id. */
        if (opt.matchFeatured && item.featured && item.category !== "gift-cards") {
          fit = Math.max(fit, hasWeight ? weight : 3);
        }
        score += fit;
        // The last question is the shopper's purpose; it breaks a tie.
        if (fit > 0 && qIdx === chosen.length - 1) fitsPurpose = 1;
      });
      return {
        item: item,
        score: score,
        fitsPurpose: fitsPurpose,
        available: item.comingSoon || item.stock === 0 ? 0 : 1
      };
    });
    /* What cannot be bought today sorts after everything that can, whatever
       the weights. It used to lose 20 points instead, which only held while
       no three answers could add up to more than that; the CMS sets the
       weights. Then equal scores go to the item that fits the purpose
       answered last; the sort is stable, so what is still tied keeps
       catalogue order (products before sets). */
    scored.sort(function (x, y) {
      return y.available - x.available || y.score - x.score || y.fitsPurpose - x.fitsPurpose;
    });
    return scored;
  }

  function initApothecaryQuiz() {
    var quizSection = document.getElementById("apothecary-quiz-section");
    if (!quizSection) return;

    var modal = document.getElementById("apothecary-quiz-modal");
    var openBtn = document.getElementById("open-apothecary-quiz-btn");
    var closeBtn = document.getElementById("close-apothecary-quiz-modal");

    function openQuizModal() {
      if (typeof modal.showModal === "function") {
        modal.showModal();
      } else {
        modal.setAttribute("open", "true");
      }
    }
    function closeQuizModal() {
      if (!modal) return;
      if (typeof modal.close === "function") modal.close();
      else modal.removeAttribute("open");
    }
    if (openBtn && modal) {
      openBtn.addEventListener("click", openQuizModal);
    }
    /* The link above the product grid. It is a real link to the quiz banner
       (30 phone screens down), which is what it stays without this script;
       with it, the quiz opens where the shopper already is. */
    var entryLink = document.getElementById("shop-quiz-entry-link");
    if (entryLink && modal) {
      entryLink.addEventListener("click", function (e) {
        if (e && typeof e.preventDefault === "function") e.preventDefault();
        openQuizModal();
      });
    }
    if (closeBtn && modal) {
      closeBtn.addEventListener("click", closeQuizModal);
    }
    if (modal) {
      modal.addEventListener("click", function (e) {
        if (e.target === modal) {
          if (typeof modal.close === "function") modal.close();
          else modal.removeAttribute("open");
        }
      });
    }

    var quizCfg = (window.YL_CONTENT && window.YL_CONTENT.quiz) || null;
    var quizQuestions = (quizCfg && (quizCfg.questions || quizCfg.steps)) || null;

    /* A recommendation that is only sold as a size/scent/blend must carry a
       variant or the Worker refuses the whole checkout (verify-B C-1): give
       the add button the product's first available option, the same default
       its own page pre-selects, in the attribute shape cart.js reads. */
    /* True when a single product has more than one option still on sale:
       the shopper has to choose, and does so on the result itself (see
       quizVariantPickerHTML). */
    function quizNeedsChoice(p) {
      if (!p || p.isBundle) return false;
      var opts = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
      return (
        opts.filter(function (o) {
          return o && !o.soldOut;
        }).length > 1
      );
    }

    function quizVariantAttrs(p) {
      var v = p && p.variants;
      if (!v || !Array.isArray(v.options) || !v.options.length) return "";
      var open = v.options.filter(function (o) {
        return o && !o.soldOut;
      });
      if (!open.length) return "";
      var optionsStr = open
        .map(function (o) {
          var d = Number(o.priceDelta) || 0;
          return o.label + "[" + (d >= 0 ? "+" : "-") + Math.abs(d).toFixed(2) + "]";
        })
        .join("|");
      return (
        ' data-item-custom1-name="' +
        attrEsc(v.name || "Option") +
        '" data-item-custom1-options="' +
        attrEsc(optionsStr) +
        '" data-item-custom1-value="' +
        attrEsc(open[0].label) +
        '"'
      );
    }
    var results = document.getElementById("quiz-results-container");
    var resetBtn = document.getElementById("start-apothecary-quiz-btn");

    /* One radio-group name per question, in screen order: screen N holds
       question N. With no questions in the CMS the three shipped names stand
       in, the same fallback the scorer below has. */
    var quizGroupNames =
      Array.isArray(quizQuestions) && quizQuestions.length
        ? quizQuestions.map(quizParamName)
        : ["quiz-vibe", "quiz-need", "quiz-intent"];

    function quizStepEls() {
      return Array.prototype.slice.call(quizSection.querySelectorAll(".quiz-step"));
    }

    /* The answer given to question `idx`, or null. No answer ships checked,
       so null really does mean "not answered yet". */
    function quizAnswer(idx) {
      var name = quizGroupNames[idx];
      if (!name) return null;
      var checked = quizSection.querySelector('input[name="' + cssAttrEsc(name) + '"]:checked');
      return checked ? checked.value : null;
    }

    function quizResultsShown() {
      return !!(results && results.style.display === "block");
    }

    /* Next / Find My Match appear once their question has an answer: they are
       the keyboard path, and the way forward for someone who came Back. Reset
       appears once there is an answer to throw away, and steps aside on the
       result, where "Take Quiz Again" is the same button. */
    function syncQuizControls() {
      var anyAnswer = false;
      quizStepEls().forEach(function (stepEl, idx) {
        var answered = quizAnswer(idx) !== null;
        if (answered) anyAnswer = true;
        var forward = stepEl.querySelector(".quiz-forward");
        if (forward) forward.hidden = !answered;
      });
      if (resetBtn) resetBtn.hidden = !anyAnswer || quizResultsShown();
    }

    /* Shows one question and moves focus to its heading, which is what tells
       a screen reader "Step 2 of 3: ..." (the options below are a radiogroup
       named by that same heading). */
    /* A tap on an answer moves the quiz on 220ms later, and the next screen
       arrives under the same finger: a double tap answered a question the
       shopper had never seen, and on the last question it landed on the
       result's "24 oz · $18" size and chose it for them. For a moment after
       a screen changes, pointer taps on an answer or on the result do
       nothing. Back, Next, Reset and Close are never held back, and neither
       is the keyboard (detail 0). */
    var QUIZ_SETTLE_MS = 350;
    var quizScreenShownAt = 0;
    function quizSettling() {
      return Date.now() - quizScreenShownAt < QUIZ_SETTLE_MS;
    }
    /* Capture phase: stops the tap before the size pill is checked and
       before the cart's own document listener sees an Add to Cart. */
    quizSection.addEventListener(
      "click",
      function (e) {
        if (!(e.detail > 0) || !quizSettling()) return;
        var hit = e.target && typeof e.target.closest === "function" ? e.target : null;
        if (!hit || !hit.closest(".quiz-option-card, #quiz-results-container")) return;
        if (typeof e.preventDefault === "function") e.preventDefault();
        if (typeof e.stopPropagation === "function") e.stopPropagation();
      },
      true
    );

    function showQuizStep(stepEl) {
      if (!stepEl) return;
      quizScreenShownAt = Date.now();
      quizStepEls().forEach(function (el) {
        el.style.display = el === stepEl ? "block" : "none";
      });
      var targetFocus = stepEl.querySelector("h3, legend, input[type='radio']");
      if (targetFocus) {
        if (targetFocus.tagName !== "INPUT") targetFocus.setAttribute("tabindex", "-1");
        try {
          targetFocus.focus();
        } catch {
          /* focus fallback */
        }
      }
      syncQuizControls();
    }

    /* On from an answered question: the next one, or the result after the
       last. Does nothing for a question with no answer. */
    function advanceQuizFrom(stepEl) {
      var steps = quizStepEls();
      var idx = steps.indexOf(stepEl);
      if (idx === -1 || quizAnswer(idx) === null) return;
      if (idx >= steps.length - 1) showQuizResults();
      else showQuizStep(steps[idx + 1]);
    }

    if (results) {
      results.addEventListener("click", function (e) {
        /* Added to the cart, or a link out of the result (the full page, a
           runner-up, a gift set further down this same page): the dialog must
           not stay sitting on top of where that leads. Closed here and now,
           before cart.js's document-level listener opens the drawer: a closing
           dialog hands focus back to whatever opened it, and when this waited
           50ms that happened AFTER the drawer had taken focus, leaving a
           keyboard user behind the open cart. */
        if (e.target.closest(".yl-add-item") || e.target.closest("a[href]")) {
          closeQuizModal();
          return;
        }
        /* Add to Cart before a size / scent / blend is chosen. The button is
           not a `.yl-add-item` yet (see quizVariantPickerHTML), so cart.js has
           ignored this click; say what is missing and go to it. */
        var pendingAdd = e.target.closest(".quiz-rec-add");
        if (pendingAdd) {
          var hint = results.querySelector(".quiz-rec-hint");
          var group = results.querySelector(".quiz-rec-variants");
          if (hint) hint.textContent = "Pick one above to add it to your cart.";
          if (group) {
            group.classList.add("is-missing");
            var firstOpen = group.querySelector("input[type='radio']:not(:disabled)");
            if (firstOpen) firstOpen.focus();
          }
        }
      });

      /* A size / scent / blend picked on the result. From here the button is
         the same `.yl-add-item` a product page's Add to Cart is: base price on
         the button, the chosen label beside it, and cart.js adds that option's
         price difference itself (writing base+delta here would apply it
         twice). */
      results.addEventListener("change", function (e) {
        var radio = e.target;
        if (!radio || !radio.matches || !radio.matches(".quiz-rec-variants input[type='radio']")) {
          return;
        }
        var addBtn = results.querySelector(".quiz-rec-add");
        if (!addBtn) return;
        addBtn.setAttribute("data-item-custom1-value", radio.value);
        addBtn.classList.add("yl-add-item");
        var price =
          (parseFloat(addBtn.getAttribute("data-item-price")) || 0) +
          (parseFloat(radio.getAttribute("data-delta")) || 0);
        var priceEl = results.querySelector(".quiz-rec-price");
        if (priceEl) priceEl.textContent = formatMoney(price);
        var pointsEl = results.querySelector(".pts-val");
        if (pointsEl) pointsEl.textContent = String(Math.floor(price * getLoyaltyConfig().rate));
        var hint = results.querySelector(".quiz-rec-hint");
        if (hint) hint.textContent = "";
        var group = results.querySelector(".quiz-rec-variants");
        if (group) group.classList.remove("is-missing");
      });
    }

    function resetQuiz() {
      clearTimeout(quizAdvanceTimer);
      /* Start over means the answers go too. They used to survive a reset,
         because "no answer" did not exist: the first option was always
         checked. */
      var radios = quizSection.querySelectorAll(".quiz-step input[type='radio']");
      for (var r = 0; r < radios.length; r++) radios[r].checked = false;
      if (results) {
        results.style.display = "none";
        results.innerHTML = "";
      }
      var steps = quizStepEls();
      if (steps.length) showQuizStep(steps[0]);
      else syncQuizControls();
    }

    if (resetBtn) {
      resetBtn.addEventListener("click", resetQuiz);
    }

    /* Tap an answer to move on. Only a real tap or mouse click does it
       (`detail` counts the presses, so it is 1 or more): the arrow keys and
       Space also fire `click` on a radio, as does the click a <label> passes
       on to its input, all with detail 0. Those choose an answer; moving
       through the options with the arrow keys must not throw a keyboard user
       onto the next question. The short wait lets the chosen card show its
       selected state before the screen changes. */
    var QUIZ_ADVANCE_MS = 220;
    var quizAdvanceTimer = null;
    quizSection.addEventListener("click", function (e) {
      if (!(e.detail > 0) || quizSettling()) return;
      var card = e.target.closest(".quiz-option-card");
      if (!card) return;
      var stepEl = card.closest(".quiz-step");
      clearTimeout(quizAdvanceTimer);
      quizAdvanceTimer = setTimeout(function () {
        advanceQuizFrom(stepEl);
      }, QUIZ_ADVANCE_MS);
    });

    /* Keyboard: arrows and Space choose (native radio behaviour) and reveal
       the Next button; Enter on an option chooses it and moves on. */
    quizSection.addEventListener("change", function (e) {
      if (e.target && e.target.matches && e.target.matches(".quiz-option-radio")) {
        syncQuizControls();
      }
    });
    quizSection.addEventListener("keydown", function (e) {
      if (e.key !== "Enter") return;
      var radio = e.target;
      if (!radio || !radio.matches || !radio.matches(".quiz-option-radio")) return;
      e.preventDefault();
      radio.checked = true;
      syncQuizControls();
      advanceQuizFrom(radio.closest(".quiz-step"));
    });

    // Dynamic Step Navigation (works for any number of steps)
    quizSection.addEventListener("click", function (e) {
      var nextBtn = e.target.closest(".quiz-next-step");
      if (nextBtn) {
        /* Not past a question nobody answered: the button is hidden until
           then, and this holds for a scripted click on it too. */
        var fromStep = nextBtn.closest(".quiz-step");
        var fromIdx = fromStep ? quizStepEls().indexOf(fromStep) : -1;
        if (fromIdx !== -1 && quizAnswer(fromIdx) === null) return;
        showQuizStep(document.getElementById("quiz-step-" + nextBtn.getAttribute("data-next")));
        return;
      }

      var prevBtn = e.target.closest(".quiz-prev-step");
      if (prevBtn) {
        // Back keeps every answer: the radios are the only state there is.
        showQuizStep(document.getElementById("quiz-step-" + prevBtn.getAttribute("data-prev")));
        return;
      }
    });

    /* The inline size / scent / blend picker of a result that has a choice to
       make: the product page's own radio pills, so it looks and behaves like
       the one the shopper will meet there. Sold-out options are shown and
       disabled, and NOTHING is pre-picked -- a size nobody chose used to go
       into the cart as the first one in the list (2026-12 audit) -- so the
       button beside it only becomes an add button once one is. */
    function quizVariantPickerHTML(p) {
      var v = p.variants;
      var hasPriceSpread = v.options.some(function (o) {
        return (Number(o && o.priceDelta) || 0) !== 0;
      });
      var pills = v.options
        .map(function (o, i) {
          var delta = Number(o.priceDelta) || 0;
          var id = "quizRecVariant" + i;
          return (
            '<label class="pdp-variant-option' +
            (o.soldOut ? " is-sold-out" : "") +
            '" for="' +
            id +
            '"><input type="radio" name="quizRecVariant" id="' +
            id +
            '" value="' +
            attrEsc(o.label) +
            '" data-delta="' +
            delta +
            '"' +
            (o.soldOut ? " disabled" : "") +
            "><span>" +
            attrEsc(o.label) +
            (o.soldOut
              ? " <small>sold out</small>"
              : hasPriceSpread
                ? ' <small class="pdp-variant-price">&middot; ' +
                  formatMoney(p.price + delta) +
                  "</small>"
                : "") +
            "</span></label>"
          );
        })
        .join("");
      return (
        '<fieldset class="pdp-variant-group quiz-rec-variants"><legend>' +
        attrEsc(v.name || "Option") +
        "</legend>" +
        pills +
        "</fieldset>"
      );
    }

    // Quiz Submission & Recommendation Calculation
    function showQuizResults() {
      quizScreenShownAt = Date.now();
      /* Every question answered, or back to the first one that is not. The
         scorer's "missing answer means the first option" fallback is for
         callers without a form; the shopper is never matched on an answer
         they did not give. */
      for (var u = 0; u < quizGroupNames.length; u++) {
        if (quizAnswer(u) === null) {
          showQuizStep(quizStepEls()[u]);
          return;
        }
      }

      var catalog = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
      var bundles = (window.YL_PRODUCTS && window.YL_PRODUCTS.bundles) || [];
      var allItems = catalog.concat(
        bundles.map(function (b) {
          return Object.assign({}, b, { isBundle: true });
        })
      );

      if (!allItems.length) return;

      var scored;
      if (Array.isArray(quizQuestions) && quizQuestions.length > 0) {
        var answers = quizQuestions.map(function (q, qIdx) {
          var checked = quizSection.querySelector(
            'input[name="' + cssAttrEsc(quizParamName(q, qIdx)) + '"]:checked'
          );
          return checked ? checked.value : null;
        });
        scored = rankQuizItems(quizQuestions, answers, allItems);
      } else {
        scored = allItems.map(function (item) {
          var score = 0;
          // Backward Compatibility Fallback Sets
          var vibe =
            (quizSection.querySelector('input[name="quiz-vibe"]:checked') || {}).value ||
            "gothic-calm";
          var need =
            (quizSection.querySelector('input[name="quiz-need"]:checked') || {}).value ||
            "hydration";
          var intent =
            (quizSection.querySelector('input[name="quiz-intent"]:checked') || {}).value ||
            "treat-myself";

          var gothicCalmSet = new Set([
            "sleep-salve",
            "lavender-soak",
            "bath-tea",
            "night-ritual-set"
          ]);
          var ritualRestSet = new Set([
            "shea-butter",
            "bath-tea",
            "cleansing-spray",
            "night-ritual-set"
          ]);
          var hexingEnergySet = new Set([
            "protection-keychain",
            "shimmer-oil",
            "porch-sweep-spray",
            "pride-set"
          ]);
          var dailySootheSet = new Set([
            "frankincense-salve",
            "miracle-balm",
            "hand-scrub",
            "bug-spray"
          ]);

          if (vibe === "gothic-calm" && gothicCalmSet.has(item.id)) score += 5;
          if (vibe === "ritual-rest" && ritualRestSet.has(item.id)) score += 5;
          if (vibe === "hexing-energy" && hexingEnergySet.has(item.id)) score += 5;
          if (vibe === "daily-soothe" && dailySootheSet.has(item.id)) score += 5;

          if (need === "hydration" && (item.category === "salves" || item.category === "body"))
            score += 4;
          if (need === "muscle-soak" && (item.category === "soaks" || item.id === "sleep-salve"))
            score += 4;
          if (need === "herbal-salve" && (item.category === "salves" || item.id === "bug-spray"))
            score += 4;
          if (
            need === "apparel-lifestyle" &&
            (item.category === "apparel" ||
              item.category === "potions" ||
              item.category === "ritual")
          )
            score += 4;

          if (
            intent === "gift-bestie" &&
            (item.isBundle ||
              item.id === "yallternative-gift-card" ||
              item.id === "protection-keychain")
          )
            score += 6;
          if (
            intent === "ritual-bath" &&
            (item.category === "soaks" || item.id === "bath-tea" || item.id === "cleansing-spray")
          )
            score += 5;
          if (intent === "treat-myself" && (item.id === "shimmer-oil" || item.featured)) score += 3;

          if (item.comingSoon || item.stock === 0) score -= 20;
          return { item: item, score: score, fitsPurpose: 0 };
        });
        // Stable, so equal scores keep catalogue order.
        scored.sort(function (x, y) {
          return y.score - x.score;
        });
      }
      var match = scored[0] ? scored[0].item : allItems[0];

      // Build human-readable rationale from actual option labels (never raw slugs).
      var selectedLabels = [];
      if (Array.isArray(quizQuestions) && quizQuestions.length > 0) {
        quizQuestions.forEach(function (q, qIdx) {
          var param = quizParamName(q, qIdx);
          var checked = quizSection.querySelector(
            'input[name="' + cssAttrEsc(param) + '"]:checked'
          );
          var val = checked ? checked.value : q.options && q.options[0] ? q.options[0].value : null;
          var opt =
            q.options &&
            q.options.find(function (o) {
              return o.value === val;
            });
          if (opt && opt.label) {
            selectedLabels.push(opt.label);
          }
        });
      }
      var rationale =
        selectedLabels.length > 0
          ? "Picked for your answers: " + selectedLabels.join(" / ") + "."
          : "Picked based on your answers.";

      var pMap = getProductMap();
      var quizItemImage = function (item) {
        var firstBundleProduct =
          item.isBundle && Array.isArray(item.productIds) && pMap.get(item.productIds[0]);
        return (
          item.image ||
          (item.images && item.images[0]) ||
          (firstBundleProduct && firstBundleProduct.image) ||
          "assets/img/logo.png"
        );
      };
      var itemImage = quizItemImage(match);
      /* A product has a page; a gift set lives in the sets section of this
         one. */
      var quizItemHref = function (item) {
        return rootAbsLink(item.isBundle ? "shop.html#gift-sets" : "products/" + item.id + ".html");
      };

      var getRecPrice = function (item) {
        if (typeof item.price === "number") return item.price;
        if (typeof item.bundlePrice === "number") return item.bundlePrice;
        if (typeof item.regularPrice === "number") return item.regularPrice;
        if (Array.isArray(item.productIds)) {
          var fullPrice = item.productIds.reduce(function (sum, id) {
            var p = pMap.get(id);
            return sum + (p ? p.originalPrice || p.price || 0 : 0);
          }, 0);
          return bundlePriceFor(item, fullPrice, 0);
        }
        return 0;
      };

      var recPrice = getRecPrice(match);
      if (typeof recPrice !== "number" || isNaN(recPrice)) {
        recPrice = 0;
      }

      var loyalty = getLoyaltyConfig();
      var quizPointsBadgeHTML = loyalty.enabled
        ? '  <div class="quiz-rec-points"><span class="alt-points-badge">' +
          attrEsc(loyalty.emoji) +
          ' Earn <span class="pts-val">' +
          Math.floor(recPrice * loyalty.rate) +
          "</span> " +
          attrEsc(loyalty.name) +
          "</span></div>"
        : "";

      quizStepEls().forEach(function (el) {
        el.style.display = "none";
      });

      if (results) {
        var isGiftCardMatch = match.id === "yallternative-gift-card";
        var bundleVariantMembers =
          match.isBundle && Array.isArray(match.productIds)
            ? match.productIds.filter(function (pid) {
                var mp = pMap.get(pid);
                return (
                  mp &&
                  mp.variants &&
                  Array.isArray(mp.variants.options) &&
                  mp.variants.options.length > 1
                );
              })
            : [];
        /* A product with more than one option still on sale: the shopper
           picks it here, on the result, instead of being sent away to the
           product page to do it. */
        var needsChoice = !isGiftCardMatch && quizNeedsChoice(match);
        var addAttrs =
          ' data-item-id="' +
          attrEsc(match.isBundle ? "bundle-" + match.id : match.id) +
          '" data-item-name="' +
          attrEsc(match.name) +
          '" data-item-price="' +
          recPrice.toFixed(2) +
          '" data-item-image="' +
          attrEsc(itemImage) +
          '" data-item-description="' +
          attrEsc(match.blurb || "") +
          '"' +
          (typeof match.stock === "number" && match.stock > 0
            ? ' data-item-max-quantity="' + match.stock + '"'
            : "");
        var recCtaHtml = isGiftCardMatch
          ? '  <a class="btn btn-primary btn-block" href="' +
            attrEsc(rootAbsLink("shop.html#gift-cards")) +
            '">Choose Gift Card Amount</a>'
          : bundleVariantMembers.length
            ? '  <a class="btn btn-primary btn-block" href="' +
              attrEsc(rootAbsLink("shop.html#gift-sets")) +
              '" data-i18n-tpl="tpl.chooseOptionsAdd" data-i18n-vars="' +
              i18nVarsAttr({ price: formatMoney(recPrice) }) +
              '">Choose Options &amp; Add (' +
              formatMoney(recPrice) +
              ")</a>"
            : needsChoice
              ? /* Not a `.yl-add-item` until an option is picked: the name and
                   the option list are on it, the chosen value is not. The
                   `change` listener on the results container completes it. */
                '  <button type="button" class="btn btn-primary btn-block quiz-rec-add"' +
                addAttrs +
                ' data-item-custom1-name="' +
                attrEsc(match.variants.name || "Option") +
                '" data-item-custom1-options="' +
                attrEsc(
                  match.variants.options
                    .filter(function (o) {
                      return o && !o.soldOut;
                    })
                    .map(function (o) {
                      var d = Number(o.priceDelta) || 0;
                      return o.label + "[" + (d >= 0 ? "+" : "-") + Math.abs(d).toFixed(2) + "]";
                    })
                    .join("|")
                ) +
                '" aria-describedby="quizRecHint">Add to Cart</button>' +
                '  <p class="quiz-rec-hint" id="quizRecHint" role="status"></p>'
              : '  <button type="button" class="btn btn-primary btn-block quiz-rec-add yl-add-item"' +
                addAttrs +
                quizVariantAttrs(match) +
                ">Add to Cart</button>";

        /* What the price line says before an option is picked: "From $14"
           when a cheaper size exists, the plain price otherwise. Picking one
           replaces it with that option's price. */
        var recFloor = match.isBundle || isGiftCardMatch ? null : pricePrefixFrom(match);
        var recPriceHtml =
          isGiftCardMatch || recFloor !== null
            ? priceFromHTML(recFloor !== null ? recFloor : recPrice)
            : formatMoney(recPrice);

        /* Two more that fit the same answers, for the shopper the first pick
           is not right for. Same ranking, next two down; never something that
           cannot be bought today, and never something no answer pointed at. */
        var runnersHtml = scored
          .filter(function (row) {
            return (
              row.item !== match && row.score > 0 && !row.item.comingSoon && row.item.stock !== 0
            );
          })
          .slice(0, 2)
          .map(function (row) {
            var it = row.item;
            var isCard = it.id === "yallternative-gift-card";
            var floor = it.isBundle || isCard ? null : pricePrefixFrom(it);
            return (
              '<li><a class="quiz-runner" href="' +
              attrEsc(quizItemHref(it)) +
              '">' +
              pictureHTML(
                { name: it.name, image: quizItemImage(it) },
                { single: true, alt: "", width: 56, height: 56 }
              ) +
              '<span class="quiz-runner-name">' +
              attrEsc(it.name) +
              '</span><span class="quiz-runner-price">' +
              (isCard || floor !== null
                ? priceFromHTML(floor !== null ? floor : getRecPrice(it))
                : formatMoney(getRecPrice(it))) +
              "</span></a></li>"
            );
          })
          .join("");

        results.innerHTML =
          '<div class="card quiz-recommended-card reveal">' +
          '  <span class="card-cat">Your Apothecary Match</span>' +
          '  <div class="quiz-rec-main">' +
          '    <div class="quiz-rec-media">' +
          pictureHTML(
            { name: match.name, image: itemImage },
            { single: true, alt: "", width: 160, height: 160, loading: "eager" }
          ) +
          "</div>" +
          '    <div class="quiz-rec-info">' +
          '      <h3 class="quiz-rec-name">' +
          (match.isBundle
            ? attrEsc(match.name)
            : '<a href="' + attrEsc(quizItemHref(match)) + '">' + attrEsc(match.name) + "</a>") +
          "</h3>" +
          '      <p class="quiz-rec-price">' +
          recPriceHtml +
          "</p>" +
          "    </div>" +
          "  </div>" +
          '  <p class="quiz-rec-blurb">' +
          attrEsc(match.blurb || "") +
          "</p>" +
          '  <p class="quiz-rec-rationale">' +
          attrEsc(rationale) +
          "</p>" +
          (needsChoice ? quizVariantPickerHTML(match) : "") +
          quizPointsBadgeHTML +
          recCtaHtml +
          '  <a class="quiz-rec-details" href="' +
          attrEsc(quizItemHref(match)) +
          '">' +
          "See full details" +
          "</a>" +
          (runnersHtml
            ? '  <div class="quiz-runners"><h4 class="quiz-runners-title">' +
              "Also a good fit" +
              '</h4><ul class="quiz-runners-list">' +
              runnersHtml +
              "</ul></div>"
            : "") +
          '  <button type="button" class="btn btn-link btn-sm quiz-retake-btn" id="quizRetakeBtn">Take Quiz Again</button>' +
          "</div>";

        results.style.display = "block";
        syncQuizControls();
        wireReveal(results);
        /* The match's name, not the "Your Apothecary Match" label above it
           (which "h3, .card-cat" found first, being first in the document). */
        var resHeading = results.querySelector("h3") || results.querySelector(".card-cat");
        if (resHeading) {
          resHeading.setAttribute("tabindex", "-1");
          try {
            resHeading.focus();
          } catch {
            /* focus fallback */
          }
        }
        /* Fires where the recommendation is actually painted, not where it is
           scored, so an abandoned quiz never counts. The catalogue id of what
           it recommended is the whole point -- it says which answers the quiz
           is really steering people toward. The answers themselves are not
           reported. */
        if (typeof window.plausible === "function") {
          window.plausible("Quiz Completed", {
            props: { result: (match && match.id) || "unknown" }
          });
        }

        var retakeBtn = document.getElementById("quizRetakeBtn");
        if (retakeBtn) retakeBtn.addEventListener("click", resetQuiz);
      }
    }

    quizSection.addEventListener("click", function (e) {
      if (e.target.closest("#quiz-submit-btn")) showQuizResults();
    });

    /* A reload can bring a checked radio back with it (form restoration);
       start the buttons from what is actually checked. */
    syncQuizControls();
  }
  if (siteFlagEnabled("enableApothecaryQuiz")) initApothecaryQuiz();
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
        typeof document.querySelector === "function"
          ? document.querySelector('script[src*="search-data.js"]')
          : null;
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

  /* Bilingual Spanish -> English apothecary search aliases (normalized via NFD
     diacritic stripping in tokenizeQuery). Runs strictly AFTER medicalQueryRoute
     strips any regulated disease/pest terms. */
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
    mosquitos: "bug spray",
    repelente: "bug spray",
    barba: "beard",
    camiseta: "tshirt shirt",
    playera: "tshirt shirt",
    regalo: "gift card",
    tarjeta: "gift card",
    eventos: "events",
    mercado: "events",
    envio: "shipping",
    devoluciones: "returns",
    incienso: "frankincense",
    proteccion: "protection",
    botella: "spell bottle",
    hechizo: "spell bottle",
    aceite: "shimmer oil",
    brillo: "shimmer oil",
    te: "tea",
    spray: "spray",
    rocio: "spray"
  };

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

  function expandTokensWithSynonyms(tokens, synonymsMap) {
    if (!tokens || !tokens.length) return [];
    var synMap = synonymsMap || getSearchIndex().synonyms || {};
    var canCache = !synonymsMap;
    var cacheKey = canCache ? tokens.join("\0") : null;
    if (canCache) {
      var hit = expandCache.get(cacheKey);
      if (hit !== undefined) return hit;
    }
    var expanded = new Set();
    var seedTokens = [];

    tokens.forEach(function (token) {
      var norm = normalizeSearchDiacritics(token).toLowerCase();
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

    seedTokens.forEach(function (token) {
      // 1. Direct key lookup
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

      // 2. Reverse variant match with whole-word boundary check & snake_case normalization
      Object.keys(synMap).forEach(function (key) {
        if (Array.isArray(synMap[key])) {
          var keyTokens = tokenizeQuery(key.replace(/_/g, " "));
          synMap[key].forEach(function (variant) {
            var varTokens = tokenizeQuery(variant);
            var isMatch = false;
            if (varTokens.length === 1) {
              isMatch = variant === token || varTokens[0] === token;
            } else if (varTokens.length > 1) {
              isMatch = varTokens.every(function (vt) {
                return seedTokens.includes(vt);
              });
            }
            if (isMatch) {
              keyTokens.forEach(function (t) {
                expanded.add(t);
              });
              varTokens.forEach(function (t) {
                expanded.add(t);
              });
              synMap[key].forEach(function (sibling) {
                tokenizeQuery(sibling).forEach(function (st) {
                  expanded.add(st);
                });
              });
            }
          });
        }
      });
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
  var searchResultCache = new Map();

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
    var queryTokens = tokenizeQuery(query);
    var expandedTokens = expandTokensWithSynonyms(queryTokens, index.synonyms);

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
    var modal = document.getElementById("global-search-modal");
    if (!modal) return;

    var input = document.getElementById("globalSearchInput");
    var clearBtn = document.getElementById("globalSearchClearBtn");
    var closeBtn = document.getElementById("globalSearchCloseBtn");
    var chipsSection = document.getElementById("globalSearchChipsSection");
    var resultsList = document.getElementById("globalSearchResultsList");
    var resultCount = document.getElementById("globalSearchResultCount");

    var lastFocusedElement = null;
    var debounceTimer = null;
    var selectedIndex = -1;
    var currentItems = [];
    var lastSuccessfulSearch = null;

    function openModal(initialQuery) {
      lastFocusedElement = document.activeElement;
      if (typeof modal.showModal === "function") {
        modal.showModal();
      } else {
        modal.setAttribute("open", "");
      }

      var triggers = document.querySelectorAll(
        "#globalSearchTrigger, [data-action='open-global-search']"
      );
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

      var triggers = document.querySelectorAll(
        "#globalSearchTrigger, [data-action='open-global-search']"
      );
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
          var priceStr =
            searchFrom === null ? formatMoney(prod.price) : "From " + formatMoney(searchFrom);
          /* The index carries inStock (false when sold out) and comingSoon;
             a product that is not on sale yet must never offer "+ Add" or
             claim to be in stock -- the PDP's notify-me button is the CTA. */
          var soldOut = prod.outOfStock === true || prod.inStock === false || prod.stock === 0;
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
          var liveSearchProd = (function () {
            var pm = getProductMap();
            return pm ? pm.get(prod.id) : null;
          })();
          var liveSoldOut =
            soldOut ||
            (liveSearchProd && (liveSearchProd.inStock === false || liveSearchProd.stock === 0));
          var liveStockCap =
            liveSearchProd && typeof liveSearchProd.stock === "number" && liveSearchProd.stock > 0
              ? liveSearchProd.stock
              : typeof prod.stock === "number" && prod.stock > 0
                ? prod.stock
                : null;
          if (comingSoon) {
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
          } else if (!liveSoldOut) {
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

      // Quick chip clicks (inside modal or empty state)
      var chip = e.target.closest(".search-chip");
      if (chip) {
        var query = chip.getAttribute("data-search-query") || chip.textContent.trim();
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
        var allFocusables = Array.from(
          modal.querySelectorAll(
            'input:not([disabled]):not([type="hidden"]), button:not([hidden]):not([disabled]), a[href], [tabindex]:not([disabled])'
          )
        );
        var focusables = allFocusables.filter(function (el) {
          if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return false;
          if (el.tabIndex < 0 || el.getAttribute("tabindex") === "-1") return false;
          if (el.closest("[hidden], [style*='display: none'], .is-hidden")) return false;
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
    });

    // Global keyboard shortcuts: Cmd+K / Ctrl+K and guarded /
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
        return;
      }

      if (e.key === "/") {
        var activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : "";
        var isEditable =
          document.activeElement &&
          (activeTag === "input" ||
            activeTag === "textarea" ||
            activeTag === "select" ||
            document.activeElement.isContentEditable);
        var anyDialogOpen = !!document.querySelector("dialog[open]");

        if (!isEditable && !anyDialogOpen) {
          e.preventDefault();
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
      var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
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
    var shopSection = document.getElementById("recently-viewed-section");
    var pdpSection = document.getElementById("pdpRecentlyViewedSection");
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
      (document.body && document.body.classList.contains("pdp-page")) ||
      !!document.querySelector(".pdp-layout");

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
        var titleEl = document.querySelector(".pdp-title") || document.querySelector("h1");
        var priceEl = document.querySelector(".pdp-price");
        var imgEl = document.querySelector(".pdp-main-image");
        var catEl = document.querySelector(".pdp-details .eyebrow");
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

    var total = typeof product.price === "number" ? product.price : 0;
    pairedItems.forEach(function (it) {
      total += typeof it.price === "number" ? it.price : 0;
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
       (red team, 2026-10-09). Each <input> sits inside its <label>, which
       labels it without an id, and initPdpRitualSection() finds the total,
       badge and button by class within the section it is given. */
    var itemsHtml =
      '<label class="pdp-ritual-item is-checked" data-product-id="' +
      attrEsc(product.id) +
      '">' +
      '<input type="checkbox" name="ritual_item_' +
      attrEsc(product.id) +
      '" class="pdp-ritual-checkbox" checked disabled aria-label="Include ' +
      attrEsc(product.name) +
      ' (Current product)" data-price="' +
      (typeof product.price === "number" ? product.price.toFixed(2) : "0.00") +
      '">' +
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
      '<div class="pdp-ritual-item-details">' +
      '<span class="pdp-ritual-item-tag">This Item</span>' +
      '<span class="pdp-ritual-item-name">' +
      attrEsc(product.name) +
      "</span>" +
      '<span class="pdp-ritual-item-price">' +
      formatMoney(product.price) +
      "</span>" +
      "</div>" +
      "</label>";

    pairedItems.forEach(function (p, idx) {
      itemsHtml +=
        '<span class="pdp-ritual-plus" aria-hidden="true">+</span>' +
        '<label class="pdp-ritual-item is-checked" data-product-id="' +
        attrEsc(p.id) +
        '">' +
        '<input type="checkbox" name="ritual_item_' +
        attrEsc(p.id) +
        '" class="pdp-ritual-checkbox" checked aria-label="Include ' +
        attrEsc(p.name) +
        '" data-price="' +
        (typeof p.price === "number" ? p.price.toFixed(2) : "0.00") +
        '">' +
        '<div class="pdp-ritual-item-thumb">' +
        pictureHTML(p, {
          single: true,
          alt: "",
          width: 44,
          height: 44,
          loading: "lazy"
        }) +
        "</div>" +
        '<div class="pdp-ritual-item-details">' +
        '<span class="pdp-ritual-item-tag">Pairing ' +
        (idx + 1) +
        "</span>" +
        '<span class="pdp-ritual-item-name">' +
        attrEsc(p.name) +
        "</span>" +
        '<span class="pdp-ritual-item-price">' +
        formatMoney(p.price) +
        "</span>" +
        "</div>" +
        "</label>";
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
  /* A cart line for a ritual/cross-sell add. Products sold only as a
     variant (size, scent, blend) used to land with no variant at all and the
     Worker refused the whole checkout ("Product not purchasable"). The line
     now carries the option the shopper is looking at (the checked radio on
     the product's own page) or, for a partner, its first available option at
     the base price -- the same default the product page pre-selects. */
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
    var thisItem = section ? section.querySelector(".pdp-ritual-checkbox[disabled]") : null;
    var thisRow = thisItem && thisItem.closest ? thisItem.closest(".pdp-ritual-item") : null;
    var current = thisRow ? thisRow.getAttribute("data-product-id") : null;
    var radio = document.querySelector('.pdp-variant-group input[type="radio"]:checked');
    if (radio && document.body.classList.contains("pdp-page") && current === product.id) {
      var radioLabel = radio.value;
      chosen = variants.options.find(function (o) {
        return o && o.label === radioLabel;
      });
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

  function initPdpRitualSection(containerEl) {
    if (typeof document === "undefined") return;
    var section = containerEl || document.getElementById("pdpRitualSection");
    if (!section) return;

    var checkboxes = section.querySelectorAll(".pdp-ritual-checkbox");
    var totalPriceEl =
      section.querySelector("#pdpRitualTotalPrice") ||
      section.querySelector(".pdp-ritual-total-price");
    var btnPriceEl = section.querySelector(".ritual-btn-price");
    var addBtn =
      section.querySelector("#pdpRitualAddBtn") || section.querySelector(".pdp-ritual-add-btn");
    var shippingBadge =
      section.querySelector("#pdpRitualShippingBadge") ||
      section.querySelector(".pdp-ritual-shipping-badge");

    function updateTotals() {
      var sum = 0;
      var count = 0;
      var totalAvailable = checkboxes.length;
      checkboxes.forEach(function (cb) {
        if (cb.checked) {
          sum += parseFloat(cb.getAttribute("data-price")) || 0;
          count++;
          var label = cb.closest(".pdp-ritual-item");
          if (label) label.classList.add("is-checked");
        } else {
          var labelUnchecked = cb.closest(".pdp-ritual-item");
          if (labelUnchecked) labelUnchecked.classList.remove("is-checked");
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

    /* Keep "This Item" in sync when the shopper switches PDP variant size so
       the ritual total & free-shipping badge match what Add All puts in cart. */
    var pdpVariantRadios = document.querySelectorAll('.pdp-variant-group input[type="radio"]');
    var thisCb = section.querySelector(".pdp-ritual-checkbox[disabled]");
    var thisRowEl = thisCb && thisCb.closest ? thisCb.closest(".pdp-ritual-item") : null;
    if (pdpVariantRadios.length && thisCb && thisRowEl) {
      var thisProdId = thisRowEl.getAttribute("data-product-id");
      var thisPriceEl = thisRowEl.querySelector(".pdp-ritual-item-price");
      pdpVariantRadios.forEach(function (r) {
        r.addEventListener("change", function () {
          if (!r.checked) return;
          var pMap = getProductMap();
          var liveP = pMap ? pMap.get(thisProdId) : null;
          if (!liveP || !liveP.variants || !Array.isArray(liveP.variants.options)) return;
          var opt = liveP.variants.options.find(function (o) {
            return o && o.label === r.value;
          });
          if (!opt) return;
          var nextPrice = Math.max(0, (Number(liveP.price) || 0) + (Number(opt.priceDelta) || 0));
          thisCb.setAttribute("data-price", nextPrice.toFixed(2));
          if (thisPriceEl) thisPriceEl.textContent = formatMoney(nextPrice);
          updateTotals();
        });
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
    var stickyBar = document.getElementById("pdpStickyBar");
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
        document.documentElement.style.scrollPaddingBottom = "";
        document.documentElement.style.removeProperty("--pdp-sticky-h");
        return;
      }
      document.body.style.paddingBottom = h + 12 + "px";
      document.documentElement.style.scrollPaddingBottom = h + 24 + "px";
      /* For whatever else is pinned to the bottom edge (styles.css lifts the
         compare tray and the update toast by this much while the bar shows). */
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
    function findPrimaryCta() {
      return (
        document.querySelector(".pdp-actions .pdp-cta-btn") ||
        document.querySelector(".pdp-actions") ||
        document.querySelector(".pdp-cta-btn") ||
        document.querySelector(".pdp-details")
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

    function stickyHeaderBottom() {
      var header = document.querySelector(".site-header");
      if (!header || !header.getBoundingClientRect) return 0;
      var cs = typeof getComputedStyle === "function" ? getComputedStyle(header) : null;
      if (cs && cs.position !== "sticky" && cs.position !== "fixed") return 0;
      /* Its bottom edge once STUCK, not where it is at load: on a phone the
         announcement bar above it scrolls away, so the rect at load is 38px
         lower and the sticky bar came in while the real button was still in
         full view. Sticky inset plus height is the same in both states (see
         syncBarTop on the shop). */
      if (!cs) return Math.max(0, Math.round(header.getBoundingClientRect().bottom));
      var stuckTop = parseFloat(cs.top) || 0;
      var height = header.offsetHeight || header.getBoundingClientRect().height || 0;
      return Math.max(0, Math.round(stuckTop + height));
    }

    function observePrimaryCta() {
      if (!primaryCta || typeof IntersectionObserver === "undefined") return;
      var headerBottom = stickyHeaderBottom();
      if (ctaObserver && headerBottom === observedHeaderBottom) return;
      if (ctaObserver) ctaObserver.disconnect();
      observedHeaderBottom = headerBottom;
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
            var ctaOnScreen = entry.isIntersecting && entry.intersectionRatio >= 0.6;
            setStickyVisible(isMobile && !ctaOnScreen);
          });
          if (replaced) {
            primaryCta = findPrimaryCta();
            observedHeaderBottom = -1;
            observePrimaryCta();
          }
        },
        { threshold: [0, 0.6], rootMargin: "-" + headerBottom + "px 0px 0px 0px" }
      );
      ctaObserver.observe(primaryCta);
    }
    observePrimaryCta();

    window.addEventListener(
      "resize",
      function () {
        syncStickyReserve();
        /* The header is a different height either side of its breakpoint. */
        observePrimaryCta();
      },
      { passive: true }
    );

    var stickySelect = stickyBar.querySelector(".pdp-sticky-variant-select");
    /* The page's own picker is a radio group (buttons beat a <select> for
       size/scent on a phone); older markup used a <select>. Both sync. */
    var mainSelect = document.querySelector(".pdp-details .variant-select");
    var mainGroup = document.querySelector(".pdp-details .pdp-variant-group");
    var variantCurrent = document.getElementById("pdpVariantCurrent");
    var stickyPrice = stickyBar.querySelector(".pdp-sticky-price");
    var mainPrice =
      document.querySelector(".pdp-details .pdp-price") ||
      document.querySelector(".pdp-price-row .price");
    var stickyAddBtn = stickyBar.querySelector(".pdp-sticky-add-btn");
    var mainAddBtn =
      document.querySelector(".pdp-details .yl-add-item") ||
      document.querySelector(".pdp-actions .yl-add-item");

    function syncVariant(selectedOpt, selectEl, targetSelect) {
      if (!selectedOpt) return;
      var val = selectedOpt.value;
      var delta = parseFloat(selectedOpt.getAttribute("data-delta")) || 0;
      var basePrice = parseFloat(selectEl.getAttribute("data-base-price")) || 0;
      var newPrice = basePrice + delta;
      var formattedPrice = formatMoney(newPrice);

      if (targetSelect && targetSelect.value !== val) {
        targetSelect.value = val;
      }
      if (mainGroup) {
        var radios = mainGroup.querySelectorAll('input[type="radio"]');
        radios.forEach(function (r) {
          if (r.value === val && !r.checked) r.checked = true;
        });
        if (variantCurrent) variantCurrent.textContent = ": " + val;
      }
      if (stickyPrice) stickyPrice.textContent = formattedPrice;
      if (mainPrice) {
        /* .pdp-price-value, not [itemprop="price"]: the PDP's competing
           microdata Product entity is gone (audit C, finding L5) and this
           span is now just the number, with the "$" as its sibling text. */
        var priceVal = mainPrice.querySelector(".pdp-price-value");
        if (priceVal) {
          /* The "$" is the span's sibling text, so write just the digits. */
          priceVal.textContent = formatMoney(newPrice).slice(1);
        } else {
          mainPrice.textContent = formattedPrice;
        }
      }
      /* The add buttons carry the BASE price plus the chosen label; cart.js
         looks the label up in data-item-custom1-options and adds its delta
         (the same path the shop cards use). Writing base+delta here as well
         applied the delta twice: 1oz (-$6) showed $13.99 on the bar and
         landed in the cart at $7.99. */
      if (stickyAddBtn && stickyAddBtn.classList.contains("yl-add-item")) {
        stickyAddBtn.setAttribute("data-item-custom1-value", val);
        stickyAddBtn.setAttribute("data-item-price", basePrice.toFixed(2));
      }
      if (mainAddBtn && mainAddBtn.classList.contains("yl-add-item")) {
        mainAddBtn.setAttribute("data-item-custom1-value", val);
        mainAddBtn.setAttribute("data-item-price", basePrice.toFixed(2));
      }
      document
        .querySelectorAll(".pdp-details .yl-buy-now, .pdp-actions .yl-buy-now")
        .forEach(function (buyBtn) {
          buyBtn.setAttribute("data-item-custom1-value", val);
          buyBtn.setAttribute("data-item-price", basePrice.toFixed(2));
        });
      var optImg = selectedOpt.getAttribute ? selectedOpt.getAttribute("data-image") : "";
      if (optImg) {
        var mainImgEl = document.getElementById("pdpMainImage");
        if (mainImgEl) mainImgEl.src = optImg;
      }
      syncPdpVariantUrl(val);
      if (pdpStockRefresh) pdpStockRefresh();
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
    var stickyPdpBar = document.getElementById("pdpStickyBar");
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
      if (document.querySelector(".nav-links.open, .wish-drawer.open, dialog[open]")) return true;
      if (document.querySelector('.yl-cart-drawer[data-open="true"]')) return true;
      try {
        if (document.querySelector(".yl-cart-drawer:popover-open")) return true;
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
      if (!opt || opt.disabled || opt.soldOut) continue;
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

  function initPdpVariantDeepLink() {
    if (typeof document === "undefined" || typeof window === "undefined") return false;
    var mainGroup = document.querySelector(".pdp-details .pdp-variant-group");
    var mainSelect = document.querySelector(".pdp-details .variant-select");
    var variantButtons = Array.prototype.slice.call(
      document.querySelectorAll(".pdp-details [data-variant-value]")
    );
    var mainPrice =
      document.querySelector(".pdp-details .pdp-price") ||
      document.querySelector(".pdp-price-row .price");
    var mainAddBtn =
      document.getElementById("pdpAddToCart") ||
      document.querySelector(".pdp-details .yl-add-item");
    var variantCurrent = document.getElementById("pdpVariantCurrent");
    var stickySelect = document.querySelector("#pdpStickyBar .pdp-sticky-variant-select");
    var stickyAddBtn = document.querySelector("#pdpStickyBar .pdp-sticky-add-btn");
    var stickyPrice = document.querySelector("#pdpStickyBar .pdp-sticky-price");

    function applyChosenVariant(val, delta, basePrice, optImg, updateUrl) {
      var newPrice = basePrice + delta;
      var formattedPrice = formatMoney(newPrice);
      if (variantCurrent) variantCurrent.textContent = ": " + val;
      if (mainPrice) {
        var priceVal = mainPrice.querySelector(".pdp-price-value");
        if (priceVal) priceVal.textContent = formattedPrice.slice(1);
        else mainPrice.textContent = formattedPrice;
      }
      if (stickyPrice) stickyPrice.textContent = formattedPrice;
      if (stickySelect && stickySelect.value !== val) stickySelect.value = val;
      if (mainAddBtn) {
        mainAddBtn.setAttribute("data-item-custom1-value", val);
        if (basePrice > 0) mainAddBtn.setAttribute("data-item-price", basePrice.toFixed(2));
      }
      if (stickyAddBtn) {
        stickyAddBtn.setAttribute("data-item-custom1-value", val);
        if (basePrice > 0) stickyAddBtn.setAttribute("data-item-price", basePrice.toFixed(2));
      }
      document
        .querySelectorAll(".pdp-details .yl-buy-now, .pdp-actions .yl-buy-now")
        .forEach(function (buyBtn) {
          buyBtn.setAttribute("data-item-custom1-value", val);
          if (basePrice > 0) buyBtn.setAttribute("data-item-price", basePrice.toFixed(2));
        });
      if (optImg) {
        var mainImgEl = document.getElementById("pdpMainImage");
        if (mainImgEl) mainImgEl.src = optImg;
      }
      if (updateUrl) syncPdpVariantUrl(val);
    }

    /* Even if a PDP lacks #pdpStickyBar, variant changes still update price, CTA, and ?variant=. */
    if (!document.getElementById("pdpStickyBar")) {
      if (mainGroup) {
        mainGroup.addEventListener("change", function (e) {
          var r = e.target;
          if (!r || r.type !== "radio" || !r.checked) return;
          var base = parseFloat(mainGroup.getAttribute("data-base-price")) || 0;
          var delta = parseFloat(r.getAttribute("data-delta")) || 0;
          applyChosenVariant(r.value, delta, base, r.getAttribute("data-image") || "", true);
        });
      }
      if (mainSelect) {
        mainSelect.addEventListener("change", function () {
          var opt = mainSelect.options[mainSelect.selectedIndex];
          if (!opt) return;
          var base = parseFloat(mainSelect.getAttribute("data-base-price")) || 0;
          var delta = parseFloat(opt.getAttribute("data-delta")) || 0;
          applyChosenVariant(opt.value, delta, base, opt.getAttribute("data-image") || "", true);
        });
      }
    }

    var rawParam = "";
    try {
      rawParam = new URLSearchParams(window.location.search || "").get("variant") || "";
    } catch {
      rawParam = "";
    }
    if (!rawParam) return false;

    if (mainGroup) {
      var radios = Array.prototype.slice.call(mainGroup.querySelectorAll('input[type="radio"]'));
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
          false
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
      var opts = Array.prototype.slice.call(mainSelect.options);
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
          false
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
          '    <button type="button" class="yl-compare-remove-btn" data-compare-remove="' +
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
    var compareModal = null;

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
      document.querySelectorAll(".card-compare-btn").forEach(function (btn) {
        var id = btn.getAttribute("data-compare-id") || btn.getAttribute("data-id");
        var active = ids.indexOf(id) !== -1;
        btn.classList.toggle("is-comparing", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
        var span = btn.querySelector("span");
        if (span) span.textContent = active ? "Comparing" : "Compare";
      });
    }

    function ensureCompareBar() {
      if (compareBar) return compareBar;
      compareBar = document.createElement("div");
      compareBar.className = "yl-compare-bar";
      compareBar.id = "ylCompareBar";
      compareBar.setAttribute("role", "region");
      compareBar.setAttribute("aria-label", "Product comparison tray");
      compareBar.hidden = true;
      document.body.appendChild(compareBar);

      compareBar.addEventListener("click", function (e) {
        if (e.target.closest(".yl-compare-open-btn")) {
          openCompareModal();
          return;
        }
        if (e.target.closest(".yl-compare-clear-btn")) {
          clearCompareIds();
          syncCompareUI();
        }
      });
      return compareBar;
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
        '    <button type="button" class="modal-close yl-compare-close-btn" aria-label="Close comparison">&times;</button>' +
        "  </div>" +
        '  <div class="yl-compare-modal-body" id="ylCompareModalBody"></div>' +
        "</div>";
      document.body.appendChild(compareModal);

      compareModal.addEventListener("click", function (e) {
        if (e.target === compareModal || e.target.closest(".yl-compare-close-btn")) {
          if (typeof compareModal.close === "function") compareModal.close();
          else compareModal.removeAttribute("open");
          return;
        }
        var removeBtn = e.target.closest("[data-compare-remove]");
        if (removeBtn) {
          toggleCompareId(removeBtn.getAttribute("data-compare-remove"));
          syncCompareUI();
          var remaining = resolveCompareProducts();
          if (remaining.length < 2) {
            if (typeof compareModal.close === "function") compareModal.close();
            else compareModal.removeAttribute("open");
          } else {
            var body = compareModal.querySelector("#ylCompareModalBody");
            if (body) body.innerHTML = renderCompareTableHtml(remaining);
          }
        }
      });
      return compareModal;
    }

    function openCompareModal() {
      var products = resolveCompareProducts();
      if (products.length < 2) return;
      var modal = ensureCompareModal();
      var body = modal.querySelector("#ylCompareModalBody");
      if (body) body.innerHTML = renderCompareTableHtml(products);
      if (typeof modal.showModal === "function") modal.showModal();
      else modal.setAttribute("open", "");
    }

    function syncCompareUI() {
      syncCompareButtons();
      var ids = getCompareIds();
      if (ids.length < 2) {
        if (compareBar) compareBar.hidden = true;
        return;
      }
      var bar = ensureCompareBar();
      bar.hidden = false;
      bar.innerHTML =
        '<span class="yl-compare-bar-summary">Compare (' +
        ids.length +
        "/" +
        COMPARE_MAX +
        ")</span>" +
        '<div class="yl-compare-bar-actions">' +
        '  <button type="button" class="btn btn-primary btn-sm yl-compare-open-btn">Compare (' +
        ids.length +
        "/" +
        COMPARE_MAX +
        ")</button>" +
        '  <button type="button" class="btn btn-outline btn-sm yl-compare-clear-btn">Clear</button>' +
        "</div>";
    }

    document.addEventListener("click", function (e) {
      var btn = e.target && e.target.closest ? e.target.closest(".card-compare-btn") : null;
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      var id = btn.getAttribute("data-compare-id") || btn.getAttribute("data-id");
      if (!id) return;
      toggleCompareId(id);
      syncCompareUI();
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
    var layout = document.querySelector(".pdp-layout");
    if (!layout) return;

    // Quantity stepper -> the add button's data-item-quantity (cart.js reads it).
    var qtyInput = document.getElementById("pdpQty");
    var addBtn = document.getElementById("pdpAddToCart");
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
      document.querySelectorAll(".pdp-qty-btn[data-qty-step]").forEach(function (btn) {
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
    var sizeGuideLink = document.querySelector(".pdp-size-guide-link");
    if (sizeGuideLink) {
      sizeGuideLink.addEventListener("click", function (e) {
        var targetId = (sizeGuideLink.getAttribute("href") || "").replace(/^#/, "");
        var target = targetId ? document.getElementById(targetId) : null;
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
    var gallery = document.querySelector(".pdp-gallery");
    var mainImg = document.getElementById("pdpMainImage");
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
            var alt = idx > 0 ? product.name + ", photo " + (idx + 1) : product.name;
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
      var openBtn = document.getElementById("pdpGalleryOpen");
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
          var current = (document.getElementById("pdpMainImage") || {}).currentSrc || all[0];
          var activeThumb = gallery.querySelector(".pdp-thumb.is-active");
          var chosen = activeThumb ? activeThumb.getAttribute("data-image") : all[0];
          if (typeof window.openLightbox === "function" && all.length) {
            window.openLightbox(all, chosen || current, productId);
          }
        });
      }
    }

    // Delivery promise, the same one the shop cards and cart drawer make.
    var dispatch = document.getElementById("pdpDispatch");
    var pdpProduct = getProductMap().get(
      (document.querySelector(".pdp-gallery") || {}).getAttribute
        ? document.querySelector(".pdp-gallery").getAttribute("data-product-id")
        : ""
    );
    if (dispatch && pdpProduct) {
      dispatch.innerHTML = getDispatchBadgeHTML(pdpProduct);
    }
  }
  initPdpPage();

  /* The PDP's live count: the page's own product, found by its add button. */
  (function () {
    if (typeof document === "undefined" || !document.querySelector(".pdp-layout")) return;
    var addBtn = document.getElementById("pdpAddToCart");
    var pdpId = addBtn && addBtn.getAttribute("data-item-id");
    var products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
    if (!pdpId || !products.length) return;
    fetchLiveInventory(products, function () {
      applyLiveStockToPdp(getProductMap().get(pdpId));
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
     data -- and the eight NON-English dictionaries are fetched on demand by
     translator.js itself (assets/js/locales/<code>.js). That removes most of
     the size half of the race, but the ordering still matters: the core
     creates window.YL_LOCALES and carries the protected terms, and
     translator.js reads both.

     ENGLISH IS NOT ON DEMAND, and this is the one that bites. en.js is not
     merely the index the matcher looks strings up in -- it is where the
     `tpl.*` TEMPLATES live, and cart.js and main.js render those on an
     English page: t("tpl.milestoneFirst", ...) with no dictionary loaded
     returns the KEY, so an English shopper saw the literal text
     "tpl.milestoneFirst" in the cart drawer. Caught by
     challenger-m2-cart-ux.browser.test.js on 2026-09-04, before it shipped.
     So en.js loads here, in order, always. Three files at ~41KB total against
     the 234KB single bundle this replaced -- and 8 dictionaries that a
     visitor only pays for in the language they actually read.

     Setting .async = false is the documented way to opt a dynamically inserted
     script back into ordered execution: the two are appended in dependency
     order below (dictionaries first, engine second) and now execute in that
     order. translator.js additionally re-runs init() if YL_LOCALES turns up
     late, so a page that loads these some other way still recovers. */
  (function () {
    if (typeof document === "undefined") return;
    if (!window.YL_LOCALES && !document.querySelector('script[src*="locales-data.js"]')) {
      var sLoc = document.createElement("script");
      sLoc.src = "/assets/js/locales-data.js?v=2.0";
      sLoc.async = false;
      sLoc.defer = true;
      document.body.appendChild(sLoc);
    }
    if (!document.querySelector('script[src*="/locales/en.js"]')) {
      var sEn = document.createElement("script");
      sEn.src = "/assets/js/locales/en.js?v=2.0";
      sEn.async = false;
      sEn.defer = true;
      document.body.appendChild(sEn);
    }
    if (!window.YL_TRANSLATOR && !document.querySelector('script[src*="translator.js"]')) {
      var s = document.createElement("script");
      s.src = "/assets/js/translator.js?v=2.0";
      s.async = false;
      s.defer = true;
      document.body.appendChild(s);
    }
  })();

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
      rankQuizItems: rankQuizItems,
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
      currentTheme: currentTheme,
      renderWishDrawer: renderWishDrawer,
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
      formatReviewDate: formatReviewDate,
      filterReviews: filterReviews,
      renderReviewCardHtml: renderReviewCardHtml,
      reviewDistributionHTML: reviewDistributionHTML,
      ratingHTML: ratingHTML,
      parseOrderStatusQuery: parseOrderStatusQuery,
      maskEmail: maskEmail,
      initOrderStatusPage: initOrderStatusPage,
      initOrderStatusModal: initOrderStatusModal,
      orderStatusFallbackHTML: orderStatusFallbackHTML,
      ORDER_STATUS_ENDPOINT: ORDER_STATUS_ENDPOINT,
      isStripeSessionId: isStripeSessionId,
      isLookupEmail: isLookupEmail,
      validateOrderLookup: validateOrderLookup,
      orderStatusPlainWords: orderStatusPlainWords,
      orderStatusNextStep: orderStatusNextStep,
      formatOrderAmount: formatOrderAmount,
      formatOrderPlacedAt: formatOrderPlacedAt,
      renderOrderStatusResult: renderOrderStatusResult,
      orderStatusLookupRequest: orderStatusLookupRequest,
      runOrderStatusLookup: runOrderStatusLookup,
      siteFlagEnabled: siteFlagEnabled,
      searchGlobal: searchGlobal,
      medicalQueryRoute: medicalQueryRoute,
      medicalNoteHtml: medicalNoteHtml,
      MEDICAL_NOTE_LEDE: MEDICAL_NOTE_LEDE,
      tokenizeQuery: tokenizeQuery,
      normalizeSearchDiacritics: normalizeSearchDiacritics,
      damerauLevenshtein: damerauLevenshtein,
      SPANISH_SEARCH_ALIASES: SPANISH_SEARCH_ALIASES,
      ensureSearchIndexLoaded: ensureSearchIndexLoaded,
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
      shouldFetchLiveSocialFeed: shouldFetchLiveSocialFeed,
      renderUgcFeed: renderUgcFeed,
      initApothecaryQuiz: initApothecaryQuiz,
      analyticsBeforeSend: analyticsBeforeSend,
      analyticsAllowedQuery: analyticsAllowedQuery,
      _resetState: function () {
        wishCache = null;
        wishSet = null;
        cachedTheme = null;
        productMapCache = null;
        searchIndexCache = null;
        recentlyViewedCache = null;
        if (tokenQueryCache) tokenQueryCache.clear();
        if (expandCache) expandCache.clear();
        if (searchResultCache) searchResultCache.clear();
      }
    };
  }
})();
