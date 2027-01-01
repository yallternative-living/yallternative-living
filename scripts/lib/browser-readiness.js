/* global window, document, requestAnimationFrame, getComputedStyle */
/**
 * @fileoverview Shared browser synchronization, font-readiness, and local-only
 * request interception helpers for both Puppeteer and Playwright pages.
 *
 * Replaces fragile fixed-duration sleeps in `scripts/*.browser.test.js` with
 * explicit DOM, dialog, scroll, and font readiness checks that stay
 * deterministic under CPU contention (`INTEGRATION_WORKERS=4`).
 */

"use strict";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const ALLOWED_NON_HTTP_PROTOCOLS = new Set(["data:", "blob:", "about:"]);

/**
 * Returns true when `page` looks like a Playwright Page (has `.route()`).
 *
 * @param {object} page
 * @returns {boolean}
 */
function isPlaywrightPage(page) {
  return Boolean(page && typeof page.route === "function");
}

/**
 * Classifies whether a request URL should be allowed by local-only request
 * interception. Allows loopback HTTP(S) traffic, `data:`, `blob:`, and `about:`
 * URIs, and blocks external hosts and service worker script fetches (`/sw.js`)
 * unless explicitly permitted.
 *
 * @param {string} rawUrl
 * @param {object} [options]
 * @param {Iterable<string>} [options.allowedHosts] Additional hostnames to permit.
 * @param {boolean} [options.allowServiceWorkerScript] Allow `/sw.js` fetches (default `false`).
 * @returns {boolean}
 */
function isLocalOrDataUrl(rawUrl, options = {}) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (ALLOWED_NON_HTTP_PROTOCOLS.has(parsed.protocol)) {
    return true;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  const extraHosts = options.allowedHosts
    ? new Set(Array.from(options.allowedHosts, (h) => String(h).toLowerCase()))
    : null;
  const isLocalHost = LOCAL_HOSTS.has(host) || (extraHosts !== null && extraHosts.has(host));
  if (!isLocalHost) {
    return false;
  }

  if (!options.allowServiceWorkerScript && parsed.pathname === "/sw.js") {
    return false;
  }

  return true;
}

/**
 * Returns Playwright `browser.newContext(...)` options with service workers
 * blocked so offline caches never serve stale responses during tests.
 *
 * @param {object} [extra]
 * @returns {object}
 */
function playwrightLocalOnlyContextOptions(extra = {}) {
  return Object.assign({ serviceWorkers: "block" }, extra);
}

/**
 * Enables local-only request interception on a Puppeteer or Playwright page.
 * External network requests and service worker fetches are aborted while
 * loopback traffic (`127.0.0.1`, `localhost`, `[::1]`) and `data:`/`blob:` URIs
 * continue normally.
 *
 * Callers that also mock local routes (e.g. `/api/*`) may supply
 * `options.onRequest(reqOrRoute, url)` which returns `true` when it has handled
 * the request (`respond`/`fulfill`/`abort`/`continue`).
 *
 * @param {object} page Puppeteer or Playwright Page
 * @param {object} [options]
 * @param {Iterable<string>} [options.allowedHosts]
 * @param {boolean} [options.allowServiceWorkerScript]
 * @param {(reqOrRoute: object, url: string) => (boolean | Promise<boolean>)} [options.onRequest]
 * @returns {Promise<void>}
 */
