#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Unit tests for `scripts/lib/browser-readiness.js`.
 *
 * Strictly Node-only (zero browser launches) so it runs inside `npm test` and
 * the fast CI `qa` job.
 *
 * Run: node scripts/browser-readiness.test.js
 */

const assert = require("assert");
const {
  isPlaywrightPage,
  isLocalOrDataUrl,
  playwrightLocalOnlyContextOptions,
  enableLocalOnlyRequestInterception,
  waitForCondition,
  waitForDomState,
  waitUntil,
  waitForAnimationFrames,
  waitForDialogState,
  waitForDialogOpen,
  waitForDialogClose,
  waitForCartDrawerOpen,
  waitForCartDrawerClosed,
  waitForScrollSettled,
  waitForAnimations,
  isIdentityTransform,
  waitForTransformAndLayoutSettled,
  waitForFontsReady,
  waitForIntentionalCooldown
} = require("./lib/browser-readiness.js");

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}: ${err && err.message ? err.message : err}`);
  }
}

async function main() {
  console.log("=== scripts/lib/browser-readiness.js unit tests ===");

  await test("isPlaywrightPage distinguishes Playwright and Puppeteer pages", () => {
    assert.strictEqual(isPlaywrightPage({ route: () => {} }), true);
    assert.strictEqual(isPlaywrightPage({ setRequestInterception: () => {} }), false);
    assert.strictEqual(isPlaywrightPage(null), false);
  });

  await test("isLocalOrDataUrl allows loopback hosts and data/blob/about URIs", () => {
    assert.strictEqual(isLocalOrDataUrl("http://127.0.0.1:8082/shop.html"), true);
    assert.strictEqual(isLocalOrDataUrl("http://localhost:3000/assets/js/main.js"), true);
    assert.strictEqual(isLocalOrDataUrl("http://[::1]:8080/index.html"), true);
    assert.strictEqual(isLocalOrDataUrl("data:image/png;base64,iVBORw0KGgo="), true);
    assert.strictEqual(isLocalOrDataUrl("blob:http://127.0.0.1:8082/abc-123"), true);
    assert.strictEqual(isLocalOrDataUrl("about:blank"), true);
  });

  await test("isLocalOrDataUrl blocks external hosts, invalid URLs, and /sw.js by default", () => {
    assert.strictEqual(isLocalOrDataUrl("https://fonts.googleapis.com/css2?family=Inter"), false);
    assert.strictEqual(
      isLocalOrDataUrl("https://challenges.cloudflare.com/turnstile/v0/api.js"),
      false
    );
    assert.strictEqual(isLocalOrDataUrl("https://yallternativeliving.com/api/inventory"), false);
    assert.strictEqual(isLocalOrDataUrl("http://127.0.0.1:8082/sw.js"), false);
    assert.strictEqual(
      isLocalOrDataUrl("http://127.0.0.1:8082/sw.js", { allowServiceWorkerScript: true }),
      true
    );
    assert.strictEqual(isLocalOrDataUrl("not-a-valid-url"), false);
    assert.strictEqual(isLocalOrDataUrl(""), false);
  });

  await test("isLocalOrDataUrl supports explicit allowedHosts override", () => {
    assert.strictEqual(
      isLocalOrDataUrl("https://mock.local/api/health", { allowedHosts: ["mock.local"] }),
      true
    );
  });

  await test("playwrightLocalOnlyContextOptions sets serviceWorkers: 'block' while preserving extras", () => {
    const opts = playwrightLocalOnlyContextOptions({ viewport: { width: 390, height: 844 } });
    assert.strictEqual(opts.serviceWorkers, "block");
    assert.deepStrictEqual(opts.viewport, { width: 390, height: 844 });
  });

  await test("enableLocalOnlyRequestInterception wires Playwright page.route and custom onRequest", async () => {
    let routeHandler = null;
    const mockPlaywrightPage = {
      route: async (pattern, handler) => {
        assert.strictEqual(pattern, "**/*");
        routeHandler = handler;
      }
    };

    const actions = [];
    await enableLocalOnlyRequestInterception(mockPlaywrightPage, {
      onRequest: async (route, url) => {
        if (url.includes("/api/mock")) {
          actions.push(`mock:${url}`);
          return true;
        }
        return false;
      }
    });

    assert.strictEqual(typeof routeHandler, "function");

    const makeRoute = (url) => ({
      request: () => ({ url: () => url }),
      continue: async () => actions.push(`continue:${url}`),
      abort: async () => actions.push(`abort:${url}`)
    });

    await routeHandler(makeRoute("http://127.0.0.1:8082/shop.html"));
    await routeHandler(makeRoute("https://fonts.googleapis.com/css2"));
    await routeHandler(makeRoute("http://127.0.0.1:8082/sw.js"));
    await routeHandler(makeRoute("http://127.0.0.1:8082/api/mock"));

    assert.deepStrictEqual(actions, [
      "continue:http://127.0.0.1:8082/shop.html",
      "abort:https://fonts.googleapis.com/css2",
      "abort:http://127.0.0.1:8082/sw.js",
      "mock:http://127.0.0.1:8082/api/mock"
    ]);
  });

  await test("enableLocalOnlyRequestInterception wires Puppeteer bypass SW, interception, and request listener", async () => {
    let bypassedSw = false;
    let interceptEnabled = false;
    let requestListener = null;
    const mockPuppeteerPage = {
      setBypassServiceWorker: async (val) => {
        bypassedSw = val;
      },
      setRequestInterception: async (val) => {
        interceptEnabled = val;
      },
      on: (event, listener) => {
        assert.strictEqual(event, "request");
        requestListener = listener;
      }
    };

    await enableLocalOnlyRequestInterception(mockPuppeteerPage);
    assert.strictEqual(bypassedSw, true);
    assert.strictEqual(interceptEnabled, true);
    assert.strictEqual(typeof requestListener, "function");

    const actions = [];
    const makeReq = (url) => ({
      url: () => url,
      isInterceptResolutionHandled: () => false,
      continue: async () => actions.push(`continue:${url}`),
      abort: async () => actions.push(`abort:${url}`)
    });

    await requestListener(makeReq("http://127.0.0.1:8082/index.html"));
    await requestListener(makeReq("data:text/plain;base64,aGk="));
    await requestListener(makeReq("https://example.com/tracker.js"));

    assert.deepStrictEqual(actions, [
      "continue:http://127.0.0.1:8082/index.html",
      "continue:data:text/plain;base64,aGk=",
      "abort:https://example.com/tracker.js"
    ]);
  });

  await test("waitForCondition passes (fn, arg, opts) on Playwright and (fn, opts, arg) on Puppeteer", async () => {
    const pwCalls = [];
    const pwPage = {
      route: () => {},
      waitForFunction: async (...args) => {
        pwCalls.push(args);
        return "pw-ok";
      }
    };
    const fn = (x) => x > 0;
    const resPw = await waitForCondition(pwPage, fn, { arg: 42, timeout: 1234, polling: 25 });
    assert.strictEqual(resPw, "pw-ok");
    assert.strictEqual(pwCalls[0][0], fn);
    assert.strictEqual(pwCalls[0][1], 42);
    assert.deepStrictEqual(pwCalls[0][2], { timeout: 1234, polling: 25 });

    const pupCalls = [];
    const pupPage = {
      setRequestInterception: () => {},
      waitForFunction: async (...args) => {
        pupCalls.push(args);
        return "pup-ok";
      }
    };
    const resPup = await waitForDomState(pupPage, fn, { arg: 42, timeout: 1234, polling: 25 });
    assert.strictEqual(resPup, "pup-ok");
    assert.strictEqual(pupCalls[0][0], fn);
    assert.deepStrictEqual(pupCalls[0][1], { timeout: 1234, polling: 25 });
    assert.strictEqual(pupCalls[0][2], 42);
  });

  await test("waitForCondition wraps timeout errors with custom message", async () => {
    const failingPage = {
      route: () => {},
      waitForFunction: async () => {
        throw new Error("Timeout 500ms exceeded");
      }
    };
    await assert.rejects(
      () =>
        waitForCondition(failingPage, () => false, {
          timeout: 500,
          message: "Search results never appeared"
        }),
      /Search results never appeared: Timeout 500ms exceeded/
    );
  });

  await test("waitUntil resolves when predicate becomes truthy and rejects on timeout", async () => {
    let count = 0;
    const val = await waitUntil(
      () => {
        count += 1;
        return count >= 3 ? "ready" : false;
      },
      { timeout: 1000, interval: 5 }
    );
    assert.strictEqual(val, "ready");
    assert.strictEqual(count, 3);

    await assert.rejects(
      () => waitUntil(() => false, { timeout: 30, interval: 5, message: "Never settled" }),
      /Never settled \(after 30ms\)/
    );
  });

  await test("waitForDialogState, waitForDialogOpen, and waitForDialogClose delegate to waitForCondition", async () => {
    const calls = [];
    const mockPage = {
      route: () => {},
      waitForFunction: async (fn, arg, opts) => {
        calls.push({ fn, arg, opts });
        return true;
      }
    };
    await waitForDialogOpen(mockPage, "#cartDrawer", { timeout: 2000 });
    await waitForDialogClose(mockPage, "#cartDrawer", { timeout: 2000 });
    await waitForDialogState(mockPage, "#searchModal", true, { openClass: "active" });

    assert.strictEqual(calls.length, 3);
    assert.deepStrictEqual(calls[0].arg, {
      sel: "#cartDrawer",
      wantOpen: true,
      cls: "",
      mustBeVisible: true
    });
    assert.deepStrictEqual(calls[1].arg, {
      sel: "#cartDrawer",
      wantOpen: false,
      cls: "",
      mustBeVisible: true
    });
    assert.deepStrictEqual(calls[2].arg, {
      sel: "#searchModal",
      wantOpen: true,
      cls: "active",
      mustBeVisible: true
    });
  });

  await test("waitForAnimationFrames, waitForScrollSettled, waitForAnimations, and waitForFontsReady invoke page.evaluate", async () => {
    const evaluated = [];
    const mockPage = {
      evaluate: async (fn, arg) => {
        evaluated.push({ fn, arg });
        return { x: 0, y: 120 };
      }
    };

    await waitForAnimationFrames(mockPage, 3);
    const pos = await waitForScrollSettled(mockPage, {
      selector: "#drawerBody",
      stableFrames: 4,
      timeout: 1500
    });
    await waitForAnimations(mockPage, "#apothecary-quiz-modal", { timeout: 1200 });
    await waitForFontsReady(mockPage, { timeout: 2000, frames: 2 });

    assert.strictEqual(evaluated[0].arg, 3);
    assert.deepStrictEqual(evaluated[1].arg, {
      sel: "#drawerBody",
      requiredStable: 4,
      maxMs: 1500
    });
    assert.deepStrictEqual(pos, { x: 0, y: 120 });
    assert.deepStrictEqual(evaluated[2].arg, { sel: "#apothecary-quiz-modal", maxMs: 1200 });
    assert.strictEqual(evaluated[3].arg, 1);
    assert.strictEqual(evaluated[4].arg, 2000);
    assert.strictEqual(evaluated[5].arg, 2);
  });

  await test("waitForCartDrawerOpen and waitForCartDrawerClosed support Playwright and Puppeteer pages and settle animations", async () => {
    const pwWaitCalls = [];
    const pwEvalCalls = [];
    const pwPage = {
      route: () => {},
      waitForFunction: async (fn, arg, opts) => {
        pwWaitCalls.push({ fn, arg, opts });
        return true;
      },
      evaluate: async (fn, arg) => {
        pwEvalCalls.push({ fn, arg });
      }
    };

    await waitForCartDrawerOpen(pwPage, {
      readySelector: ".yl-cart-checkout",
      timeout: 6000
    });
    await waitForCartDrawerClosed(pwPage, { timeout: 2500 });

    assert.strictEqual(pwWaitCalls.length, 2);
    assert.deepStrictEqual(pwWaitCalls[0].arg, {
      sel: "#yl-cart-drawer",
      readySel: ".yl-cart-checkout"
    });
    assert.deepStrictEqual(pwWaitCalls[0].opts, { timeout: 6000, polling: "raf" });
    assert.deepStrictEqual(pwWaitCalls[1].arg, { sel: "#yl-cart-drawer" });
    assert.deepStrictEqual(pwWaitCalls[1].opts, { timeout: 2500, polling: "raf" });
    assert.deepStrictEqual(pwEvalCalls[0].arg, { sel: "#yl-cart-drawer", maxMs: 3000 });
    assert.strictEqual(pwEvalCalls[1].arg, 1);
    assert.deepStrictEqual(pwEvalCalls[2].arg, { sel: "#yl-cart-drawer", maxMs: 2500 });
    assert.strictEqual(pwEvalCalls[3].arg, 1);

    const pupWaitCalls = [];
    const pupEvalCalls = [];
    const pupPage = {
      setRequestInterception: () => {},
      waitForFunction: async (fn, opts, arg) => {
        pupWaitCalls.push({ fn, opts, arg });
        return true;
      },
      evaluate: async (fn, arg) => {
        pupEvalCalls.push({ fn, arg });
      }
    };

    await waitForCartDrawerOpen(pupPage, { timeout: 4000 });
    assert.strictEqual(pupWaitCalls.length, 1);
    assert.deepStrictEqual(pupWaitCalls[0].opts, { timeout: 4000, polling: "raf" });
    assert.deepStrictEqual(pupWaitCalls[0].arg, { sel: "#yl-cart-drawer", readySel: "" });
    assert.deepStrictEqual(pupEvalCalls[0].arg, { sel: "#yl-cart-drawer", maxMs: 3000 });
    assert.strictEqual(pupEvalCalls[1].arg, 1);
  });

  await test("waitForCartDrawerOpen predicate enforces open state, viewport bounds, readySelector, and settled animations", async () => {
    let openPredicate = null;
    const capturePage = {
      route: () => {},
      waitForFunction: async (fn) => {
        openPredicate = fn;
        return true;
      },
      evaluate: async () => {}
    };
    await waitForCartDrawerOpen(capturePage);
    assert.strictEqual(typeof openPredicate, "function");

    const runWithMockDom = ({
      drawer,
      clientWidth = 390,
      docAnims = [],
      readySel = "",
      sel = "#yl-cart-drawer"
    }) => {
      const prevDocument = global.document;
      const prevWindow = global.window;
      global.document = {
        documentElement: { clientWidth },
        querySelector: (s) => (s === sel ? drawer : null),
        getAnimations: () => docAnims
      };
      global.window = { innerWidth: clientWidth };
      try {
        return openPredicate({ sel, readySel });
      } finally {
        global.document = prevDocument;
        global.window = prevWindow;
      }
    };

    const makeDrawer = ({
      popoverOpen = true,
      dataOpen = null,
      rect = { left: 0, right: 390, width: 390, height: 844 },
      readyMatch = true,
      anims = []
    } = {}) => ({
      matches: (s) => (s === ":popover-open" ? popoverOpen : false),
      getAttribute: (name) => (name === "data-open" ? dataOpen : null),
      querySelector: () => (readyMatch ? {} : null),
      getBoundingClientRect: () => rect,
      getAnimations: () => anims,
      contains: () => false
    });

    const finiteRunning = {
      playState: "running",
      effect: { getComputedTiming: () => ({ endTime: 320 }) }
    };
    const infiniteRunning = {
      playState: "running",
      effect: { getComputedTiming: () => ({ endTime: Infinity }) }
    };

    // Settled :popover-open drawer passes (even with an infinite spinner animation)
    assert.strictEqual(
      runWithMockDom({ drawer: makeDrawer({ anims: [infiniteRunning] }), readySel: ".btn" }),
      true
    );
    // Settled data-open="true" fallback passes
    assert.strictEqual(
      runWithMockDom({ drawer: makeDrawer({ popoverOpen: false, dataOpen: "true" }) }),
      true
    );
    // Missing drawer or closed drawer fails
    assert.strictEqual(runWithMockDom({ drawer: null }), false);
    assert.strictEqual(
      runWithMockDom({ drawer: makeDrawer({ popoverOpen: false, dataOpen: null }) }),
      false
    );
    // Mid-slide off the right edge fails
    assert.strictEqual(
      runWithMockDom({
        drawer: makeDrawer({ rect: { left: 180, right: 570, width: 390, height: 844 } })
      }),
      false
    );
    // Zero-dimension drawer fails
    assert.strictEqual(
      runWithMockDom({
        drawer: makeDrawer({ rect: { left: 0, right: 0, width: 0, height: 0 } })
      }),
      false
    );
    // Missing readySelector fails
    assert.strictEqual(
      runWithMockDom({ drawer: makeDrawer({ readyMatch: false }), readySel: ".yl-cart-checkout" }),
      false
    );
    // Running finite transition on drawer fails
    assert.strictEqual(runWithMockDom({ drawer: makeDrawer({ anims: [finiteRunning] }) }), false);
    // Running finite transition on ::backdrop fails
    const settledDrawer = makeDrawer();
    assert.strictEqual(
      runWithMockDom({
        drawer: settledDrawer,
        docAnims: [
          {
            playState: "running",
            effect: {
              target: settledDrawer,
              pseudoElement: "::backdrop",
              getComputedTiming: () => ({ endTime: 320 })
            }
          }
        ]
      }),
      false
    );
  });

  await test("waitForCartDrawerClosed predicate enforces closed state, offscreen/hidden geometry, and settled animations", async () => {
    let closedPredicate = null;
    const capturePage = {
      route: () => {},
      waitForFunction: async (fn) => {
        closedPredicate = fn;
        return true;
      },
      evaluate: async () => {}
    };
    await waitForCartDrawerClosed(capturePage);
    assert.strictEqual(typeof closedPredicate, "function");

    const runWithMockDom = ({
      drawer,
      display = "flex",
      clientWidth = 1280,
      docAnims = [],
      sel = "#yl-cart-drawer"
    }) => {
      const prevDocument = global.document;
      const prevWindow = global.window;
      const prevGetComputedStyle = global.getComputedStyle;
      global.document = {
        documentElement: { clientWidth },
        querySelector: (s) => (s === sel ? drawer : null),
        getAnimations: () => docAnims
      };
      global.window = { innerWidth: clientWidth };
      global.getComputedStyle = () => ({ display });
      try {
        return closedPredicate({ sel });
      } finally {
        global.document = prevDocument;
        global.window = prevWindow;
        global.getComputedStyle = prevGetComputedStyle;
      }
    };

    const makeDrawer = ({
      popoverOpen = false,
      dataOpen = null,
      rect = { left: 1280, right: 1700, width: 420, height: 800 },
      anims = []
    } = {}) => ({
      matches: (s) => (s === ":popover-open" ? popoverOpen : false),
      getAttribute: (name) => (name === "data-open" ? dataOpen : null),
      getBoundingClientRect: () => rect,
      getAnimations: () => anims,
      contains: () => false
    });

    // Absent drawer is considered closed
    assert.strictEqual(runWithMockDom({ drawer: null }), true);
    // Still :popover-open or data-open="true" fails
    assert.strictEqual(runWithMockDom({ drawer: makeDrawer({ popoverOpen: true }) }), false);
    assert.strictEqual(runWithMockDom({ drawer: makeDrawer({ dataOpen: "true" }) }), false);
    // Still sliding off-screen fails
    assert.strictEqual(
      runWithMockDom({
        drawer: makeDrawer({ rect: { left: 1000, right: 1420, width: 420, height: 800 } })
      }),
      false
    );
    // Fully off-screen passes
    assert.strictEqual(runWithMockDom({ drawer: makeDrawer() }), true);
    // Hidden via display: none passes
    assert.strictEqual(
      runWithMockDom({
        drawer: makeDrawer({ rect: { left: 860, right: 1280, width: 420, height: 800 } }),
        display: "none"
      }),
      true
    );
    // Zero-width passes
    assert.strictEqual(
      runWithMockDom({
        drawer: makeDrawer({ rect: { left: 860, right: 860, width: 0, height: 800 } })
      }),
      true
    );
    // Running finite close transition fails
    assert.strictEqual(
      runWithMockDom({
        drawer: makeDrawer({
          anims: [
            {
              playState: "running",
              effect: { getComputedTiming: () => ({ endTime: 320 }) }
            }
          ]
        })
      }),
      false
    );
  });

  await test("isIdentityTransform distinguishes identity transforms from active scale/translate transforms", () => {
    assert.strictEqual(isIdentityTransform("none"), true);
    assert.strictEqual(isIdentityTransform(""), true);
    assert.strictEqual(isIdentityTransform("matrix(1, 0, 0, 1, 0, 0)"), true);
    assert.strictEqual(isIdentityTransform("matrix(1.0001, 0, 0, 0.9999, 0.0002, -0.0002)"), true);
    assert.strictEqual(
      isIdentityTransform("matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)"),
      true
    );
    // Mid-animation searchModalFadeIn: translateY(-8px) scale(0.98)
    assert.strictEqual(isIdentityTransform("matrix(0.98, 0, 0, 0.98, 0, -8)"), false);
    assert.strictEqual(isIdentityTransform("matrix(0.98, 0, 0, 0.98, 0, 0)"), false);
    assert.strictEqual(isIdentityTransform("matrix(1, 0, 0, 1, 0, -4)"), false);
    assert.strictEqual(
      isIdentityTransform("matrix3d(0.98, 0, 0, 0, 0, 0.98, 0, 0, 0, 0, 1, 0, 0, -8, 0, 1)"),
      false
    );
    assert.strictEqual(isIdentityTransform("scale(0.98)"), false);
    assert.strictEqual(isIdentityTransform(null), false);
  });

  await test("waitForTransformAndLayoutSettled supports Playwright and Puppeteer, awaits fonts and 2 rAFs, and rejects on timeout", async () => {
    const pwWaitCalls = [];
    const pwEvalCalls = [];
    const pwPage = {
      route: () => {},
      waitForFunction: async (fn, arg, opts) => {
        pwWaitCalls.push({ fn, arg, opts });
        return true;
      },
      evaluate: async (fn, arg) => {
        pwEvalCalls.push({ fn, arg });
      }
    };

    await waitForTransformAndLayoutSettled(pwPage, "#global-search-modal", {
      timeout: 2500,
      fontTimeout: 4000
    });
    assert.strictEqual(pwWaitCalls.length, 1);
    assert.deepStrictEqual(pwWaitCalls[0].arg, { sel: "#global-search-modal" });
    assert.deepStrictEqual(pwWaitCalls[0].opts, { timeout: 2500, polling: "raf" });
    // First evaluate is waitForFontsReady (fontTimeout), second is waitForAnimationFrames (2)
    assert.strictEqual(pwEvalCalls.length, 2);
    assert.strictEqual(pwEvalCalls[0].arg, 4000);
    assert.strictEqual(pwEvalCalls[1].arg, 2);

    const pupWaitCalls = [];
    const pupEvalCalls = [];
    const pupPage = {
      setRequestInterception: () => {},
      waitForFunction: async (fn, opts, arg) => {
        pupWaitCalls.push({ fn, opts, arg });
        return true;
      },
      evaluate: async (fn, arg) => {
        pupEvalCalls.push({ fn, arg });
      }
    };

    await waitForTransformAndLayoutSettled(pupPage, "#global-search-modal");
    assert.strictEqual(pupWaitCalls.length, 1);
    assert.deepStrictEqual(pupWaitCalls[0].opts, { timeout: 3000, polling: "raf" });
    assert.deepStrictEqual(pupWaitCalls[0].arg, { sel: "#global-search-modal" });
    assert.strictEqual(pupEvalCalls.length, 2);
    assert.strictEqual(pupEvalCalls[0].arg, 5000);
    assert.strictEqual(pupEvalCalls[1].arg, 2);

    // Timeout rejects rather than resolving silently
    const timingOutPage = {
      route: () => {},
      waitForFunction: async () => {
        throw new Error("Timeout 1000ms exceeded");
      },
      evaluate: async () => {}
    };
    await assert.rejects(
      () =>
        waitForTransformAndLayoutSettled(timingOutPage, "#global-search-modal", {
          timeout: 1000
        }),
      /Timed out waiting for "#global-search-modal" transform and animations to settle: Timeout 1000ms exceeded/
    );

    await assert.rejects(
      () => waitForTransformAndLayoutSettled(pwPage, "   "),
      /requires a non-empty CSS selector/
    );
  });

  await test("waitForTransformAndLayoutSettled predicate rejects active animations and non-identity transforms, and passes when settled", async () => {
    let settlePredicate = null;
    const capturePage = {
      route: () => {},
      waitForFunction: async (fn) => {
        settlePredicate = fn;
        return true;
      },
      evaluate: async () => {}
    };
    await waitForTransformAndLayoutSettled(capturePage, "#global-search-modal");
    assert.strictEqual(typeof settlePredicate, "function");

    const runWithMockDom = ({
      el,
      transform = "none",
      docAnims = [],
      sel = "#global-search-modal"
    }) => {
      const prevDocument = global.document;
      const prevGetComputedStyle = global.getComputedStyle;
      global.document = {
        querySelector: (s) => (s === sel ? el : null),
        getAnimations: () => docAnims
      };
      global.getComputedStyle = () => ({ transform });
      try {
        return settlePredicate({ sel });
      } finally {
        global.document = prevDocument;
        global.getComputedStyle = prevGetComputedStyle;
      }
    };

    const makeEl = ({ anims = [] } = {}) => ({
      getAnimations: () => anims,
      contains: () => false
    });

    const finiteRunning = {
      playState: "running",
      effect: { getComputedTiming: () => ({ endTime: 200 }) }
    };
    const finishedAnim = {
      playState: "finished",
      effect: { getComputedTiming: () => ({ endTime: 200 }) }
    };
    const infiniteRunning = {
      playState: "running",
      effect: { getComputedTiming: () => ({ endTime: Infinity }) }
    };

    // Missing element fails
    assert.strictEqual(runWithMockDom({ el: null }), false);
    // Running finite animation fails even if transform is none
    assert.strictEqual(
      runWithMockDom({ el: makeEl({ anims: [finiteRunning] }), transform: "none" }),
      false
    );
    // Running finite ::backdrop animation fails
    const settledEl = makeEl();
    assert.strictEqual(
      runWithMockDom({
        el: settledEl,
        transform: "none",
        docAnims: [
          {
            playState: "running",
            effect: {
              target: settledEl,
              pseudoElement: "::backdrop",
              getComputedTiming: () => ({ endTime: 200 })
            }
          }
        ]
      }),
      false
    );
    // Mid-animation scale(0.98) transform fails even when getAnimations() is empty
    assert.strictEqual(
      runWithMockDom({
        el: makeEl({ anims: [] }),
        transform: "matrix(0.98, 0, 0, 0.98, 0, -8)"
      }),
      false
    );
    // Settled animations with transform: none passes
    assert.strictEqual(
      runWithMockDom({ el: makeEl({ anims: [finishedAnim] }), transform: "none" }),
      true
    );
    // Settled animations with identity matrix(1, 0, 0, 1, 0, 0) passes (even with infinite animation)
    assert.strictEqual(
      runWithMockDom({
        el: makeEl({ anims: [infiniteRunning] }),
        transform: "matrix(1, 0, 0, 1, 0, 0)"
      }),
      true
    );
    // Settled animations with identity matrix3d passes
    assert.strictEqual(
      runWithMockDom({
        el: makeEl(),
        transform: "matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)"
      }),
      true
    );
  });

  await test("waitForIntentionalCooldown enforces non-empty reason and non-negative finite ms", async () => {
    await waitForIntentionalCooldown(5, "testing cooldown helper");
    await assert.rejects(() => waitForIntentionalCooldown(5, ""), /non-empty reason/);
    await assert.rejects(() => waitForIntentionalCooldown(5, "   "), /non-empty reason/);
    await assert.rejects(
      () => waitForIntentionalCooldown(-1, "negative"),
      /non-negative finite ms/
    );
    await assert.rejects(() => waitForIntentionalCooldown(NaN, "nan"), /non-negative finite ms/);
  });

  console.log(`\nbrowser-readiness.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main();
