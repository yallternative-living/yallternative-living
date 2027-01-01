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
  WORKER_BUNDLE_GZ_BUDGET_KB,
  WORKER_BUDGETS_GZ_KB,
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
    "workers/storefront-api/wrangler.toml": [
      'name = "yallternative-storefront-api"',
      "minify = true",
      "",
      "[env.staging]",
      'name = "yallternative-storefront-api-staging"',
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

  await test("exports WORKER_BUNDLE_GZ_BUDGET_KB and covers all four Workers", () => {
    assert.strictEqual(typeof WORKER_BUNDLE_GZ_BUDGET_KB, "number");
    assert.strictEqual(WORKER_BUDGETS_GZ_KB["workers/checkout.js"], WORKER_BUNDLE_GZ_BUDGET_KB);
    assert.deepStrictEqual(Object.keys(WORKER_BUDGETS_GZ_KB).sort(), [
      "cms-auth/sveltia-auth.js",
      "site-worker/index.js",
      "workers/checkout.js",
      "workers/storefront-api/index.js"
    ]);
  });

  await test("verifyWorkerBundlesCleanly() bundles all four Workers within budget", async () => {
    const results = await verifyWorkerBundlesCleanly();
    assert.strictEqual(results.length, 4);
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

  await test("verifyWranglerMinification() passes on live repository for all four configs", () => {
    const results = verifyWranglerMinification();
    assert.deepStrictEqual(
      results.map((r) => r.rel),
      [
        "wrangler.toml",
        "workers/wrangler.toml",
        "workers/storefront-api/wrangler.toml",
        "cms-auth/wrangler.toml"
      ]
    );
    for (const r of results) {
      assert.strictEqual(r.ok, true, `${r.rel} failed: ${r.reason || "unknown"}`);
    }
  });

  await test("verifyWranglerMinification() passes when all four configs set required minify = true", () => {
    const tmp = makeTempDir();
    try {
      writeValidWranglerConfigs(tmp);
      const results = verifyWranglerMinification(tmp);
      assert.strictEqual(results.length, 4);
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

  console.log(`\nperf-budget-check.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
});
