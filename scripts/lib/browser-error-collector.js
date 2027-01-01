/**
 * @fileoverview Shared browser error collector for Puppeteer and Playwright test suites.
 *
 * Pure Node module (zero browser binary dependencies) safe to import in Node-only
 * unit tests under `PUPPETEER_SKIP_DOWNLOAD=true`. Attaches `pageerror` and
 * same-origin static-asset `requestfailed` listeners to created pages, supports
 * narrow allowlist filters for intentional negative tests, and reports unconsumed
 * failures on `browser.close()` via `stderr` + `process.exitCode = 1`.
 */

"use strict";

const STATIC_ASSET_EXT_RE = /\.(?:js|mjs|css|woff2?|ttf|otf|svg|png|jpe?g|webp|avif|gif|ico)$/i;
// Chromium emits an unhandled DOMException when a declarative CSS `@view-transition`
// cross-document transition is cancelled by page.close() or a superseding navigation.
const BENIGN_VIEW_TRANSITION_ABORT_RE =
  /^(?:AbortError:\s*)?Transition was skipped\.\s*Navigation aborted\b/i;
// Chromium, Firefox, and WebKit emit distinct errorText values when a pending
// asset request is cancelled by a redirect or page.close().
const BENIGN_ABORTED_REQUEST_RE =
  /^(?:net::ERR_ABORTED|NS_BINDING_ABORTED|Load request cancelled)$/i;

/**
 * Returns true if the given hostname is a local loopback host.
 *
 * @param {string} hostname
 * @returns {boolean}
 */
function isLoopbackHost(hostname) {
  if (typeof hostname !== "string") return false;
  const h = hostname.toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
}

/**
 * Returns true if `rawUrl` points to a same-origin (loopback) static asset
 * under `/assets/` or with a static script/style/font/image extension.
 * External third-party URLs (e.g. `feeds.behold.so`, `unpkg.com`,
 * `csp-control.invalid`) and `/api/*` endpoints return false.
 *
 * @param {string} rawUrl
 * @returns {boolean}
 */
function isSameOriginStaticAssetUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  if (!isLoopbackHost(parsed.hostname)) {
    return false;
  }
  const pathname = parsed.pathname || "";
  if (pathname.startsWith("/assets/")) {
    return true;
  }
  return STATIC_ASSET_EXT_RE.test(pathname);
}

/**
 * Evaluates a single matcher (predicate function, RegExp, substring string,
 * or array of matchers) against an error entry.
 *
 * @param {Function|RegExp|string|Array<Function|RegExp|string>|undefined|null} matcher
 * @param {object} entry
 * @param {string} text
 * @returns {boolean}
 */
function matchesFilter(matcher, entry, text) {
  if (!matcher) return false;
  if (Array.isArray(matcher)) {
    return matcher.some((item) => matchesFilter(item, entry, text));
  }
  if (typeof matcher === "function") {
    return Boolean(matcher(entry));
  }
  if (matcher instanceof RegExp) {
    return matcher.test(text);
  }
  if (typeof matcher === "string") {
    return text.includes(matcher);
  }
  return false;
}

/**
 * Formats a collected error entry into a single concise diagnostic line.
 *
 * @param {object} entry
 * @returns {string}
 */
function formatCollectedError(entry) {
  if (!entry || typeof entry !== "object") return String(entry);
  if (entry.type === "requestfailed") {
    return `[requestfailed] ${entry.url} (${entry.reason || "failed"})`;
  }
  if (entry.type === "http") {
    return `[http ${entry.status}] ${entry.url}`;
  }
  const loc = entry.url ? ` (${entry.url})` : "";
  return `[pageerror] ${entry.message || "Unknown pageerror"}${loc}`;
}

/**
 * Normalizes `errorGuard` option input (`false`, `true`, `undefined`, or object).
 *
 * @param {boolean|object|undefined} raw
 * @returns {object}
 */
