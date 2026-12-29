/**
 * @fileoverview Shared Puppeteer launch helper for browser tests and QA scripts.
 *
 * Centralizes container-safe Chromium flags, headless mode, and optional
 * executable path resolution so CI/container adjustments happen in one place.
 * `puppeteer` is required lazily inside `launchBrowser()` so Node-only unit
 * tests can import `buildPuppeteerLaunchOptions()` safely when
 * `PUPPETEER_SKIP_DOWNLOAD` is set.
 */

"use strict";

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
  "ignoreDefaultArgs"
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
 * Launches a Puppeteer browser using the centralized launch defaults plus any
 * explicit per-caller overrides.
 *
 * @param {object} [overrides]
 * @returns {Promise<import("puppeteer").Browser>}
 */
function launchBrowser(overrides) {
  const puppeteer = require("puppeteer");
  return puppeteer.launch(buildPuppeteerLaunchOptions(overrides));
}

module.exports = {
  DEFAULT_PUPPETEER_ARGS,
  buildPuppeteerLaunchOptions,
  launchBrowser
};
