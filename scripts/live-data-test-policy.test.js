#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Static policy gate preventing unit tests from pinning live CMS
 * catalog counts, named live products, or active optional toggles against
 * assets/data/*.json.
 *
 * `npm test` runs in `.github/workflows/cms-publish.yml` on every `/admin` save.
 * Tests that assert code behaviour against fixed catalogue data must load
 * `scripts/fixtures/catalog/` (see `scripts/fixtures/catalog/README.md`).
 * Tests that inspect live `assets/data/*.json` files must assert structural
 * invariants aligned with `admin/config.yml`, never hard-coded counts, named
 * products, or active optional toggles.
 *
 * Run: node scripts/live-data-test-policy.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const SCRIPTS_DIR = __dirname;
const SELF_FILE = path.basename(__filename);

/**
 * Strip JS line and block comments while preserving newlines so reported line
 * numbers stay accurate.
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
 * Detect whether a test file directly reads live CMS JSON files from disk
 * (as opposed to loading scripts/fixtures/catalog/ or mocking fetch URLs).
 */
function detectLiveDataReads(strippedSource) {
  const reads = new Set();
  const liveFiles = [
    "products.json",
    "catalog-config.json",
    "content.json",
    "events.json",
    "quiz.json"
  ];
  const lines = strippedSource.split("\n");
  for (let idx = 0; idx < lines.length; idx++) {
    const windowText = lines.slice(idx, idx + 3).join(" ");
    for (const file of liveFiles) {
      const escaped = file.replace(".", "\\.");
      // Match direct fs.readFileSync / read(...) / require(...) pointing to assets/data/<file>
      // Exclude fixtures/catalog/, mock fetch endsWith("/assets/data/..."), and temp dir paths
      const readRe = new RegExp(
        `(?:readFileSync|read|require)\\s*\\([^;\\n]*["'\`][^"'\`]*assets/data/${escaped}["'\`]`
      );
      if (
        readRe.test(windowText) &&
        !windowText.includes("fixtures/catalog") &&
        !windowText.includes("endsWith(")
      ) {
        reads.add(file);
      }
    }
  }
  return reads;
}

/**
 * Policy rules evaluated against test files that read live assets/data/*.json.
 * Identifiers prefixed with `fixture` / `Fixture` / `FIXTURE` are excluded so a
 * suite can cleanly test both frozen fixtures and live structural invariants.
 */
