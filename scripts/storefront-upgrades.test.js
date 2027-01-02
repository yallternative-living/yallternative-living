/**
 * @fileoverview Unit tests for storefront JS upgrades:
 *   - assets/js/telemetry.js (CWV RUM, error reporting, PII scrubbing, Turnstile loader)
 *   - assets/js/webmcp-tools.js (WebMCP tool registry, AbortSignal, 5 storefront tools)
 *   - assets/js/main.js (Damerau-Levenshtein fuzzy search, Spanish aliases, medical safety,
 *     recent searches, lazy search index, PDP ?variant= deep-linking, compare tray, contact ?order=)
 *   - assets/js/cart.js (Buy Now payload & non-mutating checkout, Stripe Embedded Checkout
 *     mount & hosted fallback, cart drawer payment trust badges)
 *
 * Run: node scripts/storefront-upgrades.test.js
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;

function check(label, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    failed++;
    console.error("  ✗ " + label + "\n      " + (err && err.message ? err.message : String(err)));
  }
}

async function checkAsync(label, fn) {
  try {
    await fn();
    passed++;
  } catch (err) {
    failed++;
    console.error("  ✗ " + label + "\n      " + (err && err.message ? err.message : String(err)));
  }
}

/* ---------------- Mock DOM + Storage harness ---------------- */
const { createMockElement, createMockStorage } = require("./lib/mock-dom.js");

const UPGRADES_MOCK_OPTS = {
  dialogMethods: true,
  autoCreateQuerySelector: {
    matchChildren: true,
    cacheKey: "_autoQs",
    querySelectorAllFromQsa: true
  },
  overrides: {
    value: "",
    checked: false,
    disabled: false
  }
};
const createEl = (tagName = "div") => createMockElement(tagName, UPGRADES_MOCK_OPTS);

const mockLocalStorage = createMockStorage();
const mockSessionStorage = createMockStorage();
const headEl = createEl("head");
const bodyEl = createEl("body");
const docListeners = {};
const winListeners = {};
let customQueryMap = {};
let customQueryAllMap = {};
let customByIdMap = {};

const mockDocument = {
  documentElement: createEl("html"),
  head: headEl,
  body: bodyEl,
  readyState: "complete",
  visibilityState: "visible",
  createElement: (tag) => createEl(tag),
  getElementById: (id) => customByIdMap[id] || null,
  querySelector: (sel) => {
    if (customQueryMap[sel]) return customQueryMap[sel];
    if (sel.startsWith("script[")) {
      return headEl.children.find((c) => c.tagName === "SCRIPT") || null;
    }
    return null;
  },
  querySelectorAll: (sel) => customQueryAllMap[sel] || [],
  addEventListener: (type, fn) => {
    if (!docListeners[type]) docListeners[type] = [];
    docListeners[type].push(fn);
  },
  dispatchEvent: (evt) => {
    (docListeners[evt.type] || []).slice().forEach((fn) => fn(evt));
  }
};

let replacedUrl = null;
const mockWindow = {
  document: mockDocument,
  localStorage: mockLocalStorage,
  sessionStorage: mockSessionStorage,
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  location: {
    href: "https://yallternativeliving.com/shop.html",
    pathname: "/shop.html",
    hostname: "yallternativeliving.com",
    origin: "https://yallternativeliving.com",
    search: "",
    hash: ""
  },
  history: {
    state: null,
    replaceState: (_s, _t, url) => {
      replacedUrl = url;
    }
  },
  addEventListener: (type, fn) => {
    if (!winListeners[type]) winListeners[type] = [];
    winListeners[type].push(fn);
  },
  dispatchEvent: (evt) => {
    (winListeners[evt.type] || []).slice().forEach((fn) => fn(evt));
  }
};

global.window = mockWindow;
global.document = mockDocument;
global.localStorage = mockLocalStorage;
global.sessionStorage = mockSessionStorage;
Object.defineProperty(global, "navigator", {
  configurable: true,
  writable: true,
  value: { userAgent: "node-test", platform: "MacIntel", webdriver: false }
});
Object.defineProperty(global, "crypto", {
  configurable: true,
  writable: true,
  value: { randomUUID: () => "uuid-upgrade-test" }
});

// Load real catalog & search data for accurate assertions
const productsJson = JSON.parse(
  fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/products.json"), "utf8")
);
const eventsJson = JSON.parse(
  fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/events.json"), "utf8")
);
const contentJson = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8")
);
mockWindow.YL_PRODUCTS = structuredClone(productsJson);
mockWindow.YL_EVENTS = structuredClone(eventsJson);
mockWindow.YL_CONTENT = structuredClone(contentJson);
require(path.join(ROOT, "scripts/fixtures/catalog/search-data.js"));

const telemetry = require(path.join(ROOT, "assets/js/telemetry.js"));
const webmcp = require(path.join(ROOT, "assets/js/webmcp-tools.js"));
const mainJs = require(path.join(ROOT, "assets/js/main.js"));
const cartExports = require(path.join(ROOT, "assets/js/cart.js"));
const YLCart = mockWindow.YLCart;

