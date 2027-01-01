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
  waitForScrollSettled,
  waitForAnimations,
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
