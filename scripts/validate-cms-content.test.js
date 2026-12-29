#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Unit tests for `scripts/validate-cms-content.js` and
 * 4-way `@sveltia/cms` version parity across package.json, admin/index.html,
 * admin/config.yml, and scripts/build-security-headers.js.
 *
 * Auto-discovered by `scripts/run-unit-tests.js` during `npm test`
 * (Node-only; requires no browser).
 *
 * Run: node scripts/validate-cms-content.test.js
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const yaml = require("js-yaml");
const { validateCmsContent, closeValidationWindow } = require("./validate-cms-content.js");

const ROOT = path.resolve(__dirname, "..");
const CONFIG_PATH = path.join(ROOT, "admin", "config.yml");

let passed = 0;
let failed = 0;

async function test(label, fn) {
  try {
    await fn();
    passed += 1;
    console.log("  ✓ " + label);
  } catch (err) {
    failed += 1;
    console.error("  ✗ " + label + " -- " + ((err && err.message) || err));
  }
}

async function runTests() {
  console.log("\nvalidate-cms-content.test.js");
  const baseConfig = yaml.load(fs.readFileSync(CONFIG_PATH, "utf8"));

  try {
    await test("1. clean live repository passes with 0 errors and 0 warnings", async () => {
      const result = await validateCmsContent({
        root: ROOT,
        configPath: CONFIG_PATH,
        silent: true
      });
      assert.strictEqual(result.ok, true, "expected ok === true");
      assert.ok(
        result.checkedFiles >= 25,
        `expected checkedFiles >= 25, got ${result.checkedFiles}`
      );
      assert.strictEqual(
        result.errors.length,
        0,
        `expected 0 errors, got ${JSON.stringify(result.errors)}`
      );
      assert.strictEqual(
        result.warnings.length,
        0,
        `expected 0 warnings, got ${JSON.stringify(result.warnings)}`
      );
    });

    await test("2. invalid product content reports exact keyPaths and fails", async () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yl-cms-validate-test-"));
      try {
        const productsDir = path.join(tmpRoot, "assets", "data", "products");
        fs.mkdirSync(productsDir, { recursive: true });
        fs.copyFileSync(
          path.join(ROOT, "assets", "data", "catalog-config.json"),
          path.join(tmpRoot, "assets", "data", "catalog-config.json")
        );

        const sampleProduct = JSON.parse(
          fs.readFileSync(
            path.join(ROOT, "assets", "data", "products", "backroad-soak.json"),
            "utf8"
          )
        );
        // Note: `category` is `widget: relation` (referencing `storeConfig`),
        // which Sveltia's standalone `CMS.validateContent()` does not resolve
        // against other files on disk. `tags` is `widget: select`, so invalid
        // values emit `optionMismatch` directly.
        sampleProduct.tags = ["totally-unknown-tag"];
        delete sampleProduct.blurb;
        assert.ok(
          sampleProduct.variants &&
            Array.isArray(sampleProduct.variants.options) &&
            sampleProduct.variants.options.length > 0,
          "sample product must have variants.options[0]"
        );
        sampleProduct.variants.options[0].label = "10 oz | XL";

        fs.writeFileSync(
          path.join(productsDir, "broken-product.json"),
          JSON.stringify(sampleProduct, null, 2),
          "utf8"
        );

        const cfg = structuredClone(baseConfig);
        cfg.collections = cfg.collections.filter((col) => col && col.name === "products");
        cfg.singletons = cfg.singletons.filter((s) => s && s.name === "storeConfig");

        const result = await validateCmsContent({ root: tmpRoot, config: cfg, silent: true });
        assert.strictEqual(result.ok, false, "expected ok === false");
        assert.strictEqual(
          result.checkedFiles,
          2,
          "expected 2 checked files (product + storeConfig)"
        );
        assert.ok(
          result.errors.length >= 3,
          `expected at least 3 errors, got ${JSON.stringify(result.errors)}`
        );

        const keyPaths = new Set(result.errors.map((err) => err.keyPath));
        for (const expectedKey of ["tags", "blurb", "variants.options.0.label"]) {
          assert.ok(
            keyPaths.has(expectedKey),
            `expected error keyPath "${expectedKey}", got ${JSON.stringify([...keyPaths])}`
          );
        }
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    });

    await test("3. invalid theme.colors.accent.light warning fails", async () => {
      const cfg = structuredClone(baseConfig);
      cfg.theme = cfg.theme || {};
      cfg.theme.colors = cfg.theme.colors || {};
      cfg.theme.colors.accent = cfg.theme.colors.accent || {};
      cfg.theme.colors.accent.light = "not-a-color!!!";

      const result = await validateCmsContent({ root: ROOT, config: cfg, silent: true });
      assert.strictEqual(result.ok, false, "expected ok === false");
      assert.ok(
        result.warnings.length > 0,
        "expected warning for invalid theme.colors.accent.light"
      );
    });

    await test("4. invalid media_libraries.default.config.folders warning fails", async () => {
      const cfg = structuredClone(baseConfig);
      cfg.media_libraries = cfg.media_libraries || {};
      cfg.media_libraries.default = cfg.media_libraries.default || {};
      cfg.media_libraries.default.config = cfg.media_libraries.default.config || {};
      cfg.media_libraries.default.config.folders = ["bogus_folder"];

      const result = await validateCmsContent({ root: ROOT, config: cfg, silent: true });
      assert.strictEqual(result.ok, false, "expected ok === false");
      assert.ok(
        result.warnings.length > 0,
        "expected warning for invalid media_libraries.default.config.folders"
      );
    });

    await test("5. unknown config schema key warning fails", async () => {
      const cfg = structuredClone(baseConfig);
      cfg.media_libraries = cfg.media_libraries || {};
      cfg.media_libraries.default = cfg.media_libraries.default || {};
      cfg.media_libraries.default.config = cfg.media_libraries.default.config || {};
      cfg.media_libraries.default.config.accept = "image/png";

      const result = await validateCmsContent({ root: ROOT, config: cfg, silent: true });
      assert.strictEqual(result.ok, false, "expected ok === false");
      assert.ok(
        result.warnings.length > 0,
        "expected warning for unknown media_libraries.default.config.accept"
      );
    });

    await test("6. @sveltia/cms 4-way version parity holds", async () => {
      const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
      const pkgVer = pkg.devDependencies && pkg.devDependencies["@sveltia/cms"];
      assert.ok(
        typeof pkgVer === "string" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkgVer),
        `expected exact semver pin for devDependencies["@sveltia/cms"], got ${JSON.stringify(pkgVer)}`
      );

      const adminIndex = fs.readFileSync(path.join(ROOT, "admin", "index.html"), "utf8");
      const indexMatch =
        /<script\b[^>]*\bsrc="https:\/\/unpkg\.com\/@sveltia\/cms@([^/"]+)\/dist\/sveltia-cms\.js"/.exec(
          adminIndex
        );
      assert.ok(indexMatch, "could not find @sveltia/cms script src in admin/index.html");
      assert.strictEqual(
        indexMatch[1],
        pkgVer,
        `admin/index.html @sveltia/cms@${indexMatch[1]} does not match package.json ${pkgVer}`
      );

      const adminConfig = fs.readFileSync(CONFIG_PATH, "utf8");
      const configMatch =
        /^#\s*yaml-language-server:\s*\$schema=https:\/\/unpkg\.com\/@sveltia\/cms@([^/\s]+)\/schema\/sveltia-cms\.json\s*$/m.exec(
          adminConfig
        );
      assert.ok(
        configMatch,
        "could not find yaml-language-server $schema line in admin/config.yml"
      );
      assert.strictEqual(
        configMatch[1],
        pkgVer,
        `admin/config.yml $schema @sveltia/cms@${configMatch[1]} does not match package.json ${pkgVer}`
      );

      const securityHeaders = fs.readFileSync(
        path.join(ROOT, "scripts", "build-security-headers.js"),
        "utf8"
      );
      const headersMatch = /https:\/\/unpkg\.com\/@sveltia\/cms@([^/\s"']+)\/dist\//.exec(
        securityHeaders
      );
      assert.ok(
        headersMatch,
        "could not find @sveltia/cms dist CSP URL in scripts/build-security-headers.js"
      );
      assert.strictEqual(
        headersMatch[1],
        pkgVer,
        `scripts/build-security-headers.js @sveltia/cms@${headersMatch[1]} does not match package.json ${pkgVer}`
      );
    });
  } finally {
    await closeValidationWindow();
  }

  console.log(`\nvalidate-cms-content tests: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

runTests().catch((err) => {
  console.error("validate-cms-content.test.js crashed:", err && err.stack ? err.stack : err);
  process.exit(1);
});
