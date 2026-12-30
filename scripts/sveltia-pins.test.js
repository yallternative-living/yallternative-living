#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Unit tests for scripts/lib/sveltia-pins.js, scripts/sync-sveltia.js,
 * and .github/dependabot.yml ignore rules for @sveltia/cms.
 *
 * Auto-discovered by scripts/run-unit-tests.js during `npm test`.
 * Run: node scripts/sveltia-pins.test.js
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const yaml = require("js-yaml");

const {
  SVELTIA_PINS_MANIFEST_REL,
  TRANSITIVE_UNPKG_PACKAGES,
  computeSveltiaIntegrity,
  extractTransitiveUnpkgPins,
  resolveSveltiaPins,
  readSveltiaPinsManifest,
  extractAdminScriptTag,
  extractAdminConfigSchemaVersion,
  verifyAdminCspPins
} = require("./lib/sveltia-pins.js");
const { syncSveltia, updateAdminIndexHtml, updateAdminConfigYml } = require("./sync-sveltia.js");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;

function test(label, fn) {
  try {
    fn();
    passed += 1;
    console.log("  ✓ " + label);
  } catch (err) {
    failed += 1;
    console.error("  ✗ " + label + " -- " + ((err && err.message) || err));
  }
}

function makeSyntheticBundle(overrides = {}) {
  const versions = Object.assign(
    {
      immutable: "5.2.1",
      "@sindresorhus/transliterate": "3.1.0",
      exifr: "7.1.3",
      "@discourse/heic": "1.0.0",
      "@sveltia/ui": "0.113.4",
      "@shikijs/langs": "4.8.2",
      "@shikijs/themes": "4.8.2",
      turndown: "7.2.5",
      dayjs: "1.11.23"
    },
    overrides
  );

  const depEntries = [
    versions["@discourse/heic"] ? `"@discourse/heic":\`^${versions["@discourse/heic"]}\`` : null,
    versions["@sindresorhus/transliterate"]
      ? `"@sindresorhus/transliterate":\`^${versions["@sindresorhus/transliterate"]}\``
      : null,
    versions["@sveltia/ui"] ? `"@sveltia/ui":\`^${versions["@sveltia/ui"]}\`` : null,
    versions.dayjs ? `dayjs:\`^${versions.dayjs}\`` : null,
    versions.exifr ? `exifr:\`^${versions.exifr}\`` : null,
    versions.immutable ? `immutable:\`^${versions.immutable}\`` : null,
    versions.turndown ? `turndown:\`^${versions.turndown}\`` : null
  ].filter(Boolean);

  const uiChunk = versions["@sveltia/ui"]
    ? `Ele=e=>\`https://unpkg.com/@sveltia/ui@${versions["@sveltia/ui"]}/\${e}\`;`
    : "";
  const shikiLangs = versions["@shikijs/langs"]
    ? `cxe=e=>\`\${oxe}/langs@${versions["@shikijs/langs"]}/dist/\${e}.mjs\`,`
    : "";
  const shikiThemes = versions["@shikijs/themes"]
    ? `lxe=e=>\`\${oxe}/themes@${versions["@shikijs/themes"]}/dist/\${e}.mjs\`;`
    : "";

  return [
    `var qPe={${depEntries.join(",")}};`,
    uiChunk,
    `var oxe=\`https://unpkg.com/@shikijs\`,${shikiLangs}${shikiThemes}`
  ].join("\n");
}

console.log("\nsveltia-pins.test.js");

