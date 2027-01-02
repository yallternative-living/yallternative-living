/**
 * @fileoverview Shared Puppeteer launch helper for browser tests and QA scripts.
 *
 * Centralizes container-safe Chromium flags, headless mode, and optional
 * executable path resolution so CI/container adjustments happen in one place.
 * `puppeteer-core` and `playwright` are required lazily inside `launchBrowser()`
 * so Node-only unit tests can import `buildPuppeteerLaunchOptions()` safely
 * without requiring a browser binary.
 */

"use strict";

const fs = require("fs");
const {
  isSameOriginStaticAssetUrl,
  formatCollectedError,
  normalizeLocalOnlyOptions,
  createBrowserErrorCollector,
  wrapBrowserWithErrorCollector
} = require("./browser-error-collector.js");

const SYSTEM_CHROME_CANDIDATES = Object.freeze([
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser"
]);

const DEFAULT_PUPPETEER_ARGS = Object.freeze([
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-dev-shm-usage"
]);

const HANDLED_KEYS = new Set([
  "args",
  "extraArgs",
  "headless",
  "executablePath",
  "protocolTimeout",
  "ignoreDefaultArgs",
  "errorGuard",
  "localOnly"
]);

/**
 * Builds Puppeteer launch options with container-safe defaults and optional
 * per-caller overrides.
 *
 * @param {object} [overrides]
 * @param {string[]} [overrides.extraArgs] Additional Chromium flags merged and deduplicated with defaults.
 * @param {string[]} [overrides.args] Full override for Chromium flags (replaces default base args).
 * @param {boolean|string} [overrides.headless] Headless mode override (defaults to `true`).
 * @param {string} [overrides.executablePath] Explicit browser binary path (falls back to `PUPPETEER_EXECUTABLE_PATH` / `CHROME_PATH`).
 * @param {number} [overrides.protocolTimeout] Optional CDP protocol timeout in ms.
 * @param {boolean|string[]} [overrides.ignoreDefaultArgs] Optional Puppeteer `ignoreDefaultArgs` setting.
 * @param {NodeJS.ProcessEnv} [env] Environment map for path resolution (defaults to `process.env`).
 * @returns {object}
 */
function buildPuppeteerLaunchOptions(overrides = {}, env = process.env) {
  const opts = overrides && typeof overrides === "object" ? overrides : {};
  const baseArgs = Array.isArray(opts.args) ? opts.args : DEFAULT_PUPPETEER_ARGS;
  const extraArgs = Array.isArray(opts.extraArgs) ? opts.extraArgs : [];
  const args = Array.from(new Set([...baseArgs, ...extraArgs]));

  const launchOpts = {
    headless: opts.headless !== undefined ? opts.headless : true,
    args
  };

  const envExecutablePath =
    (env && (env.PUPPETEER_EXECUTABLE_PATH || env.CHROME_PATH)) || undefined;
  const executablePath =
    opts.executablePath !== undefined ? opts.executablePath : envExecutablePath;
  if (typeof executablePath === "string" && executablePath.trim()) {
    launchOpts.executablePath = executablePath;
  }

  if (opts.protocolTimeout !== undefined) {
    launchOpts.protocolTimeout = opts.protocolTimeout;
  }

  if (opts.ignoreDefaultArgs !== undefined) {
    launchOpts.ignoreDefaultArgs = opts.ignoreDefaultArgs;
  }

  for (const key of Object.keys(opts)) {
    if (!HANDLED_KEYS.has(key) && opts[key] !== undefined) {
      launchOpts[key] = opts[key];
    }
  }

  return launchOpts;
}

/**
 * Resolves Playwright's cached Chromium binary path lazily so Node-only unit
 * tests do not touch Playwright or require a browser binary at import time.
 *
 * @returns {string}
 */
