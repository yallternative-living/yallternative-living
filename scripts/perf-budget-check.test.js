/**
 * @fileoverview Unit tests for scripts/perf-budget-check.js Worker bundling and
 * wrangler.toml minification checks.
 * Run: node scripts/perf-budget-check.test.js
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  BUDGETS_GZ_KB,
  PAGE_BUDGETS_GZ_KB,
  ADMIN_BUDGETS_GZ_KB,
  WORKER_BUNDLE_GZ_BUDGET_KB,
  WORKER_BUDGETS_GZ_KB,
  discoverStorefrontAssets,
  measureAsset,
  verifyAssetCoverage,
  verifyWorkerBundlesCleanly,
  verifyWranglerMinification
} = require("./perf-budget-check.js");

let passed = 0;
let failed = 0;

async function test(label, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${label}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${label}`);
    console.error(`      ${err && err.stack ? err.stack : String(err)}`);
  }
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yl-perf-budget-"));
}

function writeFile(root, rel, content) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

function writeValidWranglerConfigs(root, overrides = {}) {
  const defaults = {
    "wrangler.toml": [
      'name = "yallternative-site"',
      "minify = true",
      "",
      "[env.staging]",
      'name = "yallternative-site-staging"',
      "minify = true"
    ].join("\n"),
    "workers/wrangler.toml": [
      'name = "yallternative-checkout"',
      "minify = true",
      "",
      "[env.staging]",
      'name = "yallternative-checkout-staging"',
      "minify = true"
    ].join("\n"),
    "cms-auth/wrangler.toml": ['name = "yallternative-cms-auth"', "minify = true"].join("\n")
  };

  for (const [rel, content] of Object.entries(defaults)) {
    const value = Object.hasOwn(overrides, rel) ? overrides[rel] : content;
    if (value !== null) {
      writeFile(root, rel, value);
    }
  }
}

async function run() {
  console.log("Testing scripts/perf-budget-check.js...\n");

  await test("exports WORKER_BUNDLE_GZ_BUDGET_KB and covers all three Workers", () => {
    assert.strictEqual(typeof WORKER_BUNDLE_GZ_BUDGET_KB, "number");
    assert.strictEqual(WORKER_BUDGETS_GZ_KB["workers/checkout.js"], WORKER_BUNDLE_GZ_BUDGET_KB);
    assert.deepStrictEqual(Object.keys(WORKER_BUDGETS_GZ_KB).sort(), [
      "cms-auth/sveltia-auth.js",
      "site-worker/index.js",
      "workers/checkout.js"
    ]);
  });

  await test("verifyWorkerBundlesCleanly() bundles all three Workers within budget", async () => {
    const results = await verifyWorkerBundlesCleanly();
    assert.strictEqual(results.length, 3);
    const byRel = new Map(results.map((r) => [r.rel, r]));

    for (const [rel, maxGzKb] of Object.entries(WORKER_BUDGETS_GZ_KB)) {
      const r = byRel.get(rel);
      assert.ok(r, `expected bundle result for ${rel}`);
      assert.ok(r.rawKb > 0, `${rel} rawKb must be > 0`);
      assert.ok(r.gzKb > 0, `${rel} gzKb must be > 0`);
      assert.strictEqual(r.maxGzKb, maxGzKb);
      assert.ok(
        r.gzKb <= maxGzKb,
        `${rel} gzKb (${r.gzKb.toFixed(2)}KB) should be <= ${maxGzKb}KB`
      );
    }
  });

  await test("verifyWorkerBundlesCleanly() rejects missing Worker entrypoint", async () => {
    const tmp = makeTempDir();
    try {
      await assert.rejects(
        () => verifyWorkerBundlesCleanly(tmp, { "site-worker/index.js": 3 }),
        /Missing Worker entrypoint: site-worker\/index\.js/
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test("verifyWorkerBundlesCleanly() rejects Worker with syntax error", async () => {
    const tmp = makeTempDir();
    try {
      writeFile(tmp, "site-worker/index.js", "export default { fetch( { };");
      await assert.rejects(() => verifyWorkerBundlesCleanly(tmp, { "site-worker/index.js": 3 }));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test("verifyWranglerMinification() passes on live repository for all three configs", () => {
    const results = verifyWranglerMinification();
    assert.deepStrictEqual(
      results.map((r) => r.rel),
      ["wrangler.toml", "workers/wrangler.toml", "cms-auth/wrangler.toml"]
    );
    for (const r of results) {
      assert.strictEqual(r.ok, true, `${r.rel} failed: ${r.reason || "unknown"}`);
    }
  });

  await test("verifyWranglerMinification() passes when all three configs set required minify = true", () => {
    const tmp = makeTempDir();
    try {
      writeValidWranglerConfigs(tmp);
      const results = verifyWranglerMinification(tmp);
      assert.strictEqual(results.length, 3);
      assert.ok(results.every((r) => r.ok));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test("verifyWranglerMinification() fails when root wrangler.toml omits top-level minify = true", () => {
    const tmp = makeTempDir();
    try {
      writeValidWranglerConfigs(tmp, {
        "wrangler.toml": [
          'name = "yallternative-site"',
          "",
          "[env.staging]",
          'name = "yallternative-site-staging"',
          "minify = true"
        ].join("\n")
      });
      const results = verifyWranglerMinification(tmp);
      const rootResult = results.find((r) => r.rel === "wrangler.toml");
      assert.ok(rootResult);
      assert.strictEqual(rootResult.ok, false);
      assert.match(rootResult.reason, /top-level/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test("verifyWranglerMinification() fails when root wrangler.toml omits [env.staging] minify = true", () => {
    const tmp = makeTempDir();
    try {
      writeValidWranglerConfigs(tmp, {
        "wrangler.toml": [
          'name = "yallternative-site"',
          "minify = true",
          "",
          "[env.staging]",
          'name = "yallternative-site-staging"',
          "workers_dev = true"
        ].join("\n")
      });
      const results = verifyWranglerMinification(tmp);
      const rootResult = results.find((r) => r.rel === "wrangler.toml");
      assert.ok(rootResult);
      assert.strictEqual(rootResult.ok, false);
      assert.match(rootResult.reason, /\[env\.staging\]/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test("verifyWranglerMinification() fails when root wrangler.toml sets minify = false in [env.staging]", () => {
    const tmp = makeTempDir();
    try {
      writeValidWranglerConfigs(tmp, {
        "wrangler.toml": [
          'name = "yallternative-site"',
          "minify = true",
          "",
          "[env.staging]",
          'name = "yallternative-site-staging"',
          "minify = false"
        ].join("\n")
      });
      const results = verifyWranglerMinification(tmp);
      const rootResult = results.find((r) => r.rel === "wrangler.toml");
      assert.ok(rootResult);
      assert.strictEqual(rootResult.ok, false);
      assert.match(rootResult.reason, /\[env\.staging\]/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test("verifyWranglerMinification() fails when root wrangler.toml is missing", () => {
    const tmp = makeTempDir();
    try {
      writeValidWranglerConfigs(tmp, { "wrangler.toml": null });
      const results = verifyWranglerMinification(tmp);
      const rootResult = results.find((r) => r.rel === "wrangler.toml");
      assert.ok(rootResult);
      assert.strictEqual(rootResult.ok, false);
      assert.match(rootResult.reason, /missing wrangler\.toml/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test("verifyAssetCoverage() passes on live repository with every storefront and admin JS/CSS file budgeted", () => {
    const result = verifyAssetCoverage();
    assert.strictEqual(result.ok, true);
    assert.deepStrictEqual(result.unbudgeted, []);
    assert.deepStrictEqual(result.duplicates, []);
    assert.deepStrictEqual(result.stale, []);
    assert.strictEqual(
      result.discovered.length,
      Object.keys(BUDGETS_GZ_KB).length +
        Object.keys(PAGE_BUDGETS_GZ_KB).length +
        Object.keys(ADMIN_BUDGETS_GZ_KB).length
    );
    assert.ok(Object.hasOwn(BUDGETS_GZ_KB, "assets/js/porch-light.js"));
    assert.ok(Object.hasOwn(BUDGETS_GZ_KB, "assets/js/content-data.js"));
    assert.ok(Object.hasOwn(PAGE_BUDGETS_GZ_KB, "assets/js/products-data.js"));
    assert.ok(Object.hasOwn(PAGE_BUDGETS_GZ_KB, "assets/js/locales/es.js"));
    assert.ok(Object.hasOwn(PAGE_BUDGETS_GZ_KB, "assets/js/locales/en-index.js"));
    assert.ok(Object.hasOwn(ADMIN_BUDGETS_GZ_KB, "admin/admin.css"));
    assert.ok(Object.hasOwn(ADMIN_BUDGETS_GZ_KB, "admin/help.css"));
    assert.ok(Object.hasOwn(ADMIN_BUDGETS_GZ_KB, "admin/preview.css"));
    assert.ok(Object.hasOwn(ADMIN_BUDGETS_GZ_KB, "admin/fulfillment.js"));
    assert.ok(Object.hasOwn(ADMIN_BUDGETS_GZ_KB, "admin/preview-templates.js"));
    assert.ok(Object.hasOwn(ADMIN_BUDGETS_GZ_KB, "admin/cms-labels.js"));
    for (const rel of Object.keys(ADMIN_BUDGETS_GZ_KB)) {
      assert.strictEqual(Object.hasOwn(BUDGETS_GZ_KB, rel), false);
      assert.strictEqual(Object.hasOwn(PAGE_BUDGETS_GZ_KB, rel), false);
    }
  });

  await test("discoverStorefrontAssets() finds nested storefront and admin JS/CSS files and ignores other extensions", () => {
    const tmp = makeTempDir();
    try {
      writeFile(tmp, "assets/js/app.js", "console.log(1);");
      writeFile(tmp, "assets/js/modules/mod.js", "export const x = 1;");
      writeFile(tmp, "assets/js/locales/es.js", "window.ES = {};");
      writeFile(tmp, "assets/js/README.md", "# ignored");
      writeFile(tmp, "assets/css/styles.css", "body {}");
      writeFile(tmp, "assets/css/notes.txt", "ignored");
      writeFile(tmp, "admin/admin.css", ".admin {}");
      writeFile(tmp, "admin/fulfillment.js", "console.log(2);");
      writeFile(tmp, "admin/config.yml", "backend: {}");
      writeFile(tmp, "admin/index.html", "<!doctype html>");
      writeFile(tmp, "admin/help.html", "<!doctype html>");
      writeFile(tmp, "admin/fulfillment.html", "<!doctype html>");
      const discovered = discoverStorefrontAssets(tmp);
      assert.deepStrictEqual(discovered, [
        "admin/admin.css",
        "admin/fulfillment.js",
        "assets/css/styles.css",
        "assets/js/app.js",
        "assets/js/locales/es.js",
        "assets/js/modules/mod.js"
      ]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test("verifyAssetCoverage() fails when an unbudgeted JS or CSS file exists on disk", () => {
    const tmp = makeTempDir();
    try {
      writeFile(tmp, "assets/css/styles.css", "body {}");
      writeFile(tmp, "assets/css/unbudgeted.css", ".x {}");
      writeFile(tmp, "assets/js/main.js", "console.log(1);");
      writeFile(tmp, "assets/js/modules/unbudgeted.js", "console.log(2);");
      const result = verifyAssetCoverage(
        tmp,
        { "assets/css/styles.css": 10, "assets/js/main.js": 10 },
        {}
      );
      assert.strictEqual(result.ok, false);
      assert.deepStrictEqual(result.unbudgeted, [
        "assets/css/unbudgeted.css",
        "assets/js/modules/unbudgeted.js"
      ]);
      assert.deepStrictEqual(result.duplicates, []);
      assert.deepStrictEqual(result.stale, []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test("verifyAssetCoverage() fails when an asset is listed in both core and page budgets", () => {
    const tmp = makeTempDir();
    try {
      writeFile(tmp, "assets/js/main.js", "console.log(1);");
      const result = verifyAssetCoverage(
        tmp,
        { "assets/js/main.js": 10 },
        { "assets/js/main.js": 10 }
      );
      assert.strictEqual(result.ok, false);
      assert.deepStrictEqual(result.unbudgeted, []);
      assert.deepStrictEqual(result.duplicates, ["assets/js/main.js"]);
      assert.deepStrictEqual(result.stale, []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test("verifyAssetCoverage() fails when a budgeted asset is missing on disk (stale entry)", () => {
    const tmp = makeTempDir();
    try {
      writeFile(tmp, "assets/js/main.js", "console.log(1);");
      const result = verifyAssetCoverage(
        tmp,
        { "assets/js/main.js": 10, "assets/js/deleted-core.js": 5 },
        { "assets/css/deleted-page.css": 3 }
      );
      assert.strictEqual(result.ok, false);
      assert.deepStrictEqual(result.unbudgeted, []);
      assert.deepStrictEqual(result.duplicates, []);
      assert.deepStrictEqual(result.stale, [
        "assets/css/deleted-page.css",
        "assets/js/deleted-core.js"
      ]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test("verifyAssetCoverage() fails when an unbudgeted admin JS or CSS file exists on disk", () => {
    const tmp = makeTempDir();
    try {
      writeFile(tmp, "admin/admin.css", ".admin {}");
      writeFile(tmp, "admin/unbudgeted.css", ".x {}");
      writeFile(tmp, "admin/fulfillment.js", "console.log(1);");
      writeFile(tmp, "admin/unbudgeted.js", "console.log(2);");
      writeFile(tmp, "admin/config.yml", "backend: {}");
      writeFile(tmp, "admin/index.html", "<!doctype html>");
      const result = verifyAssetCoverage(
        tmp,
        {},
        {},
        { "admin/admin.css": 10, "admin/fulfillment.js": 20 }
      );
      assert.strictEqual(result.ok, false);
      assert.deepStrictEqual(result.unbudgeted, ["admin/unbudgeted.css", "admin/unbudgeted.js"]);
      assert.deepStrictEqual(result.duplicates, []);
      assert.deepStrictEqual(result.stale, []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test("verifyAssetCoverage() fails when an asset is duplicated across admin and storefront budgets", () => {
    const tmp = makeTempDir();
    try {
      writeFile(tmp, "admin/admin.css", ".admin {}");
      writeFile(tmp, "admin/fulfillment.js", "console.log(1);");
      const result = verifyAssetCoverage(
        tmp,
        { "admin/admin.css": 10 },
        { "admin/fulfillment.js": 20 },
        { "admin/admin.css": 10, "admin/fulfillment.js": 20 }
      );
      assert.strictEqual(result.ok, false);
      assert.deepStrictEqual(result.unbudgeted, []);
      assert.deepStrictEqual(result.duplicates, ["admin/admin.css", "admin/fulfillment.js"]);
      assert.deepStrictEqual(result.stale, []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test("verifyAssetCoverage() fails when an admin budget entry is missing on disk (stale entry)", () => {
    const tmp = makeTempDir();
    try {
      writeFile(tmp, "admin/admin.css", ".admin {}");
      const result = verifyAssetCoverage(
        tmp,
        {},
        {},
        { "admin/admin.css": 10, "admin/deleted-admin.js": 5 }
      );
      assert.strictEqual(result.ok, false);
      assert.deepStrictEqual(result.unbudgeted, []);
      assert.deepStrictEqual(result.duplicates, []);
      assert.deepStrictEqual(result.stale, ["admin/deleted-admin.js"]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test("measureAsset() rejects an admin JS file with invalid syntax (esbuild transform failure)", async () => {
    const tmp = makeTempDir();
    try {
      writeFile(tmp, "admin/broken.js", "function broken( { return 1;");
      await assert.rejects(() => measureAsset("admin/broken.js", tmp));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  console.log(`\nperf-budget-check.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
});
