/**
 * @fileoverview Unit tests for scripts/stamp-catalog-config-ids.js.
 *
 * Covers:
 *   - Stamping blank IDs across categories, concerns, bundles, and volumePricing
 *   - Collision suffixing and fallback prefixes matching scripts/build-site-data.js
 *   - Preserving all existing non-empty IDs untouched
 *   - Idempotency on a second run (no disk rewrite)
 *   - Failing fast on malformed JSON and duplicate non-empty IDs
 *   - Preserving real assets/data/catalog-config.json byte-for-byte unchanged
 *   - CLI execution with --file
 *   - Wiring and step ordering in .github/workflows/cms-publish.yml
 *
 * Run: node scripts/stamp-catalog-config-ids.test.js
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const {
  stampCatalogConfigIds,
  DEFAULT_CATALOG_CONFIG_PATH
} = require("./stamp-catalog-config-ids.js");

const ROOT = path.resolve(__dirname, "..");

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yl-stamp-catalog-config-"));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeJson(filePath, obj) {
  fs.writeFileSync(filePath, JSON.stringify(obj, null, 2) + "\n", "utf8");
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

console.log("Running stamp-catalog-config-ids.js Test Suite...");

// 1. Stamps blank IDs across all four sections, deduplicates collisions, uses fallback prefixes, and is idempotent
withTempDir((dir) => {
  const filePath = path.join(dir, "catalog-config.json");
  writeJson(filePath, {
    categories: [
      { label: "Salves & Balms", id: "salves" },
      { label: "Salves", id: "" },
      { label: "Herbal Teas & Elixirs", id: "   " },
      { label: "" }
    ],
    concerns: [
      { id: "dry-skin", name: "Dry, Rough Skin" },
      { id: "", name: "Dry Skin" },
      { name: "Porch Vibes" },
      { id: null, name: "!!!" }
    ],
    bundles: [
      { id: "starter-set", name: "Starter Set" },
      { id: "", name: "Starter Set" },
      { name: "Summer Solstice Box" },
      { id: "", name: "" }
    ],
    volumePricing: [
      { id: "salves-2oz", name: "2 oz Salve Multi-Buy", label: "2+ for $15" },
      { id: "", name: "3+ Soap Deal", label: "3+ for $8" },
      { id: "", name: "", label: "2+ Soaks" },
      { id: "", name: "", label: "" }
    ]
  });

  const report = stampCatalogConfigIds(filePath);
  assert.strictEqual(report.changed, true, "First run must report changed: true");
  assert.strictEqual(report.stamped.length, 12, "Must stamp all 12 blank entries");

  const updated = readJson(filePath);
  assert.deepStrictEqual(
    updated.categories.map((c) => c.id),
    ["salves", "salves-2", "herbal-teas-elixirs", "category-4"],
    "Categories must preserve existing IDs, deduplicate collisions, and use category fallback"
  );
  assert.deepStrictEqual(
    updated.concerns.map((c) => c.id),
    ["dry-skin", "dry-skin-2", "porch-vibes", "concern-4"],
    "Concerns must preserve existing IDs, deduplicate collisions, and use concern fallback"
  );
  assert.deepStrictEqual(
    updated.bundles.map((b) => b.id),
    ["starter-set", "starter-set-2", "summer-solstice-box", "bundle-4"],
    "Bundles must preserve existing IDs, deduplicate collisions, and use bundle fallback"
  );
  assert.deepStrictEqual(
    updated.volumePricing.map((v) => v.id),
    ["salves-2oz", "3-soap-deal", "2-soaks", "deal-4"],
    "Volume pricing must preserve existing IDs, use name||label, and use deal fallback"
  );

  // Second run must be a no-op and leave file bytes untouched
  const bytesAfterFirst = fs.readFileSync(filePath, "utf8");
  const second = stampCatalogConfigIds(filePath);
  assert.strictEqual(second.changed, false, "Second run must be idempotent");
  assert.strictEqual(second.stamped.length, 0, "Second run must stamp zero entries");
  assert.strictEqual(
    fs.readFileSync(filePath, "utf8"),
    bytesAfterFirst,
    "Second run must leave file byte-identical"
  );
});
console.log("✓ Stamping, collision suffixing, fallback prefixes, and idempotency verified");

// 2. Existing non-empty IDs are never rewritten even when labels/names change
withTempDir((dir) => {
  const filePath = path.join(dir, "catalog-config.json");
  writeJson(filePath, {
    categories: [{ label: "Renamed Salves", id: "salves" }],
    concerns: [{ id: "sleep-relaxation", name: "Renamed Wind-Down" }],
    bundles: [{ id: "starter-self-care-set", name: "Renamed Starter Set" }],
    volumePricing: [{ id: "salves-2oz", name: "Renamed Salve Deal" }]
  });
  const beforeBytes = fs.readFileSync(filePath, "utf8");
  const report = stampCatalogConfigIds(filePath);
  assert.strictEqual(report.changed, false, "Renamed entries with stored IDs must not change");
  assert.strictEqual(fs.readFileSync(filePath, "utf8"), beforeBytes);
});
console.log("✓ Existing non-empty IDs preserved across renames");

// 3. Fails fast on malformed JSON
withTempDir((dir) => {
  const filePath = path.join(dir, "catalog-config.json");
  fs.writeFileSync(filePath, "{ invalid json", "utf8");
  assert.throws(
    () => stampCatalogConfigIds(filePath),
    /Malformed JSON/,
    "Malformed JSON must throw instead of failing silently"
  );
});
console.log("✓ Malformed JSON fails fast");

// 4. Restamps duplicate non-empty IDs across all four lists using deterministic keeper selection
withTempDir((dir) => {
  const filePath = path.join(dir, "catalog-config.json");
  writeJson(filePath, {
    categories: [
      { id: "salves", label: "Salves" },
      { id: "salves", label: "Salves Copy" }
    ],
    concerns: [
      { id: "dry-skin", name: "Winter Dryness" },
      { id: "dry-skin", name: "Dry Skin" }
    ],
    // add_to_top: true puts the renamed duplicate copy at index 0 above the original
    bundles: [
      { id: "starter-set", name: "Holiday Gift Box" },
      { id: "starter-set", name: "Starter Set" },
      { id: "porch-set", name: "Porch Set" },
      { id: "porch-set", name: "Porch Set" }
    ],
    volumePricing: [
      { id: "salves-2oz", name: "2 oz Salve Multi-Buy", label: "2+ for $15" },
      { id: "salves-2oz", name: "4 oz Salve Multi-Buy", label: "2+ for $25" }
    ]
  });

  const report = stampCatalogConfigIds(filePath);
  assert.strictEqual(report.changed, true, "Duplicate IDs must trigger restamping");
  assert.strictEqual(report.stamped.length, 5, "Must restamp all 5 duplicate non-keeper entries");
  assert(
    report.stamped.every((s) => Boolean(s.previousId)),
    "Restamped duplicate entries must record previousId"
  );

  const updated = readJson(filePath);
  assert.deepStrictEqual(
    updated.categories.map((c) => c.id),
    ["salves", "salves-copy"],
    "Normal list duplicate keeps original matching slug and restamps copy"
  );
  assert.deepStrictEqual(
    updated.concerns.map((c) => c.id),
    ["winter-dryness", "dry-skin"],
    "add_to_top duplicate preserves original item whose derived slug matches existing ID"
  );
  assert.deepStrictEqual(
    updated.bundles.map((b) => b.id),
    ["holiday-gift-box", "starter-set", "porch-set", "porch-set-2"],
    "add_to_top bundle copy renamed gets fresh slug while original keeps starter-set; tied slugs keep first occurrence"
  );
  assert.deepStrictEqual(
    updated.volumePricing.map((v) => v.id),
    ["salves-2oz", "4-oz-salve-multi-buy"],
    "Non-matching legacy volumePricing ID ties fall back to first occurrence and restamp copy"
  );

  // Second run must be a no-op
  const bytesAfterRestamp = fs.readFileSync(filePath, "utf8");
  const second = stampCatalogConfigIds(filePath);
  assert.strictEqual(second.changed, false, "Second run after restamping must be idempotent");
  assert.strictEqual(second.stamped.length, 0);
  assert.strictEqual(fs.readFileSync(filePath, "utf8"), bytesAfterRestamp);
});
console.log("✓ Duplicate non-empty IDs restamped deterministically across all four lists");

// 4b. Still fails fast on non-array sections and non-string IDs without modifying disk
withTempDir((dir) => {
  const badSectionPath = path.join(dir, "bad-section.json");
  writeJson(badSectionPath, { volumePricing: "not-an-array" });
  assert.throws(
    () => stampCatalogConfigIds(badSectionPath),
    /Expected "volumePricing" to be an array/,
    "Non-array section must fail fast"
  );

  const badIdPath = path.join(dir, "bad-id.json");
  writeJson(badIdPath, { bundles: [{ id: 123, name: "Starter Set" }] });
  const beforeBytes = fs.readFileSync(badIdPath, "utf8");
  assert.throws(
    () => stampCatalogConfigIds(badIdPath),
    /Invalid non-string id in "bundles" at index 0/,
    "Non-string ID must fail fast"
  );
  assert.strictEqual(
    fs.readFileSync(badIdPath, "utf8"),
    beforeBytes,
    "File must remain unmodified when non-string ID check fails"
  );
});
console.log("✓ Non-array sections and non-string IDs fail fast");

// 5. Real assets/data/catalog-config.json is preserved byte-for-byte unchanged
withTempDir((dir) => {
  const realBytes = fs.readFileSync(DEFAULT_CATALOG_CONFIG_PATH, "utf8");
  const tmpCopy = path.join(dir, "catalog-config.json");
  fs.writeFileSync(tmpCopy, realBytes, "utf8");
  const report = stampCatalogConfigIds(tmpCopy);
  assert.strictEqual(
    report.changed,
    false,
    "Real assets/data/catalog-config.json must already have all IDs populated"
  );
  assert.strictEqual(
    fs.readFileSync(tmpCopy, "utf8"),
    realBytes,
    "Real catalog-config.json copy must remain byte-identical"
  );
});
console.log("✓ Real assets/data/catalog-config.json verified untouched");

// 6. CLI execution with --file (blank and duplicate IDs)
withTempDir((dir) => {
  const filePath = path.join(dir, "catalog-config.json");
  writeJson(filePath, {
    categories: [{ id: "", label: "Candles" }],
    concerns: [],
    bundles: [],
    volumePricing: [
      { id: "salves-2oz", name: "2 oz Salve Multi-Buy", label: "2+ for $15" },
      { id: "salves-2oz", name: "4 oz Salve Multi-Buy", label: "2+ for $25" }
    ]
  });
  const script = path.join(__dirname, "stamp-catalog-config-ids.js");
  const out = execFileSync(process.execPath, [script, "--file", filePath], { encoding: "utf8" });
  assert(
    out.includes('Stamped categories[0] id "candles" in catalog-config.json.'),
    "CLI must log stamped category ID"
  );
  assert(
    out.includes(
      'Restamped duplicate volumePricing[1] id "salves-2oz" -> "4-oz-salve-multi-buy" in catalog-config.json.'
    ),
    "CLI must log restamped duplicate volumePricing ID"
  );
  const updated = readJson(filePath);
  assert.strictEqual(updated.categories[0].id, "candles");
  assert.deepStrictEqual(
    updated.volumePricing.map((v) => v.id),
    ["salves-2oz", "4-oz-salve-multi-buy"]
  );
});
console.log("✓ CLI execution verified");

// 7. Verify .github/workflows/cms-publish.yml and shared cms-compile.js invoke stamp-catalog-config-ids.js in both QA and compile steps
{
  const workflow = fs.readFileSync(path.join(ROOT, ".github/workflows/cms-publish.yml"), "utf8");
  const cmsCompile = fs.readFileSync(path.join(ROOT, "scripts/cms-compile.js"), "utf8");
  const occurrences = workflow.match(/node scripts\/stamp-catalog-config-ids\.js/g) || [];
  assert.strictEqual(
    occurrences.length,
    1,
    "cms-publish.yml must invoke node scripts/stamp-catalog-config-ids.js in per-branch QA"
  );
  assert(
    /node scripts\/stamp-product-ids\.js &&\s*\n\s*node scripts\/stamp-catalog-config-ids\.js &&\s*\n\s*node scripts\/build-site-data\.js/.test(
      workflow
    ),
    "Per-branch QA must run stamp-catalog-config-ids.js right after stamp-product-ids.js and right before build-site-data.js"
  );
  assert(
    workflow.includes('node scripts/cms-compile.js --base-head "$BASE_HEAD"') &&
      /scripts\/stamp-product-ids\.js[\s\S]*?scripts\/stamp-catalog-config-ids\.js[\s\S]*?scripts\/build-site-data\.js/.test(
        cmsCompile
      ),
    "Final compile step must invoke shared scripts/cms-compile.js running stamp-catalog-config-ids.js after stamp-product-ids.js and right before build-site-data.js"
  );
}
console.log("✓ cms-publish.yml wiring and step ordering verified");

console.log("==================================================");
console.log("stamp-catalog-config-ids.js: All tests passed.");
console.log("==================================================");
