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
const {
  installUint8ArrayPolyfills,
  validateCmsContent,
  closeValidationWindow
} = require("./validate-cms-content.js");
const {
  TRANSITIVE_UNPKG_PACKAGES,
  resolveSveltiaPins,
  extractAdminScriptTag,
  extractAdminConfigSchemaVersion,
  verifyAdminCspPins
} = require("./lib/sveltia-pins.js");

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

        const liveProductsDir = path.join(ROOT, "assets", "data", "products");
        const sampleFile = fs
          .readdirSync(liveProductsDir)
          .filter((f) => f.endsWith(".json"))
          .sort()
          .find((f) => {
            try {
              const p = JSON.parse(fs.readFileSync(path.join(liveProductsDir, f), "utf8"));
              return (
                p &&
                p.variants &&
                Array.isArray(p.variants.options) &&
                p.variants.options.length > 0
              );
            } catch (_e) {
              return false;
            }
          });
        const sampleProduct = sampleFile
          ? JSON.parse(fs.readFileSync(path.join(liveProductsDir, sampleFile), "utf8"))
          : {
              id: "fixture-soak",
              name: "Fixture Soak",
              category: "soaks",
              price: 16,
              inStock: true,
              image: "/assets/img/logo.png",
              blurb: "A synthetic fixture product for schema validation.",
              variants: { name: "Size", options: [{ label: "10 oz", priceDelta: 0 }] }
            };
        // Note: `category` is `widget: relation` (referencing `storeConfig`),
        // which Sveltia's standalone `CMS.validateContent()` does not resolve
        // against other files on disk. `tags` is `widget: select`, so invalid
        // values emit `optionMismatch` directly.
        sampleProduct.tags = ["totally-unknown-tag"];
        delete sampleProduct.blurb;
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

    await test("6. @sveltia/cms version, SHA-384 SRI, and transitive unpkg.com CSP parity holds", async () => {
      const pins = resolveSveltiaPins(ROOT);

      const adminIndex = fs.readFileSync(path.join(ROOT, "admin", "index.html"), "utf8");
      const scriptTag = extractAdminScriptTag(adminIndex);
      assert.ok(scriptTag, "could not find @sveltia/cms script src in admin/index.html");
      assert.strictEqual(
        scriptTag.version,
        pins.version,
        `admin/index.html @sveltia/cms@${scriptTag.version} does not match package.json ${pins.version} (run npm run sync-sveltia)`
      );
      assert.strictEqual(
        scriptTag.integrity,
        pins.integrity,
        `admin/index.html SHA-384 integrity (${scriptTag.integrity}) does not match node_modules/@sveltia/cms/dist/sveltia-cms.js (${pins.integrity}) (run npm run sync-sveltia)`
      );
      assert.strictEqual(
        scriptTag.crossorigin,
        "anonymous",
        `admin/index.html @sveltia/cms script must set crossorigin="anonymous", got ${JSON.stringify(scriptTag.crossorigin)}`
      );

      const adminConfig = fs.readFileSync(CONFIG_PATH, "utf8");
      const configVer = extractAdminConfigSchemaVersion(adminConfig);
      assert.ok(configVer, "could not find yaml-language-server $schema line in admin/config.yml");
      assert.strictEqual(
        configVer,
        pins.version,
        `admin/config.yml $schema @sveltia/cms@${configVer} does not match package.json ${pins.version} (run npm run sync-sveltia)`
      );

      assert.strictEqual(
        Object.keys(pins.transitivePins).length,
        TRANSITIVE_UNPKG_PACKAGES.length,
        `expected ${TRANSITIVE_UNPKG_PACKAGES.length} transitive unpkg.com pins`
      );

      const headersText = fs.readFileSync(path.join(ROOT, "_headers"), "utf8");
      const headersAdminMatch = headersText.match(
        /\/admin\/\*\s*\n\s*Content-Security-Policy:\s*(.+)/
      );
      assert.ok(headersAdminMatch, "could not extract /admin/* CSP from _headers");
      const headersCheck = verifyAdminCspPins(headersAdminMatch[1].trim(), pins, "_headers");
      assert.strictEqual(
        headersCheck.ok,
        true,
        `${headersCheck.errors.join("; ")} (run npm run sync-sveltia)`
      );

      const netlifyText = fs.readFileSync(path.join(ROOT, "netlify.toml"), "utf8");
      const netlifyAdminSection = netlifyText.split(/for\s*=\s*"\/admin\/\*"/)[1];
      assert.ok(netlifyAdminSection, "could not locate /admin/* headers block in netlify.toml");
      const netlifyAdminMatch = netlifyAdminSection.match(
        /Content-Security-Policy\s*=\s*"((?:[^"\\]|\\.)*)"/
      );
      assert.ok(netlifyAdminMatch, "could not extract /admin/* CSP from netlify.toml");
      const netlifyCheck = verifyAdminCspPins(
        netlifyAdminMatch[1].replace(/\\"/g, '"'),
        pins,
        "netlify.toml"
      );
      assert.strictEqual(
        netlifyCheck.ok,
        true,
        `${netlifyCheck.errors.join("; ")} (run npm run sync-sveltia)`
      );
    });

    await test("7. Node 24 Uint8Array hex/base64 polyfill works and supports Sveltia schema hashing", async () => {
      const origDescriptors = {
        toHex: Object.getOwnPropertyDescriptor(Uint8Array.prototype, "toHex"),
        toBase64: Object.getOwnPropertyDescriptor(Uint8Array.prototype, "toBase64"),
        fromHex: Object.getOwnPropertyDescriptor(Uint8Array, "fromHex"),
        fromBase64: Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64")
      };

      try {
        delete Uint8Array.prototype.toHex;
        delete Uint8Array.prototype.toBase64;
        delete Uint8Array.fromHex;
        delete Uint8Array.fromBase64;

        installUint8ArrayPolyfills(Uint8Array);

        assert.strictEqual(new Uint8Array([0x0a, 0xff]).toHex(), "0aff");
        const backing = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
        const sliced = backing.subarray(1, 3);
        assert.strictEqual(sliced.byteOffset, 1);
        assert.strictEqual(sliced.toHex(), "adbe");

        assert.deepStrictEqual([...Uint8Array.fromHex("0aff")], [0x0a, 0xff]);
        assert.throws(() => Uint8Array.fromHex("abc"), SyntaxError);
        assert.throws(() => Uint8Array.fromHex("zz"), SyntaxError);

        const sample = new Uint8Array([0xfb, 0xff, 0xfe]);
        assert.strictEqual(sample.toBase64(), "+//+");
        assert.strictEqual(sample.toBase64({ alphabet: "base64url", omitPadding: true }), "-__-");
        assert.deepStrictEqual([...Uint8Array.fromBase64("+//+")], [0xfb, 0xff, 0xfe]);
        assert.deepStrictEqual(
          [...Uint8Array.fromBase64("-__-", { alphabet: "base64url" })],
          [0xfb, 0xff, 0xfe]
        );

        const result = await validateCmsContent({
          root: ROOT,
          config: structuredClone(baseConfig),
          silent: true
        });
        assert.strictEqual(result.ok, true, "expected ok === true with polyfilled Uint8Array");
        assert.strictEqual(result.errors.length, 0);
        assert.strictEqual(result.warnings.length, 0);
      } finally {
        for (const [key, desc] of Object.entries(origDescriptors)) {
          const targetObj =
            key === "fromHex" || key === "fromBase64" ? Uint8Array : Uint8Array.prototype;
          if (desc) {
            Object.defineProperty(targetObj, key, desc);
          } else {
            delete targetObj[key];
          }
        }
      }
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