async function run() {
  console.log("Running storefront-upgrades.test.js...\n");

  // =========================================================================
  // 1. telemetry.js
  // =========================================================================
  console.log("--- 1. telemetry.js (CWV, Error Telemetry, Turnstile) ---");

  check("scrubPii redacts emails, Stripe IDs, Bearer tokens, JWTs, and query strings", () => {
    const dirty =
      "Failed for jane.doe@example.com on https://yallternativeliving.com/thank-you.html?session_id=cs_live_1234567890&email=a@b.co with Bearer secretToken123456 and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc12345";
    const clean = telemetry.scrubPii(dirty);
    assert(!clean.includes("jane.doe@example.com"), "email redacted");
    assert(!clean.includes("cs_live_1234567890"), "Stripe session id redacted");
    assert(!clean.includes("secretToken123456"), "Bearer token redacted");
    assert(!clean.includes("eyJhbGciOiJIUzI1NiJ9"), "JWT redacted");
    assert(!clean.includes("?session_id="), "URL query string stripped");
    assert(clean.includes("[redacted-email]"), "email placeholder present");
  });

  check("scrubUrl removes query string, hash, and credentials", () => {
    assert.strictEqual(
      telemetry.scrubUrl("https://user:pass@yallternativeliving.com/orders.html?token=abc#top"),
      "https://yallternativeliving.com/orders.html"
    );
  });

  check("rateMetric enforces official CWV thresholds (LCP, INP, CLS, FCP, TTFB)", () => {
    assert.strictEqual(telemetry.rateMetric("LCP", 2500), "good");
    assert.strictEqual(telemetry.rateMetric("LCP", 3200), "needs-improvement");
    assert.strictEqual(telemetry.rateMetric("LCP", 4100), "poor");
    assert.strictEqual(telemetry.rateMetric("INP", 180), "good");
    assert.strictEqual(telemetry.rateMetric("INP", 350), "needs-improvement");
    assert.strictEqual(telemetry.rateMetric("INP", 520), "poor");
    assert.strictEqual(telemetry.rateMetric("CLS", 0.05), "good");
    assert.strictEqual(telemetry.rateMetric("CLS", 0.2), "needs-improvement");
    assert.strictEqual(telemetry.rateMetric("CLS", 0.3), "poor");
    assert.strictEqual(telemetry.overallRating({ lcp: 1200, inp: 100, cls: 0.3 }), "poor");
  });

  check("computeLcpSubparts splits TTFB, resourceLoadDelay, and elementRenderDelay", () => {
    const sub = telemetry.computeLcpSubparts(
      { startTime: 1800, url: "https://yallternativeliving.com/assets/img/hero.avif" },
      { responseStart: 300 },
      [
        {
          name: "https://yallternativeliving.com/assets/img/hero.avif",
          startTime: 500,
          responseEnd: 1400
        }
      ]
    );
    assert.deepStrictEqual(sub, {
      ttfb: 300,
      resourceLoadDelay: 200,
      elementRenderDelay: 400
    });
  });

  check(
    "error reporter deduplicates by (message+source+line), caps at 5, and blocks localhost",
    () => {
      const sent = [];
      const prodWin = {
        location: { hostname: "yallternativeliving.com", pathname: "/shop.html" }
      };
      const navMock = {
        webdriver: false,
        sendBeacon: (url, body) => {
          sent.push({ url, body });
          return true;
        }
      };
      const reporter = telemetry.createErrorReporter({ window: prodWin, navigator: navMock });

      assert.strictEqual(
        reporter.capture({
          message: "Boom user@test.com",
          source: "https://yallternativeliving.com/a.js?k=1",
          line: 10,
          col: 2
        }),
        true
      );
      // Exact duplicate must be dropped
      assert.strictEqual(
        reporter.capture({
          message: "Boom user@test.com",
          source: "https://yallternativeliving.com/a.js?k=2",
          line: 10,
          col: 5
        }),
        false
      );
      // Distinct errors up to cap of 5
      for (let i = 2; i <= 7; i++) {
        reporter.capture({ message: "Err #" + i, source: "/main.js", line: i, col: 1 });
      }
      assert.strictEqual(sent.length, 5, "capped at exactly 5 reports per session");
      assert.strictEqual(reporter.getSentCount(), 5);
      assert.strictEqual(sent[0].url, "/api/client-report");

      // Localhost without __YL_TELEMETRY_TEST__ sends nothing
      const localSent = [];
      const localReporter = telemetry.createErrorReporter({
        window: { location: { hostname: "localhost", pathname: "/" } },
        navigator: { webdriver: false, sendBeacon: (u) => (localSent.push(u), true) }
      });
      assert.strictEqual(
        localReporter.capture({ message: "Local err", source: "/x.js", line: 1 }),
        false
      );
      assert.strictEqual(localSent.length, 0);

      // Webdriver without __YL_TELEMETRY_TEST__ sends nothing even on prod host
      const wdReporter = telemetry.createErrorReporter({
        window: prodWin,
        navigator: { webdriver: true, sendBeacon: (u) => (localSent.push(u), true) }
      });
      assert.strictEqual(
        wdReporter.capture({ message: "WD err", source: "/x.js", line: 1 }),
        false
      );
      assert.strictEqual(localSent.length, 0);
    }
  );

  check("metrics collector is a safe no-op when PerformanceObserver is absent", () => {
    const collector = telemetry.createMetricsCollector({
      window: { location: { hostname: "yallternativeliving.com", pathname: "/" } },
      document: { addEventListener: () => {} },
      performance: null,
      PerformanceObserver: undefined
    });
    assert.doesNotThrow(() => collector.start());
    assert.strictEqual(collector.report(), false);
  });

  check("metrics collector captures LCP/INP/CLS/FCP/TTFB/bfcache and reports once to Umami", () => {
    const tracked = [];
    const observerCallbacks = {};
    class MockPO {
      constructor(cb) {
        this.cb = cb;
      }
      observe(opts) {
        observerCallbacks[opts.type] = this.cb;
      }
      takeRecords() {
        return [];
      }
      disconnect() {}
    }
    MockPO.supportedEntryTypes = [
      "largest-contentful-paint",
      "event",
      "long-animation-frame",
      "layout-shift",
      "paint"
    ];

    const localWinListeners = {};
    const localDocListeners = {};
    const testWin = {
      __YL_TELEMETRY_TEST__: true,
      location: { hostname: "localhost", pathname: "/products/sleep-salve.html" },
      umami: { track: (name, payload) => tracked.push({ name, payload }) },
      addEventListener: (t, fn) => {
        localWinListeners[t] = fn;
      }
    };
    const testDoc = {
      visibilityState: "visible",
      addEventListener: (t, fn) => {
        localDocListeners[t] = fn;
      }
    };

    const collector = telemetry.createMetricsCollector({
      window: testWin,
      document: testDoc,
      performance: {
        getEntriesByType: (t) =>
          t === "navigation"
            ? [{ responseStart: 220 }]
            : t === "resource"
              ? [
                  {
                    name: "https://yallternativeliving.com/hero.avif",
                    startTime: 320,
                    responseEnd: 900
                  }
                ]
              : []
      },
      PerformanceObserver: MockPO
    });
    collector.start();

    observerCallbacks["largest-contentful-paint"]({
      getEntries: () => [
        {
          startTime: 1450,
          url: "https://yallternativeliving.com/hero.avif",
          element: { tagName: "IMG", id: "pdpMainImage" }
        }
      ]
    });
    observerCallbacks.event({
      getEntries: () => [{ interactionId: 1, duration: 88 }]
    });
    observerCallbacks["long-animation-frame"]({
      getEntries: () => [
        {
          scripts: [
            { duration: 92, sourceURL: "https://yallternativeliving.com/assets/js/main.js?v=2" }
          ]
        }
      ]
    });
    observerCallbacks["layout-shift"]({
      getEntries: () => [
        {
          startTime: 500,
          value: 0.04,
          hadRecentInput: false,
          sources: [{ node: { tagName: "DIV", className: "hero-banner" } }]
        },
        { startTime: 800, value: 0.03, hadRecentInput: false, sources: [] },
        { startTime: 900, value: 0.5, hadRecentInput: true, sources: [] }
      ]
    });
    observerCallbacks.paint({
      getEntries: () => [{ name: "first-contentful-paint", startTime: 640 }]
    });

    localWinListeners.pageshow({ persisted: true });
    testDoc.visibilityState = "hidden";
    localDocListeners.visibilitychange();
    // Second pagehide must NOT report twice
    localWinListeners.pagehide();

    assert.strictEqual(tracked.length, 1, "reports exactly once");
    assert.strictEqual(tracked[0].name, "Web Vitals");
    const p = tracked[0].payload;
    assert.strictEqual(p.lcp, 1450);
    assert.strictEqual(p.lcpTtfb, 220);
    assert.strictEqual(p.lcpLoadDelay, 100);
    assert.strictEqual(p.lcpRenderDelay, 550);
    assert.strictEqual(p.lcpEl, "img#pdpMainImage");
    assert.strictEqual(p.inp, 88);
    assert.strictEqual(p.loafScript, "main.js");
    assert.strictEqual(p.cls, 70, "CLS scaled by 1000 (0.07 -> 70), ignoring hadRecentInput");
    assert.strictEqual(p.clsEl, "div.hero-banner");
    assert.strictEqual(p.fcp, 640);
    assert.strictEqual(p.ttfb, 220);
    assert.strictEqual(p.bfcache, true);
    assert.strictEqual(p.rating, "good");
    assert.strictEqual(p.path, "/products/sleep-salve.html");
  });

  await checkAsync(
    "Turnstile loader is inert when siteKey unset and lazy-loads on focusin when set",
    async () => {
      const scriptsInert = [];
      const inertRes = telemetry.initTurnstileLoader({
        window: { YL_CONTENT: { site: { turnstileSiteKey: "" } } },
        document: {
          addEventListener: () => {
            throw new Error("should not attach listeners when unset");
          },
          createElement: (t) => {
            scriptsInert.push(t);
            return createEl(t);
          }
        }
      });
      assert.strictEqual(inertRes.active, false);
      assert.strictEqual(scriptsInert.length, 0);

      // Configured siteKey: zero scripts until focusin on .contact-form
      const createdScripts = [];
      let focusHandler = null;
      const renderedWidgets = [];
      const formEl = createEl("form");
      formEl.className = "contact-form";
      const inputEl = createEl("input");
      inputEl.closest = (sel) => (sel.includes(".contact-form") ? formEl : null);
      const localHead = createEl("head");
      const tsWin = {
        YL_CONTENT: { site: { turnstileSiteKey: "0x4AAAAAAA_test_key" } },
        turnstile: null
      };
      const tsDoc = {
        head: localHead,
        addEventListener: (t, fn) => {
          if (t === "focusin") focusHandler = fn;
        },
        querySelector: () => null,
        createElement: (tag) => {
          const el = createEl(tag);
          if (tag === "script") createdScripts.push(el);
          return el;
        }
      };
      const activeRes = telemetry.initTurnstileLoader({ window: tsWin, document: tsDoc });
      assert.strictEqual(activeRes.active, true);
      assert.strictEqual(createdScripts.length, 0, "no script loaded before focusin");

      focusHandler({ target: inputEl });
      assert.strictEqual(createdScripts.length, 1, "script injected on first focusin");
      assert(
        createdScripts[0].src.includes(
          "challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
        )
      );

      const resetIds = [];
      tsWin.turnstile = {
        render: (slot, opts) => {
          renderedWidgets.push({ slot, opts });
          return "wid_contact_1";
        },
        getResponse: (id) => (id === "wid_contact_1" ? "tok_from_api" : ""),
        reset: (id) => resetIds.push(id)
      };
      createdScripts[0].dispatchEvent({ type: "load" });
      await new Promise((r) => setTimeout(r, 0));
      assert.strictEqual(renderedWidgets.length, 1, "widget rendered once into form");
      assert.strictEqual(renderedWidgets[0].opts.sitekey, "0x4AAAAAAA_test_key");
      assert.strictEqual(renderedWidgets[0].opts.action, "contact");
      assert.strictEqual(renderedWidgets[0].opts.responseFieldName, "cf-turnstile-response");
      assert.strictEqual(formEl.getAttribute("data-yl-turnstile-widget-id"), "wid_contact_1");
      assert.strictEqual(telemetry.getTurnstileToken(formEl, tsWin), "tok_from_api");
      assert.strictEqual(telemetry.resetTurnstile(formEl, tsWin), true);
      assert.deepStrictEqual(resetIds, ["wid_contact_1"]);

      /* Submit waits for the token (2026-12 audit: a quick or autofilled
         submit read an empty token and the Worker said "Bot check failed"). */
      const lateField = { value: "" };
      const lateForm = {
        getAttribute: (n) => (n === "data-yl-turnstile-rendered" ? "1" : null),
        querySelector: (sel) => (String(sel).includes("cf-turnstile-response") ? lateField : null)
      };
      setTimeout(() => {
        lateField.value = "tok_late";
      }, 250);
      const waitStart = Date.now();
      const lateToken = await telemetry.waitForTurnstileToken(lateForm, 3000);
      assert.strictEqual(lateToken, "tok_late", "waits for a token that arrives after submit");
      assert(Date.now() - waitStart >= 200, "...and really waited for it");
      const neverToken = await telemetry.waitForTurnstileToken(
        { getAttribute: () => "1", querySelector: () => ({ value: "" }) },
        300
      );
      assert.strictEqual(neverToken, "", "gives up with an empty token when none ever arrives");
      // A script that failed to load (a blocker) ends the wait at once, and
      // the form is sent for the Worker to judge rather than held for 6 s.
      const failedForm = {
        _ylTurnstileFailed: true,
        getAttribute: () => "1",
        querySelector: () => ({ value: "" })
      };
      const failedStart = Date.now();
      assert.strictEqual(await telemetry.waitForTurnstileToken(failedForm, 5000), "");
      assert(Date.now() - failedStart < 1000, "a failed script load does not hold the submit");
      // A widget that errored a moment ago retries by itself: the submit
      // waits out that retry and uses the token it produces, instead of
      // going to the Worker empty-handed.
      const retryField = { value: "" };
      const retryingForm = {
        _ylTurnstileFailed: true,
        _ylTurnstileFailedAt: Date.now(),
        getAttribute: () => "1",
        querySelector: () => retryField
      };
      setTimeout(() => {
        retryField.value = "tok_after_retry";
      }, 400);
      assert.strictEqual(
        await telemetry.waitForTurnstileToken(retryingForm, 5000),
        "tok_after_retry",
        "a submit just after a widget error waits for the widget's own retry"
      );
      const staleFailure = {
        _ylTurnstileFailed: true,
        _ylTurnstileFailedAt: Date.now() - 60000,
        getAttribute: () => "1",
        querySelector: () => ({ value: "" })
      };
      const staleStart = Date.now();
      assert.strictEqual(await telemetry.waitForTurnstileToken(staleFailure, 5000), "");
      assert(
        Date.now() - staleStart < 1000,
        "a widget that failed long ago does not hold the submit"
      );
      const readyForm = { querySelector: () => ({ value: "tok_now" }) };
      assert.strictEqual(await telemetry.waitForTurnstileToken(readyForm, 0), "tok_now");

      // Verify action resolution across all 5 protected surfaces (and safety skipped)
      assert.strictEqual(
        telemetry.resolveTurnstileAction({ className: "contact-form" }),
        "contact"
      );
      assert.strictEqual(telemetry.resolveTurnstileAction({ className: "review-form" }), "review");
      assert.strictEqual(
        telemetry.resolveTurnstileAction({ id: "restockAlertForm" }),
        "restock_alert"
      );
      assert.strictEqual(
        telemetry.resolveTurnstileAction({ id: "eventsMarketAlertForm" }),
        "market_alert"
      );
      assert.strictEqual(
        telemetry.resolveTurnstileAction({ id: "ordersRequestForm" }),
        "order_code"
      );
      assert.strictEqual(
        telemetry.resolveTurnstileAction({
          id: "ordersRequestForm",
          getAttribute: (name) => (name === "data-turnstile-action" ? "order_link" : null)
        }),
        "order_link"
      );
      assert.strictEqual(telemetry.resolveTurnstileAction({ id: "quizEmailForm" }), "quiz_routine");
      assert.strictEqual(telemetry.resolveTurnstileAction({ id: "pdpQaForm" }), "product_question");
      assert.strictEqual(
        telemetry.resolveTurnstileAction({ id: "safetyForm", className: "safety-form" }),
        ""
      );

      // Hidden-form Turnstile slot lookup & action-switch cleanup for #ordersRequestForm
      const turnstileLoader = require("../assets/js/turnstile-loader.js");
      let renderedSlot = null;
      let removedId = null;
      const parentSlot = {
        className: "yl-turnstile-slot",
        textContent: "widget-markup",
        querySelector: (sel) =>
          sel === 'input[name="cf-turnstile-response"]' ? { value: "tok-from-parent-slot" } : null
      };
      const attrs = {
        "data-turnstile-action": "order_code",
        "data-yl-turnstile-rendered": "1",
        "data-yl-turnstile-widget-id": "w-otp-1"
      };
      const ordersFormStub = {
        tagName: "FORM",
        id: "ordersRequestForm",
        _ylTurnstileWidgetId: "w-otp-1",
        _ylTurnstileAction: "order_code",
        parentElement: {
          querySelector: (sel) => (sel === ".yl-turnstile-slot" ? parentSlot : null)
        },
        querySelector: () => null,
        getAttribute: (k) => (Object.hasOwn(attrs, k) ? attrs[k] : null),
        setAttribute: (k, v) => {
          attrs[k] = String(v);
        },
        removeAttribute: (k) => {
          delete attrs[k];
        }
      };
      const otpTsWin = {
        YL_CONTENT: { site: { turnstileSiteKey: "0xtest" } },
        turnstile: {
          render: (slot, opts) => {
            renderedSlot = { slot, action: opts.action };
            return "w-otp-2";
          },
          remove: (id) => {
            removedId = id;
          },
          reset: () => {}
        }
      };
      assert.strictEqual(
        turnstileLoader.getTurnstileToken(ordersFormStub, otpTsWin),
        "tok-from-parent-slot"
      );
      attrs["data-turnstile-action"] = "order_link";
      assert.strictEqual(turnstileLoader.resetTurnstile(ordersFormStub, otpTsWin), true);
      assert.strictEqual(removedId, "w-otp-1");
      assert.strictEqual(parentSlot.textContent, "");
      assert.strictEqual(ordersFormStub.getAttribute("data-yl-turnstile-rendered"), null);
      const loaderHandle = turnstileLoader.initTurnstileLoader({
        window: otpTsWin,
        document: {
          addEventListener: () => {},
          querySelector: () => null,
          createElement: () => ({})
        },
        listen: false
      });
      loaderHandle.mountIntoForm(ordersFormStub);
      assert.strictEqual(ordersFormStub._ylTurnstileAction, "order_link");
      void renderedSlot;
    }
  );

  check(
    "metrics collector flushes buffered takeRecords() into handlers before disconnecting",
    () => {
      const tracked = [];
      const lifecycleOrder = [];
      const bufferedByType = {
        "largest-contentful-paint": [
          {
            startTime: 1820,
            url: "https://yallternativeliving.com/hero.avif",
            element: { tagName: "IMG", id: "heroImg" }
          }
        ],
        event: [{ interactionId: 7, duration: 112 }],
        "long-animation-frame": [
          {
            scripts: [
              { duration: 75, sourceURL: "https://yallternativeliving.com/assets/js/cart.js?v=1" }
            ]
          }
        ],
        "layout-shift": [
          {
            startTime: 400,
            value: 0.06,
            hadRecentInput: false,
            sources: [{ node: { tagName: "SECTION", className: "promo-strip" } }]
          }
        ],
        paint: [{ name: "first-contentful-paint", startTime: 510 }]
      };

      class BufferedPO {
        constructor(cb) {
          this.cb = cb;
          this.type = "";
        }
        observe(opts) {
          this.type = opts.type;
        }
        takeRecords() {
          lifecycleOrder.push(`takeRecords:${this.type}`);
          const recs = bufferedByType[this.type] || [];
          bufferedByType[this.type] = [];
          return recs;
        }
        disconnect() {
          lifecycleOrder.push(`disconnect:${this.type}`);
        }
      }
      BufferedPO.supportedEntryTypes = Object.keys(bufferedByType);

      const testWin = {
        __YL_TELEMETRY_TEST__: true,
        location: { hostname: "localhost", pathname: "/shop.html" },
        umami: { track: (name, payload) => tracked.push({ name, payload }) },
        addEventListener: () => {}
      };
      const testDoc = {
        visibilityState: "visible",
        addEventListener: () => {}
      };

      const collector = telemetry.createMetricsCollector({
        window: testWin,
        document: testDoc,
        performance: {
          getEntriesByType: (t) => (t === "navigation" ? [{ responseStart: 150 }] : [])
        },
        PerformanceObserver: BufferedPO
      });
      collector.start();

      assert.strictEqual(collector.getState().lcp, null, "lcp is null before report flush");
      assert.strictEqual(collector.report(), true, "report succeeds after flushing takeRecords()");

      const st = collector.getState();
      assert.strictEqual(st.lcp, 1820, "flushed LCP updates collector state");
      assert.strictEqual(st.inp, 112, "flushed INP updates collector state");
      assert.strictEqual(st.loafScript, "cart.js", "flushed LoAF updates collector state");
      assert.strictEqual(st.cls, 0.06, "flushed CLS updates collector state");
      assert.strictEqual(st.fcp, 510, "flushed FCP updates collector state");

      assert.strictEqual(tracked.length, 1, "sends Web Vitals payload to umami.track");
      const p = tracked[0].payload;
      assert.strictEqual(p.lcp, 1820);
      assert.strictEqual(p.lcpEl, "img#heroImg");
      assert.strictEqual(p.inp, 112);
      assert.strictEqual(p.loafScript, "cart.js");
      assert.strictEqual(p.cls, 60);
      assert.strictEqual(p.clsEl, "section.promo-strip");
      assert.strictEqual(p.fcp, 510);

      for (const type of BufferedPO.supportedEntryTypes) {
        const takeIdx = lifecycleOrder.indexOf(`takeRecords:${type}`);
        const discIdx = lifecycleOrder.indexOf(`disconnect:${type}`);
        assert(
          takeIdx !== -1 && discIdx !== -1 && takeIdx < discIdx,
          `${type} flushes before disconnect`
        );
      }
    }
  );

  await checkAsync(
    "Turnstile loader settles error on existing script tag and allows subsequent retry",
    async () => {
      const localHead = createEl("head");
      const existingScript = createEl("script");
      existingScript.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      localHead.appendChild(existingScript);

      const injectedScripts = [];
      const tsWin = {
        YL_CONTENT: { site: { turnstileSiteKey: "0x4AAAAAAA_existing_key" } },
        turnstile: null
      };
      const tsDoc = {
        head: localHead,
        addEventListener: () => {},
        querySelector: (sel) =>
          String(sel).includes("challenges.cloudflare.com/turnstile") &&
          localHead.children.includes(existingScript)
            ? existingScript
            : null,
        createElement: (tag) => {
          const el = createEl(tag);
          if (tag === "script") injectedScripts.push(el);
          return el;
        }
      };

      const loader = telemetry.initTurnstileLoader({ window: tsWin, document: tsDoc });
      const firstAttempt = loader.loadScript();
      existingScript.dispatchEvent({ type: "error" });
      const firstResult = await firstAttempt;
      assert.strictEqual(
        firstResult,
        null,
        "existing script error resolves null instead of hanging"
      );
      assert.strictEqual(
        localHead.children.includes(existingScript),
        false,
        "failed existing script is detached so retry injects a fresh tag"
      );

      const secondAttempt = loader.loadScript();
      assert.strictEqual(injectedScripts.length, 1, "retry injects a fresh Turnstile script tag");
      tsWin.turnstile = { render: () => "wid_after_existing_error" };
      injectedScripts[0].dispatchEvent({ type: "load" });
      const secondResult = await secondAttempt;
      assert.strictEqual(
        secondResult,
        tsWin.turnstile,
        "subsequent loadScript() resolves with turnstile API after retry"
      );
    }
  );

  await checkAsync(
    "Turnstile retry after failed script load clears _ylTurnstileFailed and waits for new token",
    async () => {
      const localHead = createEl("head");
      const createdScripts = [];
      let focusHandler = null;
      const responseField = { value: "" };
      const formEl = createEl("form");
      formEl.className = "contact-form";
      const origQuerySelector = formEl.querySelector.bind(formEl);
      formEl.querySelector = (sel) =>
        String(sel).includes("cf-turnstile-response") ? responseField : origQuerySelector(sel);
      const inputEl = createEl("input");
      inputEl.closest = (sel) => (sel.includes(".contact-form") ? formEl : null);

      const tsWin = {
        YL_CONTENT: { site: { turnstileSiteKey: "0x4AAAAAAA_retry_key" } },
        turnstile: null
      };
      const tsDoc = {
        head: localHead,
        addEventListener: (t, fn) => {
          if (t === "focusin") focusHandler = fn;
        },
        querySelector: (sel) =>
          String(sel).includes("challenges.cloudflare.com/turnstile")
            ? localHead.children.find((c) => c.tagName === "SCRIPT") || null
            : null,
        createElement: (tag) => {
          const el = createEl(tag);
          if (tag === "script") createdScripts.push(el);
          return el;
        }
      };

      telemetry.initTurnstileLoader({ window: tsWin, document: tsDoc });
      focusHandler({ target: inputEl });
      assert.strictEqual(createdScripts.length, 1, "first focus injects Turnstile script");

      // Simulate transient network failure on initial script load
      createdScripts[0].dispatchEvent({ type: "error" });
      await new Promise((r) => setTimeout(r, 0));
      assert.strictEqual(formEl._ylTurnstileFailed, true, "failed script sets _ylTurnstileFailed");
      assert.strictEqual(
        formEl.getAttribute("data-yl-turnstile-rendered"),
        null,
        "failed script clears rendered marker so retry can mount"
      );

      // Retry submission once network recovers: must clear _ylTurnstileFailed and wait for token
      const retryStart = Date.now();
      const tokenPromise = telemetry.waitForTurnstileToken(formEl, 3000);
      assert.strictEqual(
        formEl._ylTurnstileFailed,
        false,
        "retry mount clears stale _ylTurnstileFailed flag before waiting"
      );
      assert.strictEqual(createdScripts.length, 2, "retry injects a fresh script tag");

      setTimeout(() => {
        tsWin.turnstile = {
          render: () => {
            responseField.value = "tok_recovered_after_retry";
            return "wid_recovered";
          }
        };
        createdScripts[1].dispatchEvent({ type: "load" });
      }, 150);

      const recoveredToken = await tokenPromise;
      assert.strictEqual(
        recoveredToken,
        "tok_recovered_after_retry",
        "waitForTurnstileToken resolves with retried token instead of empty string"
      );
      assert(Date.now() - retryStart >= 100, "waited for retried script and token rather than 0ms");
    }
  );

  await checkAsync(
    "Turnstile lazy facade loads turnstile-loader.js on demand via loadModule or script fallback and fails open",
    async () => {
      const telemetryPath = require.resolve(path.join(ROOT, "assets/js/telemetry.js"));
      const loaderMod = require(path.join(ROOT, "assets/js/turnstile-loader.js"));
      const prevTurnstileLoader = mockWindow.YL_TURNSTILE_LOADER;
      const prevSiteKey = mockWindow.YL_CONTENT?.site?.turnstileSiteKey;
      delete mockWindow.YL_TURNSTILE_LOADER;
      if (mockWindow.YL_CONTENT?.site) delete mockWindow.YL_CONTENT.site.turnstileSiteKey;
      try {
        // 1. Via YL_UTILS.loadModule: zero loads before interaction, loads once on focusin
        delete require.cache[telemetryPath];
        const lazyTel = require(telemetryPath);
        const loadCalls = [];
        const cfScripts = [];
        let focusHandler = null;
        const formEl = createEl("form");
        formEl.className = "contact-form";
        const inputEl = createEl("input");
        inputEl.closest = (sel) => (sel.includes(".contact-form") ? formEl : null);
        const localHead = createEl("head");
        const lazyWin = {
          YL_CONTENT: { site: { turnstileSiteKey: "0x4AAAAAAA_lazy_key" } },
          YL_UTILS: {
            loadModule: (name, globalName) => {
              loadCalls.push({ name, globalName });
              lazyWin[globalName] = loaderMod;
              return Promise.resolve(loaderMod);
            }
          },
          turnstile: {
            render: () => "wid_lazy_1",
            getResponse: (id) => (id === "wid_lazy_1" ? "tok_lazy_ok" : ""),
            reset: () => {}
          }
        };
        const lazyDoc = {
          head: localHead,
          addEventListener: (t, fn) => {
            if (t === "focusin") focusHandler = fn;
          },
          querySelector: () => null,
          createElement: (tag) => {
            const el = createEl(tag);
            if (tag === "script") cfScripts.push(el);
            return el;
          }
        };

        const res = lazyTel.initTurnstileLoader({ window: lazyWin, document: lazyDoc, lazy: true });
        assert.strictEqual(res.active, true);
        assert.strictEqual(loadCalls.length, 0, "no lazy module load before user interaction");
        assert.strictEqual(cfScripts.length, 0, "no Cloudflare script before user interaction");

        focusHandler({ target: inputEl });
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(loadCalls.length, 1, "turnstile-loader requested once on focusin");
        assert.deepStrictEqual(loadCalls[0], {
          name: "turnstile-loader",
          globalName: "YL_TURNSTILE_LOADER"
        });
        assert.strictEqual(formEl.getAttribute("data-yl-turnstile-widget-id"), "wid_lazy_1");
        assert.strictEqual(await lazyTel.waitForTurnstileToken(formEl, 500), "tok_lazy_ok");

        // 2. Fail-open when loadModule rejects
        delete require.cache[telemetryPath];
        const failTel = require(telemetryPath);
        const failWin = {
          YL_CONTENT: { site: { turnstileSiteKey: "0x4AAAAAAA_fail_key" } },
          YL_UTILS: {
            loadModule: () => Promise.reject(new Error("offline"))
          }
        };
        const failDoc = {
          head: createEl("head"),
          addEventListener: () => {},
          querySelector: () => null,
          createElement: (t) => createEl(t)
        };
        failTel.initTurnstileLoader({ window: failWin, document: failDoc, lazy: true });
        const failForm = createEl("form");
        failForm.className = "contact-form";
        assert.strictEqual(
          await failTel.waitForTurnstileToken(failForm, 500),
          "",
          "waitForTurnstileToken resolves empty string when turnstile-loader fails to load"
        );

        // 3. Script-tag fallback when YL_UTILS is absent
        delete require.cache[telemetryPath];
        const fallbackTel = require(telemetryPath);
        const injected = [];
        const fbWin = {
          YL_CONTENT: { site: { turnstileSiteKey: "0x4AAAAAAA_fb_key" } },
          turnstile: {
            render: () => "wid_fb_1",
            getResponse: () => "tok_fb_1",
            reset: () => {}
          }
        };
        const fbDoc = {
          head: {
            appendChild: (s) => {
              injected.push(s);
              fbWin.YL_TURNSTILE_LOADER = loaderMod;
              if (typeof s.onload === "function") s.onload();
            }
          },
          addEventListener: () => {},
          querySelector: () => null,
          createElement: (t) => createEl(t)
        };
        fallbackTel.initTurnstileLoader({ window: fbWin, document: fbDoc, lazy: true });
        const fbForm = createEl("form");
        fbForm.className = "contact-form";
        const fbTok = await fallbackTel.waitForTurnstileToken(fbForm, 1000);
        assert.strictEqual(injected.length, 1, "script fallback injects turnstile-loader.js once");
        assert.strictEqual(injected[0].src, "/assets/js/turnstile-loader.js");
        assert.strictEqual(fbTok, "tok_fb_1");

        // Restore cached telemetry module for any later tests
        delete require.cache[telemetryPath];
      } finally {
        if (prevTurnstileLoader === undefined) delete mockWindow.YL_TURNSTILE_LOADER;
        else mockWindow.YL_TURNSTILE_LOADER = prevTurnstileLoader;
        if (mockWindow.YL_CONTENT?.site) {
          if (prevSiteKey === undefined) delete mockWindow.YL_CONTENT.site.turnstileSiteKey;
          else mockWindow.YL_CONTENT.site.turnstileSiteKey = prevSiteKey;
        }
      }
    }
  );

  // =========================================================================
  // 2. webmcp-tools.js
  // =========================================================================
  console.log("\n--- 2. webmcp-tools.js (WebMCP Storefront Tools) ---");

  check("WebMCP registration is a safe no-op when modelContext is absent", () => {
    const res = webmcp.registerWebMcpTools({ document: {}, navigator: {}, window: mockWindow });
    assert.strictEqual(res.registered, false);
    assert.strictEqual(res.count, 0);
  });

  await checkAsync(
    "WebMCP registers 5 tools, aborts cleanly on pagehide/re-register, and validates inputs",
    async () => {
      const registrations = [];
      const localWinEvents = {};
      const mockMc = {
        registerTool: (tool, opts) => {
          registrations.push({ tool, signal: opts && opts.signal });
        }
      };
      const envWin = Object.assign({}, mockWindow, {
        addEventListener: (t, fn) => {
          localWinEvents[t] = fn;
        }
      });

      const first = webmcp.registerWebMcpTools({
        document: { modelContext: mockMc },
        navigator: {},
        window: envWin
      });
      assert.strictEqual(first.registered, true);
      assert.strictEqual(first.count, 5);
      assert.strictEqual(first.controller.signal.aborted, false);

      // Re-registering aborts previous controller so tools never duplicate
      const second = webmcp.registerWebMcpTools({
        document: { modelContext: mockMc },
        navigator: {},
        window: envWin
      });
      assert.strictEqual(first.controller.signal.aborted, true, "prior registration aborted");
      assert.strictEqual(second.controller.signal.aborted, false);

      const byName = {};
      second.tools.forEach((t) => {
        byName[t.name] = t;
      });
      assert.deepStrictEqual(Object.keys(byName).sort(), [
        "add_to_cart",
        "ask_store_policies",
        "get_cart",
        "get_product_details",
        "search_catalog"
      ]);

      // 1. search_catalog
      const searchRes = byName.search_catalog.execute({ query: "lavender", maxResults: 3 });
      assert(searchRes.items.length > 0 && searchRes.items.length <= 3, "bounded search results");
      assert(searchRes.items[0].id && searchRes.items[0].url.startsWith("/"), "clean item schema");
      // Medical term routing honored!
      const medRes = byName.search_catalog.execute({ query: "eczema" });
      assert.deepStrictEqual(medRes.items, [], "search_catalog returns 0 products for eczema");
      assert(
        medRes.notice && medRes.notice.includes("not medicines"),
        "includes compliance notice"
      );

      // 2. get_product_details (direct fixture object)
      const prodRes = byName.get_product_details.execute({ productId: "frankincense-salve" });
      assert.strictEqual(prodRes.id, "frankincense-salve");
      assert(Array.isArray(prodRes.ingredients) && prodRes.ingredients.length > 0);
      assert(prodRes.variants && prodRes.variants.options.length === 2);
      assert(typeof prodRes.storage === "string" && prodRes.storage.length > 0);
      assert.strictEqual(prodRes.inStock, true);
      const missingProd = byName.get_product_details.execute({ productId: "nope-not-real" });
      assert(missingProd.error, "missing product returns error");

      // 2b. get_product_details with stripped YL_PRODUCTS + lazy YL_PRODUCT_DETAILS
      const buildSiteData = require("./build-site-data.js");
      const strippedCatalog = buildSiteData.projectClientCatalog(productsJson);
      const lazyDetails = buildSiteData.projectProductDetails(productsJson);
      const prevProducts = envWin.YL_PRODUCTS;
      const prevDetails = envWin.YL_PRODUCT_DETAILS;
      try {
        envWin.YL_PRODUCTS = strippedCatalog;
        envWin.YL_PRODUCT_DETAILS = lazyDetails;
        const lazyRes = byName.get_product_details.execute({ productId: "frankincense-salve" });
        assert.strictEqual(
          lazyRes.storage,
          prodRes.storage,
          "get_product_details reads storage from window.YL_PRODUCT_DETAILS when omitted from YL_PRODUCTS"
        );
        delete envWin.YL_PRODUCT_DETAILS;
        const offlineRes = byName.get_product_details.execute({ productId: "frankincense-salve" });
        assert.strictEqual(
          offlineRes.storage,
          "",
          "get_product_details falls back to empty string when YL_PRODUCT_DETAILS is unavailable"
        );

        // 2c. search_catalog fallback with stripped YL_PRODUCTS + lazy YL_SEARCH_INDEX keywords
        const prevSearch = envWin.YL_SEARCH;
        const prevSearchIdx = envWin.YL_SEARCH_INDEX;
        try {
          delete envWin.YL_SEARCH;
          envWin.YL_SEARCH_INDEX = {
            products: [{ id: "frankincense-salve", keywords: ["lazywebmcptoken"] }]
          };
          const kwRes = byName.search_catalog.execute({ query: "lazywebmcptoken" });
          assert(
            kwRes.items.some((item) => item.id === "frankincense-salve"),
            "search_catalog fallback reads keywords from YL_SEARCH_INDEX when omitted from YL_PRODUCTS"
          );
        } finally {
          if (prevSearch === undefined) delete envWin.YL_SEARCH;
          else envWin.YL_SEARCH = prevSearch;
          if (prevSearchIdx === undefined) delete envWin.YL_SEARCH_INDEX;
          else envWin.YL_SEARCH_INDEX = prevSearchIdx;
        }
      } finally {
        envWin.YL_PRODUCTS = prevProducts;
        if (prevDetails === undefined) delete envWin.YL_PRODUCT_DETAILS;
        else envWin.YL_PRODUCT_DETAILS = prevDetails;
      }

      // 3. add_to_cart validation & variant enforcement + get_cart
      YLCart.clear();
      const missingVar = await byName.add_to_cart.execute({ productId: "frankincense-salve" });
      assert.strictEqual(missingVar.ok, false, "variant required when product has options");
      assert(
        Array.isArray(missingVar.validOptions) && missingVar.validOptions.includes("2 oz"),
        "lists valid options"
      );

      const badVar = await byName.add_to_cart.execute({
        productId: "frankincense-salve",
        variant: "99 oz"
      });
      assert.strictEqual(badVar.ok, false, "invalid variant rejected");

      const soldOutVar = await byName.add_to_cart.execute({
        productId: "tank-top",
        variant: "S"
      });
      assert.strictEqual(soldOutVar.ok, false, "sold-out variant S rejected");

      const okAdd = await byName.add_to_cart.execute({
        productId: "frankincense-salve",
        variant: "2 oz",
        qty: 2
      });
      assert.strictEqual(okAdd.ok, true, "valid variant add succeeds");
      assert.strictEqual(okAdd.cart.itemCount, 2);
      assert.strictEqual(okAdd.cart.subtotal, 40);
      assert.strictEqual(okAdd.cart.freeShippingRemaining, 0);

      // 4. get_cart omits PII
      const cartSummary = byName.get_cart.execute();
      assert.strictEqual(cartSummary.itemCount, 2);
      assert.strictEqual(cartSummary.items[0].variant, "2 oz");
      assert(!("checkoutUrl" in cartSummary), "no checkout URL leaked");

      // 5. ask_store_policies
      for (const topic of ["shipping", "returns", "pickup", "ingredients", "loyalty", "contact"]) {
        const pol = byName.ask_store_policies.execute({ topic });
        assert.strictEqual(pol.topic, topic);
        assert(
          typeof pol.summary === "string" && pol.summary.length > 10,
          "policy copy for " + topic
        );
      }
      assert(byName.ask_store_policies.execute({ topic: "unknown" }).error);

      // pagehide triggers AbortSignal cleanup
      localWinEvents.pagehide();
      assert.strictEqual(
        second.controller.signal.aborted,
        true,
        "pagehide aborts registered tools"
      );
    }
  );

  // =========================================================================
  // 3. main.js upgrades
  // =========================================================================
  console.log("\n--- 3. main.js (Fuzzy Search, Spanish Aliases, Medical Safety, PDP, Compare) ---");

  check("damerauLevenshtein computes bounded edit distance with transpositions", () => {
    assert.strictEqual(mainJs.damerauLevenshtein("lavender", "lavendar", 2), 1);
    assert.strictEqual(mainJs.damerauLevenshtein("frankincense", "frankinsense", 2), 1);
    assert.strictEqual(mainJs.damerauLevenshtein("magnesium", "magnesum", 2), 1);
    assert.strictEqual(mainJs.damerauLevenshtein("deodorant", "deoderant", 2), 1);
    assert.strictEqual(mainJs.damerauLevenshtein("salve", "savle", 2), 1, "transposition = 1");
    assert(mainJs.damerauLevenshtein("salve", "completelydifferent", 2) > 2);
  });

  check(
    "searchGlobal finds typos (lavendar, frankinsense, magnesum, deoderant) even without synonym table",
    () => {
      // 1. Against real shipped search-data.js
      const magRes = mainJs.searchGlobal("magnesum");
      assert(
        magRes.products.some((p) => p.id === "sleep-salve"),
        "real index: 'magnesum' finds sleep-salve via fuzzy fallback"
      );
      assert(
        mainJs.searchGlobal("lavendar").products.some((p) => p.id === "lavender-soak"),
        "real index: 'lavendar' finds lavender-soak"
      );
      assert(
        mainJs.searchGlobal("frankinsense").products.some((p) => p.id === "frankincense-salve"),
        "real index: 'frankinsense' finds frankincense-salve"
      );
      assert(
        mainJs.searchGlobal("deoderant").products.length > 0,
        "real index: 'deoderant' finds deodorant"
      );

      // 2. Against a synonym-free index to prove true algorithmic fuzzy matching
      const realIndex = mockWindow.YL_SEARCH_INDEX;
      try {
        mockWindow.YL_SEARCH_INDEX = {
          version: "test-fuzzy",
          products: realIndex.products.map((p) => Object.assign({}, p, { autoKeywords: [] })),
          journal: [],
          events: [],
          faq: [],
          synonyms: {},
          autoSynonyms: {},
          medicalQueryTerms: realIndex.medicalQueryTerms
        };
        mainJs._resetState();
        assert(
          mainJs.searchGlobal("lavendar").products.some((p) => p.id === "lavender-soak"),
          "synonym-free: 'lavendar' fuzzy matches lavender"
        );
        assert(
          mainJs.searchGlobal("frankinsense").products.some((p) => p.id === "frankincense-salve"),
          "synonym-free: 'frankinsense' fuzzy matches frankincense"
        );
        assert(
          mainJs.searchGlobal("magnesum").products.some((p) => p.id === "sleep-salve"),
          "synonym-free: 'magnesum' fuzzy matches magnesium"
        );
        assert(
          mainJs.searchGlobal("deoderant").products.some((p) => p.id.includes("deodorant")),
          "synonym-free: 'deoderant' fuzzy matches deodorant"
        );
        // Medical term STILL strictly blocked!
        const med = mainJs.searchGlobal("eczema");
        assert.deepStrictEqual(med.products, [], "'eczema' returns 0 products");
        assert(
          med.medical && med.medical.terms.includes("eczema"),
          "'eczema' returns medical route"
        );
      } finally {
        mockWindow.YL_SEARCH_INDEX = realIndex;
        mainJs._resetState();
      }
    }
  );

  check(
    "Bilingual Spanish search queries (dormir, pomada, bálsamo, baño, envío, incienso, sin aroma, vegano, devolución, llavero, dolor muscular) resolve accurately",
    () => {
      assert(
        mainJs.searchGlobal("dormir").products.some((p) => p.id === "sleep-salve"),
        "'dormir' finds sleep-salve"
      );
      assert(
        mainJs.searchGlobal("pomada").products.some((p) => p.id === "frankincense-salve"),
        "'pomada' finds salves"
      );
      assert(
        mainJs
          .searchGlobal("bálsamo")
          .products.some((p) => p.id === "miracle-balm" || p.id === "frankincense-salve"),
        "accented 'bálsamo' finds balms/salves"
      );
      assert(
        mainJs
          .searchGlobal("baño")
          .products.some((p) => p.id === "lavender-soak" || p.id === "bath-tea"),
        "accented 'baño' finds bath soaks"
      );
      assert(
        mainJs.searchGlobal("incienso").products.some((p) => p.id === "frankincense-salve"),
        "'incienso' finds frankincense-salve"
      );
      assert(mainJs.searchGlobal("envío").faq.length > 0, "accented 'envío' finds shipping FAQs");

      // Expanded single-word Spanish aliases
      const veganoRes = mainJs.searchGlobal("vegano");
      assert(
        veganoRes.products.length > 0 &&
          veganoRes.products.some((p) => Array.isArray(p.tags) && p.tags.includes("vegan")),
        "'vegano' finds vegan products"
      );
      const veganaRes = mainJs.searchGlobal("vegana");
      assert(
        veganaRes.products.length > 0 &&
          veganaRes.products.some((p) => Array.isArray(p.tags) && p.tags.includes("vegan")),
        "'vegana' finds vegan products"
      );
      assert(
        mainJs.searchGlobal("devolución").faq.length > 0,
        "accented 'devolución' finds return FAQs"
      );
      assert(
        mainJs.searchGlobal("llavero").products.some((p) => p.id === "protection-keychain"),
        "'llavero' finds protection-keychain"
      );
      assert(
        mainJs.searchGlobal("llaveros").products.some((p) => p.id === "protection-keychain"),
        "'llaveros' finds protection-keychain"
      );

      // Multi-word Spanish phrases
      const sinAromaRes = mainJs.searchGlobal("sin aroma");
      const unscentedRes = mainJs.searchGlobal("unscented");
      assert(
        sinAromaRes.products.length > 0 && sinAromaRes.products[0].id === "miracle-balm",
        "'sin aroma' ranks unscented miracle-balm first"
      );
      assert.deepStrictEqual(
        sinAromaRes.products.map((p) => p.id),
        unscentedRes.products.map((p) => p.id),
        "'sin aroma' returns the exact same unscented product set as 'unscented'"
      );
      assert(
        !sinAromaRes.products.some(
          (p) => p.id === "cleansing-spray" || p.id === "porch-sweep-spray"
        ),
        "'sin aroma' does not let 'aroma' match scented aromatherapy sprays"
      );
      assert(
        mainJs.expandTokensWithSynonyms(["sin", "aroma"]).indexOf("aroma") === -1,
        "expandTokensWithSynonyms replaces 'sin aroma' without leaking 'aroma'"
      );
      assert(
        mainJs.expandTokensWithSynonyms(["aroma"]).includes("aroma") &&
          !mainJs.expandTokensWithSynonyms(["aroma"]).includes("unscented"),
        "standalone 'aroma' stays intact and does not trigger 'sin aroma' phrase replacement"
      );
      assert(
        mainJs.searchGlobal("dolor muscular").products.some((p) => p.id === "backroad-soak"),
        "'dolor muscular' finds sore-muscle products"
      );

      // Unreachable mosquitos alias removed; medical term safety STILL holds for 'eczema' and 'mosquitos'
      assert(
        !Object.hasOwn(mainJs.SPANISH_SEARCH_ALIASES, "mosquitos"),
        "'mosquitos' removed from SPANISH_SEARCH_ALIASES"
      );
      assert.deepStrictEqual(mainJs.searchGlobal("eczema").products, [], "'eczema' still blocked");
      const mosqRes = mainJs.searchGlobal("mosquitos");
      assert.deepStrictEqual(
        mosqRes.products,
        [],
        "'mosquitos' still blocked by medicalQueryRoute"
      );
      assert(
        mosqRes.medical && mosqRes.medical.concern === "outdoor-defense",
        "'mosquitos' routes to outdoor-defense medical banner"
      );
    }
  );

  check(
    "medicalNoteHtml emits data-i18n attributes while preserving verbatim English compliance copy",
    () => {
      const mosqRoute = mainJs.medicalQueryRoute("mosquitos");
      assert(mosqRoute, "mosquitos triggers medicalQueryRoute");
      const mosqHtml = mainJs.medicalNoteHtml(mosqRoute);
      assert(
        mosqHtml.includes('data-i18n="search.medicalNoteLede"'),
        "medicalNoteHtml includes data-i18n for lede"
      );
      assert(
        mosqHtml.includes('data-i18n="search.medicalInviteOutdoor"'),
        "medicalNoteHtml includes data-i18n for outdoor-defense shelf invitation"
      );
      assert(
        mosqHtml.includes('data-i18n="search.medicalStartHere"'),
        "medicalNoteHtml includes data-i18n for start here link"
      );
      const plainText = mosqHtml.replace(/<[^>]+>/g, "");
      assert.strictEqual(
        plainText,
        "We make comfort products, not medicines — nothing here is meant to diagnose, treat, cure or prevent anything. If you're looking for something kind to porch nights and trail days, start here.",
        "English compliance text stays verbatim"
      );

      const eczemaRoute = mainJs.medicalQueryRoute("eczema");
      assert(
        mainJs.medicalNoteHtml(eczemaRoute).includes('data-i18n="search.medicalInviteDrySkin"'),
        "dry-skin shelf emits search.medicalInviteDrySkin"
      );
      const insomniaRoute = mainJs.medicalQueryRoute("insomnia");
      assert(
        mainJs.medicalNoteHtml(insomniaRoute).includes('data-i18n="search.medicalInviteSleep"'),
        "sleep shelf emits search.medicalInviteSleep"
      );
      const painRoute = mainJs.medicalQueryRoute("arthritis");
      assert(
        mainJs.medicalNoteHtml(painRoute).includes('data-i18n="search.medicalInviteSoreMuscles"'),
        "sore-muscles shelf emits search.medicalInviteSoreMuscles"
      );
    }
  );

  check('Global Search renderResults emits data-i18n-tpl="tpl.priceFrom" via priceFromHTML', () => {
    const searchSrc = fs.readFileSync(path.join(ROOT, "assets/js/global-search.js"), "utf8");
    const renderIdx = searchSrc.indexOf("var searchFrom = pricePrefixFrom(prod);");
    assert(renderIdx !== -1, "Global Search renderResults calls pricePrefixFrom(prod)");
    const snippet = searchSrc.slice(renderIdx, renderIdx + 200);
    assert(
      snippet.includes("priceFromHTML(searchFrom)"),
      "Global Search renderResults uses priceFromHTML(searchFrom)"
    );
    assert(
      !snippet.includes('"From " + formatMoney(searchFrom)'),
      "Global Search renderResults does not hardcode '\"From \" + formatMoney(searchFrom)'"
    );
  });

  check("Recent searches store max 5 non-medical positive queries and can be cleared", () => {
    mainJs.clearRecentSearches();
    assert.deepStrictEqual(mainJs.getRecentSearches(), []);
    mainJs.recordRecentSearch("eczema", { totalCount: 0, medical: { terms: ["eczema"] } });
    mainJs.recordRecentSearch("nothing", { totalCount: 0, medical: null });
    assert.deepStrictEqual(mainJs.getRecentSearches(), [], "medical & 0-result queries not stored");
    ["one", "two", "three", "four", "five", "six"].forEach((q) => {
      mainJs.recordRecentSearch(q, { totalCount: 2, medical: null });
    });
    assert.deepStrictEqual(mainJs.getRecentSearches(), ["six", "five", "four", "three", "two"]);
    mainJs.clearRecentSearches();
    assert.deepStrictEqual(mainJs.getRecentSearches(), []);
  });

  check(
    "PDP ?variant= matching selects case-insensitive non-disabled option and updates DOM",
    () => {
      const r0 = createEl("input");
      r0.type = "radio";
      r0.value = "2 oz";
      r0.setAttribute("data-delta", "0");
      r0.checked = true;

      const r1 = createEl("input");
      r1.type = "radio";
      r1.value = "1 oz";
      r1.setAttribute("data-delta", "-6");

      const rSold = createEl("input");
      rSold.type = "radio";
      rSold.value = "4 oz";
      rSold.disabled = true;

      assert.strictEqual(mainJs.matchVariantOption([r0, r1, rSold], " 1 OZ "), r1);
      assert.strictEqual(
        mainJs.matchVariantOption([r0, r1, rSold], "4 oz"),
        null,
        "skips disabled option"
      );

      const groupEl = createEl("fieldset");
      groupEl.setAttribute("data-base-price", "20.00");
      groupEl._qsa = { 'input[type="radio"]': [r0, r1, rSold] };
      const priceValEl = createEl("span");
      priceValEl.textContent = "20";
      const priceEl = createEl("span");
      priceEl._qs = { ".pdp-price-value": priceValEl };
      const addBtn = createEl("button");
      const buyNowBtn = createEl("button");

      const prevSearch = mockWindow.location.search;
      mockWindow.location.search = "?variant=1+oz";
      customQueryMap = {
        ".pdp-details .pdp-variant-group": groupEl,
        ".pdp-details .pdp-price": priceEl
      };
      customByIdMap = { pdpAddToCart: addBtn };
      customQueryAllMap = {
        ".pdp-details .yl-buy-now, .pdp-actions .yl-buy-now": [buyNowBtn]
      };

      const applied = mainJs.initPdpVariantDeepLink();
      assert.strictEqual(applied, true);
      assert.strictEqual(r1.checked, true);
      assert.strictEqual(priceValEl.textContent, "14");
      assert.strictEqual(addBtn.getAttribute("data-item-custom1-value"), "1 oz");
      assert.strictEqual(buyNowBtn.getAttribute("data-item-custom1-value"), "1 oz");

      replacedUrl = null;
      mainJs.syncPdpVariantUrl("2 oz");
      assert(replacedUrl && replacedUrl.includes("variant=2+oz"), "replaceState syncs ?variant=");

      mockWindow.location.search = prevSearch;
      customQueryMap = {};
      customByIdMap = {};
      customQueryAllMap = {};
    }
  );

  check(
    "PDP variant swap replaces hero <picture> sources, syncs active thumb, and handles fallbacks",
    () => {
      const prevSearch = mockWindow.location.search;
      const prevCreateElement = mockDocument.createElement;
      const prevImages = mockWindow.YL_IMAGES;
      try {
        mockWindow.YL_IMAGES = {
          ...(prevImages || {}),
          "assets/img/shimmer-oil-alt2.jpg": {
            variants: {
              avif: [{ width: 800, file: "assets/img/opt/shimmer-oil-alt2-800.avif" }],
              webp: [{ width: 800, file: "assets/img/opt/shimmer-oil-alt2-800.webp" }]
            }
          }
        };

        mockDocument.createElement = (tag) => {
          const el = prevCreateElement(tag);
          if (tag === "div") {
            let parsedFirst = null;
            Object.defineProperty(el, "innerHTML", {
              get() {
                return el._innerHTML;
              },
              set(val) {
                el._innerHTML = String(val || "");
                const isPic = el._innerHTML.trim().startsWith("<picture");
                const fresh = prevCreateElement(isPic ? "picture" : "img");
                fresh._innerHTML = el._innerHTML;
                if (isPic) {
                  const imgChild = prevCreateElement("img");
                  fresh._qs = { img: imgChild };
                }
                parsedFirst = fresh;
              }
            });
            Object.defineProperty(el, "firstElementChild", {
              get() {
                return parsedFirst;
              }
            });
          }
          return el;
        };

        const r0 = createEl("input");
        r0.type = "radio";
        r0.value = "Seduction";
        r0.setAttribute("data-delta", "0");
        r0.setAttribute("data-image", "/assets/img/shimmer-oil-alt2.jpg");

        const r1 = createEl("input");
        r1.type = "radio";
        r1.value = "No Photo";
        r1.setAttribute("data-delta", "0");

        const groupEl = createEl("fieldset");
        groupEl.setAttribute("data-base-price", "19.00");
        groupEl._qsa = { 'input[type="radio"]': [r0, r1] };

        const thumb0 = createEl("button");
        thumb0.classList.add("is-active");
        thumb0.setAttribute("data-image", "/assets/img/shimmer-oil.jpg");
        thumb0.setAttribute("data-idx", "0");
        thumb0.setAttribute("aria-pressed", "true");

        const thumb1 = createEl("button");
        thumb1.setAttribute("data-image", "/assets/img/shimmer-oil-alt2.jpg");
        thumb1.setAttribute("data-idx", "2");
        thumb1.setAttribute("aria-pressed", "false");

        const galleryEl = createEl("div");
        galleryEl.setAttribute("data-product-id", "shimmer-oil");
        galleryEl._qsa = { ".pdp-thumb": [thumb0, thumb1] };

        let replacedNode = null;
        const pictureEl = createEl("picture");
        pictureEl.replaceWith = (fresh) => {
          replacedNode = fresh;
          customByIdMap.pdpMainImage = fresh.tagName === "IMG" ? fresh : fresh.querySelector("img");
        };

        const mainImgEl = createEl("img");
        mainImgEl.id = "pdpMainImage";
        mainImgEl.src = "/assets/img/shimmer-oil.jpg";
        mainImgEl.closest = (sel) => {
          if (sel === "picture") return pictureEl;
          if (sel === ".pdp-gallery") return galleryEl;
          return null;
        };

        mockWindow.location.search = "?variant=Seduction";
        customQueryMap = {
          ".pdp-details .pdp-variant-group": groupEl,
          ".pdp-gallery": galleryEl
        };
        customByIdMap = { pdpMainImage: mainImgEl };
        customQueryAllMap = {};

        const applied = mainJs.initPdpVariantDeepLink();
        assert.strictEqual(applied, true, "deep link applies matching variant");
        assert(replacedNode, "replaces hero <picture> element");
        assert.strictEqual(replacedNode.tagName, "PICTURE");
        assert(
          replacedNode._innerHTML.includes('type="image/avif"') &&
            replacedNode._innerHTML.includes("shimmer-oil-alt2-800.avif"),
          "rebuilt <picture> includes AVIF source"
        );
        assert(
          replacedNode._innerHTML.includes('type="image/webp"') &&
            replacedNode._innerHTML.includes("shimmer-oil-alt2-800.webp"),
          "rebuilt <picture> includes WebP source"
        );
        const freshImg = replacedNode.querySelector("img");
        assert.strictEqual(freshImg.id, "pdpMainImage", "preserves #pdpMainImage");
        assert.strictEqual(freshImg.className, "pdp-main-image", "preserves .pdp-main-image");
        assert.strictEqual(thumb0.classList.contains("is-active"), false);
        assert.strictEqual(thumb0.getAttribute("aria-pressed"), "false");
        assert.strictEqual(thumb1.classList.contains("is-active"), true);
        assert.strictEqual(thumb1.getAttribute("aria-pressed"), "true");

        // Selecting an option without data-image keeps hero photo and active thumb unchanged
        const prevReplaced = replacedNode;
        mockWindow.location.search = "?variant=No+Photo";
        const appliedNoImg = mainJs.initPdpVariantDeepLink();
        assert.strictEqual(appliedNoImg, true);
        assert.strictEqual(replacedNode, prevReplaced, "empty data-image does not replace hero");
        assert.strictEqual(thumb1.classList.contains("is-active"), true);
        assert.strictEqual(thumb1.getAttribute("aria-pressed"), "true");

        // Fallback to setting mainImgEl.src when product manifest/catalog entry is unavailable
        const fallbackImg = createEl("img");
        fallbackImg.id = "pdpMainImage";
        fallbackImg.src = "/assets/img/shimmer-oil.jpg";
        galleryEl.setAttribute("data-product-id", "unknown-product-id");
        customByIdMap = { pdpMainImage: fallbackImg };
        mockWindow.location.search = "?variant=Seduction";
        mainJs.initPdpVariantDeepLink();
        assert.strictEqual(
          fallbackImg.src,
          "/assets/img/shimmer-oil-alt2.jpg",
          "falls back to img.src when product data is unavailable"
        );
      } finally {
        mockWindow.location.search = prevSearch;
        mockDocument.createElement = prevCreateElement;
        mockWindow.YL_IMAGES = prevImages;
        customQueryMap = {};
        customByIdMap = {};
        customQueryAllMap = {};
      }
    }
  );

  check("Generated PDP HTML emits data-image on pdpVariant and pdpStickyVariant inputs", () => {
    const prodDir = path.join(ROOT, "assets/data/products");
    const variantPhotoProducts = fs
      .readdirSync(prodDir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(fs.readFileSync(path.join(prodDir, f), "utf8")))
      .filter(
        (p) =>
          p.variants &&
          Array.isArray(p.variants.options) &&
          p.variants.options.some((o) => o && o.image)
      );
    assert(
      variantPhotoProducts.length >= 2,
      "at least two products define option-level variant images"
    );
    for (const p of variantPhotoProducts) {
      const htmlPath = path.join(ROOT, "products", `${p.id}.html`);
      const html = fs.readFileSync(htmlPath, "utf8");
      for (const opt of p.variants.options) {
        if (!opt.image) continue;
        const expected = "/" + String(opt.image).replace(/^\/+/, "");
        const mainRe = new RegExp(
          `<input[^>]*name="pdpVariant"[^>]*data-image="${expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`
        );
        const stickyRe = new RegExp(
          `<input[^>]*name="pdpStickyVariant"[^>]*data-image="${expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`
        );
        assert(mainRe.test(html), `${p.id}.html pdpVariant emits data-image="${expected}"`);
        assert(stickyRe.test(html), `${p.id}.html pdpStickyVariant emits data-image="${expected}"`);
      }
    }
  });

  check("Product comparison caps at 3 items and renders accessible comparison table", () => {
    mainJs.clearCompareIds();
    assert.strictEqual(mainJs.toggleCompareId("frankincense-salve").added, true);
    assert.strictEqual(mainJs.toggleCompareId("sleep-salve").added, true);
    assert.strictEqual(mainJs.toggleCompareId("miracle-balm").added, true);
    const fourth = mainJs.toggleCompareId("shea-butter");
    assert.strictEqual(fourth.full, true, "enforces max 3 compare items");
    assert.strictEqual(mainJs.getCompareIds().length, 3);

    const byId = new Map(productsJson.products.map((p) => [p.id, p]));
    const salve = {
      ...byId.get("frankincense-salve"),
      allergens: ["tree-nuts", "beeswax", "sls"],
      tags: ["vegan", "essential-oil-free", "sensitive-safe"]
    };
    const tank = { ...byId.get("tank-top"), allergens: [], tags: [] };
    const gift = byId.get("yallternative-gift-card");
    assert(salve.id && tank.id && gift, "fixture products exist");

    const html = mainJs.renderCompareTableHtml([salve, tank, gift]);
    assert(html.includes('<table class="yl-compare-table">'));
    assert(html.includes("Scent Profile") && html.includes("Key Botanicals"));
    assert(
      html.includes("Allergens &amp; Sensitivities"),
      "includes Allergens & Sensitivities row"
    );
    assert(html.includes("Formula"), "includes Formula row");

    // Verify stripped product + window.YL_PRODUCT_DETAILS renders identical scent notes,
    // and missing YL_PRODUCT_DETAILS falls back cleanly to p.scent
    const buildSiteDataForCompare = require("./build-site-data.js");
    const strippedSalve = { ...salve };
    delete strippedSalve.scentProfile;
    const prevCompareDetails = mockWindow.YL_PRODUCT_DETAILS;
    try {
      mockWindow.YL_PRODUCT_DETAILS = buildSiteDataForCompare.projectProductDetails(productsJson);
      const lazyCompareHtml = mainJs.renderCompareTableHtml([strippedSalve, tank, gift]);
      assert.strictEqual(
        lazyCompareHtml,
        html,
        "renderCompareTableHtml reads scentProfile from window.YL_PRODUCT_DETAILS identically"
      );
      delete mockWindow.YL_PRODUCT_DETAILS;
      const offlineCompareHtml = mainJs.renderCompareTableHtml([strippedSalve]);
      assert(
        offlineCompareHtml.includes(
          buildSiteDataForCompare.escapeHtml(salve.scent || "Unscented / N/A")
        ) && !offlineCompareHtml.includes("yl-compare-notes"),
        "renderCompareTableHtml falls back cleanly to p.scent when YL_PRODUCT_DETAILS is unavailable"
      );
    } finally {
      if (prevCompareDetails === undefined) delete mockWindow.YL_PRODUCT_DETAILS;
      else mockWindow.YL_PRODUCT_DETAILS = prevCompareDetails;
    }

    // Multi-variant buyable products emit select controls + cart custom1 attrs
    assert(
      html.includes('data-compare-variant-for="frankincense-salve"'),
      "renders variant select for frankincense-salve"
    );
    assert(
      html.includes('data-item-custom1-name="Size"') &&
        html.includes('data-item-custom1-options="2 oz[+0.00]|1 oz[-6.00]"') &&
        html.includes('data-item-custom1-value="2 oz"'),
      "emits custom1 cart attributes for multi-variant product"
    );

    // Mixed sold-out variants default to first available and exclude sold-out options from cart attrs
    assert(html.includes('value="S" disabled'), "disables sold-out variant option S");
    assert(
      html.includes('value="L" selected'),
      "defaults selection to first non-sold-out variant L"
    );
    assert(
      html.includes('data-item-custom1-options="L[+0.00]|1X[+0.00]"') &&
        html.includes('data-item-custom1-value="L"'),
      "excludes sold-out options from cart custom1 options"
    );

    // Gift card stays View Product (no direct Add to Cart)
    assert(
      !html.includes('data-item-id="yallternative-gift-card"'),
      "excludes gift card from direct Add to Cart"
    );

    // Product with all variants sold out stays View Product
    const allSoldOut = {
      id: "all-sold-out-test",
      name: "All Sold Out Test",
      price: 25,
      inStock: true,
      stock: 5,
      variants: {
        name: "Size",
        options: [
          { label: "S", priceDelta: 0, soldOut: true },
          { label: "M", priceDelta: 0, soldOut: true }
        ]
      }
    };
    const soldOutHtml = mainJs.renderCompareTableHtml([allSoldOut]);
    assert(
      !soldOutHtml.includes('data-item-id="all-sold-out-test"') &&
        soldOutHtml.includes("View Product"),
      "excludes product with all variants sold out from direct Add to Cart"
    );

    // Allergens, Formula tags, fallbacks, and full (untruncated) ingredients
    assert(html.includes("Almond Oil / Tree Nuts"), "maps tree-nuts allergen label");
    assert(html.includes("Beeswax"), "maps beeswax allergen label");
    assert(html.includes("Sodium Lauryl Sulfate (SLS)"), "maps sls allergen label");
    assert(
      html.includes('data-i18n="compare.allergenTreeNuts"') &&
        html.includes('data-i18n="compare.allergenBeeswax"') &&
        html.includes('data-i18n="compare.allergenSls"'),
      "allergen badges emit data-i18n locale keys"
    );
    const esPhrases = require("../assets/data/locales/es.json").phrases;
    const makeCompare = require("../assets/js/product-compare.js");
    const esCompare = makeCompare({
      qsa: () => [],
      attrEsc: (s) => String(s || ""),
      rootAbsLink: (u) => "/" + u,
      rootAbsImage: (u) => "/" + u,
      getProductMap: () => new Map(),
      priceHTML: () => "$10",
      i18nTr: (k, _v, fb) => esPhrases[k] || fb
    });
    const allAllergensHtml = esCompare.renderCompareTableHtml([
      {
        id: "allergen-test-1",
        name: "Allergen Test 1",
        price: 10,
        inStock: true,
        allergens: [
          "tree-nuts",
          "beeswax",
          "baking-soda",
          "essential-oils",
          "lanolin",
          "soy",
          "fragrance",
          "sls"
        ]
      }
    ]);
    [
      "compare.allergenTreeNuts",
      "compare.allergenBeeswax",
      "compare.allergenBakingSoda",
      "compare.allergenEssentialOils",
      "compare.allergenLanolin",
      "compare.allergenSoy",
      "compare.allergenFragrance",
      "compare.allergenSls"
    ].forEach((k) => {
      assert(
        allAllergensHtml.includes(esPhrases[k]),
        "compare modal renders Spanish allergen label for " + k
      );
    });
    assert(
      html.includes("Vegan") &&
        html.includes("Essential Oil Free") &&
        html.includes("Sensitive Safe"),
      "maps formula tag labels"
    );
    assert(html.includes("None declared"), "renders None declared fallback for empty allergens");
    assert(html.includes("N/A"), "renders N/A fallback for empty tags");
    if (Array.isArray(salve.ingredients) && salve.ingredients.length > 6) {
      const lastIng = salve.ingredients[salve.ingredients.length - 1];
      assert(html.includes(lastIng), "renders full ingredient list past index 6 (" + lastIng + ")");
    }

    // Generated physical PDPs include Compare toggle; gift card PDP does not
    const salvePdp = fs.readFileSync(
      path.join(ROOT, "products", "frankincense-salve.html"),
      "utf8"
    );
    assert(
      salvePdp.includes("card-compare-btn") &&
        salvePdp.includes('data-compare-id="frankincense-salve"') &&
        salvePdp.includes('aria-pressed="false"'),
      "generated physical PDP includes compare toggle button"
    );
    const giftPdp = fs.readFileSync(
      path.join(ROOT, "products", "yallternative-gift-card.html"),
      "utf8"
    );
    assert(
      !giftPdp.includes('data-compare-id="yallternative-gift-card"'),
      "gift card PDP omits compare toggle button"
    );

    assert(
      html.includes("yl-compare-intensity") &&
        html.includes("Herbal &amp; Woodsy") &&
        html.includes("Medium"),
      "renders both scent family and scent intensity pill for scented products"
    );
    assert(
      html.includes("Unscented / N/A"),
      "preserves Unscented / N/A fallback for unscented items"
    );

    const conflictEnHtml = mainJs.renderCompareTableHtml([salve, tank], null, {
      allergens: ["tree-nuts", "beeswax"]
    });
    assert(
      conflictEnHtml.includes("yl-compare-allergen-conflict") &&
        conflictEnHtml.includes("yl-compare-warn-ico") &&
        conflictEnHtml.includes("Avoid: matches your allergen profile"),
      "marks matching allergen badges with conflict class, icon, and English warning note"
    );

    const conflictEsHtml = esCompare.renderCompareTableHtml(
      [
        {
          ...salve,
          scent: "Herbal & Woodsy",
          scentProfile: { intensity: "Strong", top: "Peppermint", heart: "Lavender", base: "Cedar" }
        }
      ],
      null,
      { allergens: ["beeswax"] }
    );
    assert(
      conflictEsHtml.includes("yl-compare-allergen-conflict") &&
        conflictEsHtml.includes(esPhrases["compare.allergenConflict"]) &&
        conflictEsHtml.includes(esPhrases["compare.intensityStrong"]),
      "renders Spanish conflict warning note and Spanish intensity pill"
    );

    const identicalA = {
      id: "same-a",
      name: "Same A",
      price: 20,
      inStock: true,
      stock: 5,
      allergens: ["beeswax"],
      tags: ["sensitive-safe"],
      ingredients: ["Beeswax", "Shea Butter"],
      rating: { value: 5, count: 4 }
    };
    const identicalB = {
      ...identicalA,
      id: "same-b",
      name: "Same B",
      price: 25
    };
    const diffHtml = mainJs.renderCompareTableHtml([identicalA, identicalB], null, {
      diffOnly: true
    });
    assert(
      diffHtml.includes('data-compare-same="1" hidden') &&
        diffHtml.includes('data-compare-row="action"') &&
        !diffHtml.includes('data-compare-row="action" data-compare-same="1"'),
      "hides identical rows when diffOnly is active while keeping Action row visible"
    );

    mainJs.clearCompareIds();
  });

  check(
    "contact.html?order= pre-fills message field when ref is valid and rejects hostile input",
    () => {
      assert.strictEqual(mainJs.sanitizeOrderRef("YL-2026_991"), "YL-2026_991");
      assert.strictEqual(mainJs.sanitizeOrderRef("<script>alert(1)</script>"), "");
      assert.strictEqual(mainJs.sanitizeOrderRef("ab"), "");

      const msgArea = createEl("textarea");
      msgArea.value = "";
      const form = createEl("form");
      form._qs = {
        'input[name="order"], input[name="order_ref"], #order': null,
        'textarea[name="message"], #message': msgArea
      };
      const applied = mainJs.prefillContactOrderRef([form], "?order=ORD_48219");
      assert.strictEqual(applied, "ORD_48219");
      assert.strictEqual(msgArea.value, "Order reference: ORD_48219\n\n");
    }
  );

  // =========================================================================
  // 4. cart.js upgrades
  // =========================================================================
  console.log("\n--- 4. cart.js (Buy Now, Embedded Checkout, Trust Badges) ---");

  check(
    "buildBuyNowPayload constructs single-item payload and sets uiMode only when pk_ is configured",
    () => {
      delete mockWindow.YL_CONTENT.site.stripePublishableKey;
      const hostedPayload = cartExports.buildBuyNowPayload({
        id: "frankincense-salve",
        variantLabel: "1 oz",
        qty: 2
      });
      assert.deepStrictEqual(hostedPayload.items, [
        { id: "frankincense-salve", qty: 2, variant: "1 oz" }
      ]);
      assert.strictEqual(
        hostedPayload.checkoutSource,
        "buy_now",
        "attaches checkoutSource='buy_now' to hosted Buy Now payload"
      );
      assert.strictEqual(
        hostedPayload.uiMode,
        undefined,
        "omits uiMode when stripePublishableKey unset"
      );

      mockWindow.YL_CONTENT.site.stripePublishableKey = "pk_test_1234567890abcdef";
      const embPayload = cartExports.buildBuyNowPayload({
        id: "sleep-salve",
        qty: 1
      });
      assert.strictEqual(embPayload.uiMode, "embedded", "sets uiMode='embedded' when pk_ set");
      assert.strictEqual(
        embPayload.checkoutSource,
        "buy_now",
        "attaches checkoutSource='buy_now' to embedded Buy Now payload"
      );
      delete mockWindow.YL_CONTENT.site.stripePublishableKey;
    }
  );

  check(
    "buildBuyNowPayload forwards checkout modifiers and guards digital and gift-card items",
    () => {
      delete mockWindow.YL_CONTENT.site.stripePublishableKey;
      const modOpts = {
        pickupMarket: "Landrum Farmers Market (Sat)",
        giftCardCodes: ["yall-abcd-efgh-2345"],
        isGiftOrder: true,
        giftMessage: "Happy birthday!",
        discountCode: "save10",
        priorSessions: ["cs_test_prior123"]
      };

      const phys = cartExports.buildBuyNowPayload({ id: "sleep-salve", qty: 1 }, modOpts);
      assert.strictEqual(phys.pickupMarket, "Landrum Farmers Market (Sat)");
      assert.strictEqual(phys.pickup_market, "Landrum Farmers Market (Sat)");
      assert.deepStrictEqual(phys.giftCardCodes, ["YALL-ABCD-EFGH-2345"]);
      assert.strictEqual(phys.giftCardCode, "YALL-ABCD-EFGH-2345");
      assert.strictEqual(phys.isGiftOrder, true);
      assert.strictEqual(phys.giftMessage, "Happy birthday!");
      assert.strictEqual(phys.discountCode, "SAVE10");
      assert.deepStrictEqual(phys.priorSessions, ["cs_test_prior123"]);

      // Digital workshop ticket omits pickup and gift order, keeps gift card, priorSessions & promo
      const ticket = cartExports.buildBuyNowPayload({ id: "ticket-salve-making", qty: 1 }, modOpts);
      assert.strictEqual(ticket.pickupMarket, undefined, "omits pickupMarket for ticket");
      assert.strictEqual(ticket.isGiftOrder, undefined, "omits isGiftOrder for ticket");
      assert.strictEqual(ticket.giftMessage, undefined, "omits giftMessage for ticket");
      assert.deepStrictEqual(ticket.giftCardCodes, ["YALL-ABCD-EFGH-2345"]);
      assert.deepStrictEqual(ticket.priorSessions, ["cs_test_prior123"]);
      assert.strictEqual(ticket.discountCode, "SAVE10");

      // Gift card purchase omits pickup, gift order, gift cards, priorSessions, and promo
      const gc = cartExports.buildBuyNowPayload({ id: "yallternative-gift-card", qty: 1 }, modOpts);
      assert.strictEqual(gc.pickupMarket, undefined, "omits pickupMarket for gift card");
      assert.strictEqual(gc.isGiftOrder, undefined, "omits isGiftOrder for gift card");
      assert.strictEqual(gc.giftCardCodes, undefined, "omits giftCardCodes for gift card");
      assert.strictEqual(gc.giftCardCode, undefined, "omits giftCardCode for gift card");
      assert.strictEqual(gc.priorSessions, undefined, "omits priorSessions without giftCardCode");
      assert.strictEqual(gc.discountCode, undefined, "omits discountCode for gift card");
    }
  );

  await checkAsync(
    "YLCart.buyNow forwards saved cart modifiers without mutating cart and records checkout session",
    async () => {
      YLCart.clear();
      YLCart.add({
        id: "miracle-balm",
        name: "Y'allternative Miracle Balm",
        price: 8,
        qty: 1
      });
      YLCart.applyGiftCard({ code: "YALL-ABCD-EFGH-2345", balance: 15 });
      YLCart.applyPromoCode({
        code: "WELCOME10",
        kind: "percent",
        percentOff: 10,
        valid: true
      });
      mockLocalStorage.setItem("yl_cart_is_pickup", "true");
      mockLocalStorage.setItem("yl_cart_pickup_market", "Landrum Farmers Market");
      mockLocalStorage.setItem("yl_is_gift_order", "true");
      mockLocalStorage.setItem("yl_gift_message", "Enjoy!");
      mockLocalStorage.setItem(
        "yl-checkout-sessions",
        JSON.stringify([{ id: "cs_test_prev_999", at: Date.now() }])
      );
      mockWindow.dispatchEvent({ type: "pageshow", persisted: true });

      const postedBodies = [];
      const origFetch = global.fetch;
      const origLoc = mockWindow.location;
      let lastLocation = null;
      delete mockWindow.YL_CONTENT.site.stripePublishableKey;
      Object.defineProperty(mockWindow, "location", {
        configurable: true,
        get: () => lastLocation || origLoc,
        set: (val) => {
          lastLocation = val;
        }
      });
      global.fetch = async (url, opts) => {
        if (String(url).includes("/api/promo-preview")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              valid: true,
              code: "WELCOME10",
              kind: "percent",
              percentOff: 10
            })
          };
        }
        postedBodies.push(JSON.parse(opts.body));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            sessionId: "cs_test_buynow_new1",
            url: "https://checkout.stripe.com/c/pay/cs_test_buynow_new1"
          })
        };
      };

      try {
        const res = await YLCart.buyNow({ id: "sleep-salve", qty: 1 });
        assert.strictEqual(res.mode, "hosted");
        assert.strictEqual(postedBodies.length, 1);
        const body = postedBodies[0];
        assert.deepStrictEqual(body.items, [{ id: "sleep-salve", qty: 1 }]);
        assert.strictEqual(body.pickupMarket, undefined);
        assert.deepStrictEqual(body.giftCardCodes, ["YALL-ABCD-EFGH-2345"]);
        assert.strictEqual(body.isGiftOrder, undefined);
        assert.strictEqual(body.giftMessage, undefined);
        assert.strictEqual(body.discountCode, "WELCOME10");
        assert.deepStrictEqual(body.priorSessions, ["cs_test_prev_999"]);

        // Saved cart items remain untouched
        assert.strictEqual(YLCart.items().length, 1);
        assert.strictEqual(YLCart.items()[0].id, "miracle-balm");

        // Returned session ID was recorded via rememberCheckoutSession
        const sessions = JSON.parse(mockLocalStorage.getItem("yl-checkout-sessions") || "[]");
        assert(
          sessions.some((s) => s.id === "cs_test_buynow_new1"),
          "rememberCheckoutSession recorded Buy Now session ID"
        );
      } finally {
        global.fetch = origFetch;
        Object.defineProperty(mockWindow, "location", {
          configurable: true,
          writable: true,
          value: origLoc
        });
        YLCart.clear();
        mockLocalStorage.removeItem("yl-checkout-sessions");
        mockWindow.dispatchEvent({ type: "pageshow", persisted: true });
      }
    }
  );

  await checkAsync(
    "PDP Express Checkout omits pickupMarket via includePickup: false and unmounts when pickup is active",
    async () => {
      const expressMod = require(path.join(ROOT, "assets/js/express-checkout.js"));
      const buyNowMod = require(path.join(ROOT, "assets/js/buy-now.js"));

      let unmountedCount = 0;
      let mountedCount = 0;
      let pickupActive = false;
      const buildCalls = [];
      const listeners = {};
      const expressRequests = [];
      const origStripe = mockWindow.Stripe;
      const origFetch = global.fetch;
      const origById = customByIdMap;
      const origQuery = customQueryMap;

      mockWindow.Stripe = () => ({
        elements: () => ({
          update: () => {},
          submit: async () => ({}),
          create: () => ({
            on: (ev, cb) => {
              listeners[ev] = cb;
              if (ev === "ready") cb({ availablePaymentMethods: { applePay: true } });
            },
            mount: () => {
              mountedCount++;
            },
            unmount: () => {
              unmountedCount++;
            },
            destroy: () => {}
          })
        })
      });
      global.fetch = async (_url, opts) => {
        expressRequests.push(JSON.parse(opts.body));
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, amountCents: 3200, shippingRates: [], lineItems: [] })
        };
      };

      const mountEl = createEl("div");
      mountEl.id = "pdpExpressCheckout";
      const fallbackEl = createEl("div");
      fallbackEl.className = "pdp-express";
      const wrap = createEl("div");
      wrap.appendChild(mountEl);
      wrap.appendChild(fallbackEl);
      const buyBtn = createEl("button");
      buyBtn.id = "pdpBuyNow";
      buyBtn.dataset = {
        itemId: "sleep-salve",
        itemName: "Sleep Salve",
        itemPrice: "22",
        itemQuantity: "1"
      };

      customByIdMap = { pdpExpressCheckout: mountEl, pdpBuyNow: buyBtn };
      customQueryMap = { ".pdp-actions": null };

      try {
        const fakeCtx = {
          startQtyFromAttr: (v) => parseInt(v, 10) || 1,
          isPickup: () => pickupActive,
          buildBuyNowPayload: (item, opts) => {
            buildCalls.push({ item, opts });
            return cartExports.buildBuyNowPayload(
              item,
              Object.assign(
                {
                  pickupMarket: opts?.includePickup !== false ? "Landrum Market" : null,
                  discountCode: "SAVE10"
                },
                opts
              )
            );
          },
          showError: () => {}
        };

        expressMod.initPdp("pk_test_pdp_pickup_check", 4000, buyNowMod, fakeCtx);
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(mountedCount, 1, "mounts PDP Express Checkout when pickup is off");
        assert.strictEqual(mountEl.hidden, false, "mountEl visible when pickup is off");

        // Trigger shippingaddresschange to exercise initPdp's real buildBuyNowPayload wiring
        let quoteResolved = false;
        listeners.shippingaddresschange({
          address: { country: "US", state: "SC", postal_code: "29356" },
          resolve: () => {
            quoteResolved = true;
          },
          reject: () => {
            throw new Error("should not reject valid US address");
          }
        });
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(quoteResolved, true, "shippingaddresschange quote resolved");
        assert.strictEqual(buildCalls.length, 1, "initPdp called buildBuyNowPayload");
        assert.deepStrictEqual(buildCalls[0].opts, { uiMode: "" });
        assert.strictEqual(
          expressRequests[0].pickupMarket,
          "Landrum Market",
          "forwards pickupMarket when buildBuyNowPayload provides it"
        );
        assert.strictEqual(expressRequests[0].uiMode, undefined, "omits uiMode on express quote");
        assert.strictEqual(
          expressRequests[0].discountCode,
          "SAVE10",
          "retains promo on express quote"
        );

        // Activating pickup keeps PDP Express Checkout mounted on no-arg syncPdp()
        // and switches click options to shippingAddressRequired: false
        pickupActive = true;
        const pickupRes = await expressMod.syncPdp();
        assert.strictEqual(
          pickupRes.mounted,
          true,
          "keeps PDP Express Checkout mounted during pickup"
        );
        assert.strictEqual(unmountedCount, 0, "does not unmount element on pickup");
        assert.strictEqual(mountEl.hidden, false, "mountEl stays visible when pickup is active");
        let pickupClickOpts = null;
        listeners.click({ resolve: (r) => (pickupClickOpts = r) });
        assert.strictEqual(
          pickupClickOpts.shippingAddressRequired,
          false,
          "pickup click sets shippingAddressRequired: false"
        );
        assert.strictEqual(
          pickupClickOpts.billingAddressRequired,
          true,
          "pickup click sets billingAddressRequired: true"
        );
        assert.strictEqual(
          pickupClickOpts.shippingRates,
          undefined,
          "pickup click omits shippingRates"
        );

        // Digital item also stays mounted when pickup is active
        buyBtn.dataset.itemId = "yallternative-gift-card";
        const digitalRes = await expressMod.syncPdp();
        assert.strictEqual(digitalRes.mounted, true, "digital item stays mounted during pickup");

        // Turning pickup off restores shippingAddressRequired: true for physical item
        buyBtn.dataset.itemId = "sleep-salve";
        pickupActive = false;
        const restoredRes = await expressMod.syncPdp();
        assert.strictEqual(
          restoredRes.mounted,
          true,
          "stays mounted for physical item when pickup turns off"
        );
        let shipClickOpts = null;
        listeners.click({ resolve: (r) => (shipClickOpts = r) });
        assert.strictEqual(
          shipClickOpts.shippingAddressRequired,
          true,
          "shipping click restores shippingAddressRequired: true"
        );

        expressMod.unmount("pdp");
      } finally {
        mockWindow.Stripe = origStripe;
        global.fetch = origFetch;
        customByIdMap = origById;
        customQueryMap = origQuery;
      }
    }
  );

  await checkAsync(
    "YLCart.buyNow does not mutate saved cart and falls back cleanly from embedded to hosted URL",
    async () => {
      YLCart.clear();
      YLCart.add({
        id: "miracle-balm",
        name: "Y'allternative Miracle Balm",
        price: 8,
        qty: 1
      });
      assert.strictEqual(YLCart.items().length, 1);

      const postedBodies = [];
      const origFetch = global.fetch;
      const origLoc = mockWindow.location;
      let lastLocation = null;

      // Case A: Embedded Checkout mounts cleanly when Stripe global is present
      let mountedSecret = null;
      let destroyed = false;
      mockWindow.YL_CONTENT.site.stripePublishableKey = "pk_test_999999999999";
      mockWindow.Stripe = (pk) => {
        assert.strictEqual(pk, "pk_test_999999999999");
        return {
          initEmbeddedCheckout: async ({ clientSecret }) => {
            mountedSecret = clientSecret;
            return {
              mount: () => {},
              destroy: () => {
                destroyed = true;
              }
            };
          }
        };
      };
      global.fetch = async (_url, opts) => {
        postedBodies.push(JSON.parse(opts.body));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            clientSecret: "cs_test_secret_123",
            url: "https://checkout.stripe.com/c/pay/fallback"
          })
        };
      };

      const embRes = await YLCart.buyNow({ id: "sleep-salve", qty: 1 });
      assert.strictEqual(embRes.mode, "embedded");
      assert.strictEqual(mountedSecret, "cs_test_secret_123");
      assert.strictEqual(postedBodies[0].uiMode, "embedded");
      assert.deepStrictEqual(postedBodies[0].items, [{ id: "sleep-salve", qty: 1 }]);
      // Saved cart untouched!
      assert.strictEqual(YLCart.items().length, 1);
      assert.strictEqual(YLCart.items()[0].id, "miracle-balm");

      // Closing dialog destroys embedded checkout instance
      embRes.dialog.close();
      assert.strictEqual(destroyed, true, "embeddedCheckout.destroy() called on close");

      // Case B: Embedded fails to mount -> seamless fallback to hosted url
      mockWindow.Stripe = () => ({
        initEmbeddedCheckout: async () => {
          throw new Error("Stripe init failure");
        }
      });
      Object.defineProperty(mockWindow, "location", {
        configurable: true,
        get: () => lastLocation || origLoc,
        set: (val) => {
          lastLocation = val;
        }
      });
      const fbRes = await YLCart.buyNow({ id: "sleep-salve", qty: 1 });
      assert.strictEqual(fbRes.mode, "hosted-fallback");
      assert.strictEqual(lastLocation, "https://checkout.stripe.com/c/pay/fallback");

      // Restore globals
      delete mockWindow.Stripe;
      delete mockWindow.YL_CONTENT.site.stripePublishableKey;
      Object.defineProperty(mockWindow, "location", {
        configurable: true,
        writable: true,
        value: origLoc
      });
      global.fetch = origFetch;
    }
  );

  check("Cart drawer footer dock renders payment method trust badges below Checkout", () => {
    YLCart.open();
    const drawer = bodyEl.children.find((el) => el.id === "yl-cart-drawer");
    assert(drawer, "cart drawer mounted");
    const foot = drawer.querySelector("#yl-cart-foot");
    assert(
      foot && foot.innerHTML.includes("yl-cart-trust-badges"),
      "renders .yl-cart-trust-badges"
    );
    assert(foot.innerHTML.includes("Apple Pay"), "includes Apple Pay badge");
    assert(foot.innerHTML.includes("Google Pay"), "includes Google Pay badge");
    assert(foot.innerHTML.includes("Link"), "includes Link badge");
    assert(foot.innerHTML.includes("Cards"), "includes Cards badge");
    assert(foot.innerHTML.includes("Secure checkout via Stripe"), "includes Stripe trust copy");
    YLCart.close();
  });

  console.log(`\nStorefront upgrades tests: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
