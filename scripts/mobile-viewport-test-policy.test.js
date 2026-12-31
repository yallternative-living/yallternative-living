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
const { stripJsComments: stripCommentsPreserveLines } = require("./lib/doc-parity.js");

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
 * Documented allowlist for mobile layout/typography/translation sweep suites
 * that execute mobile viewports (`hasMobileCallSite === true`) to measure
 * geometry, overflow, typography, or rendered text without interactive form
 * clicks. Every entry must exist on disk and must still execute a real mobile
 * viewport call site.
 */
const LAYOUT_ONLY_MOBILE_SUITES = Object.freeze({
  "challenger1-translation-adversarial.browser.test.js":
    "Static translation rendering sweep across desktop and mobile viewports.",
  "events-card-layout.browser.test.js":
    "Static event card CTA wrapping and calendar pill height parity sweep across mobile and 3-column desktop viewports (EN/ES).",
  "footer-mobile-layout.browser.test.js":
    "Static mobile footer geometry and overflow verification (EN/ES).",
  "pdp-buy-box-sweep.browser.test.js":
    "Scroll-triggered sticky CTA & above-the-fold geometry sweep across all PDPs.",
  "pdp-mobile-touch-type-floor.browser.test.js":
    "Static mobile touch-target and minimum typography floor sweep across PDPs.",
  "quote-card-layout.browser.test.js":
    "Static testimonial quote-card layout sweep across desktop, tablet, and mobile.",
  "recently-viewed-cta-wrap.browser.test.js":
    "Static Recently Viewed card CTA line-wrap geometry sweep across viewports.",
  "tablet-filter-layout.browser.test.js":
    "Static filter-bar layout sweep across tablet and mobile viewports.",
  "text-layout-narrow.browser.test.js":
    "Narrow-viewport (320/375/430px) typography orphan and overflow sweep."
});

const NON_HELPER_IMPORTS = new Set([
  "mobile-viewport.js",
  "puppeteer-launch.js",
  "serve.js",
  "gh-annotations.js"
]);

/**
 * Extracts raw argument strings for every call to `fnName(...)` in stripped JS.
 * Uses balanced parenthesis scanning so nested calls and object literals stay intact.
 *
 * @param {string} code
 * @param {string} fnName
 * @returns {string[]}
 */
function extractCallArguments(code, fnName) {
  const argsList = [];
  const re = new RegExp(`\\b${fnName}\\s*\\(`, "g");
  let match;
  while ((match = re.exec(code)) !== null) {
    const start = match.index + match[0].length;
    let depth = 1;
    let i = start;
    while (i < code.length && depth > 0) {
      const ch = code[i];
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      i++;
    }
    if (depth === 0) {
      argsList.push(code.slice(start, i - 1));
    }
  }
  return argsList;
}

/**
 * Returns true if a JS snippet contains an inline mobile width (`<= 430`) or
 * explicit mobile emulation flag (`isMobile: true` / `hasTouch: true`).
 *
 * @param {string} snippet
 * @returns {boolean}
 */
function hasInlineMobileSignal(snippet) {
  if (/\bisMobile\s*:\s*true\b/.test(snippet) || /\bhasTouch\s*:\s*true\b/.test(snippet)) {
    return true;
  }
  const widthMatches = [...snippet.matchAll(/\bwidth\s*:\s*(\d+)\b/g)];
  if (widthMatches.some((m) => Number(m[1]) > 0 && Number(m[1]) <= 430)) {
    return true;
  }
  return false;
}

/**
 * Removes declarations of constants that are explicitly voided (e.g.
 * `const MOBILE_VIEWPORT_COVERAGE = { width: 375, ... }; void MOBILE_VIEWPORT_COVERAGE;`)
 * so dead placeholder constants cannot satisfy mobile dimension checks.
 *
 * @param {string} stripped
 * @returns {string}
 */
function stripVoidedConstants(stripped) {
  const voided = new Set(
    [...stripped.matchAll(/\bvoid\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/g)].map((m) => m[1])
  );
  let out = stripped;
  for (const name of voided) {
    const declRe = new RegExp(
      `\\b(?:const|let|var)\\s+${name}\\s*=\\s*[\\s\\S]{0,600}?(?:;|(?=\\n\\s*(?:const|let|var|async|function|await)\\b))`,
      "g"
    );
    out = out.replace(declRe, "");
  }
  return out;
}

