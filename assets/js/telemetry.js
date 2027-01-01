/**
 * @fileoverview Zero-dependency storefront telemetry, client error reporting, and
 * lazy invisible Cloudflare Turnstile facade for Y'allternative Living.
 *
 * - Captures Core Web Vitals (LCP + subparts, INP + LoAF, CLS, FCP, TTFB, bfcache)
 *   in Chromium and Safari 26.2+ WebKit via guarded PerformanceObserver APIs and
 *   reports once to Umami on hidden/pagehide.
 * - Reports deduplicated, PII-scrubbed runtime JS errors (max 5/session) to
 *   /api/client-report on production hosts only.
 * - Lazily loads `assets/js/turnstile-loader.js` only when site.turnstileSiteKey
 *   is set and a shopper interacts with or submits a protected form.
 */
/* global module, require */
(function (root) {
  "use strict";

  var REPORT_URL = "/api/client-report";
  var TS_SEL =
    ".contact-form, .review-form, #restock-alert-modal, #restockAlertForm, #eventsMarketAlertForm, #ordersRequestForm, .yl-cart-loyalty-vault, #quizEmailForm, #pdpQaForm";
  var TS_MOD = "turnstile-loader";
  var TS_KEY = "YL_TURNSTILE_LOADER";
  var MAX_ERROR_REPORTS = 5;
  var METRICS = ["lcp", "inp", "cls", "fcp", "ttfb"];
  var RATINGS = ["good", "needs-improvement", "poor"];
  var CWV_THRESHOLDS = {
    LCP: [2500, 4000],
    INP: [200, 500],
    CLS: [0.1, 0.25],
    FCP: [1800, 3000],
    TTFB: [800, 1800]
  };
  var G = globalThis;
  var isNum = (v) => typeof v === "number" && isFinite(v);
  var isFn = (v) => typeof v === "function";
  var def = (v, fb) => (v !== undefined ? v : fb);
  var cleanTok = (s) => s.replace(/[^A-Za-z0-9_-]/g, "");
  var round = Math.round;
  var max = Math.max;
  var P = Promise;
  var tsMod;
  var tsActive;

  function isProductionHost(hostname) {
    var h = hostname;
    if (h === undefined) {
      try {
        h = root?.location?.hostname || "";
      } catch {
        h = "";
      }
    }
    return /^(www\.)?yallternativeliving\.com$/i.test(String(h || ""));
  }

  function isReportingAllowed(env) {
    var win = env?.window || root;
    var nav = def(env?.navigator, G.navigator || null);
    if (win?.__YL_TELEMETRY_TEST__) return true;
    if (nav?.webdriver) return false;
    return isProductionHost(def(env?.hostname, win?.location?.hostname));
  }

  function scrubPii(raw, maxLen) {
    var s = String(raw ?? "");
    return s
      ? s
          .replace(/(https?:\/\/)[^\s/@]+@/gi, "$1")
          .replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/gi, "$1")
          .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[redacted-email]")
          .replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, "Bearer [redacted]")
          .replace(
            /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g,
            "[redacted-jwt]"
          )
          .replace(
            /\b(cs|pi|ch|cus|sub|seti|pm|price|prod|sk|pk)_[A-Za-z0-9_]{6,}/g,
            "[redacted-token]"
          )
          .replace(
            /([?&](?:token|key|secret|email|session_id|code|auth|ref|cart|order|gift_receipt)=)[^&\s#]+/gi,
            "$1[redacted]"
          )
          .slice(0, isNum(maxLen) && maxLen > 0 ? maxLen : 240)
      : "";
  }

  function scrubUrl(rawUrl, maxLen) {
    var s = String(rawUrl ?? "").trim();
    return s ? scrubPii(s.split(/[?#]/)[0], isNum(maxLen) && maxLen > 0 ? maxLen : 160) : "";
  }

  function getPath(win, maxLen) {
    try {
      return scrubUrl(win?.location?.pathname || "/", maxLen) || "/";
    } catch {
      return "/";
    }
  }

  function selectorFor(el) {
    if (!el || typeof el !== "object") return "";
    try {
      var tag = el.tagName ? String(el.tagName).toLowerCase() : "";
      if (!tag) return "";
      if (el.id && typeof el.id === "string") return (tag + "#" + cleanTok(el.id)).slice(0, 60);
      var cls =
        typeof el.className === "string" && el.className.trim()
          ? el.className
              .trim()
              .split(/\s+/)
              .slice(0, 2)
              .map((c) => "." + cleanTok(c))
              .join("")
          : "";
      return (tag + cls).slice(0, 60);
    } catch {
      return "";
    }
  }

  function rateMetric(name, value) {
    var bounds = CWV_THRESHOLDS[String(name || "").toUpperCase()];
    if (!bounds || !isNum(value) || value < 0) return RATINGS[0];
    return RATINGS[value <= bounds[0] ? 0 : value <= bounds[1] ? 1 : 2];
  }

  function overallRating(metrics) {
    var worst = 0;
    for (var k of METRICS) {
      if (isNum(metrics[k])) worst = max(worst, RATINGS.indexOf(rateMetric(k, metrics[k])));
    }
    return RATINGS[worst];
  }

  function computeLcpSubparts(lcpEntry, navEntry, resourceEntries) {
    var start = lcpEntry && isFinite(lcpEntry.startTime) ? max(0, lcpEntry.startTime) : 0;
    var ttfb = navEntry && isFinite(navEntry.responseStart) ? max(0, navEntry.responseStart) : 0;
    var resEntry =
      lcpEntry?.url && Array.isArray(resourceEntries)
        ? resourceEntries.find((e) => e?.name === lcpEntry.url)
        : null;
    var hasRes = resEntry && isFinite(resEntry.startTime) && isFinite(resEntry.responseEnd);
    return {
      ttfb: round(ttfb),
      resourceLoadDelay: hasRes ? round(max(0, resEntry.startTime - ttfb)) : 0,
      elementRenderDelay: round(max(0, start - (hasRes ? resEntry.responseEnd : ttfb)))
    };
  }

  function supportsEntryType(type, PO) {
    var Ctor = def(PO, G.PerformanceObserver || null);
    return isFn(Ctor) && !!Ctor.supportedEntryTypes?.includes?.(type);
  }

  function createMetricsCollector(deps) {
    var d = deps || {};
    var win = d.window || root;
    var doc = d.document || G.document || null;
    var perf = def(d.performance, G.performance || null);
    var PO = def(d.PerformanceObserver, G.PerformanceObserver || null);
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
    var clsVal = 0;
    var clsFirst = 0;
    var clsPrev = 0;
    var clsEl = "";
    var clsMax = 0;
    var observers = [];

    var readEntries = (type) => {
      try {
        return perf?.getEntriesByType?.(type) || [];
      } catch {
        return [];
      }
    };

    function observe(type, handler, extra) {
      if (!supportsEntryType(type, PO)) return;
      try {
        var obs = new PO((list) => {
          try {
            for (var entry of list?.getEntries?.() || []) handler(entry);
          } catch {
            /* ignore */
          }
        });
        obs.observe(Object.assign({ type, buffered: true }, extra));
        observers.push({ observer: obs, handler });
      } catch {
        /* ignore */
      }
    }

    function readTtfb() {
      var nav = readEntries("navigation")[0];
      if (isNum(nav?.responseStart)) state.ttfb = max(0, nav.responseStart);
    }

    function start() {
      readTtfb();

      observe("largest-contentful-paint", (entry) => {
        if (!isNum(entry?.startTime)) return;
        state.lcp = entry.startTime;
        state.lcpEntry = entry;
        if (entry.element) state.lcpEl = selectorFor(entry.element);
      });

      observe(
        "event",
        (entry) => {
          if (!entry?.interactionId || typeof entry.duration !== "number") return;
          if (entry.duration > (interactions[entry.interactionId] || 0)) {
            interactions[entry.interactionId] = entry.duration;
          }
          var dur = Object.values(interactions).sort((a, b) => b - a);
          state.inp = dur.length
            ? dur[Math.min(dur.length - 1, Math.floor(dur.length / 50))]
            : null;
        },
        { durationThreshold: 40 }
      );

      observe("long-animation-frame", (entry) => {
        if (!Array.isArray(entry?.scripts)) return;
        for (var sc of entry.scripts) {
          if (typeof sc?.duration === "number" && sc.duration > state.loafDuration) {
            state.loafDuration = sc.duration;
            var clean = scrubUrl(sc.sourceURL || sc.invoker || "", 60);
            if (clean) state.loafScript = clean.split("/").pop() || clean;
          }
        }
      });

      observe("layout-shift", (entry) => {
        if (!entry || entry.hadRecentInput || typeof entry.value !== "number") return;
        var ts = typeof entry.startTime === "number" ? entry.startTime : 0;
        if (clsVal > 0 && ts - clsPrev < 1000 && ts - clsFirst < 5000) {
          clsVal += entry.value;
          clsPrev = ts;
        } else {
          clsVal = entry.value;
          clsFirst = clsPrev = ts;
          clsEl = "";
          clsMax = 0;
        }
        if (entry.value >= clsMax && entry.sources?.length) {
          var sel = selectorFor(entry.sources[0]?.node);
          if (sel) {
            clsEl = sel;
            clsMax = entry.value;
          }
        }
        if (state.cls === null || clsVal > state.cls) {
          state.cls = clsVal;
          if (clsEl) state.clsEl = clsEl;
        }
      });

      observe("paint", (entry) => {
        if (entry?.name === "first-contentful-paint" && typeof entry.startTime === "number") {
          state.fcp = entry.startTime;
        }
      });

      win?.addEventListener?.("pageshow", (e) => {
        if (e?.persisted) state.bfcache = true;
      });
      win?.addEventListener?.("pagehide", report);
      doc?.addEventListener?.("visibilitychange", () => {
        if (doc.visibilityState === "hidden") report();
      });
    }

    function buildPayload() {
      if (state.ttfb === null) readTtfb();
      if (METRICS.every((k) => state[k] === null)) return null;
      var payload = {
        rating: overallRating(state),
        bfcache: !!state.bfcache,
        path: getPath(win, 100)
      };
      if (state.lcp !== null) {
        payload.lcp = round(state.lcp);
        var sub = computeLcpSubparts(
          state.lcpEntry,
          readEntries("navigation")[0],
          readEntries("resource")
        );
        payload.lcpTtfb = sub.ttfb;
        payload.lcpLoadDelay = sub.resourceLoadDelay;
        payload.lcpRenderDelay = sub.elementRenderDelay;
        if (state.lcpEl) payload.lcpEl = state.lcpEl;
      }
      if (state.inp !== null) {
        payload.inp = round(state.inp);
        if (state.loafScript) payload.loafScript = state.loafScript.slice(0, 60);
      }
      if (state.cls != null) {
        payload.cls = round(state.cls * 1000);
        if (state.clsEl) payload.clsEl = state.clsEl;
      }
      for (var k of ["fcp", "ttfb"]) if (state[k] != null) payload[k] = round(state[k]);
      return payload;
    }

    function report() {
      if (state.reported) return false;
      state.reported = true;
      for (var item of observers) {
        try {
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
          obs?.disconnect?.();
        } catch {
          /* ignore */
        }
      }
      if (!isReportingAllowed({ window: win, navigator: d.navigator })) return false;
      var payload = buildPayload();
      if (!payload) return false;
      try {
        if (isFn(win?.umami?.track)) {
          win.umami.track("Web Vitals", payload);
          return true;
        }
      } catch {
        /* ignore */
      }
      return false;
    }

    return { start, report, buildPayload, getState: () => state };
  }

  function createErrorReporter(deps) {
    var d = deps || {};
    var win = d.window || root;
    var nav = def(d.navigator, G.navigator || null);
    var fetchImpl = def(d.fetch, isFn(G.fetch) ? G.fetch : null);
    var seen = new Set();
    var sentCount = 0;

    function sendPayload(payload) {
      if (!isReportingAllowed({ window: win, navigator: nav })) return false;
      var json = JSON.stringify(payload);
      var type = "application/json";
      try {
        if (nav?.sendBeacon) {
          var body = isFn(Blob) ? new Blob([json], { type }) : json;
          if (nav.sendBeacon(REPORT_URL, body)) return true;
        }
      } catch {
        /* fall through to fetch */
      }
      try {
        if (isFn(fetchImpl)) {
          fetchImpl(REPORT_URL, {
            method: "POST",
            headers: { "Content-Type": type },
            body: json,
            keepalive: true
          })?.catch?.(() => {});
          return true;
        }
      } catch {
        /* ignore */
      }
      return false;
    }

    function capture(raw) {
      if (sentCount >= MAX_ERROR_REPORTS) return false;
      var message = scrubPii(raw?.message || "Unknown error", 240);
      var source = scrubUrl(raw?.source || "", 160);
      var line = isNum(raw?.line) ? raw.line : 0;
      var col = isNum(raw?.col) ? raw.col : 0;
      var key = message + "|" + source + "|" + line;
      if (seen.has(key)) return false;
      seen.add(key);
      if (sendPayload({ kind: "error", message, source, line, col, path: getPath(win, 120) })) {
        sentCount += 1;
        return true;
      }
      return false;
    }

    function attach() {
      if (!win?.addEventListener) return;
      win.addEventListener("error", (event) => {
        try {
          var message = event?.message || event?.error?.message || "";
          if (message) {
            capture({
              message,
              source: event.filename || "",
              line: event.lineno || 0,
              col: event.colno || 0
            });
          }
        } catch {
          /* ignore */
        }
      });

      win.addEventListener("unhandledrejection", (event) => {
        try {
          var r = event?.reason;
          var message = r?.message || (typeof r === "string" ? r : r != null ? String(r) : "");
          if (message) capture({ message: "UnhandledRejection: " + message });
        } catch {
          /* ignore */
        }
      });
    }

    return { attach, capture, getSentCount: () => sentCount };
  }

  function getTs(win, cjs) {
    var m = tsMod || win?.[TS_KEY] || root?.[TS_KEY];
    if (m) return (tsMod = m);
    if (typeof module !== "undefined" && module.exports && cjs && isFn(require)) {
      try {
        return (tsMod = require("./" + TS_MOD + ".js"));
      } catch {
        /* fail open */
      }
    }
    return null;
  }

  var resolveTurnstileAction = (f) => getTs(root, 1)?.resolveTurnstileAction(f) || "";
  var resetTurnstile = (f, w) => getTs(w || root, 1)?.resetTurnstile(f, w) || false;
  var getTurnstileToken = (f, w) => getTs(w || root, 1)?.getTurnstileToken(f, w) || "";

  function initTurnstileLoader(deps) {
    var d = deps || {};
    var win = d.window || root;
    var doc = d.document || G.document || null;
    if (!String(win?.YL_CONTENT?.site?.turnstileSiteKey || "").trim() || !doc?.addEventListener) {
      return { active: false, loadScript: () => P.resolve(null) };
    }
    if (typeof module !== "undefined" && module.exports && !d.lazy) {
      var syncMod = getTs(win, 1);
      if (syncMod) {
        tsActive = null;
        return syncMod.initTurnstileLoader(d);
      }
    }
    var p;
    var ensure = () =>
      (p =
        p ||
        (getTs(win)
          ? P.resolve(getTs(win))
          : win?.YL_UTILS?.loadModule
            ? P.resolve(win.YL_UTILS.loadModule(TS_MOD, TS_KEY)).then(
                (v) => (tsMod = v || tsMod) || null,
                () => null
              )
            : new P((res) => {
                try {
                  var s = Object.assign(doc.createElement("script"), {
                    src: "/assets/js/" + TS_MOD + ".js",
                    async: true,
                    onload: () => res(getTs(win)),
                    onerror: () => {
                      s.parentNode?.removeChild?.(s);
                      res(null);
                    }
                  });
                  (doc.head || doc.body || doc.documentElement).appendChild(s);
                } catch {
                  res(null);
                }
              })
        ).then((mod) => {
          if (!mod?.initTurnstileLoader) {
            p = null;
            return null;
          }
          return {
            mod,
            res: mod.initTurnstileLoader({ window: win, document: doc, listen: false })
          };
        }));
    var onInteract = (e) => {
      try {
        var match = e?.target?.closest?.(TS_SEL);
        if (match) ensure().then((h) => h?.res?.mountIntoForm?.(match));
      } catch {
        /* ignore */
      }
    };
    tsActive = ensure;
    for (var ev of ["focusin", "pointerdown"]) doc.addEventListener(ev, onInteract);
    return {
      active: true,
      loadScript: () => ensure().then((h) => (h?.res ? h.res.loadScript() : null))
    };
  }

  function waitForTurnstileToken(form, timeoutMs) {
    if (!form) return P.resolve("");
    if (tsActive) {
      return tsActive().then((h) => (h?.mod ? h.mod.waitForTurnstileToken(form, timeoutMs) : ""));
    }
    var now = getTurnstileToken(form);
    if (now) return P.resolve(now);
    return getTs(root, 1)?.waitForTurnstileToken(form, timeoutMs) || P.resolve("");
  }

  var api = {
    MAX_ERROR_REPORTS,
    CWV_THRESHOLDS,
    isProductionHost,
    isReportingAllowed,
    scrubPii,
    scrubUrl,
    selectorFor,
    rateMetric,
    overallRating,
    computeLcpSubparts,
    supportsEntryType,
    createMetricsCollector,
    createErrorReporter,
    resolveTurnstileAction,
    getTurnstileToken,
    waitForTurnstileToken,
    resetTurnstile,
    initTurnstileLoader
  };

  if (root && typeof root === "object") root.YL_TELEMETRY = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;

  if (G.document && root && root === G.window) {
    try {
      createMetricsCollector().start();
      createErrorReporter().attach();
      initTurnstileLoader();
    } catch {
      /* telemetry must never disrupt the storefront */
    }
  }
})(globalThis.window || globalThis);
