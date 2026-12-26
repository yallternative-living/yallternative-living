/**
 * @fileoverview Unit tests for scripts/stamp-product-ids.js.
 *
 * Covers:
 *   - Duplicating a product without renaming (<id>-1.json carrying original id)
 *   - Duplicating a product with a renamed filename carrying original id
 *   - Saving a new blank product (missing or whitespace id)
 *   - Rejecting invalid filename stems (left untouched for build-site-data.js to fail)
 *   - Refusing to overwrite corrupted / unowned mismatched IDs or shared unowned IDs
 *   - Preserving all existing product files unchanged
 *   - CLI execution with --dir
 *   - Wiring in .github/workflows/cms-publish.yml
 *
 * Run: node scripts/stamp-product-ids.test.js
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const { stampProductIds, DEFAULT_PRODUCTS_DIR } = require("./stamp-product-ids.js");
const { PRODUCT_ID_RE } = require("./build-site-data.js");

const ROOT = path.resolve(__dirname, "..");

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yl-stamp-products-"));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeJson(dir, filename, obj) {
  fs.writeFileSync(path.join(dir, filename), JSON.stringify(obj, null, 2) + "\n", "utf8");
}

function readJson(dir, filename) {
  return JSON.parse(fs.readFileSync(path.join(dir, filename), "utf8"));
}

console.log("Running stamp-product-ids.js Test Suite...");

// 1. Duplicating a product without renaming (<id>-1.json carries original owned id)
withTempDir((dir) => {
  const original = { id: "sleep-salve", name: "Sleep Salve", price: 16 };
  const duplicate = { id: "sleep-salve", name: "Sleep Salve", price: 16 };
  writeJson(dir, "sleep-salve.json", original);
  writeJson(dir, "sleep-salve-1.json", duplicate);

  const origRawBefore = fs.readFileSync(path.join(dir, "sleep-salve.json"), "utf8");
  const report = stampProductIds(dir);

  assert.deepStrictEqual(
    report.restamped,
    [{ file: "sleep-salve-1.json", from: "sleep-salve", to: "sleep-salve-1" }],
    "Duplicated unrenamed product must be reconciled to its filename stem"
  );
  assert.deepStrictEqual(report.stamped, [], "No blank IDs should be reported");
  assert.deepStrictEqual(report.written, ["sleep-salve-1"], "Only the copy should be written");
  assert.strictEqual(
    fs.readFileSync(path.join(dir, "sleep-salve.json"), "utf8"),
    origRawBefore,
    "Original published product file must remain byte-for-byte unchanged"
  );

  const updatedDup = readJson(dir, "sleep-salve-1.json");
  assert.strictEqual(updatedDup.id, "sleep-salve-1", "Duplicated file id must match filename stem");
  assert.strictEqual(
    Object.keys(updatedDup)[0],
    "id",
    "Reconciled id must be written as the first key"
  );

  // Second run must be a no-op
  const second = stampProductIds(dir);
  assert.strictEqual(second.written.length, 0, "Second run must be idempotent");
});
console.log("✓ Duplicated unrenamed product (<id>-1.json) reconciled while preserving original");

// 2. Duplicating a product with a renamed filename carrying original owned id
withTempDir((dir) => {
  writeJson(dir, "beard-salve.json", { id: "beard-salve", name: "Bourbon Beard Salve" });
  writeJson(dir, "cedar-beard-salve.json", { id: "beard-salve", name: "Cedar Beard Salve" });

  const report = stampProductIds(dir);
  assert.deepStrictEqual(report.restamped, [
    { file: "cedar-beard-salve.json", from: "beard-salve", to: "cedar-beard-salve" }
  ]);
  assert.strictEqual(readJson(dir, "beard-salve.json").id, "beard-salve");
  assert.strictEqual(readJson(dir, "cedar-beard-salve.json").id, "cedar-beard-salve");
});
console.log("✓ Duplicated renamed product reconciled while preserving original");

// 3. Saving a new blank product (missing id, empty string, or whitespace)
withTempDir((dir) => {
  writeJson(dir, "rosemary-oil.json", { name: "Rosemary Oil", price: 18 });
  writeJson(dir, "pine-soap.json", { id: "   ", name: "Pine Soap", price: 9 });

  const report = stampProductIds(dir);
  assert.deepStrictEqual(report.stamped, [
    { file: "pine-soap.json", id: "pine-soap" },
    { file: "rosemary-oil.json", id: "rosemary-oil" }
  ]);
  assert.strictEqual(readJson(dir, "rosemary-oil.json").id, "rosemary-oil");
  assert.strictEqual(Object.keys(readJson(dir, "rosemary-oil.json"))[0], "id");
  assert.strictEqual(readJson(dir, "pine-soap.json").id, "pine-soap");
});
console.log("✓ New blank product files stamped with their valid filename stem");

// 4. Rejecting invalid filename stems (must be left untouched for build-site-data.js to fail)
withTempDir((dir) => {
  writeJson(dir, "beard-salve.json", { id: "beard-salve", name: "Bourbon Beard Salve" });
  writeJson(dir, "Bad Name.json", { id: "beard-salve", name: "Bad Name" });
  writeJson(dir, "UPPERCASE.json", { id: "", name: "Uppercase" });

  const badBefore = fs.readFileSync(path.join(dir, "Bad Name.json"), "utf8");
  const upperBefore = fs.readFileSync(path.join(dir, "UPPERCASE.json"), "utf8");
  const report = stampProductIds(dir);

  assert.strictEqual(report.written.length, 0, "Invalid filename stems must never be modified");
  assert.strictEqual(
    fs.readFileSync(path.join(dir, "Bad Name.json"), "utf8"),
    badBefore,
    "Bad Name.json must remain untouched so build-site-data.js fails"
  );
  assert.strictEqual(
    fs.readFileSync(path.join(dir, "UPPERCASE.json"), "utf8"),
    upperBefore,
    "UPPERCASE.json must remain untouched so build-site-data.js fails"
  );
});
console.log("✓ Invalid filename stems rejected and left for build-site-data.js to fail");

// 5. Corrupted / unowned mismatched IDs and two files sharing an unowned ID are left untouched
withTempDir((dir) => {
  writeJson(dir, "beard-salve.json", { id: "wrong-id", name: "Corrupted Product" });
  writeJson(dir, "copy-a.json", { id: "orphan-id", name: "Copy A" });
  writeJson(dir, "copy-b.json", { id: "orphan-id", name: "Copy B" });

  const report = stampProductIds(dir);
  assert.strictEqual(
    report.written.length,
    0,
    "Unowned mismatched IDs must not be overwritten so build-site-data.js fails with a clear error"
  );
  assert.strictEqual(readJson(dir, "beard-salve.json").id, "wrong-id");
  assert.strictEqual(readJson(dir, "copy-a.json").id, "orphan-id");
  assert.strictEqual(readJson(dir, "copy-b.json").id, "orphan-id");
});
console.log("✓ Corrupted and unowned shared IDs refused and left for build-site-data.js");

// 6. Existing real product files in assets/data/products/ are preserved unchanged
{
  const realFiles = fs.readdirSync(DEFAULT_PRODUCTS_DIR).filter((f) => f.endsWith(".json"));
  assert(realFiles.length > 0, "assets/data/products must contain real product files");

  withTempDir((tmpReal) => {
    const beforeBytes = new Map();
    for (const file of realFiles) {
      const content = fs.readFileSync(path.join(DEFAULT_PRODUCTS_DIR, file), "utf8");
      const stem = path.basename(file, ".json");
      assert(
        PRODUCT_ID_RE.test(stem),
        `Real product filename stem ${stem} must match PRODUCT_ID_RE`
      );
      fs.writeFileSync(path.join(tmpReal, file), content, "utf8");
      beforeBytes.set(file, content);
    }

    const report = stampProductIds(tmpReal);
    assert.strictEqual(
      report.written.length,
      0,
      "Stamping a copy of real assets/data/products must modify zero files"
    );
    for (const file of realFiles) {
      assert.strictEqual(
        fs.readFileSync(path.join(tmpReal, file), "utf8"),
        beforeBytes.get(file),
        `Real product file ${file} must remain byte-identical`
      );
    }
  });
}
console.log("✓ All existing real product files preserved unchanged");

// 7. CLI execution with --dir
withTempDir((dir) => {
  writeJson(dir, "sleep-salve.json", { id: "sleep-salve", name: "Sleep Salve" });
  writeJson(dir, "sleep-salve-1.json", { id: "sleep-salve", name: "Sleep Salve" });

  const script = path.join(__dirname, "stamp-product-ids.js");
  const out = execFileSync(process.execPath, [script, "--dir", dir], { encoding: "utf8" });
  assert(
    out.includes(
      'Reconciled duplicated product id in sleep-salve-1.json: "sleep-salve" -> "sleep-salve-1"'
    ),
    "CLI must log reconciled product ID"
  );
  assert.strictEqual(readJson(dir, "sleep-salve-1.json").id, "sleep-salve-1");
});
console.log("✓ CLI execution verified");

// 8. Verify .github/workflows/cms-publish.yml and shared cms-compile.js invoke stamp-product-ids.js in both batch QA and compile steps
{
  const workflow = fs.readFileSync(path.join(ROOT, ".github/workflows/cms-publish.yml"), "utf8");
  const cmsCompile = fs.readFileSync(path.join(ROOT, "scripts/cms-compile.js"), "utf8");
  const occurrences = workflow.match(/node scripts\/stamp-product-ids\.js/g) || [];
  assert.strictEqual(
    occurrences.length,
    1,
    "cms-publish.yml must invoke node scripts/stamp-product-ids.js in batch QA"
  );
  assert(
    /run_content_qa\(\)\s*\{[\s\S]*?node scripts\/optimize-images\.js &&\s*\n\s*node scripts\/stamp-workshop-ids\.js --previous "\$prev_events" &&\s*\n\s*node scripts\/stamp-product-ids\.js &&\s*\n(?:\s*node scripts\/[a-z0-9-]+\.js &&\s*\n)*\s*node scripts\/build-site-data\.js &&\s*\n\s*node scripts\/build-security-headers\.js &&\s*\n\s*node scripts\/qa-check\.js/.test(
      workflow
    ),
    "Batch content QA helper must run optimize-images, stamp-workshop-ids, stamp-product-ids, stamp-catalog-config-ids, build-site-data, build-security-headers, and qa-check in order"
  );
  assert(
    workflow.includes("admitted_branches+=(") &&
      workflow.includes("loo_resolved=true") &&
      workflow.includes("try_sub_batch"),
    "cms-publish.yml must collect admitted branches for combined batch QA with leave-one-out and sub-batch fallback isolation"
  );
  assert(
    workflow.includes('node scripts/cms-compile.js --base-head "$BASE_HEAD"') &&
      /scripts\/stamp-workshop-ids\.js", "--previous"/.test(cmsCompile) &&
      /scripts\/optimize-images\.js[\s\S]*?scripts\/stamp-product-ids\.js[\s\S]*?scripts\/build-site-data\.js/.test(
        cmsCompile
      ),
    "Final compile step must invoke shared scripts/cms-compile.js running stamp-product-ids.js after stamp-workshop-ids.js and optimize-images.js and before build-site-data.js"
  );
}
console.log("✓ cms-publish.yml wiring verified");

console.log("==================================================");
console.log("stamp-product-ids.js: All tests passed.");
console.log("==================================================");