/**
 * Returns true if a file declares or passes mobile viewport dimensions (`<= 430`)
 * or mobile flags (`isMobile: true` / `hasTouch: true`) AND `callArgs` is a
 * dynamic expression (variable, shorthand, spread, or property access) rather
 * than a pure desktop literal object like `{ width: 1280, height: 800 }`.
 *
 * @param {string} stripped
 * @param {string} callArgs
 * @returns {boolean}
 */
function referencesDeclaredMobileViewport(stripped, callArgs) {
  const trimmed = callArgs.trim();
  if (!trimmed) return false;
  // Pure literal object with only desktop numeric width (e.g., `{ width: 1280, height: 800 }`)
  // and no mobile flags/variable references must not match.
  const hasDynamicExpr =
    !/^\{\s*(?:(?:width|height|deviceScaleFactor)\s*:\s*\d+(?:\.\d+)?\s*,?\s*|(?:isMobile|hasTouch|isLandscape)\s*:\s*false\s*,?\s*)*\}$/.test(
      trimmed
    );
  if (!hasDynamicExpr) return false;

  const activeSource = stripVoidedConstants(stripped);

  // Explicit mobile dimensions (`width: 390`) or flags (`isMobile: true`, `hasTouch: true`)
  // anywhere in active (non-voided) code when paired with a dynamic setViewport/newContext call.
  if (hasInlineMobileSignal(activeSource)) {
    return true;
  }

  // Viewport array literals with numeric widths <= 430 (e.g. `const VIEWPORTS = [320, 375, 430]`)
  const hasMobileViewportArray = [
    ...activeSource.matchAll(
      /\b(?:DEFAULT_VIEWPORTS|MOBILE_VIEWPORTS|VIEWPORTS|WIDTHS|MOBILE_WIDTHS)\s*=\s*\[([\s\S]{0,1200}?)\]/g
    )
  ].some((m) => (m[1].match(/\b\d+\b/g) || []).some((n) => Number(n) > 0 && Number(n) <= 430));
  if (hasMobileViewportArray) return true;

  // Dynamic mobile threshold expression inside setViewport/newContext (e.g. `isMobile: width <= 430`)
  if (/\b(?:isMobile|hasTouch)\s*:\s*[^,\n}]+<=\s*\d+/.test(trimmed)) {
    return true;
  }

  // Helper function parameterized by viewport/width (e.g. `function openPage(url, viewport)` or `(w, h)`)
  if (/\bfunction\s+\w+\s*\([^)]*\b(?:viewport|vp|width|w)\b[^)]*\)/.test(activeSource)) {
    return true;
  }

  return false;
}

/**
 * Finds executable mobile viewport call sites in stripped JS source.
 *
 * @param {string} stripped
 * @returns {string[]}
 */