async function enableLocalOnlyRequestInterception(page, options = {}) {
  if (!page) {
    throw new Error("enableLocalOnlyRequestInterception requires a page instance");
  }
  const onRequest = typeof options.onRequest === "function" ? options.onRequest : null;

  if (isPlaywrightPage(page)) {
    await page.route("**/*", async (route) => {
      const url = route.request().url();
      if (onRequest) {
        const handled = await onRequest(route, url);
        if (handled) return;
      }
      if (isLocalOrDataUrl(url, options)) {
        await route.continue().catch(() => {});
      } else {
        await route.abort().catch(() => {});
      }
    });
    return;
  }

  if (typeof page.setBypassServiceWorker === "function" && !options.allowServiceWorkerScript) {
    await page.setBypassServiceWorker(true);
  }
  if (typeof page.setRequestInterception === "function") {
    await page.setRequestInterception(true);
  }
  page.on("request", async (req) => {
    const url = req.url();
    if (onRequest) {
      const handled = await onRequest(req, url);
      if (handled) return;
    }
    if (
      typeof req.isInterceptResolutionHandled === "function" &&
      req.isInterceptResolutionHandled()
    ) {
      return;
    }
    if (isLocalOrDataUrl(url, options)) {
      req.continue().catch(() => {});
    } else {
      req.abort().catch(() => {});
    }
  });
}

/**
 * Waits for a browser-side predicate to become truthy using `page.waitForFunction`,
 * automatically adapting argument order between Puppeteer `(fn, opts, arg)` and
 * Playwright `(fn, arg, opts)`.
 *
 * @param {object} page Puppeteer or Playwright Page
 * @param {Function|string} pageFn Predicate evaluated in the browser page
 * @param {object} [options]
 * @param {*} [options.arg] Single serializable argument passed to `pageFn`
 * @param {number} [options.timeout] Timeout in ms (default 5000)
 * @param {number|string} [options.polling] Polling interval or `"raf"` (default 50)
 * @param {string} [options.message] Optional error message prefix on timeout
 * @returns {Promise<*>}
 */
async function waitForCondition(page, pageFn, options = {}) {
  const { arg, timeout = 5000, polling = 50, message } = options;
  const waitOpts = { timeout };
  if (polling !== undefined) {
    waitOpts.polling = polling;
  }

  try {
    if (isPlaywrightPage(page)) {
      return await page.waitForFunction(pageFn, arg, waitOpts);
    }
    if (arg !== undefined) {
      return await page.waitForFunction(pageFn, waitOpts, arg);
    }
    return await page.waitForFunction(pageFn, waitOpts);
  } catch (err) {
    if (message) {
      const detail = err && err.message ? err.message : String(err);
      throw new Error(`${message}: ${detail}`, { cause: err });
    }
    throw err;
  }
}

/**
 * Alias for `waitForCondition` emphasizing DOM state synchronization.
 */
const waitForDomState = waitForCondition;

/**
 * Node-side condition waiter for asynchronous harness state (e.g. captured
 * mock API requests or server-side counters).
 *
 * @param {() => (boolean | Promise<boolean>)} predicateFn
 * @param {object} [options]
 * @param {number} [options.timeout] Timeout in ms (default 5000)
 * @param {number} [options.interval] Poll interval in ms (default 25)
 * @param {string} [options.message] Error message on timeout
 * @returns {Promise<*>}
 */
async function waitUntil(predicateFn, options = {}) {
  const { timeout = 5000, interval = 25, message = "Condition timed out" } = options;
  const deadline = Date.now() + timeout;
  for (;;) {
    const result = await predicateFn();
    if (result) return result;
    if (Date.now() >= deadline) {
      throw new Error(`${message} (after ${timeout}ms)`);
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

/**
 * Awaits `count` `requestAnimationFrame` ticks in the browser page so layout
 * and paint styles settle after DOM mutations.
 *
 * @param {object} page Puppeteer or Playwright Page
 * @param {number} [count] Number of frames (default 2)
 * @returns {Promise<void>}
 */
async function waitForAnimationFrames(page, count = 2) {
  const frames = Math.max(1, Number(count) || 1);
  await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        let remaining = n;
        function step() {
          remaining -= 1;
          if (remaining <= 0) {
            resolve();
          } else {
            requestAnimationFrame(step);
          }
        }
        requestAnimationFrame(step);
      }),
    frames
  );
}

