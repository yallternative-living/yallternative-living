#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Static policy gate requiring every customer-facing
 * `scripts/*.browser.test.js` suite to cover a mobile viewport (`<= 430px`)
 * via `scripts/lib/mobile-viewport.js` or explicit mobile viewport emulation.
 *
 * Strictly Node-only (zero browser launches) so it runs inside `npm test` and
 * the fast CI `qa` job (`PUPPETEER_SKIP_DOWNLOAD=true`).
 *
 * Comments are stripped before pattern matching so commented-out viewport
 * calls cannot satisfy the guard.
 *
 * Run: node scripts/mobile-viewport-test-policy.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const SCRIPTS_DIR = __dirname;

/**
 * Documented exemption allowlist for non-customer or desktop/infrastructure-only
 * browser suites. Every entry must exist on disk (stale entries fail the gate).
 */
const EXEMPT_SUITES = Object.freeze({
  "announcement-bar-crowding.browser.test.js":
    "Desktop-only (>1100px) announcement bar crowding & line-wrap guard (bar hides shipping segment below 1100px).",
  "minified-build.browser.test.js":
    "Build-artifact smoke parity verifying esbuild-minified JS/CSS executes without runtime errors.",
  "test-challenger2-m3-m4-adversarial.browser.test.js":
    "Desktop pointer-hover prefetching controller and smoke-test SLA verification (hover is desktop-only).",
  "text-layout-wide.browser.test.js":
    "Wide-viewport half (768/1024/1440px) of the split text-layout sweep; narrow viewports (320/375/430px) are covered by text-layout-narrow.browser.test.js.",
  "translator-lazy-locales.browser.test.js":
    "Network-layer regression gate verifying lazy locale dictionary fetching on demand.",
  "translator-script-order.browser.test.js":
    "Script-injection ordering race regression gate (.async = false on dynamically injected translator scripts)."
});

/**
 * Strip JS line and block comments while preserving newlines so reported line
 * numbers stay accurate and commented-out viewport code cannot satisfy the gate.
 *
 * @param {string} source
 * @returns {string}
 */