function findMobileViewportCallSites(stripped) {
  const sites = [];

  if (/\bapplyPuppeteerMobileViewport\s*\(/.test(stripped)) {
    sites.push("calls applyPuppeteerMobileViewport()");
  }

  if (/\bplaywrightMobileContextOptions\s*\(/.test(stripped)) {
    sites.push("calls playwrightMobileContextOptions()");
  }

  for (const args of extractCallArguments(stripped, "setViewport")) {
    if (hasInlineMobileSignal(args) || referencesDeclaredMobileViewport(stripped, args)) {
      sites.push("calls setViewport() with mobile dimensions or flags");
      break;
    }
  }

  for (const args of extractCallArguments(stripped, "newContext")) {
    if (
      /\bplaywrightMobileContextOptions\s*\(/.test(args) ||
      hasInlineMobileSignal(args) ||
      referencesDeclaredMobileViewport(stripped, args)
    ) {
      sites.push("calls newContext() with mobile dimensions or flags");
      break;
    }
  }

  return sites;
}

/**
 * Finds executable interactive DOM actions in stripped JS source.
 *
 * @param {string} stripped
 * @returns {string[]}
 */
function findInteractiveDomActions(stripped) {
  const actions = new Set();
  const methodMatches = stripped.matchAll(
    /\.(click|tap|type|fill|select|selectOption|submit|requestSubmit)\s*\(/g
  );
  for (const m of methodMatches) {
    actions.add(m[1]);
  }
  const eventMatches = stripped.matchAll(
    /\bdispatchEvent\s*\(\s*new\s+(?:Event|MouseEvent|PointerEvent|TouchEvent|KeyboardEvent|InputEvent)\s*\(\s*["'`](click|submit|change|input)["'`]/g
  );
  for (const m of eventMatches) {
    actions.add(`dispatchEvent(${m[1]})`);
  }
  return [...actions];
}

/**
 * Finds local helper module paths required by `stripped` whose imported
 * bindings are actually invoked as function calls in `stripped`.
 * Explicitly ignores `mobile-viewport.js` so bare imports never satisfy the gate.
 *
 * @param {string} stripped
 * @param {string} baseDir
 * @returns {string[]}
 */
function findInvokedLocalHelperPaths(stripped, baseDir) {
  if (!baseDir) return [];
  const helpers = [];
  const reqRe =
    /(?:const|let|var)\s+(\{[^}]+\}|[A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*require\s*\(\s*["'`](\.\/[^"'`]+\.js)["'`]\s*\)/g;
  let m;
  while ((m = reqRe.exec(stripped)) !== null) {
    const binding = m[1].trim();
    const relPath = m[2];
    const baseName = path.basename(relPath);
    if (NON_HELPER_IMPORTS.has(baseName)) continue;

    let invoked;
    if (binding.startsWith("{")) {
      const names = binding
        .slice(1, -1)
        .split(",")
        .map((part) => {
          const alias = part.split(":");
          return (alias[alias.length - 1] || "").trim();
        })
        .filter((n) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(n));
      invoked = names.some((name) => new RegExp(`\\b${name}\\s*\\(`).test(stripped));
    } else {
      invoked = new RegExp(`\\b${binding}(?:\\.[A-Za-z_$][A-Za-z0-9_$]*)?\\s*\\(`).test(stripped);
    }

    if (invoked) {
      const fullPath = path.resolve(baseDir, relPath);
      if (fs.existsSync(fullPath)) {
        helpers.push(fullPath);
      }
    }
  }
  return helpers;
}

/**
 * Checks whether a browser test source file executes a mobile viewport call
 * site (`applyPuppeteerMobileViewport`, `playwrightMobileContextOptions`,
 * `setViewport`, or `newContext` with mobile dimensions/flags) paired with at
 * least one interactive DOM action (`click`, `tap`, `type`, `fill`, `select`,
 * or `submit`).
 *
 * Unused constants (e.g. `const MOBILE_VIEWPORT_COVERAGE = ...; void MOBILE_VIEWPORT_COVERAGE;`)
 * and bare `require("./lib/mobile-viewport.js")` imports without an executable
 * call site are rejected.
 *
 * @param {string} source
 * @param {{baseDir?: string, requireInteractive?: boolean, _visited?: Set<string>}} [options]
 * @returns {{covered: boolean, hasMobileCallSite: boolean, hasInteractiveAction: boolean, reasons: string[], mobileCallSites: string[], interactiveActions: string[]}}
 */
function inspectMobileViewportCoverage(source, options = {}) {
  const stripped = stripCommentsPreserveLines(source);
  const requireInteractive = options.requireInteractive !== false;
  const visited = options._visited || new Set();

  const mobileCallSites = findMobileViewportCallSites(stripped);
  const interactiveActions = findInteractiveDomActions(stripped);

  if (options.baseDir) {
    const helperPaths = findInvokedLocalHelperPaths(stripped, options.baseDir);
    for (const helperPath of helperPaths) {
      if (visited.has(helperPath)) continue;
      visited.add(helperPath);
      const helperSrc = fs.readFileSync(helperPath, "utf8");
      const helperRes = inspectMobileViewportCoverage(helperSrc, {
        baseDir: path.dirname(helperPath),
        requireInteractive: false,
        _visited: visited
      });
      for (const site of helperRes.mobileCallSites) {
        const tagged = `${site} (via ${path.basename(helperPath)})`;
        if (!mobileCallSites.includes(tagged)) mobileCallSites.push(tagged);
      }
      for (const act of helperRes.interactiveActions) {
        if (!interactiveActions.includes(act)) interactiveActions.push(act);
      }
    }
  }

  const hasMobileCallSite = mobileCallSites.length > 0;
  const hasInteractiveAction = interactiveActions.length > 0;
  const covered = hasMobileCallSite && (!requireInteractive || hasInteractiveAction);
  const reasons = [
    ...mobileCallSites,
    ...(hasInteractiveAction ? [`interactive actions: ${interactiveActions.join(", ")}`] : [])
  ];

  return {
    covered,
    hasMobileCallSite,
    hasInteractiveAction,
    reasons,
    mobileCallSites,
    interactiveActions
  };
}

/**
 * Evaluates all `*.browser.test.js` files in a directory against the mobile
 * viewport policy and exemption allowlists.
 *
 * @param {string} scriptsDir
 * @param {Record<string, string>} [exemptSuites]
 * @param {Record<string, string>} [layoutOnlySuites]
 * @returns {{files: string[], uncovered: string[], staleExemptions: string[], staleLayoutOnly: string[]}}
 */
function auditBrowserSuites(
  scriptsDir,
  exemptSuites = EXEMPT_SUITES,
  layoutOnlySuites = LAYOUT_ONLY_MOBILE_SUITES
) {
  const files = fs
    .readdirSync(scriptsDir)
    .filter((f) => f.endsWith(".browser.test.js"))
    .sort();

  const fileSet = new Set(files);
  const staleExemptions = Object.keys(exemptSuites)
    .filter((f) => !fileSet.has(f))
    .sort();
  const staleLayoutOnly = Object.keys(layoutOnlySuites)
    .filter((f) => !fileSet.has(f))
    .sort();

  const uncovered = [];
  for (const file of files) {
    if (Object.hasOwn(exemptSuites, file)) continue;
    const src = fs.readFileSync(path.join(scriptsDir, file), "utf8");
    const isLayoutOnly = Object.hasOwn(layoutOnlySuites, file);
    const result = inspectMobileViewportCoverage(src, {
      baseDir: scriptsDir,
      requireInteractive: !isLayoutOnly
    });
    if (!result.covered) {
      uncovered.push(file);
    }
  }

  return { files, uncovered, staleExemptions, staleLayoutOnly };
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
        await page.click("#buy");
      }
    `;
    const res = inspectMobileViewportCoverage(sample);
    assert.strictEqual(res.covered, false, `Expected uncovered, got: ${JSON.stringify(res)}`);
  });

  test("rejects unused mobile constants such as void MOBILE_VIEWPORT_COVERAGE", () => {
    const sample = `
      const MOBILE_VIEWPORT_COVERAGE = { width: 375, height: 667, isMobile: true, hasTouch: true };
      async function run() {
        void MOBILE_VIEWPORT_COVERAGE;
        const page = await browser.newPage();
        await page.setViewport({ width: 1280, height: 800 });
        await page.click("#submit");
      }
    `;
    const res = inspectMobileViewportCoverage(sample);
    assert.strictEqual(
      res.covered,
      false,
      `Unused MOBILE_VIEWPORT_COVERAGE constant must not satisfy guard: ${JSON.stringify(res)}`
    );
    assert.strictEqual(res.hasMobileCallSite, false);
  });

  test("rejects bare mobile-viewport.js import without an executable viewport call", () => {
    const sample = `
      const { applyPuppeteerMobileViewport } = require("./lib/mobile-viewport.js");
      async function run() {
        const page = await browser.newPage();
        await page.setViewport({ width: 1280, height: 800 });
        await page.click("#submit");
      }
    `;
    const res = inspectMobileViewportCoverage(sample);
    assert.strictEqual(
      res.covered,
      false,
      `Bare mobile-viewport.js import must not satisfy guard: ${JSON.stringify(res)}`
    );
    assert.strictEqual(res.hasMobileCallSite, false);
  });

  test("rejects an executable mobile viewport call site with zero interactive DOM actions", () => {
    const sample = `
      const { applyPuppeteerMobileViewport } = require("./lib/mobile-viewport.js");
      async function run() {
        await applyPuppeteerMobileViewport(page, "iphone");
        await page.goto("http://127.0.0.1:8082/orders.html");
      }
    `;
    const res = inspectMobileViewportCoverage(sample);
    assert.strictEqual(res.hasMobileCallSite, true);
    assert.strictEqual(res.hasInteractiveAction, false);
    assert.strictEqual(
      res.covered,
      false,
      `Mobile viewport without interactive DOM actions must fail by default: ${JSON.stringify(res)}`
    );
  });

  test("ignores commented-out mobile-viewport imports and commented-out mobile widths", () => {
    const sample = `
      // const { applyPuppeteerMobileViewport } = require("./lib/mobile-viewport.js");
      /* await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true }); */
      async function run() {
        await page.setViewport({ width: 1280, height: 800 });
        await page.click("#submit");
      }
    `;
    const res = inspectMobileViewportCoverage(sample);
    assert.strictEqual(
      res.covered,
      false,
      `Commented-out mobile viewport must not satisfy guard: ${JSON.stringify(res)}`
    );
  });

  test("ignores commented-out mobile viewports after regex literals and inside template expressions", () => {
    const sample = [
      "const re = /can(?:'t|not)\\/\\/*/i;",
      "// await page.setViewport({ width: 390, height: 844, isMobile: true });",
      "const label = `vp-${/* applyPuppeteerMobileViewport(page, 'iphone') */ 'desktop'}`;",
      "await page.setViewport({ width: 1280, height: 800 });",
      "await page.click('#go');"
    ].join("\n");
    const res = inspectMobileViewportCoverage(sample);
    assert.strictEqual(
      res.covered,
      false,
      `Commented-out mobile viewport after regex literal or inside template expression must not satisfy guard: ${JSON.stringify(res)}`
    );
  });

  test("accepts a suite calling applyPuppeteerMobileViewport() paired with an interactive DOM action", () => {
    const sample = `
      const { applyPuppeteerMobileViewport } = require("./lib/mobile-viewport.js");
      async function run() {
        await applyPuppeteerMobileViewport(page, "iphone");
        await page.type("#email", "buyer@example.com");
        await page.click('button[type="submit"]');
      }
    `;
    const res = inspectMobileViewportCoverage(sample);
    assert.strictEqual(res.covered, true, `Expected covered, got: ${JSON.stringify(res)}`);
  });

  test("accepts explicit mobile setViewport / newContext call sites paired with interactive actions", () => {
    const byWidth = inspectMobileViewportCoverage(
      `await page.setViewport({ width: 375, height: 667 }); await page.click("#cta");`
    );
    const byMobileFlag = inspectMobileViewportCoverage(
      `await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true }); await page.fill("#name", "Alex");`
    );
    const byTouchFlag = inspectMobileViewportCoverage(
      `await page.setViewport({ width: 430, height: 932, hasTouch: true }); await page.tap("#open");`
    );
    const byPlaywrightHelper = inspectMobileViewportCoverage(
      `await browser.newContext(playwrightMobileContextOptions("iphone")); await page.select("#topic", "wholesale");`
    );
    assert.strictEqual(byWidth.covered, true);
    assert.strictEqual(byMobileFlag.covered, true);
    assert.strictEqual(byTouchFlag.covered, true);
    assert.strictEqual(byPlaywrightHelper.covered, true);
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
  const audit = auditBrowserSuites(SCRIPTS_DIR, EXEMPT_SUITES, LAYOUT_ONLY_MOBILE_SUITES);

  test(`discovered ${audit.files.length} browser test suites in scripts/`, () => {
    assert(
      audit.files.length >= 40,
      `Expected >= 40 *.browser.test.js suites, found ${audit.files.length}`
    );
  });

  test("every exempted suite in EXEMPT_SUITES and LAYOUT_ONLY_MOBILE_SUITES exists on disk", () => {
    if (audit.staleExemptions.length > 0 || audit.staleLayoutOnly.length > 0) {
      assert.fail(
        `Stale exemption(s) no longer exist:\n` +
          [...audit.staleExemptions, ...audit.staleLayoutOnly]
            .map((f) => `  - scripts/${f}`)
            .join("\n")
      );
    }
  });

  test(`all ${audit.files.length - Object.keys(EXEMPT_SUITES).length} non-exempt customer browser suites execute mobile viewport call sites`, () => {
    if (audit.uncovered.length > 0) {
      assert.fail(
        `Found ${audit.uncovered.length} customer browser suite(s) failing mobile viewport call-site policy:\n` +
          audit.uncovered.map((f) => `  - scripts/${f}`).join("\n") +
          `\nCall applyPuppeteerMobileViewport(), playwrightMobileContextOptions(), setViewport(), or newContext() with mobile dimensions/flags paired with an interactive DOM action.`
      );
    }
  });

  console.log(`\nmobile-viewport-test-policy.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

module.exports = {
  EXEMPT_SUITES,
  LAYOUT_ONLY_MOBILE_SUITES,
  stripCommentsPreserveLines,
  inspectMobileViewportCoverage,
  auditBrowserSuites
};