/**
 * Waits for a dialog, drawer, modal, or overlay matching `selector` to reach
 * the expected open or closed state.
 *
 * @param {object} page Puppeteer or Playwright Page
 * @param {string} selector CSS selector for the dialog/drawer/modal element
 * @param {boolean} [expectedOpen] `true` to wait until open, `false` until closed (default `true`)
 * @param {object} [options]
 * @param {number} [options.timeout] Timeout in ms (default 5000)
 * @param {string} [options.openClass] Optional specific CSS class indicating open state
 * @param {boolean} [options.requireVisible] Require non-zero rect & non-zero opacity when open (default `true`)
 * @returns {Promise<void>}
 */
async function waitForDialogState(page, selector, expectedOpen = true, options = {}) {
  const { timeout = 5000, openClass = "", requireVisible = true } = options;
  await waitForCondition(
    page,
    ({ sel, wantOpen, cls, mustBeVisible }) => {
      const el = document.querySelector(sel);
      if (!el) {
        return !wantOpen;
      }
      const style = getComputedStyle(el);
      const hiddenByAttr = el.hidden || el.getAttribute("aria-hidden") === "true";
      const hiddenByCss =
        style.display === "none" ||
        style.visibility === "hidden" ||
        parseFloat(style.opacity) === 0;
      const rect = el.getBoundingClientRect();
      const hasBox = rect.width > 0 && rect.height > 0;

      const hasOpenSignal = cls
        ? el.classList.contains(cls)
        : Boolean(
            el.open ||
            el.hasAttribute("open") ||
            el.classList.contains("open") ||
            el.classList.contains("is-open") ||
            el.classList.contains("active") ||
            el.classList.contains("visible") ||
            el.getAttribute("aria-hidden") === "false"
          );

      const isOpen =
        !hiddenByAttr &&
        !hiddenByCss &&
        (hasOpenSignal || (!el.hasAttribute("aria-hidden") && hasBox)) &&
        (!mustBeVisible || hasBox);

      return wantOpen ? isOpen : !isOpen;
    },
    {
      arg: {
        sel: selector,
        wantOpen: Boolean(expectedOpen),
        cls: openClass,
        mustBeVisible: requireVisible
      },
      timeout,
      message: `Timed out waiting for "${selector}" to be ${expectedOpen ? "open" : "closed"}`
    }
  );
}

/**
 * Convenience wrapper waiting for a dialog/drawer/modal to open.
 *
 * @param {object} page
 * @param {string} selector
 * @param {object} [options]
 * @returns {Promise<void>}
 */
function waitForDialogOpen(page, selector, options = {}) {
  return waitForDialogState(page, selector, true, options);
}

/**
 * Convenience wrapper waiting for a dialog/drawer/modal to close.
 *
 * @param {object} page
 * @param {string} selector
 * @param {object} [options]
 * @returns {Promise<void>}
 */
function waitForDialogClose(page, selector, options = {}) {
  return waitForDialogState(page, selector, false, options);
}

/**
 * Waits until scroll coordinates (`window.scrollX`/`window.scrollY` or an
 * optional scrollable container's `scrollLeft`/`scrollTop`) remain unchanged
 * across `stableFrames` consecutive animation frames.
 *
 * @param {object} page Puppeteer or Playwright Page
 * @param {object} [options]
 * @param {string} [options.selector] Optional scrollable container selector
 * @param {number} [options.stableFrames] Consecutive stable rAF ticks required (default 3)
 * @param {number} [options.timeout] Maximum wait in ms (default 3000)
 * @returns {Promise<{x: number, y: number}>}
 */
async function waitForScrollSettled(page, options = {}) {
  const { selector = "", stableFrames = 3, timeout = 3000 } = options;
  return page.evaluate(
    ({ sel, requiredStable, maxMs }) =>
      new Promise((resolve) => {
        const readPos = () => {
          if (sel) {
            const el = document.querySelector(sel);
            if (el) {
              return { x: Math.round(el.scrollLeft), y: Math.round(el.scrollTop) };
            }
          }
          return { x: Math.round(window.scrollX), y: Math.round(window.scrollY) };
        };

        let last = readPos();
        let stableCount = 0;
        const deadline = Date.now() + maxMs;

        function tick() {
          const next = readPos();
          if (next.x === last.x && next.y === last.y) {
            stableCount += 1;
          } else {
            stableCount = 0;
            last = next;
          }
          if (stableCount >= requiredStable || Date.now() >= deadline) {
            resolve(next);
            return;
          }
          requestAnimationFrame(tick);
        }

        requestAnimationFrame(tick);
      }),
    { sel: selector, requiredStable: Math.max(1, stableFrames), maxMs: Math.max(50, timeout) }
  );
}