const RULES = [
  {
    id: "live-product-count-pin",
    requiresAny: ["products.json"],
    pattern:
      /\b(?!fixture|Fixture|FIXTURE)(?:productsJson|productsData|catalog|liveProducts|catalogProducts)\.products\.length\s*(?:===|==|>=|>)\s*[1-9]\d*/g,
    message:
      "Hard-coded live product count assertion against assets/data/products.json (use scripts/fixtures/catalog/products.json for fixed counts)"
  },
  {
    id: "live-pdp-count-pin",
    requiresAny: ["products.json", "content.json"],
    pattern:
      /\bassert(?:\.ok)?\s*\(\s*(?!fixture|Fixture|FIXTURE)(?:PDPS|pdps|liveItems|liveGroups)\.(?:length|size)\s*(?:===|==|>=|>)\s*[1-9]\d*/g,
    message:
      "Hard-coded live PDP or merchant-feed count assertion (assert structural parity against live products.json or use scripts/fixtures/catalog/)"
  },
  {
    id: "live-optional-product-field-count-pin",
    requiresAny: ["products.json"],
    pattern:
      /\bassert(?:\.ok)?\s*\(\s*(?!fixture|Fixture|FIXTURE)(?:guided|scented|botanicalProds|paired)\.length\s*(?:===|==|>=|>)\s*[1-9]\d*/g,
    message:
      "Hard-coded minimum count on optional live product fields (usageGuide/scentProfile/pairsWith are optional in admin/config.yml)"
  },
  {
    id: "live-bundles-nonempty-pin",
    requiresAny: ["catalog-config.json"],
    pattern:
      /\bassert(?:\.ok)?\s*\(\s*(?!fixture|Fixture|FIXTURE)(?:liveBundles|catalogConfig\.bundles|liveConfig\.bundles)\.length\s*(?:>\s*0|>=\s*[1-9]\d*|===?\s*[1-9]\d*)/g,
    message:
      "Live bundles non-empty pin (admin/config.yml marks bundles required: false; test fixed bundles against scripts/fixtures/catalog/catalog-config.json)"
  },
  {
    id: "live-events-nonempty-pin",
    requiresAny: ["events.json"],
    pattern:
      /\bassert(?:\.ok)?\s*\(\s*(?:(?!fixture|Fixture|FIXTURE)(?:eventsData|eventsJson|liveEvents|testUpcoming)\.(?:workshops|upcoming)\.length\s*(?:>\s*0|>=\s*[1-9]\d*|===?\s*[1-9]\d*)|sampleWorkshop\s*&&)/g,
    message:
      "Live events/workshops non-empty pin (admin/config.yml marks workshops required: false and upcoming can be empty; load scripts/fixtures/catalog/events.json)"
  },
  {
    id: "live-giftwrap-active-pin",
    requiresAny: ["catalog-config.json", "products.json"],
    pattern:
      /\bassert(?:\.strictEqual|\.ok)?\s*\(\s*(?!fixture|Fixture|FIXTURE)(?:gw|giftWrap|[\w.]*\.giftWrap)\.enabled\s*(?:,\s*true\b|===?\s*true\b)/g,
    message:
      "Live shop.giftWrap.enabled === true pin (giftWrap is toggleable in admin/config.yml; test enabled giftWrap against scripts/fixtures/catalog/catalog-config.json)"
  },
  {
    id: "live-giftwrap-positive-price-pin",
    requiresAny: ["catalog-config.json", "products.json"],
    pattern:
      /\bassert(?:\.ok)?\s*\([^;\n]*Number\(\s*(?!fixture|Fixture|FIXTURE)(?:gw|giftWrap|[\w.]*\.giftWrap)\.price\s*\)\s*>\s*0/g,
    message:
      "Live shop.giftWrap.price > 0 pin (admin/config.yml allows price min: 0; assert >= 0 on live data and > 0 on fixtures)"
  },
  {
    id: "live-loyalty-active-pin",
    requiresAny: ["content.json"],
    pattern:
      /\bassert(?:\.strictEqual|\.ok)?\s*\(\s*(?!fixture|Fixture|FIXTURE)[\w.]*enableLoyaltyPoints\s*(?:,\s*true\b|===?\s*true\b)/g,
    message:
      "Live site.enableLoyaltyPoints active pin (enableLoyaltyPoints is toggleable in admin/config.yml; check badge count conditionally on live content.json)"
  },
  {
    id: "live-loyalty-badge-pin",
    requiresAny: ["content.json"],
    nearLiveRead: "assets/data/content.json",
    pattern:
      /\bassert(?:\.strictEqual)?\s*\(\s*findNodesByClass\([^)]*["']alt-points-badge["']\)\.length\s*,\s*1\b/g,
    message:
      "Unconditional .alt-points-badge count === 1 near live assets/data/content.json read (enableLoyaltyPoints is toggleable in admin/config.yml)"
  },
  {
    id: "live-named-pdp-read",
    requiresAny: ["products.json"],
    pattern: /\breadFileSync\s*\([^;\n]*["']products\/[a-z0-9-]+\.html["']/g,
    message:
      "Hard-coded live products/<slug>.html read while inspecting live assets/data/products.json (iterate live product IDs dynamically or use fixtures)"
  },
  {
    id: "live-turnstile-sitekey-pin",
    requiresAny: ["content.json"],
    pattern:
      /\b(?:eq|assert\.strictEqual|assert\.equal)\s*\(\s*(?!fixture|Fixture|FIXTURE)[\w.]*turnstileSiteKey\s*,\s*["'](?:0x4|[1-3]x)[A-Za-z0-9_-]{10,}["']/g,
    message:
      "Hard-coded live Turnstile sitekey pin against assets/data/content.json (assert format invariant on live content.json or test fixed sitekey against scripts/fixtures/catalog/content.json)"
  },
  {
    id: "live-pdp-checked-count-pin",
    requiresAny: ["products.json"],
    pattern:
      /\bassert(?:\.ok)?\s*\(\s*(?!fixture|Fixture|FIXTURE)(?:eligibleChecked|omittedChecked|ritualOrderChecked)\s*(?:===|==|>=|>)\s*[1-9]\d*/g,
    message:
      "Hard-coded live PDP checked-count minimum against assets/data/products.json (assert structural parity on live products and subject floors against scripts/fixtures/catalog/products.json)"
  },
  {
    id: "live-quiz-option-pin",
    requiresAny: ["quiz.json"],
    nearLiveRead: "assets/data/quiz.json",
    pattern:
      /\b(?:rankQuizItems\s*\(\s*(?!fixture|Fixture|FIXTURE)[\w.]+\.questions|CANONICAL\b[^;\n]*\b(?:tree-nuts|beeswax|baking-soda|essential-oils)\b)/g,
    message:
      "Hard-coded live quiz allergen/option pin near live assets/data/quiz.json read (load scripts/fixtures/catalog/quiz.json for fixed allergen-matrix assertions)"
  }
];

function checkTestSourceForLiveSnapshotPins(source, filename = "<inline>") {
  const stripped = stripCommentsPreserveLines(source);
  const liveReads = detectLiveDataReads(stripped);
  if (liveReads.size === 0) {
    return [];
  }

  const violations = [];
  for (const rule of RULES) {
    const applies = rule.requiresAny.some((f) => liveReads.has(f));
    if (!applies) continue;

    rule.pattern.lastIndex = 0;
    let match;
    while ((match = rule.pattern.exec(stripped)) !== null) {
      const before = stripped.slice(0, match.index);
      const beforeLines = before.split("\n");
      const lineNumber = beforeLines.length;
      if (rule.nearLiveRead) {
        const recentWindow = beforeLines.slice(Math.max(0, lineNumber - 60)).join("\n");
        if (!recentWindow.includes(rule.nearLiveRead)) {
          continue;
        }
      }
      violations.push({
        file: filename,
        line: lineNumber,
        rule: rule.id,
        snippet: match[0].trim(),
        message: rule.message
      });
    }
  }
  return violations;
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

  console.log("=== 1. Policy self-tests (synthetic violations must be caught) ===");

  test("flags hard-coded live product count pin against assets/data/products.json", () => {
    const sample = `
      const productsJson = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
      assert.strictEqual(productsJson.products.length === 22, true);
    `;
    const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-count.test.js");
    assert(
      hits.some((h) => h.rule === "live-product-count-pin"),
      `Expected live-product-count-pin violation, got: ${JSON.stringify(hits)}`
    );
  });

  test("flags live minimum product/feed/PDP count pins", () => {
    const sample = `
      const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
      assert(liveItems.length >= 20, "live items");
      assert(PDPS.length >= 19, "pdps");
      assert(guided.length >= 10, "guided");
    `;
    const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-min.test.js");
    assert(
      hits.some((h) => h.rule === "live-pdp-count-pin"),
      "Expected live-pdp-count-pin"
    );
    assert(
      hits.some((h) => h.rule === "live-optional-product-field-count-pin"),
      "Expected live-optional-product-field-count-pin"
    );
  });

  test("flags live giftWrap.enabled === true and price > 0 pins", () => {
    const sample = `
      const catalogConfig = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/catalog-config.json"), "utf8"));
      const gw = catalogConfig.shop.giftWrap;
      assert.strictEqual(gw.enabled, true);
      assert.ok(Number.isFinite(Number(gw.price)) && Number(gw.price) > 0);
    `;
    const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-giftwrap.test.js");
    assert(
      hits.some((h) => h.rule === "live-giftwrap-active-pin"),
      "Expected live-giftwrap-active-pin"
    );
    assert(
      hits.some((h) => h.rule === "live-giftwrap-positive-price-pin"),
      "Expected live-giftwrap-positive-price-pin"
    );
  });

  test("flags live bundles, workshops, and loyalty active pins", () => {
    const sample = `
      const catalogConfig = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/catalog-config.json"), "utf8"));
      const eventsData = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/events.json"), "utf8"));
      const contentJson = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8"));
      assert(liveBundles.length > 0);
      assert(sampleWorkshop && sampleWorkshop.id);
      assert.strictEqual(findNodesByClass(vdom, "alt-points-badge").length, 1);
    `;
    const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-optional.test.js");
    assert(
      hits.some((h) => h.rule === "live-bundles-nonempty-pin"),
      "Expected live-bundles-nonempty-pin"
    );
    assert(
      hits.some((h) => h.rule === "live-events-nonempty-pin"),
      "Expected live-events-nonempty-pin"
    );
    assert(
      hits.some((h) => h.rule === "live-loyalty-badge-pin"),
      "Expected live-loyalty-badge-pin"
    );
  });

  test("flags hard-coded live PDP filename read when reading live products.json", () => {
    const sample = `
      const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
      const shimmerPdp = fs.readFileSync(path.join(ROOT, "products/shimmer-oil.html"), "utf8");
    `;
    const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-pdp.test.js");
    assert(
      hits.some((h) => h.rule === "live-named-pdp-read"),
      "Expected live-named-pdp-read violation"
    );
  });

  test("flags hard-coded live Turnstile sitekey pin against assets/data/content.json", () => {
    const sample = `
      const content = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8"));
      eq(content.site.turnstileSiteKey, "0x4AAAAAAGXyowaK4IwhuFdn", "sitekey");
    `;
    const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-sitekey.test.js");
    assert(
      hits.some((h) => h.rule === "live-turnstile-sitekey-pin"),
      `Expected live-turnstile-sitekey-pin violation, got: ${JSON.stringify(hits)}`
    );
  });

  test("flags live PDP checked-count pins and live quiz allergen pins", () => {
    const sample = `
      const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
      const shippedQuiz = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/quiz.json"), "utf8"));
      assert(eligibleChecked >= 10, "eligible");
      const CANONICAL = ["tree-nuts", "beeswax"];
    `;
    const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-pdp-quiz.test.js");
    assert(
      hits.some((h) => h.rule === "live-pdp-checked-count-pin"),
      `Expected live-pdp-checked-count-pin violation, got: ${JSON.stringify(hits)}`
    );
    assert(
      hits.some((h) => h.rule === "live-quiz-option-pin"),
      `Expected live-quiz-option-pin violation, got: ${JSON.stringify(hits)}`
    );
  });

  test("allows fixed counts and active toggles against scripts/fixtures/catalog/", () => {
    const sample = `
      const fixtureProducts = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/products.json"), "utf8"));
      const fixtureCatalogConfig = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/catalog-config.json"), "utf8"));
      assert.strictEqual(fixtureProducts.products.length === 22, true);
      const fixtureGw = fixtureCatalogConfig.shop.giftWrap;
      assert.strictEqual(fixtureGw.enabled, true);
      assert.ok(Number(fixtureGw.price) > 0);
    `;
    const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-fixture.test.js");
    assert.strictEqual(
      hits.length,
      0,
      `Fixture-only test must produce 0 violations, got: ${JSON.stringify(hits)}`
    );
  });

  console.log("\n=== 2. Repository scan across all non-browser scripts/*.test.js ===");
  const testFiles = fs
    .readdirSync(SCRIPTS_DIR)
    .filter((f) => f.endsWith(".test.js") && !f.endsWith(".browser.test.js") && f !== SELF_FILE)
    .sort();

  assert(
    testFiles.length >= 100,
    `Expected >= 100 non-browser unit suites, found ${testFiles.length}`
  );

  const allViolations = [];
  for (const file of testFiles) {
    const src = fs.readFileSync(path.join(SCRIPTS_DIR, file), "utf8");
    const hits = checkTestSourceForLiveSnapshotPins(src, file);
    if (hits.length > 0) {
      allViolations.push(...hits);
    }
  }

  test(`all ${testFiles.length} non-browser unit suites are free of live-data snapshot pins`, () => {
    if (allViolations.length > 0) {
      const details = allViolations
        .map((v) => `  - scripts/${v.file}:${v.line} [${v.rule}]: ${v.message}\n      ${v.snippet}`)
        .join("\n");
      assert.fail(`Found ${allViolations.length} live-data snapshot pin(s):\n${details}`);
    }
  });

  console.log(`\nlive-data-test-policy.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

module.exports = { checkTestSourceForLiveSnapshotPins, detectLiveDataReads };
