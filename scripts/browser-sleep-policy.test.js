#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Policy test preventing new unguarded fixed-duration sleeps in
 * `scripts/*.browser.test.js`.
 *
 * Strictly Node-only (zero browser launches) so it runs inside `npm test` and
 * the fast CI `qa` job.
 *
 * Enforcement model:
 * - Blocks unannotated `sleep(...)`, `.waitForTimeout(...)`, and
 *   `new Promise((resolve) => setTimeout(resolve, ...))` sleep promises.
 * - Explicitly permits `waitForIntentionalCooldown(ms, reason)` from
 *   `scripts/lib/browser-readiness.js` for genuine behavioral cooldown tests
 *   (e.g. the 350ms quiz double-tap guard).
 * - Tracks remaining legacy browser suites in a downward-only ratchet
 *   (`LEGACY_SLEEP_RATCHET`). New browser suites and migrated suites must have
 *   0 unguarded sleeps. When a legacy suite reduces its sleep count, update the
 *   ratchet downward so counts never drift back up.
 *
 * Run: node scripts/browser-sleep-policy.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { stripJsComments } = require("./lib/doc-parity.js");

const SCRIPTS_DIR = __dirname;

/**
 * Downward-only ratchet of remaining legacy unguarded sleep occurrences per
 * unmigrated `scripts/*.browser.test.js` file.
 *
 * The 8 top sleep-heavy suites migrated to `scripts/lib/browser-readiness.js`
 * (`quiz-flow`, `challenger-search-interaction`, `mobile-touch-targets`,
 * `cart-entry-points`, `m4-adversarial-challenger`, `a11y-focus-live`,
 * `m2-search-variant-adversarial`, `test-challenger2-adversarial`) are all at
 * 0 and intentionally absent from this map.
 */
const LEGACY_SLEEP_RATCHET = Object.freeze({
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
  "faq-filter.browser.test.js": 1,
  "free-salve-promo.browser.test.js": 7,
  "gift-card-eastern-cart.browser.test.js": 6,
  "gift-card-layout.browser.test.js": 7,
  "gift-receipt.browser.test.js": 5,
  "gift-set-variants.browser.test.js": 12,
  "i18n-five-flows.browser.test.js": 12,
  "landscape-button-wrap.browser.test.js": 6,
  "lazy-chunk-resilience.browser.test.js": 2,
  "live-stock.browser.test.js": 2,
  "loyalty-otp.browser.test.js": 5,
  "medical-query-router.browser.test.js": 8,
  "minified-build.browser.test.js": 2,
  "mobile-shop-layout.browser.test.js": 1,
  "mobile-variant-select-font-size.browser.test.js": 6,
  "modal-cart-handoff.browser.test.js": 12,
  "orders-page.browser.test.js": 4,
  "pdp-bundles.browser.test.js": 12,
  "pdp-buy-box-interactions.browser.test.js": 4,
  "pdp-mobile-touch-type-floor.browser.test.js": 5,
  "promo-code-drawer.browser.test.js": 1,
  "recently-viewed-cta-wrap.browser.test.js": 2,
  "recently-viewed.browser.test.js": 11,
  "restock-modal.browser.test.js": 2,
  "review-photo-tray.browser.test.js": 4,
  "ritual-variant-pickers.browser.test.js": 1,
  "safety-report.browser.test.js": 1,
  "service-worker-offline.browser.test.js": 1,
  "shop-audit-fixes.browser.test.js": 2,
  "shop-grid-ux.browser.test.js": 7,
  "test-challenger-final-r3.browser.test.js": 9,
  "test-challenger2-m3-m4-adversarial.browser.test.js": 14,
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

  test("all 8 migrated browser suites have 0 unguarded sleeps", () => {
    const migrated = [
      "quiz-flow.browser.test.js",
      "challenger-search-interaction.browser.test.js",
      "mobile-touch-targets.browser.test.js",
      "cart-entry-points.browser.test.js",
      "m4-adversarial-challenger.browser.test.js",
      "a11y-focus-live.browser.test.js",
      "m2-search-variant-adversarial.browser.test.js",
      "test-challenger2-adversarial.browser.test.js"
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

  test("no browser test file exceeds its downward-only sleep ratchet ceiling", () => {
    const browserTestFiles = fs
      .readdirSync(SCRIPTS_DIR)
      .filter((f) => f.endsWith(".browser.test.js"))
      .sort();

    const violations = [];
    const staleRatchets = [];

    for (const file of browserTestFiles) {
      const src = fs.readFileSync(path.join(SCRIPTS_DIR, file), "utf8");
      const hits = findUnguardedSleeps(src);
      const allowed = Object.hasOwn(LEGACY_SLEEP_RATCHET, file) ? LEGACY_SLEEP_RATCHET[file] : 0;

      if (hits.length > allowed) {
        const preview = hits
          .slice(0, 3)
          .map((h) => `L${h.line} (${h.kind})`)
          .join(", ");
        violations.push(
          `${file}: found ${hits.length} unguarded sleep(s), max allowed is ${allowed} [${preview}]`
        );
      } else if (hits.length < allowed) {
        staleRatchets.push(
          `${file}: found ${hits.length} unguarded sleep(s), lower LEGACY_SLEEP_RATCHET from ${allowed} to ${hits.length}${hits.length === 0 ? " (remove entry)" : ""}`
        );
      }
    }

    for (const file of Object.keys(LEGACY_SLEEP_RATCHET)) {
      if (!browserTestFiles.includes(file)) {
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

  console.log(`\nbrowser-sleep-policy.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

if (require.main === module) {
  main();
}

module.exports = { findUnguardedSleeps, LEGACY_SLEEP_RATCHET };