/**
 * Awaits all active CSS animations and transitions within `selector` (or
 * `document`) via the Web Animations API (`getAnimations({ subtree: true })`),
 * bounded by `timeout` ms, followed by an animation frame so layout settles.
 *
 * @param {object} page Puppeteer or Playwright Page
 * @param {string} [selector] Optional root selector (defaults to `document`)
 * @param {object} [options]
 * @param {number} [options.timeout] Maximum wait in ms (default 3000)
 * @returns {Promise<void>}
 */
async function waitForAnimations(page, selector = "", options = {}) {
  const { timeout = 3000 } = options;
  await page.evaluate(
    ({ sel, maxMs }) =>
      new Promise((resolve) => {
        const root = sel ? document.querySelector(sel) : document;
        if (!root || typeof root.getAnimations !== "function") {
          resolve();
          return;
        }
        const anims = root
          .getAnimations({ subtree: true })
          .filter(
            (a) =>
              a.playState === "running" && Number.isFinite(a.effect?.getComputedTiming?.().endTime)
          );
        if (anims.length === 0) {
          resolve();
          return;
        }
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        const timer = setTimeout(done, maxMs);
        Promise.all(anims.map((a) => a.finished.catch(() => {}))).then(() => {
          clearTimeout(timer);
          done();
        });
      }),
    { sel: selector, maxMs: Math.max(50, timeout) }
  );
  await waitForAnimationFrames(page, 1);
}

/**
 * Awaits `document.fonts.ready` (guarded by a timeout) followed by two
 * animation frames so layout and bounding-box geometry reflect loaded fonts.
 *
 * @param {object} page Puppeteer or Playwright Page
 * @param {object} [options]
 * @param {number} [options.timeout] Max wait for `document.fonts.ready` in ms (default 5000)
 * @param {number} [options.frames] Post-font rAF ticks to flush layout (default 2)
 * @returns {Promise<void>}
 */
async function waitForFontsReady(page, options = {}) {
  const { timeout = 5000, frames = 2 } = options;
  await page.evaluate(
    (maxMs) =>
      new Promise((resolve) => {
        if (!document.fonts || !document.fonts.ready) {
          resolve();
          return;
        }
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        const timer = setTimeout(done, maxMs);
        document.fonts.ready.then(
          () => {
            clearTimeout(timer);
            done();
          },
          () => {
            clearTimeout(timer);
            done();
          }
        );
      }),
    Math.max(100, timeout)
  );
  if (frames > 0) {
    await waitForAnimationFrames(page, frames);
  }
}

/**
 * Explicitly tagged wait for intentional behavioral cooldown tests (for example,
 * verifying a 350ms double-tap guard or a time-based rate-limit window).
 * Never use this for UI settlement — use `waitForCondition`, `waitForDialogState`,
 * `waitForScrollSettled`, or `waitForFontsReady` instead.
 *
 * @param {number} ms Cooldown duration in milliseconds
 * @param {string} reason Mandatory explanation of the behavioral timer under test
 * @returns {Promise<void>}
 */
async function waitForIntentionalCooldown(ms, reason) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) {
    throw new Error(`waitForIntentionalCooldown requires a non-negative finite ms, got: ${ms}`);
  }
  if (typeof reason !== "string" || !reason.trim()) {
    throw new Error(
      "waitForIntentionalCooldown requires a non-empty reason describing the behavioral cooldown under test"
    );
  }
  await new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = {
  LOCAL_HOSTS,
  ALLOWED_NON_HTTP_PROTOCOLS,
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
};
