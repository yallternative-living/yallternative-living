#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Policy test preventing new unguarded fixed-duration sleeps in
 * `scripts/*.browser.test.js`, `scripts/lib/*helpers*.js`, and fixed browser
 * gates (`FIXED_BROWSER_GATES`).
 *
 * Strictly Node-only (zero browser launches) so it runs inside `npm test` and
 * the fast CI `qa` job.
 *
 * Enforcement model:
 * - Blocks unannotated `sleep(...)`, `.waitForTimeout(...)`, and
 *   `new Promise((resolve) => setTimeout(resolve, ...))` sleep promises.
 * - Explicitly permits `waitForIntentionalCooldown(ms, reason)` from
 *   `scripts/lib/browser-readiness.js` for genuine behavioral cooldown tests
 *   (e.g. the 350ms quiz double-tap guard, 8s cart Undo timer, or intentional
 *   slow-network route delays).
 * - Tracks remaining legacy browser suites, helper modules, and fixed gates in
 *   a downward-only ratchet (`LEGACY_SLEEP_RATCHET`). New browser suites,
 *   helpers, fixed gates, and migrated files must have 0 unguarded sleeps.
 *   When a legacy file reduces its sleep count, update the ratchet downward so
 *   counts never drift back up.
 *
 * Run: node scripts/browser-sleep-policy.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { stripJsComments } = require("./lib/doc-parity.js");

const SCRIPTS_DIR = __dirname;
const ROOT_DIR = path.resolve(SCRIPTS_DIR, "..");

/**
 * Fixed browser gates outside `*.browser.test.js` naming, synchronized with:
 * - `FIXED_SUITES` in `scripts/run-integration-tests.js`
 * - `FIXED_SUITES` in `scripts/run-cross-browser-tests.js`
 * - browser `--gate` entries in `.github/workflows/cms-publish.yml`
 */
const FIXED_BROWSER_GATES = Object.freeze([
  "puppeteer_tests.js",
  "extended_qa_test.js",
  "security_stress_test.js",
  "test-m2-ugc-strip.js",
  "reveal-check.js",
  "a11y-check.js",
  "cross-browser-check.js",
  "text-layout-check.js"
]);

/**
 * Downward-only ratchet of remaining legacy unguarded sleep occurrences per
 * unmigrated `scripts/*.browser.test.js`, `scripts/lib/*helpers*.js`, or
 * `FIXED_BROWSER_GATES` file.
 *
 * Migrated suites (`quiz-flow`, `challenger-search-interaction`,
 * `mobile-touch-targets`, `cart-entry-points`, `m4-adversarial-challenger`,
 * `a11y-focus-live`, `m2-search-variant-adversarial`,
 * `test-challenger2-adversarial`), `lib/cart-drawer-layout-helpers.js`, and
 * `cross-browser-check.js` are all at 0 and intentionally absent from this map.
 */
