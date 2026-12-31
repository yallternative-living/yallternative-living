/**
 * @fileoverview Zero-dependency storefront telemetry, client error reporting, and
 * lazy invisible Cloudflare Turnstile loader for Y'allternative Living.
 *
 * - Captures Core Web Vitals (LCP + subparts, INP + LoAF, CLS, FCP, TTFB, bfcache)
 *   in Chromium and Safari 26.2+ WebKit via guarded PerformanceObserver APIs and
 *   reports once to Umami on hidden/pagehide.
 * - Reports deduplicated, PII-scrubbed runtime JS errors (max 5/session) to
 *   /api/client-report on production hosts only.
 * - Lazily loads Cloudflare Turnstile only when site.turnstileSiteKey is set and
 *   a shopper focuses a protected form.
 */
/* global module */
(function (root) {
  "use strict";

  var PROD_HOSTS = ["yallternativeliving.com", "www.yallternativeliving.com"];
  var REPORT_URL = "/api/client-report";
  var TURNSTILE_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  var TURNSTILE_FORM_SELECTOR =
    ".contact-form, .review-form, #restock-alert-modal, #restockAlertForm, #eventsMarketAlertForm, #ordersRequestForm, .yl-cart-loyalty-vault";
  var MAX_ERROR_REPORTS = 5;
  /* Set by an active Turnstile loader: mounts the widget into a form. */
  var mountTurnstileInto = null;

  var CWV_THRESHOLDS = {
    LCP: [2500, 4000],
    INP: [200, 500],
    CLS: [0.1, 0.25],
    FCP: [1800, 3000],
    TTFB: [800, 1800]
  };

  /**
   * Checks whether the current host is a production hostname.
   * @param {string=} hostname Optional hostname override.
   * @return {boolean}
   */
  function isProductionHost(hostname) {
    var h = hostname;
    if (h === undefined) {
      try {
        h = (root && root.location && root.location.hostname) || "";
      } catch {
        h = "";
      }
    }
    return PROD_HOSTS.indexOf(String(h || "").toLowerCase()) !== -1;
  }

  /**
   * Determines whether beacons/analytics reporting should run in this environment.
   * Inert on localhost/127.0.0.1 and under webdriver unless explicitly enabled for tests.
   * @param {Object=} env Optional environment overrides for testing.
   * @return {boolean}
   */
  function isReportingAllowed(env) {
    var win = env && env.window ? env.window : root;
    var nav =
      env && env.navigator !== undefined
        ? env.navigator
        : typeof navigator !== "undefined"
          ? navigator
          : null;
    if (win && win.__YL_TELEMETRY_TEST__) return true;
    if (nav && nav.webdriver) return false;
    var host =
      env && env.hostname !== undefined
        ? env.hostname
        : win && win.location
          ? win.location.hostname
          : undefined;
    return isProductionHost(host);
  }

  /**
   * Scrubs emails, query strings, JWTs, Stripe IDs, and bearer tokens from text.
   * @param {*} raw Input string or value.
   * @param {number=} maxLen Maximum output length (default 240).
   * @return {string}
   */
  function scrubPii(raw, maxLen) {
    var limit = typeof maxLen === "number" && maxLen > 0 ? maxLen : 240;
    var s = String(raw == null ? "" : raw);
    if (!s) return "";
    s = s
      .replace(/(https?:\/\/)[^\s/@]+@/gi, "$1")
      .replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/gi, "$1")
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[redacted-email]")
      .replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, "Bearer [redacted]")
      .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, "[redacted-jwt]")
      .replace(
        /\b(cs|pi|ch|cus|sub|seti|pm|price|prod|sk|pk)_[A-Za-z0-9_]{6,}/g,
        "[redacted-token]"
      )
      .replace(
        /([?&](?:token|key|secret|email|session_id|code|auth|ref|cart|order|gift_receipt)=)[^&\s#]+/gi,
        "$1[redacted]"
      );
    if (s.length > limit) s = s.slice(0, limit);
    return s;
  }

  /**
   * Strips query parameters, hashes, and credentials from a URL string.
   * @param {*} rawUrl Source URL.
   * @param {number=} maxLen Maximum length (default 160).
   * @return {string}
   */
  function scrubUrl(rawUrl, maxLen) {
    var limit = typeof maxLen === "number" && maxLen > 0 ? maxLen : 160;
    var s = String(rawUrl == null ? "" : rawUrl).trim();
    if (!s) return "";
    var hashIdx = s.indexOf("#");
    if (hashIdx !== -1) s = s.slice(0, hashIdx);
    var queryIdx = s.indexOf("?");
    if (queryIdx !== -1) s = s.slice(0, queryIdx);
    return scrubPii(s, limit);
  }

  /**
   * Builds a compact, non-PII CSS selector for a DOM node.
   * @param {?Element} el Target DOM element.
   * @return {string}
   */
  function selectorFor(el) {
    if (!el || typeof el !== "object") return "";
    try {
      var tag = el.tagName ? String(el.tagName).toLowerCase() : "";
      if (!tag) return "";
      if (el.id && typeof el.id === "string") {
        return (tag + "#" + el.id.replace(/[^A-Za-z0-9_-]/g, "")).slice(0, 60);
      }
      var cls = "";
      if (typeof el.className === "string" && el.className.trim()) {
        cls = el.className
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map(function (c) {
            return "." + c.replace(/[^A-Za-z0-9_-]/g, "");
          })
          .join("");
      }
      return (tag + cls).slice(0, 60);
    } catch {
      return "";
    }
  }

  /**
   * Rates a Core Web Vital metric according to standard thresholds.
   * @param {string} name Metric name (LCP, INP, CLS, FCP, TTFB).
   * @param {number} value Measured metric value.
   * @return {string} 'good', 'needs-improvement', or 'poor'.
   */
  function rateMetric(name, value) {
    var bounds = CWV_THRESHOLDS[String(name || "").toUpperCase()];
    if (!bounds || typeof value !== "number" || !isFinite(value) || value < 0) return "good";
    if (value <= bounds[0]) return "good";
    if (value <= bounds[1]) return "needs-improvement";
    return "poor";
  }

  /**
   * Computes the worst overall rating across available CWV metrics.
   * @param {!Object} metrics Collected metrics object.
   * @return {string}
   */
  function overallRating(metrics) {
    var rank = { good: 0, "needs-improvement": 1, poor: 2 };
    var worst = "good";
    var checks = [
      ["LCP", metrics.lcp],
      ["INP", metrics.inp],
      ["CLS", metrics.cls],
      ["FCP", metrics.fcp],
      ["TTFB", metrics.ttfb]
    ];
    for (var i = 0; i < checks.length; i++) {
      var val = checks[i][1];
      if (typeof val === "number" && isFinite(val)) {
        var r = rateMetric(checks[i][0], val);
        if (rank[r] > rank[worst]) worst = r;
      }
    }
    return worst;
  }

  /**
   * Computes LCP subparts (TTFB, resource load delay, element render delay).
   * @param {?Object} lcpEntry LargestContentfulPaint entry.
   * @param {?Object} navEntry PerformanceNavigationTiming entry.
   * @param {Array<Object>=} resourceEntries PerformanceResourceTiming list.
   * @return {{ttfb: number, resourceLoadDelay: number, elementRenderDelay: number}}
   */
  function computeLcpSubparts(lcpEntry, navEntry, resourceEntries) {
    var start = lcpEntry && isFinite(lcpEntry.startTime) ? Math.max(0, lcpEntry.startTime) : 0;
    var ttfb =
      navEntry && isFinite(navEntry.responseStart) ? Math.max(0, navEntry.responseStart) : 0;
    var resEntry = null;
    if (lcpEntry && lcpEntry.url && Array.isArray(resourceEntries)) {
      for (var i = 0; i < resourceEntries.length; i++) {
        if (resourceEntries[i] && resourceEntries[i].name === lcpEntry.url) {
          resEntry = resourceEntries[i];
          break;
        }
      }
    }
    if (resEntry && isFinite(resEntry.startTime) && isFinite(resEntry.responseEnd)) {
      var loadDelay = Math.max(0, resEntry.startTime - ttfb);
      var renderDelay = Math.max(0, start - resEntry.responseEnd);
      return {
        ttfb: Math.round(ttfb),
        resourceLoadDelay: Math.round(loadDelay),
        elementRenderDelay: Math.round(renderDelay)
      };
    }
    return {
      ttfb: Math.round(ttfb),
      resourceLoadDelay: 0,
      elementRenderDelay: Math.round(Math.max(0, start - ttfb))
    };
  }

  /**
   * Checks whether PerformanceObserver supports a given entry type.
   * @param {string} type Entry type string.
   * @param {*=} PO PerformanceObserver constructor override.
   * @return {boolean}
   */
  function supportsEntryType(type, PO) {
    var Ctor =
      PO !== undefined
        ? PO
        : typeof PerformanceObserver !== "undefined"
          ? PerformanceObserver
          : null;
    if (typeof Ctor !== "function") return false;
    var types = Ctor.supportedEntryTypes;
    return !!(types && typeof types.indexOf === "function" && types.indexOf(type) !== -1);
  }

  /**
   * Creates a Core Web Vitals metrics collector.
   * Safe no-op when PerformanceObserver is absent.
   * @param {Object=} deps Optional dependencies for testing.
   * @return {!Object}
   */
  function createMetricsCollector(deps) {
    var d = deps || {};
    var win = d.window || root;
    var doc = d.document || (typeof document !== "undefined" ? document : null);
    var perf =
      d.performance !== undefined
        ? d.performance
        : typeof performance !== "undefined"
          ? performance
          : null;
    var PO =
      d.PerformanceObserver !== undefined
        ? d.PerformanceObserver
        : typeof PerformanceObserver !== "undefined"
          ? PerformanceObserver
          : null;

    var state = {
      lcp: null,
      lcpEntry: null,
      lcpEl: "",
      inp: null,
      loafScript: "",
      loafDuration: 0,
      cls: null,
      clsEl: "",
      fcp: null,
      ttfb: null,
      bfcache: false,
      reported: false
    };

    var interactions = {};
    var clsSessionValue = 0;
    var clsSessionFirst = 0;
    var clsSessionPrev = 0;
    var clsSessionEl = "";
    var clsSessionMaxShift = 0;
    var observers = [];

    function readNavigationEntry() {
      try {
        if (perf && typeof perf.getEntriesByType === "function") {
          var navs = perf.getEntriesByType("navigation");
          if (navs && navs.length) return navs[0];
        }
      } catch {
        /* ignore */
      }
      return null;
    }

    function readResourceEntries() {
      try {
        if (perf && typeof perf.getEntriesByType === "function") {
          return perf.getEntriesByType("resource") || [];
        }
      } catch {
        /* ignore */
      }
      return [];
    }

    function computeInpValue() {
      var keys = Object.keys(interactions);
      if (!keys.length) return null;
      var durations = keys.map(function (k) {
        return interactions[k];
      });
      durations.sort(function (a, b) {
        return b - a;
      });
      var idx = Math.min(durations.length - 1, Math.floor(durations.length / 50));
      return durations[idx];
    }

    function observe(type, opts, handler) {
      if (!supportsEntryType(type, PO)) return;
      try {
        var obs = new PO(function (list) {
          try {
            var entries = list && typeof list.getEntries === "function" ? list.getEntries() : [];
            for (var i = 0; i < entries.length; i++) {
              handler(entries[i]);
            }
          } catch {
            /* never throw from observer callback */
          }
        });
        obs.observe(opts);
        observers.push({ observer: obs, handler: handler });
      } catch {
        /* browser rejected entryType/options */
      }
    }

    function start() {
      var nav = readNavigationEntry();
      if (nav && typeof nav.responseStart === "number" && isFinite(nav.responseStart)) {
        state.ttfb = Math.max(0, nav.responseStart);
      }

      observe(
        "largest-contentful-paint",
        { type: "largest-contentful-paint", buffered: true },
        function (entry) {
          if (!entry || typeof entry.startTime !== "number" || !isFinite(entry.startTime)) return;
          state.lcp = entry.startTime;
          state.lcpEntry = entry;
          if (entry.element) state.lcpEl = selectorFor(entry.element);
        }
      );

      observe("event", { type: "event", buffered: true, durationThreshold: 40 }, function (entry) {
        if (!entry || !entry.interactionId || typeof entry.duration !== "number") return;
        var prev = interactions[entry.interactionId] || 0;
        if (entry.duration > prev) interactions[entry.interactionId] = entry.duration;
        state.inp = computeInpValue();
      });

      observe(
        "long-animation-frame",
        { type: "long-animation-frame", buffered: true },
        function (entry) {
          if (!entry || !Array.isArray(entry.scripts)) return;
          for (var i = 0; i < entry.scripts.length; i++) {
            var sc = entry.scripts[i];
            if (!sc || typeof sc.duration !== "number") continue;
            if (sc.duration > state.loafDuration) {
              state.loafDuration = sc.duration;
              var rawName = sc.sourceURL || sc.invoker || "";
              var clean = scrubUrl(rawName, 60);
              if (clean) {
                var parts = clean.split("/");
                state.loafScript = parts[parts.length - 1] || clean;
              }
            }
          }
        }
      );

      observe("layout-shift", { type: "layout-shift", buffered: true }, function (entry) {
        if (!entry || entry.hadRecentInput || typeof entry.value !== "number") return;
        var ts = typeof entry.startTime === "number" ? entry.startTime : 0;
        if (clsSessionValue > 0 && ts - clsSessionPrev < 1000 && ts - clsSessionFirst < 5000) {
          clsSessionValue += entry.value;
          clsSessionPrev = ts;
        } else {
          clsSessionValue = entry.value;
          clsSessionFirst = ts;
          clsSessionPrev = ts;
          clsSessionEl = "";
          clsSessionMaxShift = 0;
        }
        if (
          entry.value >= clsSessionMaxShift &&
          Array.isArray(entry.sources) &&
          entry.sources.length
        ) {
          var node = entry.sources[0] && entry.sources[0].node;
          var sel = selectorFor(node);
          if (sel) {
            clsSessionEl = sel;
            clsSessionMaxShift = entry.value;
          }
        }
        if (state.cls === null || clsSessionValue > state.cls) {
          state.cls = clsSessionValue;
          if (clsSessionEl) state.clsEl = clsSessionEl;
        }
      });

      observe("paint", { type: "paint", buffered: true }, function (entry) {
        if (
          entry &&
          entry.name === "first-contentful-paint" &&
          typeof entry.startTime === "number"
        ) {
          state.fcp = entry.startTime;
        }
      });

      if (win && typeof win.addEventListener === "function") {
        win.addEventListener("pageshow", function (e) {
          if (e && e.persisted) {
            state.bfcache = true;
          }
        });
        win.addEventListener("pagehide", function () {
          report();
        });
      }

      if (doc && typeof doc.addEventListener === "function") {
        doc.addEventListener("visibilitychange", function () {
          if (doc.visibilityState === "hidden") {
            report();
          }
        });
      }
    }

    function buildPayload() {
      if (state.ttfb === null) {
        var navLate = readNavigationEntry();
        if (
          navLate &&
          typeof navLate.responseStart === "number" &&
          isFinite(navLate.responseStart)
        ) {
          state.ttfb = Math.max(0, navLate.responseStart);
        }
      }
      var hasAny =
        state.lcp !== null ||
        state.inp !== null ||
        state.cls !== null ||
        state.fcp !== null ||
        state.ttfb !== null;
      if (!hasAny) return null;

      var path;
      try {
        path = scrubUrl((win && win.location && win.location.pathname) || "/", 100) || "/";
      } catch {
        path = "/";
      }

      var payload = {
        rating: overallRating(state),
        bfcache: !!state.bfcache,
        path: path
      };
      if (state.lcp !== null) {
        payload.lcp = Math.round(state.lcp);
        var subparts = computeLcpSubparts(
          state.lcpEntry,
          readNavigationEntry(),
          readResourceEntries()
        );
        payload.lcpTtfb = subparts.ttfb;
        payload.lcpLoadDelay = subparts.resourceLoadDelay;
        payload.lcpRenderDelay = subparts.elementRenderDelay;
        if (state.lcpEl) payload.lcpEl = state.lcpEl;
      }
      if (state.inp !== null) {
        payload.inp = Math.round(state.inp);
        if (state.loafScript) payload.loafScript = state.loafScript.slice(0, 60);
      }
      if (state.cls !== null) {
        payload.cls = Math.round(state.cls * 1000);
        if (state.clsEl) payload.clsEl = state.clsEl;
      }
      if (state.fcp !== null) payload.fcp = Math.round(state.fcp);
      if (state.ttfb !== null) payload.ttfb = Math.round(state.ttfb);
      return payload;
    }

    function report() {
      if (state.reported) return false;
      state.reported = true;
      for (var i = 0; i < observers.length; i++) {
        try {
          var item = observers[i];
          var obs = item && item.observer;
          if (obs && typeof obs.takeRecords === "function") {
            var records = obs.takeRecords();
            if (
              records &&
              typeof records.length === "number" &&
              typeof item.handler === "function"
            ) {
              for (var j = 0; j < records.length; j++) {
                try {
                  item.handler(records[j]);
                } catch {
                  /* never throw from observer record flush */
                }
              }
            }
          }
          if (obs && typeof obs.disconnect === "function") {
            obs.disconnect();
          }
        } catch {
          /* ignore */
        }
      }
      if (!isReportingAllowed({ window: win, navigator: d.navigator })) return false;
      var payload = buildPayload();
      if (!payload) return false;
      try {
        if (win && win.umami && typeof win.umami.track === "function") {
          win.umami.track("Web Vitals", payload);
          return true;
        }
      } catch {
        /* never throw */
      }
      return false;
    }

    return {
      start: start,
      report: report,
      buildPayload: buildPayload,
      getState: function () {
        return state;
      }
    };
  }

  /**
   * Creates a deduplicated, rate-capped, PII-scrubbed runtime error reporter.
   * @param {Object=} deps Optional dependencies for testing.
   * @return {!Object}
   */
  function createErrorReporter(deps) {
    var d = deps || {};
    var win = d.window || root;
    var nav =
      d.navigator !== undefined ? d.navigator : typeof navigator !== "undefined" ? navigator : null;
    var fetchImpl = d.fetch !== undefined ? d.fetch : typeof fetch === "function" ? fetch : null;

    var seen = new Set();
    var sentCount = 0;

    function sendPayload(payload) {
      if (!isReportingAllowed({ window: win, navigator: nav })) return false;
      var json = JSON.stringify(payload);
      try {
        if (nav && typeof nav.sendBeacon === "function") {
          var body =
            typeof Blob === "function" ? new Blob([json], { type: "application/json" }) : json;
          if (nav.sendBeacon(REPORT_URL, body)) return true;
        }
      } catch {
        /* fall through to fetch */
      }
      try {
        if (typeof fetchImpl === "function") {
          var p = fetchImpl(REPORT_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: json,
            keepalive: true
          });
          if (p && typeof p.catch === "function") {
            p.catch(function () {
              /* ignore network failures */
            });
          }
          return true;
        }
      } catch {
        /* ignore */
      }
      return false;
    }

    function capture(raw) {
      if (sentCount >= MAX_ERROR_REPORTS) return false;
      var msg = scrubPii(raw && raw.message ? raw.message : "Unknown error", 240);
      var source = scrubUrl(raw && raw.source ? raw.source : "", 160);
      var line = typeof (raw && raw.line) === "number" && isFinite(raw.line) ? raw.line : 0;
      var col = typeof (raw && raw.col) === "number" && isFinite(raw.col) ? raw.col : 0;
      var dedupeKey = msg + "|" + source + "|" + line;
      if (seen.has(dedupeKey)) return false;
      seen.add(dedupeKey);

      var path;
      try {
        path = scrubUrl((win && win.location && win.location.pathname) || "/", 120) || "/";
      } catch {
        path = "/";
      }

      var payload = {
        kind: "error",
        message: msg,
        source: source,
        line: line,
        col: col,
        path: path
      };
      var ok = sendPayload(payload);
      if (ok) sentCount += 1;
      return ok;
    }

    function attach() {
      if (!win || typeof win.addEventListener !== "function") return;
      win.addEventListener("error", function (event) {
        try {
          if (!event) return;
          var errObj = event.error;
          var message = event.message || (errObj && errObj.message) || "";
          if (!message) return;
          capture({
            message: message,
            source: event.filename || "",
            line: event.lineno || 0,
            col: event.colno || 0
          });
        } catch {
          /* never throw */
        }
      });

      win.addEventListener("unhandledrejection", function (event) {
        try {
          var reason = event ? event.reason : null;
          var message = "";
          if (reason && typeof reason === "object" && reason.message) {
            message = reason.message;
          } else if (typeof reason === "string") {
            message = reason;
          } else if (reason != null) {
            message = String(reason);
          }
          if (!message) return;
          capture({
            message: "UnhandledRejection: " + message,
            source: "",
            line: 0,
            col: 0
          });
        } catch {
          /* never throw */
        }
      });
    }

    return {
      attach: attach,
      capture: capture,
      getSentCount: function () {
        return sentCount;
      }
    };
  }

  /**
   * Resolves the stable Turnstile action name (1-32 chars, [A-Za-z0-9_-]) for
   * each protected form surface. Must match `TURNSTILE_ACTIONS` in
   * `workers/routes/turnstile.js`.
   * @param {?Element} targetForm
   * @return {string}
   */
  function resolveTurnstileAction(targetForm) {
    if (!targetForm) return "";
    var explicit =
      typeof targetForm.getAttribute === "function"
        ? String(targetForm.getAttribute("data-turnstile-action") || "").trim()
        : "";
    if (/^[A-Za-z0-9_-]{1,32}$/.test(explicit)) return explicit;
    var id = String(targetForm.id || "");
    var cls = typeof targetForm.className === "string" ? targetForm.className : "";
    if (id === "ordersRequestForm") return "order_link";
    if (id === "eventsMarketAlertForm" || cls.indexOf("events-market-alert-form") !== -1) {
      return "market_alert";
    }
    if (
      id === "restockAlertForm" ||
      id === "restock-alert-modal" ||
      cls.indexOf("restock-alert-form") !== -1
    ) {
      return "restock_alert";
    }
    if (cls.indexOf("review-form") !== -1) return "review";
    if (cls.indexOf("contact-form") !== -1) return "contact";
    return "";
  }

  function resolveTurnstileTarget(container) {
    if (!container) return null;
    if (container.tagName === "FORM") return container;
    var inner =
      typeof container.querySelector === "function" ? container.querySelector("form") : null;
    return inner && inner.tagName === "FORM" ? inner : container;
  }

  /**
   * Reads the current single-use `cf-turnstile-response` token for a form.
   * @param {?Element} form
   * @param {?Object=} winOverride
   * @return {string}
   */
  function getTurnstileToken(form, winOverride) {
    var target = resolveTurnstileTarget(form);
    if (!target) return "";
    try {
      var input =
        typeof target.querySelector === "function"
          ? target.querySelector('input[name="cf-turnstile-response"]')
          : null;
      if (input && typeof input.value === "string" && input.value.trim()) {
        return input.value.trim();
      }
      var w = winOverride || root;
      var widgetId =
        target._ylTurnstileWidgetId !== undefined
          ? target._ylTurnstileWidgetId
          : typeof target.getAttribute === "function"
            ? target.getAttribute("data-yl-turnstile-widget-id")
            : null;
      if (
        widgetId !== null &&
        widgetId !== undefined &&
        widgetId !== "" &&
        w &&
        w.turnstile &&
        typeof w.turnstile.getResponse === "function"
      ) {
        return String(w.turnstile.getResponse(widgetId) || "").trim();
      }
    } catch {
      /* ignore */
    }
    return "";
  }

  /**
   * Resets a form's explicitly rendered Turnstile widget after an AJAX
   * submission attempt so retries always receive a fresh single-use token.
   * @param {?Element} form
   * @param {?Object=} winOverride
   * @return {boolean}
   */
  function resetTurnstile(form, winOverride) {
    var target = resolveTurnstileTarget(form);
    if (!target) return false;
    try {
      var w = winOverride || root;
      var widgetId =
        target._ylTurnstileWidgetId !== undefined
          ? target._ylTurnstileWidgetId
          : typeof target.getAttribute === "function"
            ? target.getAttribute("data-yl-turnstile-widget-id")
            : null;
      if (
        widgetId !== null &&
        widgetId !== undefined &&
        widgetId !== "" &&
        w &&
        w.turnstile &&
        typeof w.turnstile.reset === "function"
      ) {
        w.turnstile.reset(widgetId);
        return true;
      }
    } catch {
      /* ignore */
    }
    return false;
  }

  /**
   * Lazily loads Cloudflare Turnstile only when site.turnstileSiteKey is configured
   * and a visitor focuses or interacts with one of the protected forms.
   * Completely inert when unset.
   * @param {Object=} deps Optional dependencies for testing.
   * @return {{active: boolean, loadScript: Function}}
   */
  function initTurnstileLoader(deps) {
    var d = deps || {};
    var win = d.window || root;
    var doc = d.document || (typeof document !== "undefined" ? document : null);
    var siteKey =
      win &&
      win.YL_CONTENT &&
      win.YL_CONTENT.site &&
      typeof win.YL_CONTENT.site.turnstileSiteKey === "string"
        ? win.YL_CONTENT.site.turnstileSiteKey.trim()
        : "";

    if (!siteKey || !doc || typeof doc.addEventListener !== "function") {
      return {
        active: false,
        loadScript: function () {
          return Promise.resolve(null);
        }
      };
    }

    var scriptPromise = null;

    function loadScript() {
      if (win && win.turnstile && typeof win.turnstile.render === "function") {
        return Promise.resolve(win.turnstile);
      }
      if (scriptPromise) return scriptPromise;
      scriptPromise = new Promise(function (resolve) {
        try {
          var existing =
            typeof doc.querySelector === "function"
              ? doc.querySelector('script[src*="challenges.cloudflare.com/turnstile"]')
              : null;
          if (existing) {
            existing.addEventListener(
              "load",
              function () {
                resolve((win && win.turnstile) || null);
              },
              { once: true }
            );
            existing.addEventListener(
              "error",
              function () {
                scriptPromise = null;
                if (existing.parentNode && typeof existing.parentNode.removeChild === "function") {
                  existing.parentNode.removeChild(existing);
                }
                resolve(null);
              },
              { once: true }
            );
            return;
          }
          var s = doc.createElement("script");
          s.src = TURNSTILE_SRC;
          s.async = true;
          s.defer = true;
          s.addEventListener(
            "load",
            function () {
              resolve((win && win.turnstile) || null);
            },
            { once: true }
          );
          s.addEventListener(
            "error",
            function () {
              scriptPromise = null;
              if (s.parentNode && typeof s.parentNode.removeChild === "function") {
                s.parentNode.removeChild(s);
              }
              resolve(null);
            },
            { once: true }
          );
          (doc.head || doc.body || doc.documentElement).appendChild(s);
        } catch {
          scriptPromise = null;
          resolve(null);
        }
      });
      return scriptPromise;
    }

    function mountIntoForm(container) {
      if (!container) return;
      var form =
        container.tagName === "FORM"
          ? container
          : typeof container.querySelector === "function"
            ? container.querySelector("form")
            : null;
      var targetForm = form || container;
      if (
        targetForm.getAttribute &&
        targetForm.getAttribute("data-yl-turnstile-rendered") === "1"
      ) {
        return;
      }
      var action = resolveTurnstileAction(targetForm) || resolveTurnstileAction(container);
      targetForm._ylTurnstileFailed = false;
      delete targetForm._ylTurnstileFailedAt;
      if (targetForm.setAttribute) {
        targetForm.setAttribute("data-yl-turnstile-rendered", "1");
      }
      loadScript().then(function (api) {
        if (!api || typeof api.render !== "function") {
          // waitForTurnstileToken stops waiting on a script that never loaded.
          targetForm._ylTurnstileFailed = true;
          if (targetForm.removeAttribute) {
            targetForm.removeAttribute("data-yl-turnstile-rendered");
          }
          return;
        }
        try {
          var slot =
            typeof targetForm.querySelector === "function"
              ? targetForm.querySelector(".yl-turnstile-slot")
              : null;
          if (!slot) {
            slot = doc.createElement("div");
            slot.className = "yl-turnstile-slot";
            var submitBtn =
              typeof targetForm.querySelector === "function"
                ? targetForm.querySelector('button[type="submit"]')
                : null;
            if (
              submitBtn &&
              submitBtn.parentNode &&
              typeof submitBtn.parentNode.insertBefore === "function"
            ) {
              submitBtn.parentNode.insertBefore(slot, submitBtn);
            } else if (typeof targetForm.appendChild === "function") {
              targetForm.appendChild(slot);
            }
          }
          var renderOpts = {
            sitekey: siteKey,
            appearance: "interaction-only",
            responseField: true,
            responseFieldName: "cf-turnstile-response",
            /* A widget that errors or times out used to leave the submit
               waiting out the full 6s in waitForTurnstileToken with a
               disabled button, because only a failed SCRIPT load set the
               flag it watches. Now the widget's own failure sets it too, so
               the form sends at once and the Worker decides; a later
               successful challenge clears it again. */
            callback: function () {
              targetForm._ylTurnstileFailed = false;
            },
            "error-callback": function () {
              targetForm._ylTurnstileFailed = true;
              targetForm._ylTurnstileFailedAt = Date.now();
              return true;
            },
            "timeout-callback": function () {
              targetForm._ylTurnstileFailed = true;
              targetForm._ylTurnstileFailedAt = Date.now();
            }
          };
          if (action) renderOpts.action = action;
          var widgetId = api.render(slot, renderOpts);
          if (widgetId !== undefined && widgetId !== null) {
            targetForm._ylTurnstileWidgetId = widgetId;
            if (targetForm.setAttribute) {
              targetForm.setAttribute("data-yl-turnstile-widget-id", String(widgetId));
            }
          }
        } catch {
          /* never break form submission */
        }
      });
    }

    function onFormInteract(e) {
      try {
        var target = e && e.target;
        if (!target || typeof target.closest !== "function") return;
        var match = target.closest(TURNSTILE_FORM_SELECTOR);
        if (match) mountIntoForm(match);
      } catch {
        /* ignore */
      }
    }

    mountTurnstileInto = mountIntoForm;
    doc.addEventListener("focusin", onFormInteract);
    doc.addEventListener("pointerdown", onFormInteract);

    return {
      active: true,
      loadScript: loadScript
    };
  }

  var TURNSTILE_RETRY_GRACE_MS = 2500;

  /**
   * Resolves with the form's Turnstile token once there is one. Submit used
   * to read whatever token existed at that instant, and the widget only starts
   * loading on the first focus in the form, so a quick (or autofilled) submit
   * went out with none and the Worker answered "Bot check failed" (2026-12
   * audit). Resolves at once with "" when Turnstile is not configured, as
   * soon as the script has failed to load (a blocked challenges.cloudflare.com),
   * and with "" after `timeoutMs` otherwise. The caller sends either way and
   * lets the Worker decide: whether it enforces the check is its own config.
   * @param {Element} form
   * @param {number=} timeoutMs default 6000
   * @return {!Promise<string>}
   */
  function waitForTurnstileToken(form, timeoutMs) {
    var target = resolveTurnstileTarget(form);
    var now = getTurnstileToken(target);
    if (now || !mountTurnstileInto || !target) return Promise.resolve(now);
    try {
      var rendered =
        typeof target.getAttribute === "function" &&
        target.getAttribute("data-yl-turnstile-rendered") === "1";
      if (!rendered) mountTurnstileInto(form);
    } catch {
      /* never block a submission on the widget */
    }
    var limit = typeof timeoutMs === "number" && timeoutMs >= 0 ? timeoutMs : 6000;
    var started = Date.now();
    return new Promise(function (resolve) {
      (function check() {
        var token = getTurnstileToken(target);
        /* A script that never loaded has no retry coming, so it ends the wait
           at once. A widget that errored retries by itself: a submit in the
           first moments after the error waits out that retry instead of
           going to the Worker with no token and coming back "Bot check
           failed". */
        var failed =
          target._ylTurnstileFailed &&
          (typeof target._ylTurnstileFailedAt !== "number" ||
            Date.now() - target._ylTurnstileFailedAt >= TURNSTILE_RETRY_GRACE_MS);
        if (token || failed || Date.now() - started >= limit) {
          resolve(token);
          return;
        }
        setTimeout(check, 100);
      })();
    });
  }

  var api = {
    MAX_ERROR_REPORTS: MAX_ERROR_REPORTS,
    CWV_THRESHOLDS: CWV_THRESHOLDS,
    isProductionHost: isProductionHost,
    isReportingAllowed: isReportingAllowed,
    scrubPii: scrubPii,
    scrubUrl: scrubUrl,
    selectorFor: selectorFor,
    rateMetric: rateMetric,
    overallRating: overallRating,
    computeLcpSubparts: computeLcpSubparts,
    supportsEntryType: supportsEntryType,
    createMetricsCollector: createMetricsCollector,
    createErrorReporter: createErrorReporter,
    resolveTurnstileAction: resolveTurnstileAction,
    getTurnstileToken: getTurnstileToken,
    waitForTurnstileToken: waitForTurnstileToken,
    resetTurnstile: resetTurnstile,
    initTurnstileLoader: initTurnstileLoader
  };

  if (root && typeof root === "object") {
    root.YL_TELEMETRY = api;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

  if (
    typeof document !== "undefined" &&
    root &&
    root === (typeof window !== "undefined" ? window : null)
  ) {
    try {
      var collector = createMetricsCollector();
      collector.start();
      var reporter = createErrorReporter();
      reporter.attach();
      initTurnstileLoader();
    } catch {
      /* telemetry must never disrupt the storefront */
    }
  }
})(typeof window !== "undefined" ? window : this);
