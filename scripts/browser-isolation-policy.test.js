#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Policy test ensuring every `scripts/*.browser.test.js` suite
 * and every `FIXED_BROWSER_GATES` file enforces external-host and Service
 * Worker isolation.
 *
 * Strictly Node-only (zero browser launches) so it runs inside `npm test` and
 * the fast CI `qa` job.
 *
 * Enforcement model:
 * - Puppeteer suites using `launchBrowser(...)` inherit default local-only
 *   request blocking and Service Worker bypass automatically from
 *   `scripts/lib/puppeteer-launch.js` + `scripts/lib/browser-error-collector.js`.
 *   They must not disable `localOnly` (`localOnly: false` or `enabled: false`)
 *   or opt out of Service Worker blocking (`allowServiceWorkerScript: true`)
 *   without an approved allowlist entry below.
 * - Playwright suites (`require("playwright")`) must enforce BOTH:
 *     1. External-host request blocking via `enableLocalOnlyRequestInterception`
 *        or a wildcard `page.route(...)` handler with `.abort(`.
 *     2. Service Worker blocking via `playwrightLocalOnlyContextOptions`,
 *        `serviceWorkers: "block"`, or aborting `/sw.js` in `.route(`.
 * - Helper-backed suites that neither call `launchBrowser(` nor import
 *   `playwright` directly must delegate to a shared helper/gate that uses
 *   `launchBrowser(`.
 *
 * Run: node scripts/browser-isolation-policy.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { stripJsComments } = require("./lib/doc-parity.js");
const { FIXED_BROWSER_GATES } = require("./browser-sleep-policy.test.js");

const SCRIPTS_DIR = __dirname;

/**
 * Approved suites allowed to opt out of `localOnly` entirely (`localOnly: false`
 * or `localOnly: { enabled: false }`). Keep empty unless a test genuinely
 * requires live external network access.
 */
const LOCAL_ONLY_DISABLE_ALLOWLIST = Object.freeze({});

/**
 * Approved suites allowed to pass `allowServiceWorkerScript: true` to
 * `launchBrowser(...)` so they can test real `/sw.js` registration while
 * still blocking external hosts.
 */
const SERVICE_WORKER_OPT_OUT_ALLOWLIST = Object.freeze({
  "service-worker-offline.browser.test.js":
    "Verifies real /sw.js registration, Cache Storage precaching, and offline fallback"
});

/**
 * Collects all `scripts/*.browser.test.js` suites and `FIXED_BROWSER_GATES`.
 *
 * @returns {Array<{rel: string, full: string}>}
 */
function collectIsolationPolicyTargets() {
  const seen = new Set();
  const targets = [];
  const add = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    targets.push({ rel, full: path.join(SCRIPTS_DIR, rel) });
  };

  for (const file of fs
    .readdirSync(SCRIPTS_DIR)
    .filter((f) => f.endsWith(".browser.test.js"))
    .sort()) {
    add(file);
  }

  for (const gate of FIXED_BROWSER_GATES) {
    add(gate);
  }

  targets.sort((a, b) => a.rel.localeCompare(b.rel));
  return targets;
}

/**
 * Audits a single browser test or gate source string for external-host and
 * Service Worker isolation compliance.
 *
 * @param {string} rel Relative filename under `scripts/` (e.g. `referrals-ui.browser.test.js`)
 * @param {string} source Raw JS file contents
 * @param {object} [options]
 * @param {Record<string, string>} [options.localOnlyDisableAllowlist]
 * @param {Record<string, string>} [options.serviceWorkerOptOutAllowlist]
 * @param {(relModule: string) => string} [options.readLocalModule]
 * @returns {{violations: string[], usedLocalOnlyDisable: boolean, usedSwOptOut: boolean}}
 */