function normalizeErrorGuardOptions(raw) {
  if (raw === false) {
    return { enabled: false, failOnClose: false };
  }
  if (!raw || typeof raw !== "object") {
    return { enabled: true, failOnClose: true };
  }
  return {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : true,
    failOnClose: raw.failOnClose !== undefined ? Boolean(raw.failOnClose) : true,
    includeAborted: Boolean(raw.includeAborted),
    ignorePageErrors: raw.ignorePageErrors,
    ignoreFailedRequests: raw.ignoreFailedRequests,
    ignoreHttpErrors: raw.ignoreHttpErrors,
    stderr: raw.stderr,
    setExitCode: raw.setExitCode
  };
}

/**
 * Creates a reusable browser error collector that attaches `pageerror` and
 * filtered same-origin static-asset `requestfailed` listeners to pages.
 *
 * @param {object} [options]
 * @returns {object}
 */
function createBrowserErrorCollector(options = {}) {
  const opts = normalizeErrorGuardOptions(options);
  const stderr = typeof opts.stderr === "function" ? opts.stderr : console.error;
  const setExitCode =
    typeof opts.setExitCode === "function"
      ? opts.setExitCode
      : (code) => {
          process.exitCode = code;
        };

  const entries = [];
  const attachedPages = new WeakSet();

  function attachPage(page) {
    if (!opts.enabled || !page || typeof page.on !== "function") {
      return page;
    }
    if (attachedPages.has(page)) {
      return page;
    }
    attachedPages.add(page);

    page.on("pageerror", (err) => {
      const message =
        err && typeof err === "object" && err.message ? String(err.message) : String(err);
      const stack = err && typeof err === "object" && err.stack ? String(err.stack) : "";
      let pageUrl = "";
      if (typeof page.url === "function") {
        try {
          pageUrl = page.url() || "";
        } catch {
          pageUrl = "";
        }
      }
      const entry = {
        type: "pageerror",
        message,
        stack,
        url: pageUrl
      };
      if (!opts.includeAborted && BENIGN_VIEW_TRANSITION_ABORT_RE.test(message)) {
        return;
      }
      if (matchesFilter(opts.ignorePageErrors, entry, message)) {
        return;
      }
      entries.push(entry);
    });

    page.on("requestfailed", (req) => {
      if (!req || typeof req.url !== "function") return;
      const url = String(req.url() || "");
      if (!isSameOriginStaticAssetUrl(url)) {
        return;
      }
      const failure = typeof req.failure === "function" ? req.failure() : null;
      const reason =
        failure && typeof failure === "object" && failure.errorText
          ? String(failure.errorText)
          : "failed";
      if (!opts.includeAborted && BENIGN_ABORTED_REQUEST_RE.test(reason)) {
        return;
      }
      const method = typeof req.method === "function" ? String(req.method() || "") : "";
      const resourceType =
        typeof req.resourceType === "function" ? String(req.resourceType() || "") : "";
      const entry = {
        type: "requestfailed",
        url,
        reason,
        method,
        resourceType
      };
      if (matchesFilter(opts.ignoreFailedRequests, entry, url)) {
        return;
      }
      entries.push(entry);
    });

    page.on("response", (res) => {
      if (!res || typeof res.url !== "function" || typeof res.status !== "function") return;
      const status = Number(res.status());
      if (!Number.isFinite(status) || status < 400) return;
      const url = String(res.url() || "");
      if (!isSameOriginStaticAssetUrl(url)) return;
      const req = typeof res.request === "function" ? res.request() : null;
      const resourceType =
        req && typeof req.resourceType === "function" ? String(req.resourceType() || "") : "";
      const entry = {
        type: "http",
        status,
        url,
        resourceType
      };
      if (
        matchesFilter(opts.ignoreHttpErrors, entry, url) ||
        matchesFilter(opts.ignoreFailedRequests, entry, url)
      ) {
        return;
      }
      entries.push(entry);
    });

    return page;
  }

  function getErrors() {
    return entries.slice();
  }

  function getPageErrors() {
    return entries.filter((e) => e.type === "pageerror");
  }

  function getFailedRequests() {
    return entries.filter((e) => e.type === "requestfailed");
  }

  function getHttpErrors() {
    return entries.filter((e) => e.type === "http");
  }

  function hasErrors() {
    return entries.length > 0;
  }

  function consume() {
    const drained = entries.slice();
    entries.length = 0;
    return drained;
  }

  function reportUnconsumedOnClose() {
    if (!opts.enabled || !opts.failOnClose) {
      return [];
    }
    const unconsumed = consume();
    if (unconsumed.length === 0) {
      return unconsumed;
    }
    stderr(
      `[browser-error-guard] ${unconsumed.length} unconsumed browser error(s) detected before browser.close():`
    );
    for (const entry of unconsumed) {
      stderr(`  - ${formatCollectedError(entry)}`);
    }
    setExitCode(1);
    return unconsumed;
  }

  return {
    enabled: opts.enabled,
    failOnClose: opts.failOnClose,
    attachPage,
    getErrors,
    getPageErrors,
    getFailedRequests,
    getHttpErrors,
    hasErrors,
    consume,
    formatError: formatCollectedError,
    reportUnconsumedOnClose
  };
}