const LEGACY_SLEEP_RATCHET = Object.freeze({
  "a11y-check.js": 8,
  "admin-help-mobile-ergonomics.browser.test.js": 3,
  "announcement-bar-crowding.browser.test.js": 2,
  "challenger-adversarial-suite.browser.test.js": 10,
  "challenger-m4-stress.browser.test.js": 6,
  "challenger-r2-r5-adversarial.browser.test.js": 11,
  "challenger1-translation-adversarial.browser.test.js": 3,
  "cms-labels-dom-parity.browser.test.js": 12,
  "cms-new-entry-unsaved-guard.browser.test.js": 10,
  "cms-preview.browser.test.js": 5,
  "compare-modal-layout.browser.test.js": 3,
  "contact-form.browser.test.js": 1,
  "custom-box-mobile-sticky.browser.test.js": 16,
  "events-market-alert.browser.test.js": 1,
  "express-checkout-pdp.browser.test.js": 3,
  "extended_qa_test.js": 18,
  "faq-filter.browser.test.js": 1,
  "free-salve-promo.browser.test.js": 6,
  "gift-card-eastern-cart.browser.test.js": 6,
  "gift-card-layout.browser.test.js": 7,
  "gift-receipt.browser.test.js": 5,
  "gift-set-variants.browser.test.js": 10,
  "landscape-button-wrap.browser.test.js": 6,
  "lazy-chunk-resilience.browser.test.js": 2,
  "lib/cms-editor-mobile-usability-helpers.js": 6,
  "lib/pdp-buy-box-helpers.js": 3,
  "live-stock.browser.test.js": 2,
  "loyalty-otp.browser.test.js": 4,
  "medical-query-router.browser.test.js": 8,
  "minified-build.browser.test.js": 2,
  "mobile-shop-layout.browser.test.js": 1,
  "mobile-variant-select-font-size.browser.test.js": 6,
  "modal-cart-handoff.browser.test.js": 11,
  "orders-page.browser.test.js": 4,
  "pdp-bundles.browser.test.js": 12,
  "pdp-buy-box-interactions.browser.test.js": 4,
  "pdp-mobile-touch-type-floor.browser.test.js": 5,
  "promo-code-drawer.browser.test.js": 1,
  "puppeteer_tests.js": 14,
  "recently-viewed-cta-wrap.browser.test.js": 2,
  "recently-viewed.browser.test.js": 11,
  "restock-modal.browser.test.js": 2,
  "reveal-check.js": 10,
  "review-photo-tray.browser.test.js": 4,
  "ritual-variant-pickers.browser.test.js": 1,
  "safety-report.browser.test.js": 1,
  "security_stress_test.js": 1,
  "service-worker-offline.browser.test.js": 1,
  "shop-audit-fixes.browser.test.js": 2,
  "shop-grid-ux.browser.test.js": 7,
  "test-challenger-final-r3.browser.test.js": 9,
  "test-challenger2-m3-m4-adversarial.browser.test.js": 14,
  "test-m2-ugc-strip.js": 4,
  "text-layout-check.js": 1,
  "thank-you-page.browser.test.js": 6,
  "translator-lazy-locales.browser.test.js": 3,
  "translator-script-order.browser.test.js": 3,
  "welcome.browser.test.js": 2,
  "wishlist-drawer-layout.browser.test.js": 4
});

/**
 * Finds unguarded fixed-duration sleep calls in a JS source string.
 * Comments are stripped first so prose explanations never trigger false positives.
 *
 * @param {string} source
 * @returns {Array<{line: number, kind: string, snippet: string}>}
 */