function stripCommentsPreserveLines(source) {
  let out = "";
  let i = 0;
  const len = source.length;
  let quote = null;
  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < len) {
        out += source[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < len && source[i] !== "\n") {
        i++;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out += "\n";
        i++;
      }
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Checks whether a browser test source file exercises a mobile viewport.
 *
 * Accepted signals (evaluated after stripping comments):
 *   1. Imports or references `scripts/lib/mobile-viewport.js` (`mobile-viewport.js`).
 *   2. Explicit mobile emulation (`isMobile: true` or `hasTouch: true`).
 *   3. Explicit viewport width literal `<= 430` (e.g. `width: 390` or a viewport
 *      width array such as `const VIEWPORTS = [320, 375, 430, ...]`).
 *
 * @param {string} source
 * @returns {{covered: boolean, reasons: string[]}}
 */
function inspectMobileViewportCoverage(source) {
  const stripped = stripCommentsPreserveLines(source);
  const reasons = [];

  if (/require\s*\(\s*["'`][^"'`]*mobile-viewport\.js["'`]\s*\)/.test(stripped)) {
    reasons.push("imports mobile-viewport.js");
  }

  if (/\bisMobile\s*:\s*true\b/.test(stripped)) {
    reasons.push("explicit isMobile: true");
  }

  if (/\bhasTouch\s*:\s*true\b/.test(stripped)) {
    reasons.push("explicit hasTouch: true");
  }

  const widthMatches = [...stripped.matchAll(/\bwidth\s*:\s*(\d+)\b/g)];
  const mobileWidths = widthMatches.map((m) => Number(m[1])).filter((w) => w > 0 && w <= 430);
  if (mobileWidths.length > 0) {
    reasons.push(`explicit viewport width <= 430 (${mobileWidths[0]}px)`);
  }

  // Also detect viewport width array constants paired with setViewport (e.g., text-layout.browser.test.js)
  if (/\bsetViewport\s*\(/.test(stripped)) {
    const arrayMatches = [
      ...stripped.matchAll(/\b(?:VIEWPORTS|WIDTHS|MOBILE_WIDTHS)\s*=\s*\[([^\]]+)\]/g)
    ];
    for (const m of arrayMatches) {
      const nums = (m[1].match(/\b\d+\b/g) || []).map(Number).filter((w) => w > 0 && w <= 430);
      if (nums.length > 0) {
        reasons.push(`viewport width list includes <= 430 (${nums[0]}px)`);
        break;
      }
    }
  }

  return {
    covered: reasons.length > 0,
    reasons
  };
}

/**
 * Evaluates all `*.browser.test.js` files in a directory against the mobile
 * viewport policy and exemption allowlist.
 *
 * @param {string} scriptsDir
 * @param {Record<string, string>} [exemptSuites]
 * @returns {{files: string[], uncovered: string[], staleExemptions: string[]}}
 */
function auditBrowserSuites(scriptsDir, exemptSuites = EXEMPT_SUITES) {
  const files = fs
    .readdirSync(scriptsDir)
    .filter((f) => f.endsWith(".browser.test.js"))
    .sort();

  const fileSet = new Set(files);
  const staleExemptions = Object.keys(exemptSuites)
    .filter((f) => !fileSet.has(f))
    .sort();

  const uncovered = [];
  for (const file of files) {
    if (Object.hasOwn(exemptSuites, file)) continue;
    const src = fs.readFileSync(path.join(scriptsDir, file), "utf8");
    const result = inspectMobileViewportCoverage(src);
    if (!result.covered) {
      uncovered.push(file);
    }
  }

  return { files, uncovered, staleExemptions };
}

if (require.main === module) {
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

  console.log("=== 1. Policy self-tests ===");

  test("fails a synthetic customer browser suite that only uses desktop 1280x900", () => {
    const sample = `
      const { launchBrowser } = require("./lib/puppeteer-launch.js");
      async function run() {
        const page = await browser.newPage();
        await page.setViewport({ width: 1280, height: 900 });
      }
    `;
    const res = inspectMobileViewportCoverage(sample);
    assert.strictEqual(res.covered, false, `Expected uncovered, got: ${JSON.stringify(res)}`);
  });

  test("ignores commented-out mobile-viewport imports and commented-out mobile widths", () => {
    const sample = `
      // const { applyPuppeteerMobileViewport } = require("./lib/mobile-viewport.js");
      /* await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true }); */
      async function run() {
        await page.setViewport({ width: 1280, height: 800 });
      }
    `;
    const res = inspectMobileViewportCoverage(sample);
    assert.strictEqual(
      res.covered,
      false,
      `Commented-out mobile viewport must not satisfy guard: ${JSON.stringify(res)}`
    );
  });

  test("accepts a suite importing scripts/lib/mobile-viewport.js", () => {
    const sample = `
      const { applyPuppeteerMobileViewport } = require("./lib/mobile-viewport.js");
      async function run() {
        await applyPuppeteerMobileViewport(page, "iphone");
      }
    `;
    const res = inspectMobileViewportCoverage(sample);
    assert.strictEqual(res.covered, true, `Expected covered, got: ${JSON.stringify(res)}`);
  });

  test("accepts a suite with explicit mobile viewport emulation (width <= 430, isMobile, or hasTouch)", () => {
    const byWidth = inspectMobileViewportCoverage(
      `await page.setViewport({ width: 375, height: 667 });`
    );
    const byMobileFlag = inspectMobileViewportCoverage(
      `await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true });`
    );
    const byTouchFlag = inspectMobileViewportCoverage(
      `await page.setViewport({ width: 430, height: 932, hasTouch: true });`
    );
    assert.strictEqual(byWidth.covered, true);
    assert.strictEqual(byMobileFlag.covered, true);
    assert.strictEqual(byTouchFlag.covered, true);
  });

  test("detects stale exemption entries when an allowlisted file no longer exists", () => {
    const res = auditBrowserSuites(SCRIPTS_DIR, {
      ...EXEMPT_SUITES,
      "deleted-nonexistent-suite.browser.test.js": "stale entry"
    });
    assert(
      res.staleExemptions.includes("deleted-nonexistent-suite.browser.test.js"),
      `Expected stale exemption to be detected, got: ${JSON.stringify(res.staleExemptions)}`
    );
  });

  console.log("\n=== 2. Repository scan across all scripts/*.browser.test.js ===");
  const audit = auditBrowserSuites(SCRIPTS_DIR, EXEMPT_SUITES);

  test(`discovered ${audit.files.length} browser test suites in scripts/`, () => {
    assert(
      audit.files.length >= 40,
      `Expected >= 40 *.browser.test.js suites, found ${audit.files.length}`
    );
  });

  test("every exempted suite in EXEMPT_SUITES exists on disk", () => {
    if (audit.staleExemptions.length > 0) {
      assert.fail(
        `Stale exemption(s) in EXEMPT_SUITES no longer exist:\n` +
          audit.staleExemptions.map((f) => `  - scripts/${f}`).join("\n")
      );
    }
  });

  test(`all ${audit.files.length - Object.keys(EXEMPT_SUITES).length} non-exempt customer browser suites cover a mobile viewport`, () => {
    if (audit.uncovered.length > 0) {
      assert.fail(
        `Found ${audit.uncovered.length} customer browser suite(s) without mobile viewport coverage:\n` +
          audit.uncovered.map((f) => `  - scripts/${f}`).join("\n") +
          `\nImport scripts/lib/mobile-viewport.js (recommended) or add explicit mobile viewport emulation (<= 430px, isMobile, hasTouch).`
      );
    }
  });

  console.log(`\nmobile-viewport-test-policy.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

module.exports = {
  EXEMPT_SUITES,
  stripCommentsPreserveLines,
  inspectMobileViewportCoverage,
  auditBrowserSuites
};