function thenOrSync(value, fn) {
  if (value && typeof value.then === "function") {
    return value.then(fn);
  }
  return fn(value);
}

/**
 * Wraps a Puppeteer-like browser instance in place so `browser.newPage()`,
 * `browser.createBrowserContext()` (and its `newPage()`), and `browser.close()`
 * automatically collect and report runtime errors and same-origin static-asset
 * request failures.
 *
 * @param {object} browser
 * @param {boolean|object} [errorGuardOptions]
 * @returns {object}
 */
function wrapBrowserWithErrorCollector(browser, errorGuardOptions) {
  if (!browser || typeof browser !== "object") {
    return browser;
  }
  const collector = createBrowserErrorCollector(errorGuardOptions);
  const wrappedContexts = new WeakSet();

  function wrapContext(context) {
    if (!context || typeof context !== "object" || wrappedContexts.has(context)) {
      return context;
    }
    wrappedContexts.add(context);
    if (typeof context.newPage === "function") {
      const origContextNewPage = context.newPage.bind(context);
      context.newPage = function wrappedContextNewPage(...args) {
        return thenOrSync(origContextNewPage(...args), (page) => collector.attachPage(page));
      };
    }
    return context;
  }

  browser.errorCollector = collector;
  browser.getErrors = () => collector.getErrors();
  browser.consume = () => collector.consume();
  browser.consumeErrors = () => collector.consume();

  if (collector.enabled) {
    if (typeof browser.newPage === "function") {
      const origNewPage = browser.newPage.bind(browser);
      browser.newPage = function wrappedNewPage(...args) {
        return thenOrSync(origNewPage(...args), (page) => collector.attachPage(page));
      };
    }

    if (typeof browser.newContext === "function") {
      const origNewContext = browser.newContext.bind(browser);
      browser.newContext = function wrappedNewContext(...args) {
        return thenOrSync(origNewContext(...args), (ctx) => wrapContext(ctx));
      };
    }

    if (typeof browser.createBrowserContext === "function") {
      const origCreateContext = browser.createBrowserContext.bind(browser);
      browser.createBrowserContext = function wrappedCreateBrowserContext(...args) {
        return thenOrSync(origCreateContext(...args), (ctx) => wrapContext(ctx));
      };
    }

    if (typeof browser.defaultBrowserContext === "function") {
      const origDefaultContext = browser.defaultBrowserContext.bind(browser);
      browser.defaultBrowserContext = function wrappedDefaultBrowserContext(...args) {
        return thenOrSync(origDefaultContext(...args), (ctx) => wrapContext(ctx));
      };
    }

    if (typeof browser.close === "function") {
      const origClose = browser.close.bind(browser);
      browser.close = async function wrappedClose(...args) {
        try {
          return await origClose(...args);
        } finally {
          collector.reportUnconsumedOnClose();
        }
      };
    }
  }

  return browser;
}

module.exports = {
  STATIC_ASSET_EXT_RE,
  isLoopbackHost,
  isSameOriginStaticAssetUrl,
  formatCollectedError,
  normalizeErrorGuardOptions,
  createBrowserErrorCollector,
  wrapBrowserWithErrorCollector
};