function findUnguardedSleeps(source) {
  const cleaned = stripJsComments(source);
  const lines = cleaned.split(/\r?\n/);
  const hits = [];
  const seenLines = new Set();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // 1. Playwright / Puppeteer legacy page.waitForTimeout(...)
    if (/\.\s*waitForTimeout\s*\(/.test(line)) {
      seenLines.add(i + 1);
      hits.push({ line: i + 1, kind: "waitForTimeout", snippet: line.trim() });
      continue;
    }

    // 2. Direct sleep(...) call (excluding `function sleep(...)` declarations)
    if (!/\bfunction\s+sleep\s*\(/.test(line) && /(?:^|[^\w.$])sleep\s*\(/.test(line)) {
      seenLines.add(i + 1);
      hits.push({ line: i + 1, kind: "sleep", snippet: line.trim() });
      continue;
    }

    // 3. Single-line `new Promise((r) => setTimeout(r, ms))` or `new Promise((r) => { setTimeout(r, ms); })`
    if (
      /new\s+Promise\s*\(\s*(?:function\s*\(\s*\w+\s*\)\s*\{|(?:\(\s*\w+\s*\)|\w+)\s*=>\s*\{?)\s*(?:return\s+)?setTimeout\s*\(/.test(
        line
      )
    ) {
      seenLines.add(i + 1);
      hits.push({ line: i + 1, kind: "setTimeout-promise", snippet: line.trim() });
    }
  }

  // 4. Multi-line `new Promise((resolve) => {\n  setTimeout(resolve, ms);\n})`
  const multiLineSleepRe =
    /new\s+Promise\s*\(\s*(?:function\s*\(\s*(\w+)\s*\)\s*\{|(?:\(\s*(\w+)\s*\)|(\w+))\s*=>\s*\{)\s*(?:return\s+)?setTimeout\s*\(\s*\1?\2?\3?\b/g;
  let match;
  while ((match = multiLineSleepRe.exec(cleaned)) !== null) {
    const lineNo = cleaned.slice(0, match.index).split(/\r?\n/).length;
    if (!seenLines.has(lineNo)) {
      seenLines.add(lineNo);
      hits.push({
        line: lineNo,
        kind: "setTimeout-promise",
        snippet: (lines[lineNo - 1] || "").trim()
      });
    }
  }

  hits.sort((a, b) => a.line - b.line);
  return hits;
}

/**
 * Finds `scrollIntoView(` calls missing `behavior: "instant"` (or `'instant'`).
 * Lines containing `allow-smooth-scroll` (either on the line or previous line)
 * are exempt for intentional smooth-scroll behavioral tests.
 *
 * @param {string} source
 * @returns {Array<{line: number, snippet: string}>}
 */
function findUnguardedScrollIntoView(source) {
  const rawLines = source.split(/\r?\n/);
  const cleanedLines = stripJsComments(source).split(/\r?\n/);
  const hits = [];

  for (let i = 0; i < cleanedLines.length; i++) {
    const line = cleanedLines[i];
    if (!/\.\s*scrollIntoView\s*(?:\?\.\s*)?\(/.test(line)) continue;
    const rawLine = rawLines[i] || "";
    const prevRawLine = rawLines[i - 1] || "";
    if (/allow-smooth-scroll/.test(rawLine) || /allow-smooth-scroll/.test(prevRawLine)) continue;
    // Skip `Element.prototype.scrollIntoView = ...` monkey-patches (not calls).
    if (/\.scrollIntoView\s*=/.test(line)) continue;
    // Check current and next line so multi-line option objects pass cleanly.
    const windowText = [cleanedLines[i], cleanedLines[i + 1] || "", cleanedLines[i + 2] || ""].join(
      " "
    );
    if (!/behavior\s*:\s*["']instant["']/.test(windowText)) {
      hits.push({ line: i + 1, snippet: line.trim() });
    }
  }
  return hits;
}

/**
 * Collects all files governed by the browser sleep ratchet:
 * - `scripts/*.browser.test.js`
 * - `FIXED_BROWSER_GATES`
 * - `scripts/lib/*helpers*.js` (excluding `scripts/lib/browser-readiness.js`
 *   and non-helper utilities under `scripts/lib/`)
 *
 * @returns {Array<{rel: string, full: string}>}
 */
function collectSleepPolicyTargets() {
  const libDir = path.join(SCRIPTS_DIR, "lib");
  const seen = new Set();
  const targets = [];
  const add = (rel, full) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    targets.push({ rel, full });
  };

  for (const file of fs
    .readdirSync(SCRIPTS_DIR)
    .filter((f) => f.endsWith(".browser.test.js"))
    .sort()) {
    add(file, path.join(SCRIPTS_DIR, file));
  }

  for (const gate of FIXED_BROWSER_GATES) {
    add(gate, path.join(SCRIPTS_DIR, gate));
  }

  for (const file of fs
    .readdirSync(libDir)
    .filter((f) => f !== "browser-readiness.js" && f.includes("helpers") && f.endsWith(".js"))
    .sort()) {
    add(`lib/${file}`, path.join(libDir, file));
  }

  targets.sort((a, b) => a.rel.localeCompare(b.rel));
  return targets;
}

/**
 * Extracts string literal entries from `const FIXED_SUITES = [...]` in a runner
 * script so `FIXED_BROWSER_GATES` stays synchronized with CI runners.
 *
 * @param {string} source
 * @returns {string[]}
 */
function extractFixedSuitesFromRunner(source) {
  const cleaned = stripJsComments(source);
  const match = /\bconst\s+FIXED_SUITES\s*=\s*\[([\s\S]*?)\]/.exec(cleaned);
  assert.ok(match, "Could not locate FIXED_SUITES array");
  const entries = [];
  const strRe = /["']([^"']+\.js)["']/g;
  let m;
  while ((m = strRe.exec(match[1])) !== null) {
    entries.push(m[1]);
  }
  return entries;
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
  console.log("=== scripts/browser-sleep-policy.test.js ===");

  test("detector flags unannotated sleep, waitForTimeout, and setTimeout promises", () => {
    const badSample = [
      "await sleep(200);",
      "await page.waitForTimeout(300);",
      "await new Promise((r) => setTimeout(r, 150));",
      "await new Promise((resolve) => {",
      "  setTimeout(resolve, 250);",
      "});"
    ].join("\n");
    const hits = findUnguardedSleeps(badSample);
    assert.strictEqual(hits.length, 4, `Expected 4 hits, got ${JSON.stringify(hits)}`);
    assert.deepStrictEqual(
      hits.map((h) => h.kind),
      ["sleep", "waitForTimeout", "setTimeout-promise", "setTimeout-promise"]
    );
  });

  test("detector allows waitForIntentionalCooldown, comments, and explicit timeout-reject guards", () => {
    const goodSample = [
      "// Previously used sleep(300) and page.waitForTimeout(200)",
      "/* new Promise((r) => setTimeout(r, 100)) */",
      "await waitForIntentionalCooldown(450, 'apothecary quiz 350ms double-tap guard cooldown');",
      "const p = new Promise((resolve, reject) => {",
      "  const timer = setTimeout(() => reject(new Error('timeout')), 4000);",
      "  resolve(timer);",
      "});"
    ].join("\n");
    const hits = findUnguardedSleeps(goodSample);
    assert.deepStrictEqual(hits, []);
  });

  test("FIXED_BROWSER_GATES stays synchronized with integration, cross-browser, and cms-publish gates", () => {
    const integrationSrc = fs.readFileSync(
      path.join(SCRIPTS_DIR, "run-integration-tests.js"),
      "utf8"
    );
    const crossBrowserSrc = fs.readFileSync(
      path.join(SCRIPTS_DIR, "run-cross-browser-tests.js"),
      "utf8"
    );
    const cmsPublishSrc = fs.readFileSync(
      path.join(ROOT_DIR, ".github/workflows/cms-publish.yml"),
      "utf8"
    );

    const integrationFixed = extractFixedSuitesFromRunner(integrationSrc);
    const crossBrowserFixed = extractFixedSuitesFromRunner(crossBrowserSrc);
    const browserStageMatch = /--run-stage\s+browser[\s\S]*?(?=\n\s*-\s+name:|$)/.exec(
      cmsPublishSrc
    );
    assert.ok(browserStageMatch, "Could not locate --run-stage browser block in cms-publish.yml");
    const cmsPublishGates = [];
    const gateRe = /--gate\s+["'][^"']*:node\s+scripts\/([^"'\s]+\.js)["']/g;
    let m;
    while ((m = gateRe.exec(browserStageMatch[0])) !== null) {
      cmsPublishGates.push(m[1]);
    }

    assert.ok(integrationFixed.length >= 6, "Expected integration FIXED_SUITES entries");
    assert.ok(crossBrowserFixed.length >= 1, "Expected cross-browser FIXED_SUITES entries");
    assert.ok(
      cmsPublishGates.includes("text-layout-check.js"),
      "Expected cms-publish.yml to invoke scripts/text-layout-check.js"
    );

    const expected = Array.from(
      new Set([...integrationFixed, ...crossBrowserFixed, ...cmsPublishGates])
    ).sort();
    const actual = [...FIXED_BROWSER_GATES].sort();

    assert.deepStrictEqual(
      actual,
      expected,
      `FIXED_BROWSER_GATES drifted from runner/workflow fixed browser gates.\nExpected: ${JSON.stringify(expected)}\nActual:   ${JSON.stringify(actual)}`
    );

    for (const gate of FIXED_BROWSER_GATES) {
      assert.ok(
        fs.existsSync(path.join(SCRIPTS_DIR, gate)),
        `Fixed browser gate scripts/${gate} does not exist`
      );
    }
  });

  test("all migrated browser suites, helpers, and fixed gates have 0 unguarded sleeps", () => {
    const migrated = [
      "quiz-flow.browser.test.js",
      "challenger-search-interaction.browser.test.js",
      "mobile-touch-targets.browser.test.js",
      "cart-entry-points.browser.test.js",
      "m4-adversarial-challenger.browser.test.js",
      "a11y-focus-live.browser.test.js",
      "m2-search-variant-adversarial.browser.test.js",
      "test-challenger2-adversarial.browser.test.js",
      "lib/cart-drawer-layout-helpers.js",
      "cross-browser-check.js"
    ];
    for (const file of migrated) {
      assert.strictEqual(
        Object.hasOwn(LEGACY_SLEEP_RATCHET, file),
        false,
        `${file} is migrated and must not appear in LEGACY_SLEEP_RATCHET`
      );
      const src = fs.readFileSync(path.join(SCRIPTS_DIR, file), "utf8");
      const hits = findUnguardedSleeps(src);
      assert.strictEqual(
        hits.length,
        0,
        `${file} has ${hits.length} unguarded sleep(s): ${JSON.stringify(hits)}`
      );
    }
  });

  test("no browser test, helper, or fixed gate exceeds its downward-only sleep ratchet ceiling", () => {
    const targets = collectSleepPolicyTargets();
    const targetRels = new Set(targets.map((t) => t.rel));

    const violations = [];
    const staleRatchets = [];

    for (const target of targets) {
      const src = fs.readFileSync(target.full, "utf8");
      const hits = findUnguardedSleeps(src);
      const allowed = Object.hasOwn(LEGACY_SLEEP_RATCHET, target.rel)
        ? LEGACY_SLEEP_RATCHET[target.rel]
        : 0;

      if (hits.length > allowed) {
        const preview = hits
          .slice(0, 3)
          .map((h) => `L${h.line} (${h.kind})`)
          .join(", ");
        violations.push(
          `scripts/${target.rel}: found ${hits.length} unguarded sleep(s), max allowed is ${allowed} [${preview}] — replace with wait helpers from scripts/lib/browser-readiness.js`
        );
      } else if (hits.length < allowed) {
        staleRatchets.push(
          `scripts/${target.rel}: found ${hits.length} unguarded sleep(s), lower LEGACY_SLEEP_RATCHET["${target.rel}"] from ${allowed} to ${hits.length}${hits.length === 0 ? " (remove entry)" : ""}`
        );
      }
    }

    for (const file of Object.keys(LEGACY_SLEEP_RATCHET)) {
      if (!targetRels.has(file)) {
        staleRatchets.push(`${file}: listed in LEGACY_SLEEP_RATCHET but file no longer exists`);
      }
    }

    assert.strictEqual(
      violations.length,
      0,
      `Unguarded browser sleep policy violations:\n  - ${violations.join("\n  - ")}`
    );
    assert.strictEqual(
      staleRatchets.length,
      0,
      `Stale LEGACY_SLEEP_RATCHET entries (ratchet must move downward):\n  - ${staleRatchets.join("\n  - ")}`
    );
  });

  test("scrollIntoView detector flags unguarded calls and allows instant/opt-out", () => {
    const bad = [
      'el.scrollIntoView({ block: "center" });',
      "btn?.scrollIntoView?.();",
      'document.querySelector(".x").scrollIntoView({ behavior: "smooth" });'
    ].join("\n");
    assert.strictEqual(findUnguardedScrollIntoView(bad).length, 3);

    const good = [
      'el.scrollIntoView({ behavior: "instant", block: "center" });',
      "btn?.scrollIntoView?.({ behavior: 'instant' });",
      "Element.prototype.scrollIntoView = function (opts) {};",
      "// allow-smooth-scroll: verifies smooth scrolling UX",
      'el.scrollIntoView({ behavior: "smooth" });'
    ].join("\n");
    assert.deepStrictEqual(findUnguardedScrollIntoView(good), []);
  });

  test("all browser suites and helpers use behavior: instant on scrollIntoView calls", () => {
    const libDir = path.join(SCRIPTS_DIR, "lib");
    const targets = [
      ...fs
        .readdirSync(SCRIPTS_DIR)
        .filter(
          (f) =>
            f.endsWith(".browser.test.js") || f === "a11y-check.js" || f === "text-layout-check.js"
        )
        .map((f) => ({ rel: f, full: path.join(SCRIPTS_DIR, f) })),
      ...fs
        .readdirSync(libDir)
        .filter((f) => f.includes("helpers") && f.endsWith(".js"))
        .map((f) => ({ rel: `lib/${f}`, full: path.join(libDir, f) }))
    ].sort((a, b) => a.rel.localeCompare(b.rel));

    const violations = [];
    for (const target of targets) {
      const src = fs.readFileSync(target.full, "utf8");
      const hits = findUnguardedScrollIntoView(src);
      for (const hit of hits) {
        violations.push(`${target.rel}:${hit.line}: ${hit.snippet}`);
      }
    }
    assert.strictEqual(
      violations.length,
      0,
      `Unguarded scrollIntoView() calls (add behavior: "instant" or // allow-smooth-scroll):\n  - ${violations.join("\n  - ")}`
    );
  });

  console.log(`\nbrowser-sleep-policy.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

if (require.main === module) {
  main();
}

module.exports = {
  findUnguardedSleeps,
  findUnguardedScrollIntoView,
  FIXED_BROWSER_GATES,
  LEGACY_SLEEP_RATCHET
};