function resolvePlaywrightChromiumPath() {
  let playwrightPath = "";
  try {
    const { chromium } = require("playwright");
    playwrightPath = chromium.executablePath() || "";
  } catch {
    // Playwright unavailable or not installed; fall through to system Chrome candidates.
  }
  if (playwrightPath && fs.existsSync(playwrightPath)) {
    return playwrightPath;
  }
  for (const candidate of SYSTEM_CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  if (playwrightPath) {
    throw new Error(
      `Playwright Chromium binary not found at ${playwrightPath}. Run "npx playwright install chromium" (or set PUPPETEER_EXECUTABLE_PATH / CHROME_PATH).`
    );
  }
  throw new Error(
    'No Chromium binary found for puppeteer-core. Run "npx playwright install chromium" (or set PUPPETEER_EXECUTABLE_PATH / CHROME_PATH).'
  );
}

/**
 * Launches a Puppeteer browser using `puppeteer-core` with the centralized
 * launch defaults plus any explicit per-caller overrides. Falls back to
 * Playwright's cached Chromium binary when no explicit `executablePath`,
 * `PUPPETEER_EXECUTABLE_PATH`, or `CHROME_PATH` is configured.
 *
 * By default, wraps the returned browser with `wrapBrowserWithErrorCollector()`
 * so `browser.newPage()` and `browser.createBrowserContext()` attach `pageerror`
 * and same-origin static-asset `requestfailed` listeners and enforce local-only
 * isolation (Service Worker bypass + external-host and `/sw.js` blocking)
 * automatically.
 *
 * @param {object} [overrides]
 * @param {boolean|object} [overrides.errorGuard] Optional error collector configuration (`enabled`, `ignorePageErrors`, `ignoreFailedRequests`, `failOnClose`).
 * @param {boolean|object} [overrides.localOnly] Optional local-only isolation configuration (`false`, `{ enabled }`, `{ allowedHosts }`, or `{ allowServiceWorkerScript: true }`). Defaults to enabled.
 * @param {object} [deps] Optional dependency overrides for unit testing.
 * @returns {Promise<import("puppeteer-core").Browser>}
 */
function launchBrowser(overrides, deps) {
  const puppeteer = (deps && deps.puppeteer) || require("puppeteer-core");
  const launchOpts = buildPuppeteerLaunchOptions(overrides, deps && deps.env);
  if (!launchOpts.executablePath) {
    const resolvePath =
      (deps && deps.resolvePlaywrightChromiumPath) || resolvePlaywrightChromiumPath;
    const playwrightPath = resolvePath();
    if (typeof playwrightPath === "string" && playwrightPath.trim()) {
      launchOpts.executablePath = playwrightPath;
    }
  }

  let errorGuard = overrides && typeof overrides === "object" ? overrides.errorGuard : undefined;
  const localOnly = overrides && typeof overrides === "object" ? overrides.localOnly : undefined;
  if (deps && (deps.stderr || deps.setExitCode)) {
    if (errorGuard === false) {
      errorGuard = { enabled: false, stderr: deps.stderr, setExitCode: deps.setExitCode };
    } else {
      errorGuard = Object.assign(
        {},
        errorGuard && typeof errorGuard === "object" ? errorGuard : {},
        deps.stderr ? { stderr: deps.stderr } : {},
        deps.setExitCode ? { setExitCode: deps.setExitCode } : {}
      );
    }
  }

  const launched = puppeteer.launch(launchOpts);
  if (launched && typeof launched.then === "function") {
    return launched.then((browser) =>
      wrapBrowserWithErrorCollector(browser, errorGuard, localOnly)
    );
  }
  return wrapBrowserWithErrorCollector(launched, errorGuard, localOnly);
}

module.exports = {
  DEFAULT_PUPPETEER_ARGS,
  buildPuppeteerLaunchOptions,
  resolvePlaywrightChromiumPath,
  launchBrowser,
  isSameOriginStaticAssetUrl,
  formatCollectedError,
  normalizeLocalOnlyOptions,
  createBrowserErrorCollector,
  wrapBrowserWithErrorCollector
};