function auditBrowserIsolationSource(rel, source, options = {}) {
  const disableAllowlist = options.localOnlyDisableAllowlist || LOCAL_ONLY_DISABLE_ALLOWLIST;
  const swAllowlist = options.serviceWorkerOptOutAllowlist || SERVICE_WORKER_OPT_OUT_ALLOWLIST;
  const readLocalModule =
    options.readLocalModule ||
    ((relModule) => {
      const candidate = path.resolve(SCRIPTS_DIR, relModule);
      return fs.existsSync(candidate) ? fs.readFileSync(candidate, "utf8") : "";
    });

  const cleaned = stripJsComments(source);
  const violations = [];

  const usesLaunchBrowser = /\blaunchBrowser\s*\(/.test(cleaned);
  const usesPlaywright = /\brequire\s*\(\s*["']playwright["']\s*\)/.test(cleaned);
  const disablesLocalOnly =
    /\blocalOnly\s*:\s*false\b/.test(cleaned) ||
    /\blocalOnly\s*:\s*\{[^}]*\benabled\s*:\s*false\b/.test(cleaned);
  const allowsSwScript = /\ballowServiceWorkerScript\s*:\s*true\b/.test(cleaned);

  if (disablesLocalOnly && !Object.hasOwn(disableAllowlist, rel)) {
    violations.push(
      `scripts/${rel}: disables localOnly isolation without an approved LOCAL_ONLY_DISABLE_ALLOWLIST entry`
    );
  }

  if (allowsSwScript && !Object.hasOwn(swAllowlist, rel)) {
    violations.push(
      `scripts/${rel}: sets allowServiceWorkerScript: true without an approved SERVICE_WORKER_OPT_OUT_ALLOWLIST entry`
    );
  }

  if (usesPlaywright) {
    const hasEnableLocalOnly = /\benableLocalOnlyRequestInterception\s*\(/.test(cleaned);
    const hasWildcardRouteAbort =
      /\.\s*route\s*\(\s*["']\*\*\/\*["']/.test(cleaned) && /\.\s*abort\s*\(/.test(cleaned);

    if (!hasEnableLocalOnly && !hasWildcardRouteAbort) {
      violations.push(
        `scripts/${rel}: Playwright suite is missing external-host request isolation (call enableLocalOnlyRequestInterception(page) from scripts/lib/browser-readiness.js)`
      );
    }

    const hasPwLocalCtx = /\bplaywrightLocalOnlyContextOptions\s*\(/.test(cleaned);
    const hasServiceWorkersBlock = /\bserviceWorkers\s*:\s*["']block["']/.test(cleaned);
    const hasRouteSwAbort =
      hasWildcardRouteAbort &&
      (/\/sw\.js/.test(cleaned) || /\bisLocalOrDataUrl\s*\(/.test(cleaned));

    if (!hasPwLocalCtx && !hasServiceWorkersBlock && !hasRouteSwAbort) {
      violations.push(
        `scripts/${rel}: Playwright suite is missing Service Worker blocking (wrap newContext options with playwrightLocalOnlyContextOptions(...) from scripts/lib/browser-readiness.js)`
      );
    }
  }

  if (!usesLaunchBrowser && !usesPlaywright) {
    // Helper-backed suite (e.g. cart-drawer-layout-helpers.js, cms-editor-mobile-usability-helpers.js, text-layout-check.js)
    const localRequireRe = /\brequire\s*\(\s*["'](\.[^"']+\.js)["']\s*\)/g;
    let delegatesToLaunchBrowser = false;
    let m;
    while ((m = localRequireRe.exec(cleaned)) !== null) {
      const helperSrc = stripJsComments(readLocalModule(m[1]));
      if (/\blaunchBrowser\s*\(/.test(helperSrc)) {
        delegatesToLaunchBrowser = true;
        break;
      }
    }
    if (!delegatesToLaunchBrowser) {
      violations.push(
        `scripts/${rel}: does not use launchBrowser(), Playwright with local-only isolation, or a launchBrowser-backed helper`
      );
    }
  }

  return {
    violations,
    usedLocalOnlyDisable: disablesLocalOnly,
    usedSwOptOut: allowsSwScript
  };
}

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}: ${err && err.message ? err.message : err}`);
  }
}

function main() {
  console.log("=== scripts/browser-isolation-policy.test.js ===");

  test("negative fixtures: flags unapproved localOnly: false and allowServiceWorkerScript: true", () => {
    const disabledRes = auditBrowserIsolationSource(
      "bad-puppeteer.browser.test.js",
      'const { launchBrowser } = require("./lib/puppeteer-launch.js");\nlaunchBrowser({ localOnly: false });'
    );
    assert.strictEqual(disabledRes.violations.length, 1);
    assert.ok(disabledRes.violations[0].includes("disables localOnly"));

    const disabledObjRes = auditBrowserIsolationSource(
      "bad-puppeteer-obj.browser.test.js",
      'const { launchBrowser } = require("./lib/puppeteer-launch.js");\nlaunchBrowser({ localOnly: { enabled: false } });'
    );
    assert.strictEqual(disabledObjRes.violations.length, 1);
    assert.ok(disabledObjRes.violations[0].includes("disables localOnly"));

    const swOptOutRes = auditBrowserIsolationSource(
      "bad-sw-optout.browser.test.js",
      'const { launchBrowser } = require("./lib/puppeteer-launch.js");\nlaunchBrowser({ localOnly: { allowServiceWorkerScript: true } });'
    );
    assert.strictEqual(swOptOutRes.violations.length, 1);
    assert.ok(swOptOutRes.violations[0].includes("allowServiceWorkerScript"));
  });

  test("negative fixtures: flags Playwright suites missing external-host or Service Worker isolation", () => {
    const missingBoth = auditBrowserIsolationSource(
      "bad-pw.browser.test.js",
      'const { chromium } = require("playwright");\nconst ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });'
    );
    assert.strictEqual(missingBoth.violations.length, 2);
    assert.ok(missingBoth.violations.some((v) => v.includes("external-host")));
    assert.ok(missingBoth.violations.some((v) => v.includes("Service Worker")));

    const missingSwOnly = auditBrowserIsolationSource(
      "bad-pw-sw.browser.test.js",
      'const { chromium } = require("playwright");\nawait page.route("**/*", (route) => route.abort());'
    );
    assert.strictEqual(missingSwOnly.violations.length, 1);
    assert.ok(missingSwOnly.violations[0].includes("Service Worker"));
  });

  test("positive fixtures: passes default launchBrowser, allowlisted SW suite, and isolated Playwright suite", () => {
    const goodPup = auditBrowserIsolationSource(
      "good-pup.browser.test.js",
      'const { launchBrowser } = require("./lib/puppeteer-launch.js");\nconst browser = await launchBrowser();'
    );
    assert.deepStrictEqual(goodPup.violations, []);

    const goodSw = auditBrowserIsolationSource(
      "service-worker-offline.browser.test.js",
      'const { launchBrowser } = require("./lib/puppeteer-launch.js");\nconst browser = await launchBrowser({ localOnly: { allowServiceWorkerScript: true } });'
    );
    assert.deepStrictEqual(goodSw.violations, []);

    const goodPw = auditBrowserIsolationSource(
      "good-pw.browser.test.js",
      [
        'const { chromium } = require("playwright");',
        'const { playwrightLocalOnlyContextOptions, enableLocalOnlyRequestInterception } = require("./lib/browser-readiness.js");',
        "const ctx = await browser.newContext(playwrightLocalOnlyContextOptions({ viewport: { width: 390, height: 844 } }));",
        "await enableLocalOnlyRequestInterception(page);"
      ].join("\n")
    );
    assert.deepStrictEqual(goodPw.violations, []);
  });

  test("all scripts/*.browser.test.js suites and FIXED_BROWSER_GATES enforce external-host and Service Worker isolation", () => {
    const targets = collectIsolationPolicyTargets();
    assert.ok(
      targets.length >= 80,
      `Expected at least 80 browser targets, found ${targets.length}`
    );

    const violations = [];
    const seenDisableAllowlist = new Set();
    const seenSwAllowlist = new Set();

    for (const target of targets) {
      const src = fs.readFileSync(target.full, "utf8");
      const res = auditBrowserIsolationSource(target.rel, src);
      violations.push(...res.violations);
      if (res.usedLocalOnlyDisable) seenDisableAllowlist.add(target.rel);
      if (res.usedSwOptOut) seenSwAllowlist.add(target.rel);
    }

    const staleAllowlist = [];
    for (const key of Object.keys(LOCAL_ONLY_DISABLE_ALLOWLIST)) {
      if (!seenDisableAllowlist.has(key)) {
        staleAllowlist.push(`LOCAL_ONLY_DISABLE_ALLOWLIST["${key}"] is unused`);
      }
    }
    for (const key of Object.keys(SERVICE_WORKER_OPT_OUT_ALLOWLIST)) {
      if (!seenSwAllowlist.has(key)) {
        staleAllowlist.push(`SERVICE_WORKER_OPT_OUT_ALLOWLIST["${key}"] is unused`);
      }
    }

    assert.strictEqual(
      violations.length,
      0,
      `Browser isolation policy violations:\n  - ${violations.join("\n  - ")}`
    );
    assert.strictEqual(
      staleAllowlist.length,
      0,
      `Stale browser isolation allowlist entries:\n  - ${staleAllowlist.join("\n  - ")}`
    );
  });

  console.log(`\nbrowser-isolation-policy.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

if (require.main === module) {
  main();
}

module.exports = {
  LOCAL_ONLY_DISABLE_ALLOWLIST,
  SERVICE_WORKER_OPT_OUT_ALLOWLIST,
  collectIsolationPolicyTargets,
  auditBrowserIsolationSource
};