test("1. resolveSveltiaPins derives version, SHA-384 integrity, and all 9 transitive pins locally", () => {
  const pins = resolveSveltiaPins(ROOT);
  assert.match(pins.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
  assert.match(pins.integrity, /^sha384-[A-Za-z0-9+/]+=*$/);
  assert.strictEqual(
    pins.scriptUrl,
    `https://unpkg.com/@sveltia/cms@${pins.version}/dist/sveltia-cms.js`
  );
  assert.strictEqual(
    pins.schemaUrl,
    `https://unpkg.com/@sveltia/cms@${pins.version}/schema/sveltia-cms.json`
  );
  assert.strictEqual(pins.transitiveOrigins.length, TRANSITIVE_UNPKG_PACKAGES.length);
  for (const pkg of TRANSITIVE_UNPKG_PACKAGES) {
    assert.match(
      pins.transitivePins[pkg],
      /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/,
      `expected exact semver for ${pkg}`
    );
  }
});

test("2. extractTransitiveUnpkgPins detects bumped transitive packages (e.g. @sveltia/ui 0.113.4)", () => {
  const bundle = makeSyntheticBundle({ "@sveltia/ui": "0.113.4", dayjs: "1.11.24" });
  const pins = extractTransitiveUnpkgPins(bundle);
  assert.strictEqual(pins["@sveltia/ui"], "0.113.4");
  assert.strictEqual(pins.dayjs, "1.11.24");
  assert.strictEqual(pins["@shikijs/langs"], "4.8.2");
  assert.strictEqual(pins["@shikijs/themes"], "4.8.2");
});

test("3. extractTransitiveUnpkgPins fails fast when any transitive package is missing or unparseable", () => {
  for (const pkg of TRANSITIVE_UNPKG_PACKAGES) {
    const missingBundle = makeSyntheticBundle({ [pkg]: null });
    assert.throws(
      () => extractTransitiveUnpkgPins(missingBundle),
      (err) => err instanceof Error && err.message.includes(pkg),
      `expected fail-fast error naming missing package ${pkg}`
    );

    const badBundle = makeSyntheticBundle({ [pkg]: "not-a-semver" });
    assert.throws(
      () => extractTransitiveUnpkgPins(badBundle),
      (err) => err instanceof Error && err.message.includes(pkg),
      `expected fail-fast error naming unparseable package ${pkg}`
    );
  }
});

test("4. verifyAdminCspPins fails with package name when any of the 9 transitive pins drifts", () => {
  const pins = resolveSveltiaPins(ROOT);
  const headersText = fs.readFileSync(path.join(ROOT, "_headers"), "utf8");
  const baseAdminCsp = headersText
    .match(/\/admin\/\*(?:\s*\n[ \t]+[^\n]+)*?\s*\n[ \t]*Content-Security-Policy:\s*(.+)/)[1]
    .trim();

  assert.strictEqual(verifyAdminCspPins(baseAdminCsp, pins, "_headers").ok, true);

  for (const pkg of TRANSITIVE_UNPKG_PACKAGES) {
    const originalOrigin = `https://unpkg.com/${pkg}@${pins.transitivePins[pkg]}/`;
    const driftedOrigin = `https://unpkg.com/${pkg}@9.9.9/`;
    const driftedCsp = baseAdminCsp.replaceAll(originalOrigin, driftedOrigin);
    const result = verifyAdminCspPins(driftedCsp, pins, "_headers");
    assert.strictEqual(result.ok, false, `expected drift check to fail for ${pkg}`);
    assert.ok(
      result.errors.some((e) => e.includes(pkg) && e.includes("script-src")),
      `expected script-src error naming ${pkg}, got ${result.errors.join("; ")}`
    );
    assert.ok(
      result.errors.some((e) => e.includes(pkg) && e.includes("connect-src")),
      `expected connect-src error naming ${pkg}, got ${result.errors.join("; ")}`
    );
  }

  const wildcardCsp = baseAdminCsp.replace(pins.distOrigin, "https://unpkg.com/");
  const wildcardResult = verifyAdminCspPins(wildcardCsp, pins, "_headers");
  assert.strictEqual(wildcardResult.ok, false);
  assert.ok(wildcardResult.errors.some((e) => e.includes("wildcard")));
});

test("5. resolveSveltiaPins fails fast on package.json vs node_modules version mismatch", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sveltia-pins-mismatch-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ devDependencies: { "@sveltia/cms": "5.27.1" } })
    );
    fs.mkdirSync(path.join(tmpDir, "node_modules", "@sveltia", "cms", "dist"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, "node_modules", "@sveltia", "cms", "package.json"),
      JSON.stringify({ name: "@sveltia/cms", version: "5.26.2" })
    );
    assert.throws(
      () => resolveSveltiaPins(tmpDir),
      (err) =>
        err instanceof Error && err.message.includes("5.27.1") && err.message.includes("5.26.2")
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("6. syncSveltia updates admin/index.html and admin/config.yml cleanly and is idempotent", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sveltia-sync-fixture-"));
  try {
    const bundleContent = makeSyntheticBundle({ "@sveltia/ui": "0.113.4" });
    const expectedIntegrity = computeSveltiaIntegrity(bundleContent);

    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ devDependencies: { "@sveltia/cms": "5.27.1" } })
    );
    fs.mkdirSync(path.join(tmpDir, "node_modules", "@sveltia", "cms", "dist"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, "node_modules", "@sveltia", "cms", "package.json"),
      JSON.stringify({ name: "@sveltia/cms", version: "5.27.1" })
    );
    fs.writeFileSync(
      path.join(tmpDir, "node_modules", "@sveltia", "cms", "dist", "sveltia-cms.js"),
      bundleContent
    );
    fs.mkdirSync(path.join(tmpDir, "admin"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, "admin", "index.html"),
      [
        "<!DOCTYPE html>",
        "<html><body>",
        "    <script",
        '      src="https://unpkg.com/@sveltia/cms@5.26.2/dist/sveltia-cms.js"',
        '      integrity="sha384-OLDHASHVALUE"',
        '      crossorigin="anonymous"',
        "    ></script>",
        "</body></html>",
        ""
      ].join("\n")
    );
    fs.writeFileSync(
      path.join(tmpDir, "admin", "config.yml"),
      [
        "# yaml-language-server: $schema=https://unpkg.com/@sveltia/cms@5.26.2/schema/sveltia-cms.json",
        "backend:",
        "  name: github",
        ""
      ].join("\n")
    );

    let buildHeadersCalls = 0;
    const pins = syncSveltia({
      root: tmpDir,
      runBuildHeaders: () => {
        buildHeadersCalls += 1;
      }
    });

    assert.strictEqual(buildHeadersCalls, 1);
    assert.strictEqual(pins.version, "5.27.1");
    assert.strictEqual(pins.integrity, expectedIntegrity);
    assert.strictEqual(pins.transitivePins["@sveltia/ui"], "0.113.4");

    const updatedHtml = fs.readFileSync(path.join(tmpDir, "admin", "index.html"), "utf8");
    const parsedTag = extractAdminScriptTag(updatedHtml);
    assert.strictEqual(parsedTag.version, "5.27.1");
    assert.strictEqual(parsedTag.integrity, expectedIntegrity);
    assert.strictEqual(parsedTag.crossorigin, "anonymous");

    const updatedYaml = fs.readFileSync(path.join(tmpDir, "admin", "config.yml"), "utf8");
    assert.strictEqual(extractAdminConfigSchemaVersion(updatedYaml), "5.27.1");

    // Second run must be a no-op on HTML and YAML
    assert.strictEqual(updateAdminIndexHtml(updatedHtml, pins), updatedHtml);
    assert.strictEqual(updateAdminConfigYml(updatedYaml, pins), updatedYaml);

    // Manifest must have been written and remain readable after node_modules/ is omitted
    // (simulating Netlify's NPM_FLAGS="--omit=dev" deploy environment).
    assert.ok(fs.existsSync(path.join(tmpDir, SVELTIA_PINS_MANIFEST_REL)));
    fs.rmSync(path.join(tmpDir, "node_modules"), { recursive: true, force: true });
    const manifestPins = readSveltiaPinsManifest(tmpDir);
    assert.strictEqual(manifestPins.version, "5.27.1");
    assert.strictEqual(manifestPins.integrity, expectedIntegrity);
    assert.strictEqual(manifestPins.transitivePins["@sveltia/ui"], "0.113.4");
    assert.deepStrictEqual(manifestPins.transitiveOrigins, pins.transitiveOrigins);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("7. .github/dependabot.yml ignores routine @sveltia/cms minor/patch updates", () => {
  const dependabot = yaml.load(
    fs.readFileSync(path.join(ROOT, ".github", "dependabot.yml"), "utf8")
  );
  const npmUpdate = (dependabot.updates || []).find((u) => u["package-ecosystem"] === "npm");
  assert.ok(npmUpdate, "expected npm update block in .github/dependabot.yml");
  const ignoreRules = npmUpdate.ignore || [];
  const sveltiaRule = ignoreRules.find((r) => r["dependency-name"] === "@sveltia/cms");
  assert.ok(sveltiaRule, "expected ignore rule for @sveltia/cms in .github/dependabot.yml");
  const updateTypes = sveltiaRule["update-types"] || [];
  assert.ok(
    updateTypes.includes("version-update:semver-minor") &&
      updateTypes.includes("version-update:semver-patch"),
    "expected ignore rule to exclude routine semver-minor and semver-patch updates"
  );
});

console.log(`\n${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
