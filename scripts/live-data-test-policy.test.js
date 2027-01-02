#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Static policy gate preventing unit tests and CI/CMS publish
 * gates from pinning live CMS catalog counts, named live products/journal
 * files, or active optional toggles against assets/data/ or generated
 * assets/js/*-data.js bundles, and enforcing search fixture shape parity.
 *
 * `npm test` runs in `.github/workflows/cms-publish.yml` on every `/admin` save.
 * Tests that assert code behaviour against fixed catalogue data must load
 * `scripts/fixtures/catalog/` (see `scripts/fixtures/catalog/README.md`).
 * Tests that inspect live `assets/data/` files must assert structural
 * invariants aligned with `admin/config.yml`, never hard-coded counts, named
 * products/journal files, or active optional toggles.
 *
 * Run: node scripts/live-data-test-policy.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const yaml = require("js-yaml");
const { stripJsComments } = require("./lib/doc-parity.js");

const SCRIPTS_DIR = __dirname;
const ROOT_DIR = path.resolve(SCRIPTS_DIR, "..");
const SELF_FILE = path.basename(__filename);

/**
 * Explicit allowlist of browser suites permitted to read live assets/data/ or
 * generated assets/js/*-data.js files from disk for dynamic route/catalog
 * discovery against the built site (without pinning live counts, named
 * products/journal files, or active optional toggles). Every entry must exist
 * on disk, and any browser suite outside this list that reads live files fails
 * the policy gate. Every allowlisted suite is still scanned for snapshot-pin
 * violations.
 */
const BROWSER_LIVE_AUDIT_ALLOWLIST = Object.freeze({
  "cart-entry-points.browser.test.js":
    "Dynamically selects a live catalog product ID to verify cart entry points on built pages",
  "challenger-m2-verification.browser.test.js":
    "Verifies structural array shape of events.json while mocking events-data.js in-browser",
  "challenger-m3-stress.browser.test.js":
    "Dynamically selects live product IDs to test built shop/PDP interactive flows",
  "challenger-m4-stress.browser.test.js":
    "Dynamically reads live catalog, content, and journal bundle structure for built-page checks",
  "challenger-r2-r5-adversarial.browser.test.js":
    "Vector 1 audits live built PDP HTML and shop.html ItemList JSON-LD parity against products.json; browser vectors use startFixtureStaticServer",
  "challenger1-translation-adversarial.browser.test.js":
    "Loads generated locales-data.js to test built-page translation coverage",
  "express-checkout-pdp.browser.test.js":
    "Dynamically discovers multi-variant products and shipping thresholds from live products.json",
  "faq-filter.browser.test.js":
    "Reads live FAQ structure from built catalog config to verify search/filter interactions",
  "live-stock.browser.test.js":
    "Dynamically picks live catalog products to verify live-stock hydration on built pages",
  "m2-search-variant-adversarial.browser.test.js":
    "Dynamically discovers live variant products to exercise search/variant UI on built pages",
  "m4-adversarial-challenger.browser.test.js":
    "Dynamically reads live catalog and content config to audit built pages",
  "orders-page.browser.test.js":
    "Dynamically picks live product/content shapes to drive built orders.html scenarios",
  "pdp-bundles.browser.test.js":
    "Dynamically discovers live products with active bundles and computes expected pricing from products.json",
  "pdp-buy-box-sweep.browser.test.js":
    "Dynamically discovers live catalogue products to sweep built PDPs",
  "pdp-mobile-touch-type-floor.browser.test.js":
    "Live-PDP mobile typography and touch-target audit discovering priced-variant PDPs dynamically",
  "per-size-stock.browser.test.js":
    "Intercepts and patches built assets/js/products-data.js in-memory for per-size stock scenarios",
  "phase3-features.browser.test.js":
    "Dynamically discovers an in-stock subscribable product and computes expected discount pricing from products.json",
  "promo-code-drawer.browser.test.js":
    "Dynamically selects live catalog products to test promo drawer flows on built pages",
  "quiz-flow.browser.test.js":
    "Dynamically reads live quiz/products structure to drive every quiz path on built shop.html",
  "shop-audit-fixes.browser.test.js":
    "Dynamically reads/patches built products-data.js to audit shop grid fixes",
  "shop-pdp-live-audit.browser.test.js":
    "Live-catalog browser audit verifying shop and PDP interactive invariants against built pages",
  "test-challenger-final-r3.browser.test.js":
    "Dynamically discovers live product routes for built-page adversarial checks",
  "test-challenger2-m3-m4-adversarial.browser.test.js":
    "Loads built search-data.js to audit client search index hydration",
  "thank-you-page.browser.test.js":
    "Dynamically reads live product/locale shapes to verify built thank-you.html flows"
});

/**
 * Frozen ratchet baseline for pre-existing browser suites that predate the
 * browser live-route snapshot-pin rules (out of scope to rewrite in one batch).
 * Any new browser suite, any new rule violation, or any count increase above
 * the recorded baseline fails the policy gate; stale entries (0 remaining hits)
 * also fail so the baseline only ever shrinks.
 */
const LEGACY_BROWSER_SNAPSHOT_PIN_ALLOWLIST = Object.freeze({
  "a11y-focus-live.browser.test.js": { "browser-live-pdp-route-pin": 3 },
  "challenger-adversarial-suite.browser.test.js": {
    "browser-live-pdp-route-pin": 5,
    "browser-live-price-literal-pin": 1
  },
  "challenger-m3-stress.browser.test.js": { "browser-live-pdp-route-pin": 1 },
  "challenger1-translation-adversarial.browser.test.js": { "browser-live-pdp-route-pin": 2 },
  "cms-preview.browser.test.js": { "browser-live-price-literal-pin": 2 },
  "gift-card-eastern-cart.browser.test.js": { "browser-live-price-literal-pin": 2 },
  "i18n-five-flows.browser.test.js": { "browser-live-pdp-route-pin": 1 },
  "m2-search-variant-adversarial.browser.test.js": { "browser-live-price-literal-pin": 1 },
  "m4-adversarial-challenger.browser.test.js": { "browser-live-price-literal-pin": 1 },
  "mobile-shop-layout.browser.test.js": { "browser-live-pdp-route-pin": 2 },
  "modal-cart-handoff.browser.test.js": { "browser-live-pdp-route-pin": 2 },
  "orders-page.browser.test.js": { "browser-live-price-literal-pin": 2 },
  "per-size-stock.browser.test.js": { "browser-live-pdp-route-pin": 1 },
  "promo-code-drawer.browser.test.js": {
    "browser-live-pdp-route-pin": 1,
    "browser-live-price-literal-pin": 1
  },
  "quote-card-layout.browser.test.js": { "browser-live-pdp-route-pin": 2 },
  "referrals-ui.browser.test.js": { "browser-live-price-literal-pin": 2 },
  "shop-audit-fixes.browser.test.js": { "browser-live-pdp-route-pin": 1 },
  "shop-grid-ux.browser.test.js": { "browser-live-bundle-count-pin": 1 },
  "shop-pdp-live-audit.browser.test.js": { "browser-live-pdp-route-pin": 3 },
  "translation-privacy-flow.browser.test.js": { "browser-live-pdp-route-pin": 4 }
});

/**
 * Check whether an object-literal table entry explicitly maps a mock repoPath
 * to a fixturePath under scripts/fixtures/catalog/.
 */
function isFixtureMappedMockEntry(text) {
  return (
    /\brepoPath\s*:/.test(text) && /\bfixturePath\s*:\s*["'`][^"'`]*fixtures\/catalog/.test(text)
  );
}

/**
 * Check whether a code window references a URL matcher or temp dir rather than
 * reading a live repository file from disk. Fixture exclusion is checked
 * specifically on the matched path expression (not blindly on adjacent lines)
 * so a stray "fixtures/catalog" token on a sibling line/field cannot mask a
 * live assets/data/ read.
 */
function isExcludedLivePathWindow(windowText) {
  return (
    windowText.includes("endsWith(") ||
    windowText.includes("startsWith(") ||
    /\b(?:tmp|tmpDir|tmpRoot|tempDir|tempRoot|scratchDir|os\.tmpdir)\b/.test(windowText)
  );
}

/**
 * Check whether an indirect path assignment or array-table entry references a
 * fixture-mapped mock entry, temp dir, or URL/route matcher rather than a live
 * repo file on disk.
 */
function isExcludedIndirectPathWindow(windowText) {
  return (
    isFixtureMappedMockEntry(windowText) ||
    isExcludedLivePathWindow(windowText) ||
    /\b(?:pathname|url|href|fetch|addedUrls|ASSETS_TO_CACHE)\b/.test(windowText) ||
    /\.(?:includes|indexOf|match|test|replace)\s*\(/.test(windowText)
  );
}

/**
 * Extract top-level element texts from variable-assigned array literals
 * (e.g. `const MOCK_REPO_FILES = [ ... ];`) using balanced delimiter scanning.
 */
function extractArrayTableEntries(strippedSource) {
  const entries = [];
  const declRe = /\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*\[/g;
  let match;
  while ((match = declRe.exec(strippedSource)) !== null) {
    let i = match.index + match[0].length;
    let depth = 1;
    let braceDepth = 0;
    let parenDepth = 0;
    let quote = null;
    let entryStart = i;
    while (i < strippedSource.length && depth > 0) {
      const ch = strippedSource[i];
      if (quote) {
        if (ch === "\\" && i + 1 < strippedSource.length) {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
        i++;
        continue;
      }
      if (ch === "[") {
        depth++;
      } else if (ch === "]") {
        depth--;
        if (depth === 0) {
          const piece = strippedSource.slice(entryStart, i).trim();
          if (piece) entries.push(piece);
          break;
        }
      } else if (ch === "{") {
        braceDepth++;
      } else if (ch === "}") {
        braceDepth = Math.max(0, braceDepth - 1);
      } else if (ch === "(") {
        parenDepth++;
      } else if (ch === ")") {
        parenDepth = Math.max(0, parenDepth - 1);
      } else if (ch === "," && depth === 1 && braceDepth === 0 && parenDepth === 0) {
        const piece = strippedSource.slice(entryStart, i).trim();
        if (piece) entries.push(piece);
        entryStart = i + 1;
      }
      i++;
    }
  }
  return entries;
}

const LIVE_DATA_FILES = [
  "products.json",
  "catalog-config.json",
  "content.json",
  "events.json",
  "quiz.json",
  "site-reviews.json",
  "social-feed.json",
  "wholesale.json"
];
const LIVE_DATA_SUBDIRS = ["products", "journal"];
const SCHEMA_PARITY_FILES = [
  "content.json",
  "events.json",
  "site-reviews.json",
  "quiz.json",
  "social-feed.json",
  "catalog-config.json",
  "products.json",
  "wholesale.json"
];
const SCHEMA_PARITY_FOLDERS = ["products", "journal"];
const BROWSER_LIVE_BUILT_SITE_MARKER = "browser:live-built-site";
const BROWSER_FIXTURE_HTML_FALLTHROUGH_MARKER = "browser:fixture-html-fallthrough";
const SERVE_REQUIRE_DESTRUCTURE_RE =
  /\{([^}]*)\}\s*=\s*require\s*\(\s*["']\.\/serve(?:\.js)?["']\s*\)/g;
const SERVE_NAMESPACE_REQUIRE_RE =
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*["']\.\/serve(?:\.js)?["']\s*\)/g;
const STATIC_SERVER_HELPER_NAMES = ["createStaticServer", "startStaticServer"];
const BROWSER_BUILT_ROUTE_NAV_RE =
  /\b(?:goto|visit|openPage|openPdp[A-Za-z0-9_$]*)\s*\([^;\n]*["'`][^"'`]*(?:\/products\/[a-z0-9-]+\.html|\/shop\.html)/;
const FIXTURE_SERVER_ARG_RE =
  /\b(?:tmp|tmpDir|tmpRoot|tempDir|tempRoot|scratchDir|os\.tmpdir|fixture|Fixture|FIXTURE)\b|fixtures\/catalog/;
const FIXTURE_CATALOG_MOCK_RE =
  /fixtures\/catalog[^;\n]*(?:products(?:-data)?\.(?:json|js)|catalog-config\.json)/;
const FIXTURE_STATIC_SERVER_RE =
  /\bstartFixtureStaticServer\s*\(|require\s*\(\s*["']\.\/lib\/fixture-static-server(?:\.js)?["']\s*\)/;

/**
 * Parse a JS array constant (e.g. FIXED_GATES, FIXED_SUITES) of `.js` filenames
 * from a runner script.
 */
function loadArrayFilenamesFromScript(scriptFile, constName) {
  const runnerSrc = stripJsComments(fs.readFileSync(path.join(SCRIPTS_DIR, scriptFile), "utf8"));
  const blockMatch = runnerSrc.match(
    new RegExp(`const\\s+${constName}\\s*=\\s*\\[([\\s\\S]*?)\\];`)
  );
  assert.ok(blockMatch, `Could not locate ${constName} in scripts/${scriptFile}`);
  const files = [];
  const strRe = /["']([^"']+\.js)["']/g;
  let m;
  while ((m = strRe.exec(blockMatch[1])) !== null) {
    files.push(m[1]);
  }
  assert.ok(files.length > 0, `${constName} in scripts/${scriptFile} must not be empty`);
  return files;
}

const FIXED_INTEGRATION_SUITE_FILES = new Set(loadFixedIntegrationSuiteFilenames());

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Collect local binding names and namespace member patterns that invoke
 * `createStaticServer` or `startStaticServer` imported from `./serve.js`
 * (including destructured aliases like `createStaticServer: createSiteServer`,
 * multiline destructuring, and `serve.createStaticServer(...)`).
 */
function collectStaticServerCallPatterns(strippedSource) {
  const directNames = new Set(STATIC_SERVER_HELPER_NAMES);
  const memberCalls = [];

  SERVE_REQUIRE_DESTRUCTURE_RE.lastIndex = 0;
  let m;
  while ((m = SERVE_REQUIRE_DESTRUCTURE_RE.exec(strippedSource)) !== null) {
    const entries = m[1].split(",");
    for (const rawEntry of entries) {
      const entry = rawEntry.trim();
      if (!entry) continue;
      const aliasMatch = entry.match(/^([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)$/);
      if (aliasMatch && STATIC_SERVER_HELPER_NAMES.includes(aliasMatch[1])) {
        directNames.add(aliasMatch[2]);
      }
    }
  }

  SERVE_NAMESPACE_REQUIRE_RE.lastIndex = 0;
  while ((m = SERVE_NAMESPACE_REQUIRE_RE.exec(strippedSource)) !== null) {
    const ns = escapeRegExp(m[1]);
    for (const fn of STATIC_SERVER_HELPER_NAMES) {
      memberCalls.push(`${ns}\\s*\\.\\s*${escapeRegExp(fn)}`);
    }
  }

  const patterns = Array.from(directNames).map((name) => `\\b${escapeRegExp(name)}`);
  patterns.push(...memberCalls);
  return new RegExp(`(?:${patterns.join("|")})\\s*\\(([^)]*)\\)`, "g");
}

function loadLiveBundleIds() {
  try {
    const raw = fs.readFileSync(path.join(ROOT_DIR, "assets/data/products.json"), "utf8");
    const data = JSON.parse(raw);
    return Array.isArray(data.bundles)
      ? data.bundles.map((b) => (b && typeof b.id === "string" ? b.id.trim() : "")).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

const LIVE_BUNDLE_IDS = loadLiveBundleIds();
const LIVE_BUNDLE_ID_PATTERN =
  LIVE_BUNDLE_IDS.length > 0
    ? new RegExp(
        `["'\`](?:[^"'\`]*\\b)?(?:bundle-|#set-|#bundle-)?(?:${LIVE_BUNDLE_IDS.map((id) =>
          id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        ).join("|")})(?:\\b[^"'\`]*)?["'\`]`,
        "g"
      )
    : null;

/**
 * Detect whether a *.browser.test.js file or fixed browser integration suite
 * consumes the live built storefront by serving the built repository root via
 * createStaticServer/startStaticServer (including aliased destructured imports
 * and namespace member calls) or navigating to built /products/*.html or
 * /shop.html routes. Fixture-overlay servers (`startFixtureStaticServer()`)
 * overlay catalog JSON/JS bundles from `scripts/fixtures/catalog/` but fall
 * through to live built `products/<slug>.html` files on disk, so they emit
 * `BROWSER_FIXTURE_HTML_FALLTHROUGH_MARKER` (enforcing PDP route-pin rules
 * while keeping fixture price/bundle assertions allowed). Temp-directory
 * servers and direct fixture catalog mocks remain exempt.
 */
function detectLiveBrowserRouteConsumers(strippedSource, filename = "") {
  const markers = new Set();
  if (!filename.endsWith(".browser.test.js") && !FIXED_INTEGRATION_SUITE_FILES.has(filename)) {
    return markers;
  }
  if (FIXTURE_CATALOG_MOCK_RE.test(strippedSource)) {
    return markers;
  }
  let hasServerCall = false;
  let servesLiveRoot = false;
  const serverCallRe = collectStaticServerCallPatterns(strippedSource);
  let m;
  while ((m = serverCallRe.exec(strippedSource)) !== null) {
    hasServerCall = true;
    const arg = (m[1] || "").trim();
    if (!FIXTURE_SERVER_ARG_RE.test(arg)) {
      servesLiveRoot = true;
      break;
    }
  }
  if (servesLiveRoot) {
    markers.add(BROWSER_LIVE_BUILT_SITE_MARKER);
    return markers;
  }
  if (FIXTURE_STATIC_SERVER_RE.test(strippedSource)) {
    markers.add(BROWSER_FIXTURE_HTML_FALLTHROUGH_MARKER);
    return markers;
  }
  if (!hasServerCall && BROWSER_BUILT_ROUTE_NAV_RE.test(strippedSource)) {
    markers.add(BROWSER_LIVE_BUILT_SITE_MARKER);
  }
  return markers;
}
const PATH_JOIN_CALL_RE = /\bpath\.(?:join|resolve)\s*\(/;
const DISK_READ_RE = /\b(?:readFileSync|readdirSync|readFile|createReadStream)\s*\(|\bread\s*\(/;
const REQUIRE_CALL_RE = /\brequire\s*\(/;
const VAR_DECL_RE = /^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/;
const ASSETS_TOKEN_RE = /assets/;

const INDIRECT_FILE_PATTERNS = LIVE_DATA_FILES.map((file) => {
  const escaped = file.replace(".", "\\.");
  return {
    file,
    slashJoinRe: new RegExp(`["'\`][^"'\`]*assets/data/${escaped}["'\`]`),
    slashPlainRe: new RegExp(`["'\`](?:[^"'\`/][^"'\`]*/)?assets/data/${escaped}["'\`]`),
    joinRe: new RegExp(`["'\`]assets["'\`]\\s*,\\s*["'\`]data["'\`]\\s*,\\s*["'\`]${escaped}["'\`]`)
  };
});

const INDIRECT_SUBDIR_PATTERNS = LIVE_DATA_SUBDIRS.map((subDir) => ({
  label: `${subDir}/*.json`,
  slashFileJoinRe: new RegExp(`["'\`][^"'\`]*assets/data/${subDir}/[^"'\`]*\\.json["'\`]`),
  slashFilePlainRe: new RegExp(
    `["'\`](?:[^"'\`/][^"'\`]*/)?assets/data/${subDir}/[^"'\`]*\\.json["'\`]`
  ),
  joinFileRe: new RegExp(
    `["'\`]assets["'\`]\\s*,\\s*["'\`]data["'\`]\\s*,\\s*["'\`]${subDir}["'\`]\\s*,\\s*[^)\\];\\n]*\\.json`
  ),
  dirJoinRe: new RegExp(
    `\\bpath\\.(?:join|resolve)\\s*\\([^;\\n]*(?:["'\`][^"'\`]*assets/data/${subDir}["'\`]|["'\`]assets["'\`]\\s*,\\s*["'\`]data["'\`]\\s*,\\s*["'\`]${subDir}["'\`])\\s*\\)`
  )
}));

const INDIRECT_JS_SLASH_JOIN_RE = /["'`][^"'`]*assets\/js\/([a-z0-9-]+-data\.js)["'`]/;
const INDIRECT_JS_SLASH_PLAIN_RE =
  /["'`](?:[^"'`/][^"'`]*\/)?assets\/js\/([a-z0-9-]+-data\.js)["'`]/;
const INDIRECT_JS_JOIN_RE =
  /["'`]assets["'`]\s*,\s*["'`]js["'`]\s*,\s*["'`]([a-z0-9-]+-data\.js)["'`]/;

const DIRECT_FILE_PATTERNS = LIVE_DATA_FILES.map((file) => {
  const escaped = file.replace(".", "\\.");
  return {
    file,
    slashRe: new RegExp(
      `(?:readFileSync|read|require)\\s*\\([^;\\n]*["'\`][^"'\`]*assets/data/${escaped}["'\`]`
    ),
    joinRe: new RegExp(
      `(?:readFileSync|read|require)\\s*\\([^;\\n]*["'\`]assets["'\`]\\s*,\\s*["'\`]data["'\`]\\s*,\\s*["'\`]${escaped}["'\`]`
    )
  };
});

const DIRECT_SUBDIR_PATTERNS = LIVE_DATA_SUBDIRS.map((subDir) => ({
  label: `${subDir}/*.json`,
  slashFileRe: new RegExp(
    `(?:readFileSync|read|require)\\s*\\([^;\\n]*["'\`][^"'\`]*assets/data/${subDir}/[^"'\`]*\\.json["'\`]`
  ),
  joinFileRe: new RegExp(
    `(?:readFileSync|read|require)\\s*\\([^;\\n]*["'\`]assets["'\`]\\s*,\\s*["'\`]data["'\`]\\s*,\\s*["'\`]${subDir}["'\`]\\s*,\\s*[^)]*\\.json`
  ),
  dirReadRe: new RegExp(
    `readdirSync\\s*\\([^;\\n]*(?:["'\`][^"'\`]*assets/data/${subDir}["'\`]|["'\`]assets["'\`]\\s*,\\s*["'\`]data["'\`]\\s*,\\s*["'\`]${subDir}["'\`])`
  )
}));

const DIRECT_JS_SLASH_RE =
  /(?:readFileSync|read|require)\s*\([^;\n]*["'`][^"'`]*assets\/js\/([a-z0-9-]+-data\.js)["'`]/;
const DIRECT_JS_JOIN_RE =
  /(?:readFileSync|read|require)\s*\([^;\n]*["'`]assets["'`]\s*,\s*["'`]js["'`]\s*,\s*["'`]([a-z0-9-]+-data\.js)["'`]/;

/**
 * Inspect an indirect path assignment or array-table entry for live
 * `assets/data/` or `assets/js/*-data.js` path literals.
 */
function recordIndirectLivePaths(text, reads) {
  if (!ASSETS_TOKEN_RE.test(text) || isExcludedIndirectPathWindow(text)) {
    return;
  }
  const isPathJoin = PATH_JOIN_CALL_RE.test(text);
  const notFixtureLiteral = (m) => !!(m && !m[0].includes("fixtures/catalog"));
  for (const entry of INDIRECT_FILE_PATTERNS) {
    const slashRe = isPathJoin ? entry.slashJoinRe : entry.slashPlainRe;
    if (notFixtureLiteral(text.match(slashRe)) || notFixtureLiteral(text.match(entry.joinRe))) {
      reads.add(entry.file);
    }
  }

  for (const entry of INDIRECT_SUBDIR_PATTERNS) {
    const slashFileRe = isPathJoin ? entry.slashFileJoinRe : entry.slashFilePlainRe;
    if (
      notFixtureLiteral(text.match(slashFileRe)) ||
      notFixtureLiteral(text.match(entry.joinFileRe)) ||
      notFixtureLiteral(text.match(entry.dirJoinRe))
    ) {
      reads.add(entry.label);
    }
  }

  const jsSlashRe = isPathJoin ? INDIRECT_JS_SLASH_JOIN_RE : INDIRECT_JS_SLASH_PLAIN_RE;
  const jsMatch = text.match(jsSlashRe) || text.match(INDIRECT_JS_JOIN_RE);
  if (notFixtureLiteral(jsMatch)) {
    reads.add("assets/js/*-data.js");
    reads.add(`assets/js/${jsMatch[1]}`);
  }
}

/**
 * Detect whether a test/gate file reads live CMS JSON files or generated JS
 * data bundles from disk, either directly in a read/require call or indirectly
 * via path variables and array tables (as opposed to loading
 * scripts/fixtures/catalog/, temp directories, or mocking fetch URLs).
 */
function detectLiveDataReads(strippedSource) {
  const reads = new Set();
  if (!ASSETS_TOKEN_RE.test(strippedSource)) {
    return reads;
  }
  const lines = strippedSource.split("\n");
  const notFixtureMatch = (m) => !!(m && !m[0].includes("fixtures/catalog"));
  for (let idx = 0; idx < lines.length; idx++) {
    const windowText = lines.slice(idx, idx + 3).join(" ");
    if (!ASSETS_TOKEN_RE.test(windowText) || isExcludedLivePathWindow(windowText)) {
      continue;
    }

    for (const entry of DIRECT_FILE_PATTERNS) {
      // Match direct fs.readFileSync / read(...) / require(...) pointing to assets/data/<file>
      // in either slash-separated or path.join("assets", "data", "<file>") form.
      if (
        notFixtureMatch(windowText.match(entry.slashRe)) ||
        notFixtureMatch(windowText.match(entry.joinRe))
      ) {
        reads.add(entry.file);
      }
    }

    // Per-product and per-journal directory reads: assets/data/products/*.json & assets/data/journal/*.json
    for (const entry of DIRECT_SUBDIR_PATTERNS) {
      if (
        notFixtureMatch(windowText.match(entry.slashFileRe)) ||
        notFixtureMatch(windowText.match(entry.joinFileRe)) ||
        notFixtureMatch(windowText.match(entry.dirReadRe))
      ) {
        reads.add(entry.label);
      }
    }

    // Generated JS data bundles under assets/js/*-data.js
    const jsMatch = windowText.match(DIRECT_JS_SLASH_RE) || windowText.match(DIRECT_JS_JOIN_RE);
    if (notFixtureMatch(jsMatch)) {
      reads.add("assets/js/*-data.js");
      reads.add(`assets/js/${jsMatch[1]}`);
    }
  }

  const hasDiskRead = DISK_READ_RE.test(strippedSource);
  const hasRequire = REQUIRE_CALL_RE.test(strippedSource);

  // Indirect variable-assigned live paths (e.g. `const productsJsonPath = path.join(ROOT, "assets/data/products.json")`)
  if (hasDiskRead || hasRequire) {
    for (let idx = 0; idx < lines.length; idx++) {
      const varDeclMatch = lines[idx].match(VAR_DECL_RE);
      if (!varDeclMatch) continue;
      const varName = varDeclMatch[1];
      if (!hasDiskRead && !new RegExp(`\\brequire\\s*\\(\\s*${varName}\\b`).test(strippedSource)) {
        continue;
      }
      const rhsSlice = lines.slice(idx, idx + 4).join(" ");
      if (!ASSETS_TOKEN_RE.test(rhsSlice)) continue;
      const semiIdx = rhsSlice.indexOf(";");
      const stmtText = semiIdx !== -1 ? rhsSlice.slice(0, semiIdx + 1) : rhsSlice;
      recordIndirectLivePaths(stmtText, reads);
    }
  }

  // Indirect array-table live paths (e.g. `const MOCK_REPO_FILES = ["assets/data/products/cleansing-spray.json", ...]`)
  if (hasDiskRead) {
    for (const entryText of extractArrayTableEntries(strippedSource)) {
      recordIndirectLivePaths(entryText, reads);
    }
  }

  return reads;
}

/**
 * Policy rules evaluated against test/gate files that read live assets/data/ or
 * generated assets/js/*-data.js bundles.
 * Identifiers prefixed with `fixture` / `Fixture` / `FIXTURE` are excluded so a
 * suite can cleanly test both frozen fixtures and live structural invariants.
 */
const RULES = [
  {
    id: "live-product-count-pin",
    requiresAny: [
      "products.json",
      "products/*.json",
      "assets/js/products-data.js",
      "assets/js/search-data.js"
    ],
    pattern:
      /\b(?!fixture|Fixture|FIXTURE)[A-Za-z_$][\w$]*\.products\.length\s*(?:===|==|>=|>)\s*[1-9]\d*/g,
    message:
      "Hard-coded live product count assertion against live catalog data (use scripts/fixtures/catalog/products.json for fixed counts)"
  },
  {
    id: "live-pdp-count-pin",
    requiresAny: ["products.json", "products/*.json", "content.json"],
    pattern:
      /\bassert(?:\.ok)?\s*\(\s*(?!fixture|Fixture|FIXTURE)(?:PDPS|pdps|liveItems|liveGroups)\.(?:length|size)\s*(?:===|==|>=|>)\s*[1-9]\d*/g,
    message:
      "Hard-coded live PDP or merchant-feed count assertion (assert structural parity against live products.json or use scripts/fixtures/catalog/)"
  },
  {
    id: "live-optional-product-field-count-pin",
    requiresAny: ["products.json", "products/*.json"],
    pattern:
      /\bassert(?:\.ok)?\s*\(\s*(?!fixture|Fixture|FIXTURE)(?:guided|scented|botanicalProds|paired)\.length\s*(?:===|==|>=|>)\s*[1-9]\d*/g,
    message:
      "Hard-coded minimum count on optional live product fields (usageGuide/scentProfile/pairsWith are optional in admin/config.yml)"
  },
  {
    id: "live-bundles-nonempty-pin",
    requiresAny: ["catalog-config.json", "products.json", "assets/js/products-data.js"],
    pattern:
      /\bassert(?:\.ok)?\s*\(\s*(?!fixture|Fixture|FIXTURE|[A-Za-z_$][\w$]*Savings\b)(?:liveBundles|[A-Za-z_$][\w$]*\.bundles)\.length\s*(?:>\s*0|>=\s*[1-9]\d*|===?\s*[1-9]\d*)/g,
    message:
      "Live bundles non-empty pin (admin/config.yml marks bundles required: false; test fixed bundles against scripts/fixtures/catalog/catalog-config.json)"
  },
  {
    id: "live-events-nonempty-pin",
    requiresAny: ["events.json", "assets/js/events-data.js"],
    pattern:
      /\bassert(?:\.ok)?\s*\(\s*(?:(?!fixture|Fixture|FIXTURE)[A-Za-z_$][\w$]*\.(?:workshops|upcoming)\.length\s*(?:>\s*0|>=\s*[1-9]\d*|===?\s*[1-9]\d*)|sampleWorkshop\s*&&)/g,
    message:
      "Live events/workshops non-empty pin (admin/config.yml marks workshops required: false and upcoming can be empty; load scripts/fixtures/catalog/events.json)"
  },
  {
    id: "live-giftwrap-active-pin",
    requiresAny: ["catalog-config.json", "products.json", "assets/js/products-data.js"],
    pattern:
      /\bassert(?:\.strictEqual|\.ok)?\s*\(\s*(?!fixture|Fixture|FIXTURE)(?:gw|giftWrap|[\w.]*\.giftWrap)\.enabled\s*(?:,\s*true\b|===?\s*true\b)/g,
    message:
      "Live shop.giftWrap.enabled === true pin (giftWrap is toggleable in admin/config.yml; test enabled giftWrap against scripts/fixtures/catalog/catalog-config.json)"
  },
  {
    id: "live-giftwrap-positive-price-pin",
    requiresAny: ["catalog-config.json", "products.json", "assets/js/products-data.js"],
    pattern:
      /\bassert(?:\.ok)?\s*\([^;\n]*Number\(\s*(?!fixture|Fixture|FIXTURE)(?:gw|giftWrap|[\w.]*\.giftWrap)\.price\s*\)\s*>\s*0/g,
    message:
      "Live shop.giftWrap.price > 0 pin (admin/config.yml allows price min: 0; assert >= 0 on live data and > 0 on fixtures)"
  },
  {
    id: "live-loyalty-active-pin",
    requiresAny: ["content.json", "assets/js/content-data.js"],
    pattern:
      /\bassert(?:\.strictEqual|\.ok)?\s*\(\s*(?!fixture|Fixture|FIXTURE)[\w.]*enableLoyaltyPoints\s*(?:,\s*true\b|===?\s*true\b)/g,
    message:
      "Live site.enableLoyaltyPoints active pin (enableLoyaltyPoints is toggleable in admin/config.yml; check badge count conditionally on live content.json)"
  },
  {
    id: "live-loyalty-badge-pin",
    requiresAny: ["content.json", "assets/js/content-data.js"],
    nearLiveRead: "assets/data/content.json",
    pattern:
      /\bassert(?:\.strictEqual)?\s*\(\s*findNodesByClass\([^)]*["']alt-points-badge["']\)\.length\s*,\s*1\b/g,
    message:
      "Unconditional .alt-points-badge count === 1 near live assets/data/content.json read (enableLoyaltyPoints is toggleable in admin/config.yml)"
  },
  {
    id: "live-named-pdp-read",
    requiresAny: ["products.json", "products/*.json", "assets/js/products-data.js"],
    pattern: /\breadFileSync\s*\([^;\n]*["']products\/[a-z0-9-]+\.html["']/g,
    message:
      "Hard-coded live products/<slug>.html read while inspecting live catalog data (iterate live product IDs dynamically or use fixtures)"
  },
  {
    id: "live-named-cms-file-read",
    requiresAny: ["products/*.json", "journal/*.json"],
    pattern:
      /(?:\b(?:readFileSync|read|require)\s*\([^;\n]*|\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:path\.(?:join|resolve)\s*\([^;\n]*)?|^[ \t]*)(?:["'`][^"'`]*assets\/data\/(?:products|journal)\/[a-z0-9_-]+\.json["'`]|["'`]assets["'`]\s*,\s*["'`]data["'`]\s*,\s*["'`](?:products|journal)["'`]\s*,\s*["'`][a-z0-9_-]+\.json["'`])/gm,
    message:
      "Hard-coded named live file read under assets/data/products/<slug>.json or assets/data/journal/<slug>.json (use scripts/fixtures/catalog/ or iterate the directory dynamically)"
  },
  {
    id: "live-turnstile-sitekey-pin",
    requiresAny: ["content.json", "assets/js/content-data.js"],
    pattern:
      /\b(?:eq|assert\.strictEqual|assert\.equal)\s*\(\s*(?!fixture|Fixture|FIXTURE)[\w.]*turnstileSiteKey\s*,\s*["'](?:0x4|[1-3]x)[A-Za-z0-9_-]{10,}["']/g,
    message:
      "Hard-coded live Turnstile sitekey pin against assets/data/content.json (assert format invariant on live content.json or test fixed sitekey against scripts/fixtures/catalog/content.json)"
  },
  {
    id: "live-pdp-checked-count-pin",
    requiresAny: ["products.json", "products/*.json"],
    pattern:
      /\bassert(?:\.ok)?\s*\(\s*(?!fixture|Fixture|FIXTURE)(?:eligibleChecked|omittedChecked|ritualOrderChecked)\s*(?:===|==|>=|>)\s*[1-9]\d*/g,
    message:
      "Hard-coded live PDP checked-count minimum against assets/data/products.json (assert structural parity on live products and subject floors against scripts/fixtures/catalog/products.json)"
  },
  {
    id: "live-quiz-option-pin",
    requiresAny: ["quiz.json", "assets/js/quiz-data.js"],
    nearLiveRead: "assets/data/quiz.json",
    pattern:
      /\b(?:rankQuizItems\s*\(\s*(?!fixture|Fixture|FIXTURE)[\w.]+\.questions|CANONICAL\b[^;\n]*\b(?:tree-nuts|beeswax|baking-soda|essential-oils)\b)/g,
    message:
      "Hard-coded live quiz allergen/option pin near live assets/data/quiz.json read (load scripts/fixtures/catalog/quiz.json for fixed allergen-matrix assertions)"
  },
  {
    id: "live-reviews-count-pin",
    requiresAny: ["site-reviews.json", "assets/js/site-reviews-data.js"],
    pattern:
      /\b(?!fixture|Fixture|FIXTURE)(?:[A-Za-z_$][\w$]*\.reviews|(?:live|site)?[Rr]eviews[A-Za-z0-9_$]*|REVIEWS[A-Za-z0-9_$]*)\.length\s*(?:===|==|>=|>)\s*[1-9]\d*/g,
    message:
      "Hard-coded live review count pin against assets/data/site-reviews.json (use scripts/fixtures/catalog/site-reviews.json for fixed counts)"
  },
  {
    id: "live-social-count-pin",
    requiresAny: ["social-feed.json", "assets/js/social-feed-data.js"],
    pattern:
      /\b(?!fixture|Fixture|FIXTURE)(?:[A-Za-z_$][\w$]*\.posts|(?:live|social)[A-Za-z0-9_$]*)\.length\s*(?:===|==|>=|>)\s*[1-9]\d*/g,
    message:
      "Hard-coded live social-feed count pin against assets/data/social-feed.json (assert structural invariants on live feed or use fixtures)"
  },
  {
    id: "browser-live-pdp-route-pin",
    requiresAny: [BROWSER_LIVE_BUILT_SITE_MARKER, BROWSER_FIXTURE_HTML_FALLTHROUGH_MARKER],
    pattern: /["'`][^"'`]*\/products\/[a-z0-9-]+\.html(?:[?#][^"'`]*)?["'`]/g,
    message:
      "Hard-coded /products/<slug>.html route in a browser suite serving live built PDP HTML (derive product routes dynamically from catalog helpers such as productRoute())"
  },
  {
    id: "browser-live-price-literal-pin",
    requiresAny: [BROWSER_LIVE_BUILT_SITE_MARKER],
    pattern:
      /(?:(?:===|==|!==|!=|strictEqual|equal|\.includes\s*\()\s*["'`]\$\d+(?:\.\d{2})?["'`]|["'`]\$\d+(?:\.\d{2})?["'`]\s*(?:===|==|!==|!=)|(?:parseFloat\s*\([^)]*(?:Price|price)[^)]*\)|\.price)\s*(?:===|==|>=|>|<=|<)\s*[1-9]\d*(?:\.\d+)?|\bamount\s*(?:===|==|,)\s*[1-9]\d{2,4}\b|\bassert\.strictEqual\s*\(\s*(?:initial|amount|total|cents)\s*,\s*[1-9]\d{2,4}\b)/g,
    message:
      "Hard-coded live currency literal or Stripe cent total in a browser suite serving the live built site (compute expected prices/totals dynamically from catalog and site config data or use fixtures)"
  },
  ...(LIVE_BUNDLE_ID_PATTERN
    ? [
        {
          id: "browser-live-bundle-id-pin",
          requiresAny: [BROWSER_LIVE_BUILT_SITE_MARKER],
          pattern: LIVE_BUNDLE_ID_PATTERN,
          message:
            "Hard-coded live bundle ID in a browser suite serving the live built site (discover active bundles dynamically from catalog data or window.YL_PRODUCTS)"
        }
      ]
    : []),
  {
    id: "browser-live-bundle-count-pin",
    requiresAny: [BROWSER_LIVE_BUILT_SITE_MARKER],
    pattern:
      /\b(?!fixture|Fixture|FIXTURE)(?:(?:pdpState|bundle[A-Za-z0-9_$]*)\.cards|[A-Za-z_$][\w$]*\.selects|(?:bundleCards|bundles|pickers|variantGroups))\.length\s*(?:===|==|>=|>)\s*[1-9]\d*/g,
    message:
      "Hard-coded bundle card or variant-picker count in a browser suite serving the live built site (derive expected counts dynamically from catalog data or window.YL_PRODUCTS)"
  }
];

function checkBrowserLiveReadAllowlist(
  filename,
  source,
  allowlist = BROWSER_LIVE_AUDIT_ALLOWLIST,
  precomputed = null
) {
  if (!filename.endsWith(".browser.test.js")) return null;
  const stripped = precomputed ? precomputed.stripped : stripJsComments(source);
  const liveReads = precomputed ? precomputed.reads : detectLiveDataReads(stripped);
  if (liveReads.size === 0 || Object.hasOwn(allowlist, filename)) return null;
  return {
    file: filename,
    reads: Array.from(liveReads).sort(),
    message:
      "Browser suite reads live assets/data/ or assets/js/*-data.js from disk without being listed in BROWSER_LIVE_AUDIT_ALLOWLIST (prefer scripts/fixtures/catalog/ or document live-build audit justification in the allowlist)"
  };
}

function checkTestSourceForLiveSnapshotPins(source, filename = "<inline>", precomputed = null) {
  const stripped = precomputed ? precomputed.stripped : stripJsComments(source);
  const liveReads = precomputed ? precomputed.reads : detectLiveDataReads(stripped);
  const browserLiveMarkers =
    precomputed && precomputed.browserLiveMarkers
      ? precomputed.browserLiveMarkers
      : detectLiveBrowserRouteConsumers(stripped, filename);
  if (liveReads.size === 0 && browserLiveMarkers.size === 0) {
    return [];
  }

  const effectiveConsumers = new Set([...liveReads, ...browserLiveMarkers]);
  const strippedLines = stripped.split("\n");
  const violations = [];
  for (const rule of RULES) {
    const applies = rule.requiresAny.some((f) => effectiveConsumers.has(f));
    if (!applies) continue;

    rule.pattern.lastIndex = 0;
    let match;
    while ((match = rule.pattern.exec(stripped)) !== null) {
      if (isExcludedLivePathWindow(match[0]) || match[0].includes("fixtures/catalog")) {
        continue;
      }
      const before = stripped.slice(0, match.index);
      const beforeLines = before.split("\n");
      const lineNumber = beforeLines.length;
      if (
        rule.id === "live-named-cms-file-read" &&
        isExcludedIndirectPathWindow(strippedLines[lineNumber - 1] || "")
      ) {
        continue;
      }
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

/**
 * Parse FIXED_GATES entries from scripts/run-unit-tests.js so non-test gates
 * (e.g. verify-pdp-metadata.js, verify-build-reproducibility.js) stay in sync.
 */
function loadFixedGateFilenames() {
  return loadArrayFilenamesFromScript("run-unit-tests.js", "FIXED_GATES");
}

/**
 * Parse FIXED_SUITES entries from scripts/run-integration-tests.js and
 * scripts/run-cross-browser-tests.js so all fixed browser integration and
 * cross-browser gates receive the same live-route policy coverage as
 * `*.browser.test.js` suites.
 */
function loadFixedIntegrationSuiteFilenames() {
  return Array.from(
    new Set([
      ...loadArrayFilenamesFromScript("run-integration-tests.js", "FIXED_SUITES"),
      ...loadArrayFilenamesFromScript("run-cross-browser-tests.js", "FIXED_SUITES")
    ])
  );
}

/**
 * Verify that scripts/fixtures/catalog/search-data.js preserves the Batch 25
 * runtime hydration IIFE contract and top-level keys of assets/js/search-data.js.
 * @param {string} fixtureSrc
 * @param {string} prodSrc
 * @return {!Array<string>} List of parity failure messages (empty on pass).
 */
function checkSearchFixtureParity(fixtureSrc, prodSrc) {
  const issues = [];
  const iifeRe = /window\.YL_SEARCH_INDEX\s*=\s*\(\s*function\s*\(\s*\)\s*\{/;
  if (!iifeRe.test(prodSrc)) {
    issues.push("Production assets/js/search-data.js does not use the hydration IIFE wrapper");
  }
  if (!iifeRe.test(fixtureSrc)) {
    issues.push(
      "Fixture scripts/fixtures/catalog/search-data.js must wrap window.YL_SEARCH_INDEX in the Batch 25 hydration IIFE"
    );
  }
  for (const token of [
    "window.YL_PRODUCTS",
    "window.YL_EVENTS",
    "productOverlays",
    "bundleOverlays"
  ]) {
    if (prodSrc.includes(token) && !fixtureSrc.includes(token)) {
      issues.push(`Fixture search-data.js is missing hydration contract reference: ${token}`);
    }
  }

  function evalSearch(src, globals = {}) {
    const win = Object.assign({}, globals);
    const ctx = vm.createContext({ window: win });
    vm.runInContext(src, ctx);
    return structuredClone(win.YL_SEARCH_INDEX);
  }

  let prodEmpty;
  let fixEmpty;
  try {
    prodEmpty = evalSearch(prodSrc, {});
  } catch (err) {
    issues.push(`Production search-data.js failed with empty globals: ${err.message}`);
  }
  try {
    fixEmpty = evalSearch(fixtureSrc, {});
  } catch (err) {
    issues.push(`Fixture search-data.js failed with empty globals: ${err.message}`);
  }

  if (prodEmpty && fixEmpty) {
    const prodKeys = Object.keys(prodEmpty).sort();
    const fixKeys = Object.keys(fixEmpty).sort();
    if (JSON.stringify(prodKeys) !== JSON.stringify(fixKeys)) {
      issues.push(
        `Top-level key drift: production has [${prodKeys.join(", ")}] vs fixture [${fixKeys.join(", ")}]`
      );
    }
    if (!Array.isArray(fixEmpty.products) || fixEmpty.products.length !== 0) {
      issues.push(
        `Fixture search-data.js must hydrate 0 products when window.YL_PRODUCTS is unset (got ${
          Array.isArray(fixEmpty.products) ? fixEmpty.products.length : typeof fixEmpty.products
        })`
      );
    }
    if (!Array.isArray(fixEmpty.events) || fixEmpty.events.length !== 0) {
      issues.push(
        `Fixture search-data.js must hydrate 0 events when window.YL_EVENTS is unset (got ${
          Array.isArray(fixEmpty.events) ? fixEmpty.events.length : typeof fixEmpty.events
        })`
      );
    }
  }

  return issues;
}

/**
 * Evaluate a `window.<globalName> = ...` browser data bundle inside an isolated
 * VM context and return a deep clone of the assigned value.
 * @param {string} src
 * @param {string} globalName
 * @return {*}
 */
function evalWindowBundle(src, globalName) {
  const win = {};
  const ctx = vm.createContext({ window: win });
  vm.runInContext(src, ctx);
  return structuredClone(win[globalName]);
}

/**
 * Verify that `scripts/fixtures/catalog/products-data.js` preserves the
 * `window.YL_PRODUCTS` contract, top-level keys, and client projection rules
 * of `assets/js/products-data.js`.
 * @param {string} fixtureSrc
 * @param {string} prodSrc
 * @return {!Array<string>}
 */
function checkProductsFixtureParity(fixtureSrc, prodSrc) {
  const issues = [];
  const assignRe = /\bwindow\.YL_PRODUCTS\s*=/;
  const glossaryRe = /\bwindow\.YL_INGREDIENT_GLOSSARY\s*=/;
  if (!assignRe.test(prodSrc)) {
    issues.push("Production assets/js/products-data.js does not assign window.YL_PRODUCTS");
  }
  if (!assignRe.test(fixtureSrc)) {
    issues.push("Fixture scripts/fixtures/catalog/products-data.js must assign window.YL_PRODUCTS");
  }
  if (glossaryRe.test(prodSrc) && !glossaryRe.test(fixtureSrc)) {
    issues.push(
      "Fixture scripts/fixtures/catalog/products-data.js must assign window.YL_INGREDIENT_GLOSSARY"
    );
  }

  let prodData;
  let fixData;
  let prodGlossary;
  let fixGlossary;
  try {
    prodData = evalWindowBundle(prodSrc, "YL_PRODUCTS");
    prodGlossary = evalWindowBundle(prodSrc, "YL_INGREDIENT_GLOSSARY");
  } catch (err) {
    issues.push(`Production products-data.js failed to evaluate: ${err.message}`);
  }
  try {
    fixData = evalWindowBundle(fixtureSrc, "YL_PRODUCTS");
    fixGlossary = evalWindowBundle(fixtureSrc, "YL_INGREDIENT_GLOSSARY");
  } catch (err) {
    issues.push(`Fixture products-data.js failed to evaluate: ${err.message}`);
  }

  if (prodData && fixData) {
    const prodKeys = Object.keys(prodData).sort();
    const fixKeys = Object.keys(fixData).sort();
    if (JSON.stringify(prodKeys) !== JSON.stringify(fixKeys)) {
      issues.push(
        `Top-level key drift: production has [${prodKeys.join(", ")}] vs fixture [${fixKeys.join(", ")}]`
      );
    }
    if (!Array.isArray(fixData.products) || fixData.products.length === 0) {
      issues.push("Fixture products-data.js must contain a non-empty products array");
    } else {
      const forbiddenProductKeys = [
        "etsyUrl",
        "ritualTitle",
        "usageGuide",
        "scentProfile",
        "keywords",
        "pairsWith"
      ];
      for (const p of fixData.products) {
        for (const key of forbiddenProductKeys) {
          if (p && Object.hasOwn(p, key)) {
            issues.push(
              `Fixture products-data.js product "${p.id}" must omit build-only/lazy key "${key}"`
            );
            break;
          }
        }
      }
      const prodHasIntensity =
        Array.isArray(prodData.products) &&
        prodData.products.some(
          (p) => p && typeof p.intensity === "string" && p.intensity.trim().length > 0
        );
      const fixHasIntensity = fixData.products.some(
        (p) => p && typeof p.intensity === "string" && p.intensity.trim().length > 0
      );
      if (prodHasIntensity && !fixHasIntensity) {
        issues.push(
          "Fixture products-data.js must project scentProfile.intensity onto products.intensity"
        );
      }
    }
    if (prodData.shop && fixData.shop) {
      const prodShopKeys = Object.keys(prodData.shop).sort();
      const fixShopKeys = Object.keys(fixData.shop).sort();
      if (JSON.stringify(prodShopKeys) !== JSON.stringify(fixShopKeys)) {
        issues.push(
          `shop key drift: production has [${prodShopKeys.join(", ")}] vs fixture [${fixShopKeys.join(", ")}]`
        );
      }
    }
  }

  if (prodGlossary && typeof prodGlossary === "object") {
    if (!fixGlossary || typeof fixGlossary !== "object") {
      issues.push("Fixture products-data.js must expose window.YL_INGREDIENT_GLOSSARY object");
    } else {
      const prodGlossaryKeys = Object.keys(prodGlossary).sort();
      const fixGlossaryKeys = Object.keys(fixGlossary).sort();
      if (JSON.stringify(prodGlossaryKeys) !== JSON.stringify(fixGlossaryKeys)) {
        issues.push(
          `YL_INGREDIENT_GLOSSARY key drift: production has [${prodGlossaryKeys.join(", ")}] vs fixture [${fixGlossaryKeys.join(", ")}]`
        );
      }
      if (!fixGlossary.items || Object.keys(fixGlossary.items).length === 0) {
        issues.push("Fixture YL_INGREDIENT_GLOSSARY.items must be non-empty");
      }
    }
  }

  return issues;
}

/**
 * Verify that `scripts/fixtures/catalog/products-details-data.js` preserves the
 * `window.YL_PRODUCT_DETAILS` contract of `assets/js/products-details-data.js`.
 * @param {string} fixtureSrc
 * @param {string} prodSrc
 * @return {!Array<string>}
 */
function checkProductsDetailsFixtureParity(fixtureSrc, prodSrc) {
  const issues = [];
  const assignRe = /\bwindow\.YL_PRODUCT_DETAILS\s*=/;
  if (!assignRe.test(prodSrc)) {
    issues.push(
      "Production assets/js/products-details-data.js does not assign window.YL_PRODUCT_DETAILS"
    );
  }
  if (!assignRe.test(fixtureSrc)) {
    issues.push(
      "Fixture scripts/fixtures/catalog/products-details-data.js must assign window.YL_PRODUCT_DETAILS"
    );
  }
  let fixData;
  try {
    evalWindowBundle(prodSrc, "YL_PRODUCT_DETAILS");
  } catch (err) {
    issues.push(`Production products-details-data.js failed to evaluate: ${err.message}`);
  }
  try {
    fixData = evalWindowBundle(fixtureSrc, "YL_PRODUCT_DETAILS");
  } catch (err) {
    issues.push(`Fixture products-details-data.js failed to evaluate: ${err.message}`);
  }
  if (fixData) {
    const ids = Object.keys(fixData);
    if (ids.length === 0) {
      issues.push("Fixture products-details-data.js must contain at least one product entry");
    }
    const allowedDetailKeys = new Set(["scentProfile", "storage", "pairsWith"]);
    for (const id of ids) {
      const entry = fixData[id];
      if (!entry || typeof entry !== "object") {
        issues.push(`Fixture products-details-data.js entry "${id}" must be an object`);
        continue;
      }
      for (const k of Object.keys(entry)) {
        if (!allowedDetailKeys.has(k)) {
          issues.push(`Fixture products-details-data.js entry "${id}" has unexpected key "${k}"`);
          break;
        }
      }
    }
  }
  return issues;
}

/**
 * Verify that `scripts/fixtures/catalog/content-data.js` preserves the
 * `window.YL_CONTENT` allowlisted runtime projection contract and keys of
 * `assets/js/content-data.js`.
 * @param {string} fixtureSrc
 * @param {string} prodSrc
 * @return {!Array<string>}
 */
function checkContentFixtureParity(fixtureSrc, prodSrc) {
  const issues = [];
  const assignRe = /\bwindow\.YL_CONTENT\s*=/;
  if (!assignRe.test(prodSrc)) {
    issues.push("Production assets/js/content-data.js does not assign window.YL_CONTENT");
  }
  if (!assignRe.test(fixtureSrc)) {
    issues.push("Fixture scripts/fixtures/catalog/content-data.js must assign window.YL_CONTENT");
  }

  let prodData;
  let fixData;
  try {
    prodData = evalWindowBundle(prodSrc, "YL_CONTENT");
  } catch (err) {
    issues.push(`Production content-data.js failed to evaluate: ${err.message}`);
  }
  try {
    fixData = evalWindowBundle(fixtureSrc, "YL_CONTENT");
  } catch (err) {
    issues.push(`Fixture content-data.js failed to evaluate: ${err.message}`);
  }

  if (prodData && fixData) {
    const prodKeys = Object.keys(prodData).sort();
    const fixKeys = Object.keys(fixData).sort();
    if (JSON.stringify(prodKeys) !== JSON.stringify(fixKeys)) {
      issues.push(
        `Top-level key drift: production has [${prodKeys.join(", ")}] vs fixture [${fixKeys.join(", ")}]`
      );
    }
    if (prodData.site && fixData.site) {
      const prodSiteKeys = Object.keys(prodData.site).sort();
      const fixSiteKeys = Object.keys(fixData.site).sort();
      if (JSON.stringify(prodSiteKeys) !== JSON.stringify(fixSiteKeys)) {
        issues.push(
          `site key drift: production has [${prodSiteKeys.join(", ")}] vs fixture [${fixSiteKeys.join(", ")}]`
        );
      }
    }
  }

  return issues;
}

/**
 * Verify that `scripts/fixtures/catalog/events-data.js` preserves the
 * `window.YL_EVENTS` contract (merged workshops, top-level keys) of
 * `assets/js/events-data.js`.
 * @param {string} fixtureSrc
 * @param {string} prodSrc
 * @return {!Array<string>}
 */
function checkEventsFixtureParity(fixtureSrc, prodSrc) {
  const issues = [];
  const assignRe = /\bwindow\.YL_EVENTS\s*=/;
  if (!assignRe.test(prodSrc)) {
    issues.push("Production assets/js/events-data.js does not assign window.YL_EVENTS");
  }
  if (!assignRe.test(fixtureSrc)) {
    issues.push("Fixture scripts/fixtures/catalog/events-data.js must assign window.YL_EVENTS");
  }

  let prodData;
  let fixData;
  try {
    prodData = evalWindowBundle(prodSrc, "YL_EVENTS");
  } catch (err) {
    issues.push(`Production events-data.js failed to evaluate: ${err.message}`);
  }
  try {
    fixData = evalWindowBundle(fixtureSrc, "YL_EVENTS");
  } catch (err) {
    issues.push(`Fixture events-data.js failed to evaluate: ${err.message}`);
  }

  if (prodData && fixData) {
    const prodKeys = Object.keys(prodData).sort();
    const fixKeys = Object.keys(fixData).sort();
    if (JSON.stringify(prodKeys) !== JSON.stringify(fixKeys)) {
      issues.push(
        `Top-level key drift: production has [${prodKeys.join(", ")}] vs fixture [${fixKeys.join(", ")}]`
      );
    }
    if (!Array.isArray(fixData.upcoming) || !Array.isArray(fixData.past)) {
      issues.push("Fixture events-data.js must expose upcoming and past arrays");
    }
    if (Object.hasOwn(fixData, "workshops")) {
      issues.push(
        "Fixture events-data.js must merge workshops into upcoming and omit top-level workshops"
      );
    }
    const { isPastWorkshopEvent } = require("./build-site-data.js");
    if (Array.isArray(fixData.past)) {
      for (const ev of fixData.past) {
        if (!isPastWorkshopEvent(ev)) {
          issues.push(
            `Fixture events-data.js past entry "${ev && ev.id}" is a non-workshop market and must be split into events-past-data.js`
          );
          break;
        }
      }
    }
  }

  return issues;
}

/**
 * Verify that `scripts/fixtures/catalog/events-past-data.js` preserves the
 * `window.YL_EVENTS_PAST` dedup-merge IIFE contract and `splitEventsForClient`
 * split parity with `events-data.js`.
 * @param {string} fixturePastSrc
 * @param {string} prodPastSrc
 * @param {string=} fixtureEventsSrc
 * @return {!Array<string>}
 */
function checkEventsPastFixtureParity(fixturePastSrc, prodPastSrc, fixtureEventsSrc) {
  const issues = [];
  const iifeRe = /\(\s*function\s*\(\s*list\s*\)\s*\{/;
  if (!iifeRe.test(prodPastSrc)) {
    issues.push("Production assets/js/events-past-data.js does not use the past-events merge IIFE");
  }
  if (!iifeRe.test(fixturePastSrc)) {
    issues.push(
      "Fixture scripts/fixtures/catalog/events-past-data.js must wrap window.YL_EVENTS_PAST in the merge IIFE"
    );
  }
  if (!/\bwindow\.YL_EVENTS_PAST\s*=/.test(fixturePastSrc)) {
    issues.push("Fixture events-past-data.js must assign window.YL_EVENTS_PAST");
  }

  let fixPast;
  try {
    evalWindowBundle(prodPastSrc, "YL_EVENTS_PAST");
  } catch (err) {
    issues.push(`Production events-past-data.js failed to evaluate: ${err.message}`);
  }
  try {
    const win = {};
    const ctx = vm.createContext({ window: win });
    if (fixtureEventsSrc) {
      vm.runInContext(fixtureEventsSrc, ctx);
    }
    const beforePastCount =
      win.YL_EVENTS && Array.isArray(win.YL_EVENTS.past) ? win.YL_EVENTS.past.length : 0;
    vm.runInContext(fixturePastSrc, ctx);
    fixPast = structuredClone(win.YL_EVENTS_PAST);
    const afterFirstMerge =
      win.YL_EVENTS && Array.isArray(win.YL_EVENTS.past) ? win.YL_EVENTS.past.length : 0;
    if (!Array.isArray(fixPast) || fixPast.length === 0) {
      issues.push(
        "Fixture events-past-data.js must expose a non-empty window.YL_EVENTS_PAST array"
      );
    } else {
      if (afterFirstMerge !== beforePastCount + fixPast.length) {
        issues.push(
          `Fixture events-past-data.js did not merge archived markets into window.YL_EVENTS.past cleanly (expected ${beforePastCount + fixPast.length}, got ${afterFirstMerge})`
        );
      }
      // Second execution must not add duplicates
      vm.runInContext(fixturePastSrc, ctx);
      const afterSecondMerge =
        win.YL_EVENTS && Array.isArray(win.YL_EVENTS.past) ? win.YL_EVENTS.past.length : 0;
      if (afterSecondMerge !== afterFirstMerge) {
        issues.push("Fixture events-past-data.js merge IIFE must deduplicate on repeated load");
      }
      const { isPastWorkshopEvent } = require("./build-site-data.js");
      for (const ev of fixPast) {
        if (isPastWorkshopEvent(ev)) {
          issues.push(
            `Fixture events-past-data.js entry "${ev && ev.id}" is a past workshop and belongs in events-data.js`
          );
          break;
        }
      }
    }
  } catch (err) {
    issues.push(`Fixture events-past-data.js failed to evaluate: ${err.message}`);
  }

  return issues;
}

/**
 * Verify that `scripts/fixtures/catalog/site-reviews-data.js` preserves the
 * `window.YL_SITE_REVIEWS` array contract of `assets/js/site-reviews-data.js`.
 * @param {string} fixtureSrc
 * @param {string} prodSrc
 * @return {!Array<string>}
 */
function checkSiteReviewsFixtureParity(fixtureSrc, prodSrc) {
  const issues = [];
  const assignRe = /\bwindow\.YL_SITE_REVIEWS\s*=/;
  if (!assignRe.test(prodSrc)) {
    issues.push("Production assets/js/site-reviews-data.js does not assign window.YL_SITE_REVIEWS");
  }
  if (!assignRe.test(fixtureSrc)) {
    issues.push(
      "Fixture scripts/fixtures/catalog/site-reviews-data.js must assign window.YL_SITE_REVIEWS"
    );
  }
  let prodData;
  let fixData;
  try {
    prodData = evalWindowBundle(prodSrc, "YL_SITE_REVIEWS");
  } catch (err) {
    issues.push(`Production site-reviews-data.js failed to evaluate: ${err.message}`);
  }
  try {
    fixData = evalWindowBundle(fixtureSrc, "YL_SITE_REVIEWS");
  } catch (err) {
    issues.push(`Fixture site-reviews-data.js failed to evaluate: ${err.message}`);
  }
  if (prodData !== undefined && !Array.isArray(prodData)) {
    issues.push("Production site-reviews-data.js must evaluate to an array");
  }
  if (!Array.isArray(fixData) || fixData.length === 0) {
    issues.push("Fixture site-reviews-data.js must evaluate to a non-empty array");
  }
  return issues;
}

/**
 * Verify that `scripts/fixtures/catalog/quiz-data.js` preserves the
 * `window.YL_CONTENT.quiz` runtime projection contract of `assets/js/quiz-data.js`.
 * @param {string} fixtureSrc
 * @param {string} prodSrc
 * @return {!Array<string>}
 */
function checkQuizFixtureParity(fixtureSrc, prodSrc) {
  const issues = [];
  const assignRe =
    /\(\s*window\.YL_CONTENT\s*=\s*window\.YL_CONTENT\s*\|\|\s*\{\s*\}\s*\)\.quiz\s*=/;
  if (!assignRe.test(prodSrc)) {
    issues.push("Production assets/js/quiz-data.js does not attach window.YL_CONTENT.quiz");
  }
  if (!assignRe.test(fixtureSrc)) {
    issues.push("Fixture scripts/fixtures/catalog/quiz-data.js must attach window.YL_CONTENT.quiz");
  }
  let prodContent;
  let fixContent;
  try {
    prodContent = evalWindowBundle(prodSrc, "YL_CONTENT");
  } catch (err) {
    issues.push(`Production quiz-data.js failed to evaluate: ${err.message}`);
  }
  try {
    fixContent = evalWindowBundle(fixtureSrc, "YL_CONTENT");
  } catch (err) {
    issues.push(`Fixture quiz-data.js failed to evaluate: ${err.message}`);
  }
  const prodQuiz = prodContent && prodContent.quiz;
  const fixQuiz = fixContent && fixContent.quiz;
  if (prodQuiz && fixQuiz) {
    const prodKeys = Object.keys(prodQuiz).sort();
    const fixKeys = Object.keys(fixQuiz).sort();
    if (JSON.stringify(prodKeys) !== JSON.stringify(fixKeys)) {
      issues.push(
        `quiz key drift: production has [${prodKeys.join(", ")}] vs fixture [${fixKeys.join(", ")}]`
      );
    }
    if (!Array.isArray(fixQuiz.questions) || fixQuiz.questions.length === 0) {
      issues.push("Fixture quiz-data.js must contain a non-empty questions array");
    }
  } else if (!fixQuiz) {
    issues.push("Fixture quiz-data.js failed to populate window.YL_CONTENT.quiz");
  }
  return issues;
}

/**
 * Verify that `scripts/fixtures/catalog/journal-data.js` preserves the
 * `window.YL_JOURNAL` contract and top-level keys of `assets/js/journal-data.js`.
 * @param {string} fixtureSrc
 * @param {string} prodSrc
 * @return {!Array<string>}
 */
function checkJournalFixtureParity(fixtureSrc, prodSrc) {
  const issues = [];
  const assignRe = /\bwindow\.YL_JOURNAL\s*=/;
  if (!assignRe.test(prodSrc)) {
    issues.push("Production assets/js/journal-data.js does not assign window.YL_JOURNAL");
  }
  if (!assignRe.test(fixtureSrc)) {
    issues.push("Fixture scripts/fixtures/catalog/journal-data.js must assign window.YL_JOURNAL");
  }
  let prodData;
  let fixData;
  try {
    prodData = evalWindowBundle(prodSrc, "YL_JOURNAL");
  } catch (err) {
    issues.push(`Production journal-data.js failed to evaluate: ${err.message}`);
  }
  try {
    fixData = evalWindowBundle(fixtureSrc, "YL_JOURNAL");
  } catch (err) {
    issues.push(`Fixture journal-data.js failed to evaluate: ${err.message}`);
  }
  if (prodData && fixData) {
    const prodKeys = Object.keys(prodData).sort();
    const fixKeys = Object.keys(fixData).sort();
    if (JSON.stringify(prodKeys) !== JSON.stringify(fixKeys)) {
      issues.push(
        `Top-level key drift: production has [${prodKeys.join(", ")}] vs fixture [${fixKeys.join(", ")}]`
      );
    }
    if (!Array.isArray(fixData.posts)) {
      issues.push("Fixture journal-data.js must expose a posts array");
    }
  }
  return issues;
}

/**
 * Verify that `scripts/fixtures/catalog/social-feed-data.js` preserves the
 * `window.YL_SOCIAL_FEED` contract and top-level keys of `assets/js/social-feed-data.js`.
 * @param {string} fixtureSrc
 * @param {string} prodSrc
 * @return {!Array<string>}
 */
function checkSocialFeedFixtureParity(fixtureSrc, prodSrc) {
  const issues = [];
  const assignRe = /\bwindow\.YL_SOCIAL_FEED\s*=/;
  if (!assignRe.test(prodSrc)) {
    issues.push("Production assets/js/social-feed-data.js does not assign window.YL_SOCIAL_FEED");
  }
  if (!assignRe.test(fixtureSrc)) {
    issues.push(
      "Fixture scripts/fixtures/catalog/social-feed-data.js must assign window.YL_SOCIAL_FEED"
    );
  }
  let prodData;
  let fixData;
  try {
    prodData = evalWindowBundle(prodSrc, "YL_SOCIAL_FEED");
  } catch (err) {
    issues.push(`Production social-feed-data.js failed to evaluate: ${err.message}`);
  }
  try {
    fixData = evalWindowBundle(fixtureSrc, "YL_SOCIAL_FEED");
  } catch (err) {
    issues.push(`Fixture social-feed-data.js failed to evaluate: ${err.message}`);
  }
  if (prodData && fixData) {
    const prodKeys = Object.keys(prodData).sort();
    const fixKeys = Object.keys(fixData).sort();
    if (JSON.stringify(prodKeys) !== JSON.stringify(fixKeys)) {
      issues.push(
        `Top-level key drift: production has [${prodKeys.join(", ")}] vs fixture [${fixKeys.join(", ")}]`
      );
    }
    if (!Array.isArray(fixData.posts) || fixData.posts.length === 0) {
      issues.push("Fixture social-feed-data.js must contain a non-empty posts array");
    }
  }
  return issues;
}

/**
 * Collect all deep dot/array schema keys present in a JSON value.
 * @param {*} obj
 * @param {string=} prefix
 * @return {!Set<string>}
 */
function collectDeepSchemaKeys(obj, prefix = "") {
  const out = new Set();
  if (!obj || typeof obj !== "object") return out;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        for (const k of collectDeepSchemaKeys(item, `${prefix}[]`)) out.add(k);
      }
    }
    return out;
  }
  for (const [k, v] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${k}` : k;
    out.add(p);
    if (v && typeof v === "object") {
      for (const sub of collectDeepSchemaKeys(v, p)) out.add(sub);
    }
  }
  return out;
}

/**
 * Check whether a schema key is permitted by an optional CMS allowlist
 * (exact match or wildcard prefix like `optionStock.*` / `products[].optionStock.*`).
 * @param {string} key
 * @param {!Set<string>=} allowedKeys
 * @return {boolean}
 */
function isAllowedOptionalSchemaKey(key, allowedKeys) {
  if (!allowedKeys || allowedKeys.size === 0) return false;
  if (allowedKeys.has(key)) return true;
  for (const pattern of allowedKeys) {
    if (pattern.endsWith(".*") && key.startsWith(pattern.slice(0, -1))) return true;
  }
  return false;
}

/**
 * Verify that a fixture JSON document covers every deep schema key present in
 * its live counterpart, skipping optional fields explicitly declared in
 * `admin/config.yml` when `allowedOptionalKeys` is provided so owner CMS saves
 * using optional fields never block `cms-publish.yml`.
 * @param {!Object} liveObj
 * @param {!Object} fixtureObj
 * @param {string} filename
 * @param {!Set<string>=} allowedOptionalKeys
 * @return {!Array<string>}
 */
function checkFixtureJsonSchemaParity(liveObj, fixtureObj, filename, allowedOptionalKeys) {
  const liveKeys = collectDeepSchemaKeys(liveObj);
  const fixKeys = collectDeepSchemaKeys(fixtureObj);
  const missing = [...liveKeys]
    .filter((k) => !fixKeys.has(k) && !isAllowedOptionalSchemaKey(k, allowedOptionalKeys))
    .sort();
  return missing.map((k) => `${filename}: missing live schema key "${k}"`);
}

/**
 * Walk a Sveltia CMS `fields` list and collect every optional (`required: false`)
 * deep schema path matching `collectDeepSchemaKeys()` notation, propagating
 * optionality from any `required: false` parent object or list field to its
 * nested descendants. Fields with `required: true` or omitted `required`
 * (Sveltia CMS's default) are excluded unless nested under an optional parent.
 * @param {!Array<!Object>} fields
 * @param {string=} prefix
 * @param {!Set<string>=} out
 * @param {boolean=} parentOptional
 * @return {!Set<string>}
 */
function collectCmsConfigFieldKeys(fields, prefix = "", out = new Set(), parentOptional = false) {
  if (!Array.isArray(fields)) return out;
  for (const field of fields) {
    if (!field || typeof field !== "object" || typeof field.name !== "string") continue;
    const name = field.name.trim();
    if (!name) continue;
    const keyPath = prefix ? `${prefix}.${name}` : name;
    const isOptional = parentOptional || field.required === false;
    if (isOptional) out.add(keyPath);
    const widget = String(field.widget || "").toLowerCase();
    if (widget === "list") {
      if (Array.isArray(field.fields)) {
        collectCmsConfigFieldKeys(field.fields, `${keyPath}[]`, out, isOptional);
      }
      if (field.field && typeof field.field === "object" && Array.isArray(field.field.fields)) {
        const subOptional = isOptional || field.field.required === false;
        collectCmsConfigFieldKeys(field.field.fields, `${keyPath}[]`, out, subOptional);
      }
      if (Array.isArray(field.types)) {
        if (isOptional) out.add(`${keyPath}[].type`);
        for (const t of field.types) {
          if (t && Array.isArray(t.fields)) {
            const typeOptional = isOptional || t.required === false;
            collectCmsConfigFieldKeys(t.fields, `${keyPath}[]`, out, typeOptional);
          }
        }
      }
    } else if (Array.isArray(field.fields)) {
      collectCmsConfigFieldKeys(field.fields, keyPath, out, isOptional);
    }
  }
  return out;
}

/**
 * Build a map of filename/folder-glob -> Set of optional CMS field paths declared
 * in `admin/config.yml` (plus derived `products.json` compiled fields).
 * @param {string|!Object=} configOrPath
 * @return {!Map<string, !Set<string>>}
 */
function parseCmsAllowedSchemaKeys(configOrPath = path.join(ROOT_DIR, "admin", "config.yml")) {
  const config =
    typeof configOrPath === "string"
      ? yaml.load(fs.readFileSync(configOrPath, "utf8"))
      : configOrPath;
  const byTarget = new Map();
  const DATA_PREFIX = "assets/data/";
  const addKeys = (target, keys) => {
    if (!byTarget.has(target)) byTarget.set(target, new Set());
    const set = byTarget.get(target);
    for (const k of keys) set.add(k);
  };
  const recordEntry = (entry) => {
    if (!entry || typeof entry !== "object" || entry.divider || typeof entry.file !== "string") {
      return;
    }
    const normalized = normalizeCmsPath(entry.file);
    if (!normalized.startsWith(DATA_PREFIX) || !normalized.endsWith(".json")) return;
    const rel = normalized.slice(DATA_PREFIX.length);
    if (!rel || rel.includes("/")) return;
    addKeys(rel, collectCmsConfigFieldKeys(entry.fields));
  };
  if (config && Array.isArray(config.singletons)) {
    for (const entry of config.singletons) recordEntry(entry);
  }
  if (config && Array.isArray(config.collections)) {
    for (const col of config.collections) {
      if (!col || typeof col !== "object" || col.divider) continue;
      if (typeof col.folder === "string") {
        const normalized = normalizeCmsPath(col.folder);
        if (normalized.startsWith(DATA_PREFIX)) {
          const subdir = normalized.slice(DATA_PREFIX.length);
          if (subdir && !subdir.includes("/")) {
            const keys = collectCmsConfigFieldKeys(col.fields);
            if (subdir === "products") {
              keys.add("optionStock");
              keys.add("optionStock.*");
            }
            addKeys(`${subdir}/*.json`, keys);
          }
        }
      }
      if (Array.isArray(col.files)) {
        for (const fileEntry of col.files) recordEntry(fileEntry);
      }
    }
  }
  // Compiled `products.json` unions `catalog-config.json` with `products/*.json`.
  const compiledProductKeys = new Set(byTarget.get("catalog-config.json") || []);
  for (const k of byTarget.get("products/*.json") || []) {
    compiledProductKeys.add(`products[].${k}`);
  }
  compiledProductKeys.add("products[].optionStock");
  compiledProductKeys.add("products[].optionStock.*");
  compiledProductKeys.add("products[].originalPrice");
  byTarget.set("products.json", compiledProductKeys);
  return byTarget;
}

/**
 * Normalize a relative CMS path from `admin/config.yml` by converting backslashes
 * and stripping leading `./` or `/` and trailing `/`.
 * @param {string} rawPath
 * @return {string}
 */
function normalizeCmsPath(rawPath) {
  return String(rawPath || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/|\/)+/, "")
    .replace(/\/+$/, "");
}

/**
 * Parse CMS-managed JSON singleton files and folder collections under `assets/data/`
 * from `admin/config.yml` (or a parsed config object). Ignores dividers, non-JSON
 * entries, and paths outside `assets/data/`.
 * @param {string|!Object=} configOrPath
 * @return {{ singletonFiles: !Array<string>, folderSubdirs: !Array<string> }}
 */
function parseCmsDataManifest(configOrPath = path.join(ROOT_DIR, "admin", "config.yml")) {
  const config =
    typeof configOrPath === "string"
      ? yaml.load(fs.readFileSync(configOrPath, "utf8"))
      : configOrPath;
  const singletonFiles = new Set();
  const folderSubdirs = new Set();
  const DATA_PREFIX = "assets/data/";

  function maybeRecordFileEntry(entry) {
    if (!entry || typeof entry !== "object" || entry.divider || typeof entry.file !== "string") {
      return;
    }
    if (entry.format && String(entry.format).toLowerCase() !== "json") return;
    const normalized = normalizeCmsPath(entry.file);
    if (!normalized.startsWith(DATA_PREFIX) || !normalized.endsWith(".json")) return;
    const rel = normalized.slice(DATA_PREFIX.length);
    if (!rel || rel.includes("/")) return;
    singletonFiles.add(rel);
  }

  if (config && Array.isArray(config.singletons)) {
    for (const entry of config.singletons) {
      maybeRecordFileEntry(entry);
    }
  }

  if (config && Array.isArray(config.collections)) {
    for (const col of config.collections) {
      if (!col || typeof col !== "object" || col.divider) continue;
      if (typeof col.folder === "string") {
        const format = String(col.format || "").toLowerCase();
        const ext = String(col.extension || "").toLowerCase();
        const isJson = format === "json" || (!format && ext === "json");
        if (isJson) {
          const normalized = normalizeCmsPath(col.folder);
          if (normalized.startsWith(DATA_PREFIX)) {
            const subdir = normalized.slice(DATA_PREFIX.length);
            if (subdir && !subdir.includes("/")) {
              folderSubdirs.add(subdir);
            }
          }
        }
      }
      if (Array.isArray(col.files)) {
        for (const fileEntry of col.files) {
          maybeRecordFileEntry(fileEntry);
        }
      }
    }
  }

  return {
    singletonFiles: Array.from(singletonFiles).sort(),
    folderSubdirs: Array.from(folderSubdirs).sort()
  };
}

/**
 * Merge a list of JSON objects from a folder collection into a single union object
 * that preserves every deep schema key (including nested object and array-element keys).
 * @param {!Array<!Object>} objects
 * @return {!Object}
 */
function mergeJsonSchemaUnion(objects) {
  function mergeValues(target, source) {
    if (source === undefined) return target;
    if (target === undefined) {
      return source && typeof source === "object" ? structuredClone(source) : source;
    }
    if (Array.isArray(target) && Array.isArray(source)) {
      return target.concat(structuredClone(source));
    }
    if (Array.isArray(source)) return structuredClone(source);
    if (Array.isArray(target)) return target;

    const targetIsObj = Boolean(target && typeof target === "object");
    const sourceIsObj = Boolean(source && typeof source === "object");
    if (targetIsObj && sourceIsObj) {
      const merged = Object.assign({}, target);
      for (const [k, v] of Object.entries(source)) {
        merged[k] = mergeValues(merged[k], v);
      }
      return merged;
    }
    if (sourceIsObj) return structuredClone(source);
    return target;
  }

  let acc = {};
  for (const obj of objects) {
    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
      acc = mergeValues(acc, obj);
    }
  }
  return acc;
}

/**
 * Read every `*.json` file in a folder collection directory and merge them into
 * a single schema-union object for `checkFixtureJsonSchemaParity`.
 * @param {string} dirPath
 * @return {!Object}
 */
function loadFolderJsonSchemaUnion(dirPath) {
  const files = fs
    .readdirSync(dirPath)
    .filter((f) => f.endsWith(".json"))
    .sort();
  const objects = files.map((f) => JSON.parse(fs.readFileSync(path.join(dirPath, f), "utf8")));
  return mergeJsonSchemaUnion(objects);
}

/**
 * Verify that every CMS JSON singleton and folder collection declared in
 * `admin/config.yml` is covered by `LIVE_DATA_FILES`, `LIVE_DATA_SUBDIRS`,
 * `FIXTURE_OVERLAY_ROUTES`, `SCHEMA_PARITY_FILES`, `SCHEMA_PARITY_FOLDERS`,
 * and on-disk fixture files under `scripts/fixtures/catalog/`.
 * @param {{
 *   manifest: { singletonFiles: !Array<string>, folderSubdirs: !Array<string> },
 *   liveDataFiles: !Array<string>,
 *   liveDataSubdirs: !Array<string>,
 *   overlayRoutes: !Object<string, string>,
 *   schemaFiles: !Array<string>,
 *   schemaFolders: !Array<string>,
 *   fixtureDir: string,
 *   resolveFixtureOverlayFile?: function(string): ?string
 * }} opts
 * @return {!Array<string>}
 */
function checkCmsManifestCoverage({
  manifest,
  liveDataFiles,
  liveDataSubdirs,
  overlayRoutes,
  schemaFiles,
  schemaFolders,
  fixtureDir,
  resolveFixtureOverlayFile
}) {
  const issues = [];
  const liveFileSet = new Set(liveDataFiles);
  const liveSubdirSet = new Set(liveDataSubdirs);
  const schemaFileSet = new Set(schemaFiles);
  const schemaFolderSet = new Set(schemaFolders);

  for (const file of manifest.singletonFiles) {
    if (!liveFileSet.has(file)) {
      issues.push(
        `LIVE_DATA_FILES omits CMS singleton "${file}" declared in admin/config.yml (assets/data/${file})`
      );
    }
    const route = `/assets/data/${file}`;
    if (!Object.hasOwn(overlayRoutes, route)) {
      issues.push(
        `FIXTURE_OVERLAY_ROUTES omits CMS singleton route "${route}" declared in admin/config.yml`
      );
    } else {
      const mapped = overlayRoutes[route];
      const fixturePath = path.join(fixtureDir, mapped);
      if (!fs.existsSync(fixturePath)) {
        issues.push(
          `FIXTURE_OVERLAY_ROUTES maps "${route}" to missing fixture scripts/fixtures/catalog/${mapped}`
        );
      }
    }
    if (!schemaFileSet.has(file)) {
      issues.push(`SCHEMA_PARITY_FILES omits CMS singleton "${file}" declared in admin/config.yml`);
    }
  }

  for (const subdir of manifest.folderSubdirs) {
    if (!liveSubdirSet.has(subdir)) {
      issues.push(
        `LIVE_DATA_SUBDIRS omits CMS folder collection "${subdir}" declared in admin/config.yml (assets/data/${subdir})`
      );
    }
    if (!schemaFolderSet.has(subdir)) {
      issues.push(
        `SCHEMA_PARITY_FOLDERS omits CMS folder collection "${subdir}" declared in admin/config.yml`
      );
    }
    const subdirFixturePath = path.join(fixtureDir, subdir);
    if (!fs.existsSync(subdirFixturePath) || !fs.statSync(subdirFixturePath).isDirectory()) {
      issues.push(
        `Missing fixture directory scripts/fixtures/catalog/${subdir}/ for CMS folder collection`
      );
      continue;
    }
    const sampleFiles = fs
      .readdirSync(subdirFixturePath)
      .filter((f) => f.endsWith(".json"))
      .sort();
    if (sampleFiles.length === 0) {
      issues.push(
        `Fixture directory scripts/fixtures/catalog/${subdir}/ must contain at least one .json fixture`
      );
    } else if (typeof resolveFixtureOverlayFile === "function") {
      const sampleRoute = `/assets/data/${subdir}/${sampleFiles[0]}`;
      if (!resolveFixtureOverlayFile(sampleRoute)) {
        issues.push(
          `resolveFixtureOverlayFile() does not overlay CMS folder collection route "${sampleRoute}"`
        );
      }
    }
  }

  return issues;
}

/**
 * Verify that `FIXTURE_OVERLAY_ROUTES` maps every storefront `assets/js/*-data.js`
 * bundle (excluding `locales-data.js`) and that each mapped file exists on disk.
 * @param {!Object<string, string>} overlayRoutes
 * @param {string} assetsJsDir
 * @param {string} fixtureDir
 * @return {!Array<string>}
 */
function checkFixtureOverlayRoutesCompleteness(overlayRoutes, assetsJsDir, fixtureDir) {
  const issues = [];
  const excluded = new Set(["locales-data.js"]);
  const liveBundles = fs
    .readdirSync(assetsJsDir)
    .filter((f) => f.endsWith("-data.js") && !excluded.has(f))
    .sort();
  for (const bundle of liveBundles) {
    const route = `/assets/js/${bundle}`;
    if (!Object.hasOwn(overlayRoutes, route)) {
      issues.push(`FIXTURE_OVERLAY_ROUTES is missing route "${route}"`);
      continue;
    }
    const mappedFile = overlayRoutes[route];
    const fixturePath = path.join(fixtureDir, mappedFile);
    if (!fs.existsSync(fixturePath)) {
      issues.push(
        `FIXTURE_OVERLAY_ROUTES maps "${route}" to missing file scripts/fixtures/catalog/${mappedFile}`
      );
    }
  }
  if (Object.hasOwn(overlayRoutes, "/assets/js/locales-data.js")) {
    issues.push("FIXTURE_OVERLAY_ROUTES must exclude /assets/js/locales-data.js");
  }
  return issues;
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

  test("flags live count and toggle pins with non-standard variable names (CATALOG, live, CONTENT, liveReviews)", () => {
    const sample = `
      const CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
      const live = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/events.json"), "utf8"));
      const CONTENT = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8"));
      const liveReviews = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/site-reviews.json"), "utf8"));
      assert.ok(CATALOG.products.length >= 20);
      assert.ok(live.upcoming.length > 0);
      assert.strictEqual(CONTENT.site.enableLoyaltyPoints, true);
      assert.ok(liveReviews.length >= 5);
    `;
    const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-nonstandard-vars.test.js");
    assert(
      hits.some((h) => h.rule === "live-product-count-pin"),
      `Expected live-product-count-pin for CATALOG, got: ${JSON.stringify(hits)}`
    );
    assert(
      hits.some((h) => h.rule === "live-events-nonempty-pin"),
      `Expected live-events-nonempty-pin for live, got: ${JSON.stringify(hits)}`
    );
    assert(
      hits.some((h) => h.rule === "live-loyalty-active-pin"),
      `Expected live-loyalty-active-pin for CONTENT, got: ${JSON.stringify(hits)}`
    );
    assert(
      hits.some((h) => h.rule === "live-reviews-count-pin"),
      `Expected live-reviews-count-pin for liveReviews, got: ${JSON.stringify(hits)}`
    );
  });

  test("flags named per-product and per-journal live file reads", () => {
    const sample = `
      const gc = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products/yallternative-gift-card.json"), "utf8"));
      const post = JSON.parse(fs.readFileSync(path.join(ROOT, "assets", "data", "journal", "magnesium-salve-benefits.json"), "utf8"));
    `;
    const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-named-cms.test.js");
    const namedHits = hits.filter((h) => h.rule === "live-named-cms-file-read");
    assert.strictEqual(
      namedHits.length,
      2,
      `Expected 2 live-named-cms-file-read violations, got: ${JSON.stringify(hits)}`
    );
  });

  test("detects reads of site-reviews.json, social-feed.json, per-product/journal dirs, and assets/js/*-data.js", () => {
    const sample = `
      const r = fs.readFileSync(path.join(ROOT, "assets/data/site-reviews.json"), "utf8");
      const s = fs.readFileSync(path.join(ROOT, "assets/data/social-feed.json"), "utf8");
      const p = fs.readdirSync(path.join(ROOT, "assets/data/products"));
      const j = fs.readdirSync(path.join(ROOT, "assets/data/journal"));
      require(path.join(ROOT, "assets", "js", "search-data.js"));
    `;
    const reads = detectLiveDataReads(sample);
    for (const expected of [
      "site-reviews.json",
      "social-feed.json",
      "products/*.json",
      "journal/*.json",
      "assets/js/*-data.js",
      "assets/js/search-data.js"
    ]) {
      assert(reads.has(expected), `Expected detectLiveDataReads to include ${expected}`);
    }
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

  test("detects variable-assigned live paths and flags snapshot pins through them", () => {
    const sample = `
      const p = path.join(ROOT, "assets/data/products.json");
      const data = JSON.parse(fs.readFileSync(p, "utf8"));
      assert.strictEqual(data.products.length === 22, true);
    `;
    const reads = detectLiveDataReads(sample);
    assert(
      reads.has("products.json"),
      `Expected detectLiveDataReads to detect variable-assigned products.json, got: ${JSON.stringify(Array.from(reads))}`
    );
    const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-var-path.test.js");
    assert(
      hits.some((h) => h.rule === "live-product-count-pin"),
      `Expected live-product-count-pin through variable-assigned path, got: ${JSON.stringify(hits)}`
    );
  });

  test("detects array-table live paths (MOCK_REPO_FILES) and flags named CMS reads in browser suites", () => {
    const sample = `
      const MOCK_REPO_FILES = [
        "assets/data/products/cleansing-spray.json",
        "assets/data/journal/magnesium-salve-benefits.json",
        "assets/data/catalog-config.json"
      ];
      function buildMockTree() {
        return MOCK_REPO_FILES.map((relPath) => fs.readFileSync(path.join(ROOT_DIR, relPath)));
      }
    `;
    const reads = detectLiveDataReads(sample);
    for (const expected of ["products/*.json", "journal/*.json", "catalog-config.json"]) {
      assert(
        reads.has(expected),
        `Expected detectLiveDataReads to detect ${expected} from MOCK_REPO_FILES, got: ${JSON.stringify(Array.from(reads))}`
      );
    }
    const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-cms.browser.test.js");
    const namedHits = hits.filter((h) => h.rule === "live-named-cms-file-read");
    assert.strictEqual(
      namedHits.length,
      2,
      `Expected 2 live-named-cms-file-read violations for MOCK_REPO_FILES, got: ${JSON.stringify(hits)}`
    );
  });

  test("excludes fixture-mapped array tables, temp directories, and URL matchers from indirect detection", () => {
    const sample = `
      const MOCK_REPO_FILES = [
        {
          repoPath: "assets/data/products/cleansing-spray.json",
          fixturePath: "scripts/fixtures/catalog/products/cleansing-spray.json"
        },
        {
          repoPath: "assets/data/content.json",
          fixturePath: "scripts/fixtures/catalog/content.json"
        }
      ];
      const tmpProductsPath = path.join(tmpRoot, "assets", "data", "products.json");
      function handleReq(ctx) {
        if (ctx.pathname === "/assets/data/events.json") return false;
        return fs.readFileSync(path.join(ROOT_DIR, MOCK_REPO_FILES[0].fixturePath), "utf8");
      }
    `;
    const reads = detectLiveDataReads(sample);
    assert.strictEqual(
      reads.size,
      0,
      `Expected 0 live reads for fixture-mapped table, temp dir, and URL matcher, got: ${JSON.stringify(Array.from(reads))}`
    );
    const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-safe.browser.test.js");
    assert.strictEqual(
      hits.length,
      0,
      `Expected 0 violations for fixture-mapped browser suite, got: ${JSON.stringify(hits)}`
    );
  });

  test("detects products.json in scripts/pdp-merchandising.test.js via productsJsonPath variable", () => {
    const pdpSrc = stripJsComments(
      fs.readFileSync(path.join(SCRIPTS_DIR, "pdp-merchandising.test.js"), "utf8")
    );
    const reads = detectLiveDataReads(pdpSrc);
    assert(
      reads.has("products.json"),
      `Expected detectLiveDataReads to detect products.json in pdp-merchandising.test.js, got: ${JSON.stringify(Array.from(reads))}`
    );
  });

  test("migrated CMS browser suites read zero live files from assets/data/", () => {
    for (const suite of [
      "cms-editor-mobile-usability-editor.browser.test.js",
      "cms-editor-mobile-usability-overlays.browser.test.js",
      "lib/cms-editor-mobile-usability-helpers.js",
      "cms-new-entry-unsaved-guard.browser.test.js"
    ]) {
      const src = stripJsComments(fs.readFileSync(path.join(SCRIPTS_DIR, suite), "utf8"));
      const reads = detectLiveDataReads(src);
      assert.strictEqual(
        reads.size,
        0,
        `Expected scripts/${suite} to have 0 live assets/data/ reads, got: ${JSON.stringify(Array.from(reads))}`
      );
    }
  });

  test("sibling fixtures/catalog string does not mask a live assets/data/ read", () => {
    const sample = `
      const note = "scripts/fixtures/catalog/products.json";
      const liveCatalog = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
      const MOCK = [{ note: "fixtures/catalog", file: "assets/data/content.json" }];
      assert.strictEqual(liveCatalog.products.length === 22, true);
    `;
    const reads = detectLiveDataReads(sample);
    assert(
      reads.has("products.json") && reads.has("content.json"),
      `Expected sibling fixtures/catalog string not to mask live reads, got: ${JSON.stringify(Array.from(reads))}`
    );
    const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-mask.test.js");
    assert(
      hits.some((h) => h.rule === "live-product-count-pin"),
      `Expected live-product-count-pin despite sibling fixtures/catalog string, got: ${JSON.stringify(hits)}`
    );
  });

  test("enforces BROWSER_LIVE_AUDIT_ALLOWLIST for unallowlisted browser suites reading live data", () => {
    const sample = `
      const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
    `;
    const violation = checkBrowserLiveReadAllowlist("synthetic-unlisted.browser.test.js", sample);
    assert(
      violation && violation.reads.includes("products.json"),
      `Expected unallowlisted browser suite live read to fail, got: ${JSON.stringify(violation)}`
    );
    const allowed = checkBrowserLiveReadAllowlist("shop-pdp-live-audit.browser.test.js", sample);
    assert.strictEqual(allowed, null, "Allowlisted browser suite should pass allowlist check");
  });

  test("flags search fixture shape drift when fixture uses a retired static object literal", () => {
    const prodSearchSrc = fs.readFileSync(path.join(ROOT_DIR, "assets/js/search-data.js"), "utf8");
    const staleFixtureSrc = `
      window.YL_SEARCH_INDEX = {
        version: "2026.09.04",
        products: [{ id: "tank-top" }],
        journal: [],
        events: [{ id: "ev-1" }],
        faq: [],
        synonyms: {},
        medicalQueryTerms: []
      };
    `;
    const driftIssues = checkSearchFixtureParity(staleFixtureSrc, prodSearchSrc);
    assert(
      driftIssues.length >= 3,
      `Expected multiple parity drift issues for stale static fixture, got: ${JSON.stringify(driftIssues)}`
    );
  });

  test("strips comments after regex literals with unmatched quotes and inside template expressions", () => {
    const sample = [
      "const re = /can(?:'t|not)\\/\\/comment/i;",
      "// const catalog = fs.readFileSync(path.join(ROOT, 'assets/data/products.json'), 'utf8');",
      "const msg = `status: ${/* fs.readFileSync(path.join(ROOT, 'assets/data/events.json'), 'utf8') */ 'ok'}`;",
      "/* assert.strictEqual(catalog.products.length, 22); */"
    ].join("\n");
    const violation = checkBrowserLiveReadAllowlist("synthetic-regex-tpl.browser.test.js", sample);
    assert.strictEqual(
      violation,
      null,
      `Commented-out live reads after regex literal or inside template expression must be ignored, got: ${JSON.stringify(violation)}`
    );
    const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-regex-tpl.test.js");
    assert.strictEqual(
      hits.length,
      0,
      `Commented-out snapshot pins after regex literal or inside template expression must be ignored, got: ${JSON.stringify(hits)}`
    );
  });

  test("flags zero-disk-read browser suite serving repo root with hardcoded PDP routes, prices, bundle IDs, and counts", () => {
    const sample = `
      const { createStaticServer } = require("./serve.js");
      const server = createStaticServer(ROOT);
      await page.goto(base + "/products/frankincense-salve.html");
      check("3 bundles", pdpState.cards.length === 3);
      check("price", byBundleId["discovery-flight"].now === "$46");
      check("upgraded", parseFloat(upgradeRes.btnPrice) > 46);
    `;
    assert.strictEqual(detectLiveDataReads(sample).size, 0, "Synthetic suite has zero disk reads");
    const markers = detectLiveBrowserRouteConsumers(sample, "synthetic-pdp.browser.test.js");
    assert(
      markers.has(BROWSER_LIVE_BUILT_SITE_MARKER),
      "Expected browser:live-built-site marker for createStaticServer(ROOT)"
    );
    const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-pdp.browser.test.js");
    assert(
      hits.some((h) => h.rule === "browser-live-pdp-route-pin"),
      `Expected browser-live-pdp-route-pin, got: ${JSON.stringify(hits)}`
    );
    assert(
      hits.some((h) => h.rule === "browser-live-price-literal-pin"),
      `Expected browser-live-price-literal-pin, got: ${JSON.stringify(hits)}`
    );
    assert(
      hits.some((h) => h.rule === "browser-live-bundle-id-pin"),
      `Expected browser-live-bundle-id-pin, got: ${JSON.stringify(hits)}`
    );
    assert(
      hits.some((h) => h.rule === "browser-live-bundle-count-pin"),
      `Expected browser-live-bundle-count-pin, got: ${JSON.stringify(hits)}`
    );
  });

  test("flags zero-disk-read browser suite pinning Stripe cent totals or gift-set picker counts", () => {
    const sample = `
      const { startStaticServer } = require("./serve.js");
      const server = await startStaticServer({ root: ROOT });
      await page.goto(base + "/shop.html");
      const pride = cards.find((c) => c.id === "pride-set");
      check("2 pickers", pride.selects.length === 2);
      assert.strictEqual(initial.created[0].amount, 3000);
      assert.strictEqual(u.amount === 2400, true);
    `;
    assert.strictEqual(detectLiveDataReads(sample).size, 0, "Synthetic suite has zero disk reads");
    const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-checkout.browser.test.js");
    assert(
      hits.some((h) => h.rule === "browser-live-bundle-id-pin"),
      `Expected browser-live-bundle-id-pin, got: ${JSON.stringify(hits)}`
    );
    assert(
      hits.some((h) => h.rule === "browser-live-bundle-count-pin"),
      `Expected browser-live-bundle-count-pin, got: ${JSON.stringify(hits)}`
    );
    assert(
      hits.some((h) => h.rule === "browser-live-price-literal-pin"),
      `Expected browser-live-price-literal-pin for Stripe cent totals, got: ${JSON.stringify(hits)}`
    );
  });

  test("allows fixture-backed browser suites with fixed prices, totals, and bundle counts", () => {
    const fixtureServerSample = `
      const { createStaticServer } = require("./serve.js");
      const server = createStaticServer(tmpDir);
      await page.goto(base + "/products/frankincense-salve.html");
      assert.strictEqual(initial.created[0].amount, 3000);
      check("3 bundles", pdpState.cards.length === 3);
    `;
    const fixtureMockSample = `
      const { createStaticServer } = require("./serve.js");
      const fixtureProducts = fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/products.json"), "utf8");
      const server = createStaticServer(ROOT);
      await page.goto(base + "/shop.html");
      const pride = cards.find((c) => c.id === "pride-set");
      check("2 pickers", pride.selects.length === 2);
    `;
    const fixtureOverlaySample = `
      const { startFixtureStaticServer } = require("./lib/fixture-static-server.js");
      const { baseUrl } = await startFixtureStaticServer();
      await page.goto(baseUrl + "/shop.html");
      assert.strictEqual(initial.created[0].amount, 3000);
    `;
    for (const [label, sample] of [
      ["temp-dir server", fixtureServerSample],
      ["fixture-catalog mock", fixtureMockSample],
      ["shared fixture-overlay server", fixtureOverlaySample]
    ]) {
      const hits = checkTestSourceForLiveSnapshotPins(
        sample,
        "synthetic-fixture-backed.browser.test.js"
      );
      assert.strictEqual(
        hits.length,
        0,
        `Fixture-backed browser suite (${label}) must produce 0 violations, got: ${JSON.stringify(hits)}`
      );
    }
  });

  test("flags hardcoded PDP routes in startFixtureStaticServer suites while allowing fixture prices, totals, and bundle counts", () => {
    const pinnedFixtureSample = `
      const { startFixtureStaticServer } = require("./lib/fixture-static-server.js");
      const { baseUrl } = await startFixtureStaticServer();
      await page.goto(baseUrl + "/products/yallternative-gift-card.html");
      check("price", byBundleId["discovery-flight"].now === "$46");
      assert.strictEqual(initial.created[0].amount, 3000);
      check("3 bundles", pdpState.cards.length === 3);
    `;
    const dynamicFixtureSample = `
      const {
        startFixtureStaticServer,
        productRoute,
        selectGiftCardProduct
      } = require("./lib/fixture-static-server.js");
      const { baseUrl, catalog } = await startFixtureStaticServer();
      const giftCardRoute = productRoute(selectGiftCardProduct(catalog));
      await page.goto(baseUrl + giftCardRoute);
      check("price", byBundleId["discovery-flight"].now === "$46");
      assert.strictEqual(initial.created[0].amount, 3000);
      check("3 bundles", pdpState.cards.length === 3);
    `;

    const markers = detectLiveBrowserRouteConsumers(
      pinnedFixtureSample,
      "synthetic-fixture-pdp.browser.test.js"
    );
    assert(
      markers.has(BROWSER_FIXTURE_HTML_FALLTHROUGH_MARKER),
      `Expected ${BROWSER_FIXTURE_HTML_FALLTHROUGH_MARKER} marker for startFixtureStaticServer(), got: ${JSON.stringify(Array.from(markers))}`
    );
    assert(
      !markers.has(BROWSER_LIVE_BUILT_SITE_MARKER),
      `Did not expect ${BROWSER_LIVE_BUILT_SITE_MARKER} for startFixtureStaticServer(), got: ${JSON.stringify(Array.from(markers))}`
    );

    const fixedSuiteName = Array.from(FIXED_INTEGRATION_SUITE_FILES)[0];
    const fixedMarkers = detectLiveBrowserRouteConsumers(pinnedFixtureSample, fixedSuiteName);
    assert(
      fixedMarkers.has(BROWSER_FIXTURE_HTML_FALLTHROUGH_MARKER),
      `Expected ${BROWSER_FIXTURE_HTML_FALLTHROUGH_MARKER} for fixed integration suite ${fixedSuiteName}`
    );

    const pinnedHits = checkTestSourceForLiveSnapshotPins(
      pinnedFixtureSample,
      "synthetic-fixture-pdp.browser.test.js"
    );
    assert.strictEqual(
      pinnedHits.length,
      1,
      `Expected exactly 1 violation (browser-live-pdp-route-pin) on fixture-server suite, got: ${JSON.stringify(pinnedHits)}`
    );
    assert.strictEqual(
      pinnedHits[0].rule,
      "browser-live-pdp-route-pin",
      `Expected browser-live-pdp-route-pin, got: ${JSON.stringify(pinnedHits)}`
    );

    const dynamicHits = checkTestSourceForLiveSnapshotPins(
      dynamicFixtureSample,
      "synthetic-fixture-pdp.browser.test.js"
    );
    assert.strictEqual(
      dynamicHits.length,
      0,
      `Expected 0 violations when using productRoute() with fixture prices and bundle counts, got: ${JSON.stringify(dynamicHits)}`
    );
  });

  test("does not let a stray fixture-static-server import mask a live-root startStaticServer call", () => {
    const mixedSample = `
      const { formatCatalogPrice } = require("./lib/fixture-static-server.js");
      const { startStaticServer } = require("./serve.js");
      const server = await startStaticServer({ root: ROOT });
      await page.goto(base + "/products/frankincense-salve.html");
    `;
    const markers = detectLiveBrowserRouteConsumers(mixedSample, "synthetic-mixed.browser.test.js");
    assert(
      markers.has(BROWSER_LIVE_BUILT_SITE_MARKER),
      "Expected browser:live-built-site marker when startStaticServer serves live ROOT"
    );
    const hits = checkTestSourceForLiveSnapshotPins(mixedSample, "synthetic-mixed.browser.test.js");
    assert(
      hits.some((h) => h.rule === "browser-live-pdp-route-pin"),
      `Expected browser-live-pdp-route-pin on live-root server, got: ${JSON.stringify(hits)}`
    );
  });

  test("flags aliased destructured and namespace serve.js calls with hardcoded live PDP routes", () => {
    const aliasedSample = `
      const {
        createStaticServer: createSiteServer,
        listenLoopback
      } = require("./serve.js");
      const server = await listenLoopback(createSiteServer(ROOT), 0);
      await page.goto(base + "/products/backroad-soak.html");
    `;
    const nsSample = `
      const serve = require("./serve.js");
      const server = serve.startStaticServer({ root: ROOT });
      await page.goto(base + "/products/bug-spray.html");
    `;
    const fixtureAliasedSample = `
      const { createStaticServer: createSiteServer } = require("./serve.js");
      const server = createSiteServer(tmpDir);
      await page.goto(base + "/products/backroad-soak.html");
    `;

    for (const [label, sample] of [
      ["multiline aliased destructuring", aliasedSample],
      ["namespace member call", nsSample]
    ]) {
      const markers = detectLiveBrowserRouteConsumers(sample, "synthetic-alias.browser.test.js");
      assert(
        markers.has(BROWSER_LIVE_BUILT_SITE_MARKER),
        `Expected browser:live-built-site marker for ${label}`
      );
      const hits = checkTestSourceForLiveSnapshotPins(sample, "synthetic-alias.browser.test.js");
      assert(
        hits.some((h) => h.rule === "browser-live-pdp-route-pin"),
        `Expected browser-live-pdp-route-pin for ${label}, got: ${JSON.stringify(hits)}`
      );
    }

    const fixtureHits = checkTestSourceForLiveSnapshotPins(
      fixtureAliasedSample,
      "synthetic-alias-fixture.browser.test.js"
    );
    assert.strictEqual(
      fixtureHits.length,
      0,
      `Fixture-backed aliased server must return 0 violations, got: ${JSON.stringify(fixtureHits)}`
    );
  });

  test("evaluates fixed browser integration suites under live-browser route rules", () => {
    const sample = `
      const { startStaticServer } = require("./serve.js");
      const server = await startStaticServer({ root: ROOT });
      await page.goto(base + "/products/bug-spray.html");
    `;
    const discoveredFixedSuites = loadFixedIntegrationSuiteFilenames();
    assert(
      FIXED_INTEGRATION_SUITE_FILES.has("cross-browser-check.js") &&
        discoveredFixedSuites.includes("cross-browser-check.js"),
      "Expected cross-browser-check.js from run-cross-browser-tests.js FIXED_SUITES to be discovered"
    );
    const fixedSuitesToTest = Array.from(
      new Set([Array.from(FIXED_INTEGRATION_SUITE_FILES)[0], "cross-browser-check.js"])
    );
    for (const fixedSuiteName of fixedSuitesToTest) {
      const markers = detectLiveBrowserRouteConsumers(sample, fixedSuiteName);
      assert(
        markers.has(BROWSER_LIVE_BUILT_SITE_MARKER),
        `Expected browser:live-built-site marker for fixed integration suite ${fixedSuiteName}`
      );
      const hits = checkTestSourceForLiveSnapshotPins(sample, fixedSuiteName);
      assert(
        hits.some((h) => h.rule === "browser-live-pdp-route-pin"),
        `Expected browser-live-pdp-route-pin for fixed integration suite ${fixedSuiteName}, got: ${JSON.stringify(hits)}`
      );
    }
  });

  test("flags fixture JS bundle drift for products-data.js, content-data.js, and events-data.js", () => {
    const prodProductsSrc = fs.readFileSync(
      path.join(ROOT_DIR, "assets/js/products-data.js"),
      "utf8"
    );
    const prodContentSrc = fs.readFileSync(
      path.join(ROOT_DIR, "assets/js/content-data.js"),
      "utf8"
    );
    const prodEventsSrc = fs.readFileSync(path.join(ROOT_DIR, "assets/js/events-data.js"), "utf8");

    const badProductsIssues = checkProductsFixtureParity(
      'window.YL_PRODUCTS = { products: [{ id: "x", etsyUrl: "https://example.com" }], faq: [] };',
      prodProductsSrc
    );
    assert(
      badProductsIssues.length >= 2,
      `Expected products-data.js parity drift issues, got: ${JSON.stringify(badProductsIssues)}`
    );

    const badContentIssues = checkContentFixtureParity(
      'window.YL_CONTENT = { site: { announcement: "" }, about: {} };',
      prodContentSrc
    );
    assert(
      badContentIssues.length >= 2,
      `Expected content-data.js parity drift issues, got: ${JSON.stringify(badContentIssues)}`
    );

    const badEventsIssues = checkEventsFixtureParity(
      "window.YL_EVENTS = { upcoming: [], past: [], workshops: [] };",
      prodEventsSrc
    );
    assert(
      badEventsIssues.length >= 2,
      `Expected events-data.js parity drift issues, got: ${JSON.stringify(badEventsIssues)}`
    );
  });

  test("flags missing YL_INGREDIENT_GLOSSARY, leaked keywords/pairsWith, unsplit events, missing overlays, and missing JSON schema keys", () => {
    const prodProductsSrc = fs.readFileSync(
      path.join(ROOT_DIR, "assets/js/products-data.js"),
      "utf8"
    );
    const prodEventsSrc = fs.readFileSync(path.join(ROOT_DIR, "assets/js/events-data.js"), "utf8");
    const prodEventsPastSrc = fs.readFileSync(
      path.join(ROOT_DIR, "assets/js/events-past-data.js"),
      "utf8"
    );

    const leakedKwIssues = checkProductsFixtureParity(
      'window.YL_PRODUCTS = { products: [{ id: "x", keywords: ["a"], pairsWith: ["y"] }] };',
      prodProductsSrc
    );
    assert(
      leakedKwIssues.some((m) => m.includes("YL_INGREDIENT_GLOSSARY")) &&
        leakedKwIssues.some((m) => m.includes("keywords")) &&
        leakedKwIssues.some((m) => m.includes("intensity")),
      `Expected glossary, keywords, and intensity violations, got: ${JSON.stringify(leakedKwIssues)}`
    );

    const unsplitEventsIssues = checkEventsFixtureParity(
      'window.YL_EVENTS = { upcoming: [], past: [{ id: "mkt-1", type: "Holiday Market" }] };',
      prodEventsSrc
    );
    assert(
      unsplitEventsIssues.some((m) => m.includes("events-past-data.js")),
      `Expected unsplit events-data.js violation, got: ${JSON.stringify(unsplitEventsIssues)}`
    );

    const badPastEventsIssues = checkEventsPastFixtureParity(
      '(function (list) { window.YL_EVENTS_PAST = list; })([{ id: "ws-1", type: "Workshop" }]);',
      prodEventsPastSrc
    );
    assert(
      badPastEventsIssues.some((m) => m.includes("past workshop")),
      `Expected workshop-in-events-past violation, got: ${JSON.stringify(badPastEventsIssues)}`
    );

    const incompleteOverlayIssues = checkFixtureOverlayRoutesCompleteness(
      { "/assets/js/products-data.js": "products-data.js" },
      path.join(ROOT_DIR, "assets/js"),
      path.join(ROOT_DIR, "scripts/fixtures/catalog")
    );
    assert(
      incompleteOverlayIssues.some((m) => m.includes("/assets/js/quiz-data.js")),
      `Expected missing overlay route violation, got: ${JSON.stringify(incompleteOverlayIssues)}`
    );

    const schemaIssues = checkFixtureJsonSchemaParity(
      { home: { discovery: { title: "x" } } },
      { home: {} },
      "content.json"
    );
    assert(
      schemaIssues.some((m) => m.includes("home.discovery.title")),
      `Expected missing schema key violation, got: ${JSON.stringify(schemaIssues)}`
    );

    const allowedByTarget = parseCmsAllowedSchemaKeys();
    const contentAllowed = allowedByTarget.get("content.json");
    const contentRequiredIssues = checkFixtureJsonSchemaParity(
      { home: { discovery: { title: "x" } } },
      { home: {} },
      "content.json",
      contentAllowed
    );
    assert(
      contentRequiredIssues.some((m) => m.includes("home.discovery.title")),
      `Expected missing required content.json key with CMS allowlist, got: ${JSON.stringify(contentRequiredIssues)}`
    );
    const emptyContentFixtureIssues = checkFixtureJsonSchemaParity(
      { home: { discovery: { title: "x" } } },
      {},
      "content.json",
      contentAllowed
    );
    assert(
      emptyContentFixtureIssues.some((m) => m.includes("home.discovery.title")),
      `Expected empty content.json fixture to fail with CMS allowlist, got: ${JSON.stringify(emptyContentFixtureIssues)}`
    );
    const optionalContentIssues = checkFixtureJsonSchemaParity(
      {
        home: { discovery: { title: "x" } },
        site: { welcomeOffer: { enabled: true } },
        search: { popularChips: [{ label: "Salves" }] }
      },
      { home: { discovery: { title: "x" } }, site: {} },
      "content.json",
      contentAllowed
    );
    assert.deepStrictEqual(
      optionalContentIssues,
      [],
      `Expected optional CMS fields and children of required: false parents to pass parity, got: ${JSON.stringify(optionalContentIssues)}`
    );
  });

  test("derives CMS manifest from admin/config.yml and flags omitted singletons, folders, wholesale reads, and folder schema drift", () => {
    const parsed = parseCmsDataManifest({
      singletons: [
        { divider: true },
        { name: "wholesale", file: "assets/data/wholesale.json", format: "json" },
        { name: "readme", file: "docs/notes.json", format: "json" },
        { name: "guide", file: "assets/data/guide.md", format: "markdown" }
      ],
      collections: [
        { name: "products", folder: "assets/data/products", format: "json", extension: "json" },
        { name: "journal", folder: "assets/data/journal", format: "json", extension: "json" },
        { name: "docs", folder: "docs", format: "frontmatter", extension: "md" },
        {
          name: "extraFiles",
          files: [{ name: "content", file: "assets/data/content.json", format: "json" }]
        }
      ]
    });
    assert.deepStrictEqual(parsed.singletonFiles, ["content.json", "wholesale.json"]);
    assert.deepStrictEqual(parsed.folderSubdirs, ["journal", "products"]);

    const coverageIssues = checkCmsManifestCoverage({
      manifest: {
        singletonFiles: ["wholesale.json", "new-singleton.json"],
        folderSubdirs: ["products", "recipes"]
      },
      liveDataFiles: ["products.json"],
      liveDataSubdirs: ["products"],
      overlayRoutes: {},
      schemaFiles: ["products.json"],
      schemaFolders: ["products"],
      fixtureDir: path.join(ROOT_DIR, "scripts/fixtures/catalog")
    });
    assert(
      coverageIssues.some((m) => m.includes("LIVE_DATA_FILES") && m.includes("wholesale.json")) &&
        coverageIssues.some(
          (m) => m.includes("FIXTURE_OVERLAY_ROUTES") && m.includes("/assets/data/wholesale.json")
        ) &&
        coverageIssues.some(
          (m) => m.includes("SCHEMA_PARITY_FILES") && m.includes("wholesale.json")
        ) &&
        coverageIssues.some((m) => m.includes("LIVE_DATA_SUBDIRS") && m.includes("recipes")) &&
        coverageIssues.some((m) => m.includes("SCHEMA_PARITY_FOLDERS") && m.includes("recipes")),
      `Expected CMS manifest coverage violations, got: ${JSON.stringify(coverageIssues)}`
    );

    const directWholesaleReads = detectLiveDataReads(
      'const w = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/wholesale.json"), "utf8"));'
    );
    assert(
      directWholesaleReads.has("wholesale.json"),
      `Expected detectLiveDataReads() to flag direct wholesale.json read, got: ${JSON.stringify([...directWholesaleReads])}`
    );

    const claimsReviewSrc = stripJsComments(
      fs.readFileSync(path.join(SCRIPTS_DIR, "claims-review.test.js"), "utf8")
    );
    assert(
      detectLiveDataReads(claimsReviewSrc).has("wholesale.json"),
      "Expected detectLiveDataReads() to audit assets/data/wholesale.json read in scripts/claims-review.test.js"
    );

    const unallowlistedWholesaleBrowser = checkBrowserLiveReadAllowlist(
      "synthetic-wholesale.browser.test.js",
      'const w = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/wholesale.json"), "utf8"));',
      BROWSER_LIVE_AUDIT_ALLOWLIST
    );
    assert(
      unallowlistedWholesaleBrowser &&
        unallowlistedWholesaleBrowser.reads.includes("wholesale.json"),
      `Expected unallowlisted browser read of wholesale.json to fail, got: ${JSON.stringify(unallowlistedWholesaleBrowser)}`
    );

    const productUnionIssues = checkFixtureJsonSchemaParity(
      mergeJsonSchemaUnion([
        { id: "a", inStock: true, stock: 5, rating: { value: 5, count: 2 } },
        {
          id: "b",
          bestseller: true,
          featured: true,
          originalPrice: 24,
          images: [{ photo: "x.jpg" }]
        }
      ]),
      mergeJsonSchemaUnion([{ id: "c", comingSoon: true }]),
      "products/*.json"
    );
    assert(
      productUnionIssues.some((m) => m.includes('missing live schema key "bestseller"')) &&
        productUnionIssues.some((m) => m.includes('missing live schema key "inStock"')) &&
        productUnionIssues.some((m) => m.includes('missing live schema key "rating.value"')) &&
        productUnionIssues.some((m) => m.includes('missing live schema key "images[].photo"')),
      `Expected missing products/*.json union keys, got: ${JSON.stringify(productUnionIssues)}`
    );

    const journalUnionIssues = checkFixtureJsonSchemaParity(
      mergeJsonSchemaUnion([{ title: "Post", featuredProductId: "frankincense-salve" }]),
      mergeJsonSchemaUnion([{ title: "Fixture Post" }]),
      "journal/*.json"
    );
    assert(
      journalUnionIssues.some((m) => m.includes('missing live schema key "featuredProductId"')),
      `Expected missing journal/*.json union key, got: ${JSON.stringify(journalUnionIssues)}`
    );

    const allowedByTarget = parseCmsAllowedSchemaKeys();
    const productAllowed = allowedByTarget.get("products/*.json");
    const journalAllowed = allowedByTarget.get("journal/*.json");
    const compiledProductsAllowed = allowedByTarget.get("products.json");

    const requiredProductIssues = checkFixtureJsonSchemaParity(
      mergeJsonSchemaUnion([
        {
          name: "Salve",
          category: "salves",
          price: 18,
          image: "assets/img/salve.jpg",
          blurb: "Soothing salve",
          mpn: "YL-001",
          bestseller: true,
          originalPrice: 24,
          optionStock: { Large: 3 },
          rating: { value: 5, count: 2 },
          images: [{ photo: "x.jpg" }]
        }
      ]),
      {},
      "products/*.json",
      productAllowed
    );
    for (const reqKey of ["name", "category", "price", "image", "blurb", "mpn"]) {
      assert(
        requiredProductIssues.some((m) => m.includes(`missing live schema key "${reqKey}"`)),
        `Expected empty products/*.json fixture to flag required key "${reqKey}", got: ${JSON.stringify(requiredProductIssues)}`
      );
    }
    for (const optKey of [
      "bestseller",
      "originalPrice",
      "optionStock.Large",
      "rating",
      "rating.value",
      "rating.count",
      "images",
      "images[].photo"
    ]) {
      assert(
        !requiredProductIssues.some((m) => m.includes(`missing live schema key "${optKey}"`)),
        `Expected optional products/*.json key "${optKey}" to be allowed, got: ${JSON.stringify(requiredProductIssues)}`
      );
    }

    const optionalProductOnlyIssues = checkFixtureJsonSchemaParity(
      mergeJsonSchemaUnion([
        {
          name: "Salve",
          category: "salves",
          price: 18,
          image: "assets/img/salve.jpg",
          blurb: "Soothing salve",
          mpn: "YL-001",
          bestseller: true,
          originalPrice: 24,
          optionStock: { Large: 3 },
          rating: { value: 5, count: 2 },
          images: [{ photo: "x.jpg" }]
        }
      ]),
      mergeJsonSchemaUnion([
        {
          name: "Fixture Salve",
          category: "salves",
          price: 18,
          image: "assets/img/fixture.jpg",
          blurb: "Fixture blurb",
          mpn: "YL-FIX"
        }
      ]),
      "products/*.json",
      productAllowed
    );
    assert.deepStrictEqual(
      optionalProductOnlyIssues,
      [],
      `Expected products/*.json parity to pass when only optional fields and optional-parent children are omitted, got: ${JSON.stringify(optionalProductOnlyIssues)}`
    );

    const compiledProductParityIssues = checkFixtureJsonSchemaParity(
      {
        products: [
          {
            name: "Salve",
            category: "salves",
            price: 18,
            image: "assets/img/salve.jpg",
            blurb: "Soothing salve",
            mpn: "YL-001",
            originalPrice: 24,
            optionStock: { Large: 3 }
          }
        ]
      },
      {
        products: [
          {
            name: "Fixture Salve",
            category: "salves",
            price: 18,
            image: "assets/img/fixture.jpg",
            blurb: "Fixture blurb",
            mpn: "YL-FIX"
          }
        ]
      },
      "products.json",
      compiledProductsAllowed
    );
    assert.deepStrictEqual(
      compiledProductParityIssues,
      [],
      `Expected compiled products.json derived optional keys to pass parity, got: ${JSON.stringify(compiledProductParityIssues)}`
    );

    const compiledProductMissingReqIssues = checkFixtureJsonSchemaParity(
      { products: [{ name: "Salve", price: 18 }] },
      {},
      "products.json",
      compiledProductsAllowed
    );
    assert(
      compiledProductMissingReqIssues.some((m) =>
        m.includes('missing live schema key "products[].name"')
      ) &&
        compiledProductMissingReqIssues.some((m) =>
          m.includes('missing live schema key "products[].price"')
        ),
      `Expected empty products.json fixture to fail on required product keys, got: ${JSON.stringify(compiledProductMissingReqIssues)}`
    );

    const journalRequiredIssues = checkFixtureJsonSchemaParity(
      mergeJsonSchemaUnion([
        {
          title: "Post",
          date: "2026-01-01",
          excerpt: "Short summary",
          content: "Body",
          featuredProductId: "frankincense-salve"
        }
      ]),
      {},
      "journal/*.json",
      journalAllowed
    );
    for (const reqKey of ["title", "date", "excerpt", "content"]) {
      assert(
        journalRequiredIssues.some((m) => m.includes(`missing live schema key "${reqKey}"`)),
        `Expected empty journal/*.json fixture to flag required key "${reqKey}", got: ${JSON.stringify(journalRequiredIssues)}`
      );
    }
    assert(
      !journalRequiredIssues.some((m) => m.includes('missing live schema key "featuredProductId"')),
      `Expected optional journal/*.json key "featuredProductId" to be allowed, got: ${JSON.stringify(journalRequiredIssues)}`
    );

    const syntheticAllowed = parseCmsAllowedSchemaKeys({
      singletons: [
        {
          name: "sample",
          file: "assets/data/sample.json",
          fields: [
            { name: "explicitReq", widget: "string", required: true },
            { name: "defaultReq", widget: "string" },
            { name: "optScalar", widget: "string", required: false },
            {
              name: "reqObj",
              widget: "object",
              fields: [
                { name: "reqChild", widget: "string" },
                { name: "optChild", widget: "string", required: false }
              ]
            },
            {
              name: "optObj",
              widget: "object",
              required: false,
              fields: [{ name: "nestedChild", widget: "string", required: true }]
            },
            {
              name: "optList",
              widget: "list",
              required: false,
              fields: [{ name: "itemTitle", widget: "string" }]
            }
          ]
        }
      ]
    }).get("sample.json");
    assert(
      !syntheticAllowed.has("explicitReq") &&
        !syntheticAllowed.has("defaultReq") &&
        !syntheticAllowed.has("reqObj") &&
        !syntheticAllowed.has("reqObj.reqChild") &&
        syntheticAllowed.has("optScalar") &&
        syntheticAllowed.has("reqObj.optChild") &&
        syntheticAllowed.has("optObj") &&
        syntheticAllowed.has("optObj.nestedChild") &&
        syntheticAllowed.has("optList") &&
        syntheticAllowed.has("optList[].itemTitle"),
      `Expected synthetic CMS allowlist to include only required: false fields and their descendants, got: ${JSON.stringify([...syntheticAllowed].sort())}`
    );
  });

  console.log(
    "\n=== 2. Repository scan across all non-browser unit suites, FIXED_GATES, and all browser suites ==="
  );
  const allScriptFiles = fs.readdirSync(SCRIPTS_DIR);
  const unitTestFiles = allScriptFiles.filter(
    (f) => f.endsWith(".test.js") && !f.endsWith(".browser.test.js") && f !== SELF_FILE
  );
  const browserTestFiles = allScriptFiles.filter((f) => f.endsWith(".browser.test.js"));
  const fixedGateFiles = loadFixedGateFilenames();
  const fixedIntegrationSuiteFiles = loadFixedIntegrationSuiteFilenames();
  for (const gate of [...fixedGateFiles, ...fixedIntegrationSuiteFiles]) {
    assert.ok(
      fs.existsSync(path.join(SCRIPTS_DIR, gate)),
      `Expected gate scripts/${gate} to exist on disk`
    );
  }
  for (const [suite, reason] of Object.entries(BROWSER_LIVE_AUDIT_ALLOWLIST)) {
    assert.ok(
      suite.endsWith(".browser.test.js"),
      `Allowlisted entry ${suite} must be a *.browser.test.js file`
    );
    assert.ok(
      typeof reason === "string" && reason.trim().length > 0,
      `Allowlisted entry ${suite} must document a non-empty reason`
    );
    assert.ok(
      fs.existsSync(path.join(SCRIPTS_DIR, suite)),
      `Allowlisted browser suite scripts/${suite} does not exist on disk`
    );
  }
  const scanFiles = Array.from(
    new Set([
      ...unitTestFiles,
      ...browserTestFiles,
      ...fixedGateFiles,
      ...fixedIntegrationSuiteFiles
    ])
  ).sort();

  assert(
    browserTestFiles.length >= 60,
    `Expected >= 60 browser suites discovered, found ${browserTestFiles.length}`
  );
  assert(
    scanFiles.length >= 160,
    `Expected >= 160 scanned unit suites, browser suites, and gates, found ${scanFiles.length}`
  );

  const allViolations = [];
  const unlistedBrowserLiveReads = [];
  const staleLegacyBaselineEntries = [];
  for (const file of scanFiles) {
    const src = fs.readFileSync(path.join(SCRIPTS_DIR, file), "utf8");
    const stripped = stripJsComments(src);
    const reads = detectLiveDataReads(stripped);
    const browserLiveMarkers = detectLiveBrowserRouteConsumers(stripped, file);
    const precomputed = { stripped, reads, browserLiveMarkers };
    const hits = checkTestSourceForLiveSnapshotPins(src, file, precomputed);
    const legacyLimits = Object.hasOwn(LEGACY_BROWSER_SNAPSHOT_PIN_ALLOWLIST, file)
      ? LEGACY_BROWSER_SNAPSHOT_PIN_ALLOWLIST[file]
      : null;
    if (legacyLimits) {
      const hitsByRule = new Map();
      for (const hit of hits) {
        if (!hitsByRule.has(hit.rule)) hitsByRule.set(hit.rule, []);
        hitsByRule.get(hit.rule).push(hit);
      }
      for (const [ruleId, ruleHits] of hitsByRule.entries()) {
        const allowedMax = Object.hasOwn(legacyLimits, ruleId) ? legacyLimits[ruleId] : 0;
        if (ruleHits.length > allowedMax) {
          allViolations.push(...ruleHits.slice(allowedMax));
        }
      }
      for (const [ruleId, allowedMax] of Object.entries(legacyLimits)) {
        const actual = hitsByRule.has(ruleId) ? hitsByRule.get(ruleId).length : 0;
        if (actual < allowedMax) {
          staleLegacyBaselineEntries.push(
            `scripts/${file} [${ruleId}]: baseline=${allowedMax}, actual=${actual}`
          );
        }
      }
    } else if (hits.length > 0) {
      allViolations.push(...hits);
    }
    const allowlistHit = checkBrowserLiveReadAllowlist(
      file,
      src,
      BROWSER_LIVE_AUDIT_ALLOWLIST,
      precomputed
    );
    if (allowlistHit) {
      unlistedBrowserLiveReads.push(allowlistHit);
    }
  }

  test("LEGACY_BROWSER_SNAPSHOT_PIN_ALLOWLIST has no stale or over-provisioned entries", () => {
    for (const suite of Object.keys(LEGACY_BROWSER_SNAPSHOT_PIN_ALLOWLIST)) {
      assert.ok(
        fs.existsSync(path.join(SCRIPTS_DIR, suite)),
        `Legacy baseline suite scripts/${suite} does not exist on disk`
      );
    }
    if (staleLegacyBaselineEntries.length > 0) {
      assert.fail(
        `Update LEGACY_BROWSER_SNAPSHOT_PIN_ALLOWLIST to tighten/remove cleaned-up entries:\n  - ${staleLegacyBaselineEntries.join("\n  - ")}`
      );
    }
  });

  test(`all ${browserTestFiles.length} browser suites reading live data are explicitly allowlisted`, () => {
    if (unlistedBrowserLiveReads.length > 0) {
      const details = unlistedBrowserLiveReads
        .map((v) => `  - scripts/${v.file} reads [${v.reads.join(", ")}]: ${v.message}`)
        .join("\n");
      assert.fail(
        `Found ${unlistedBrowserLiveReads.length} unallowlisted browser suite(s) reading live data:\n${details}`
      );
    }
  });

  test(`all ${scanFiles.length} unit suites, ${browserTestFiles.length} browser suites, and publish gates are free of live-data snapshot pins`, () => {
    if (allViolations.length > 0) {
      const details = allViolations
        .map((v) => `  - scripts/${v.file}:${v.line} [${v.rule}]: ${v.message}\n      ${v.snippet}`)
        .join("\n");
      assert.fail(`Found ${allViolations.length} live-data snapshot pin(s):\n${details}`);
    }
  });

  console.log("\n=== 3. Fixture JS data bundle parity checks ===");

  test("admin/config.yml CMS JSON singletons and folder collections are fully covered by policy, overlays, and schema parity", () => {
    const {
      FIXTURE_OVERLAY_ROUTES,
      FIXTURE_CATALOG_DIR,
      resolveFixtureOverlayFile
    } = require("./lib/fixture-static-server.js");
    const manifest = parseCmsDataManifest(path.join(ROOT_DIR, "admin", "config.yml"));
    assert(
      manifest.singletonFiles.includes("wholesale.json"),
      `Expected admin/config.yml manifest to include wholesale.json, got: ${JSON.stringify(manifest)}`
    );
    assert(
      manifest.folderSubdirs.includes("products") && manifest.folderSubdirs.includes("journal"),
      `Expected admin/config.yml manifest to include products and journal, got: ${JSON.stringify(manifest)}`
    );
    const coverageIssues = checkCmsManifestCoverage({
      manifest,
      liveDataFiles: LIVE_DATA_FILES,
      liveDataSubdirs: LIVE_DATA_SUBDIRS,
      overlayRoutes: FIXTURE_OVERLAY_ROUTES,
      schemaFiles: SCHEMA_PARITY_FILES,
      schemaFolders: SCHEMA_PARITY_FOLDERS,
      fixtureDir: FIXTURE_CATALOG_DIR,
      resolveFixtureOverlayFile
    });
    if (coverageIssues.length > 0) {
      assert.fail(`CMS manifest coverage failed:\n  - ${coverageIssues.join("\n  - ")}`);
    }
  });

  test("FIXTURE_OVERLAY_ROUTES maps every storefront assets/js/*-data.js bundle (excluding locales-data.js)", () => {
    const {
      FIXTURE_OVERLAY_ROUTES,
      FIXTURE_CATALOG_DIR
    } = require("./lib/fixture-static-server.js");
    const overlayIssues = checkFixtureOverlayRoutesCompleteness(
      FIXTURE_OVERLAY_ROUTES,
      path.join(ROOT_DIR, "assets/js"),
      FIXTURE_CATALOG_DIR
    );
    if (overlayIssues.length > 0) {
      assert.fail(
        `Fixture overlay route completeness failed:\n  - ${overlayIssues.join("\n  - ")}`
      );
    }
  });

  test("scripts/fixtures/catalog/products-data.js matches assets/js/products-data.js contract, glossary, and projection rules", () => {
    const fixtureSrc = fs.readFileSync(
      path.join(ROOT_DIR, "scripts/fixtures/catalog/products-data.js"),
      "utf8"
    );
    const prodSrc = fs.readFileSync(path.join(ROOT_DIR, "assets/js/products-data.js"), "utf8");
    const parityIssues = checkProductsFixtureParity(fixtureSrc, prodSrc);
    if (parityIssues.length > 0) {
      assert.fail(`Products fixture parity failed:\n  - ${parityIssues.join("\n  - ")}`);
    }
  });

  test("scripts/fixtures/catalog/products-details-data.js matches assets/js/products-details-data.js contract", () => {
    const fixtureSrc = fs.readFileSync(
      path.join(ROOT_DIR, "scripts/fixtures/catalog/products-details-data.js"),
      "utf8"
    );
    const prodSrc = fs.readFileSync(
      path.join(ROOT_DIR, "assets/js/products-details-data.js"),
      "utf8"
    );
    const parityIssues = checkProductsDetailsFixtureParity(fixtureSrc, prodSrc);
    if (parityIssues.length > 0) {
      assert.fail(`Products details fixture parity failed:\n  - ${parityIssues.join("\n  - ")}`);
    }
  });

  test("scripts/fixtures/catalog/content-data.js matches assets/js/content-data.js contract and keys", () => {
    const fixtureSrc = fs.readFileSync(
      path.join(ROOT_DIR, "scripts/fixtures/catalog/content-data.js"),
      "utf8"
    );
    const prodSrc = fs.readFileSync(path.join(ROOT_DIR, "assets/js/content-data.js"), "utf8");
    const parityIssues = checkContentFixtureParity(fixtureSrc, prodSrc);
    if (parityIssues.length > 0) {
      assert.fail(`Content fixture parity failed:\n  - ${parityIssues.join("\n  - ")}`);
    }
  });

  test("scripts/fixtures/catalog/events-data.js matches assets/js/events-data.js contract, keys, and splitEventsForClient parity", () => {
    const fixtureSrc = fs.readFileSync(
      path.join(ROOT_DIR, "scripts/fixtures/catalog/events-data.js"),
      "utf8"
    );
    const prodSrc = fs.readFileSync(path.join(ROOT_DIR, "assets/js/events-data.js"), "utf8");
    const parityIssues = checkEventsFixtureParity(fixtureSrc, prodSrc);
    if (parityIssues.length > 0) {
      assert.fail(`Events fixture parity failed:\n  - ${parityIssues.join("\n  - ")}`);
    }
  });

  test("scripts/fixtures/catalog/events-past-data.js matches assets/js/events-past-data.js merge IIFE and split parity", () => {
    const fixturePastSrc = fs.readFileSync(
      path.join(ROOT_DIR, "scripts/fixtures/catalog/events-past-data.js"),
      "utf8"
    );
    const prodPastSrc = fs.readFileSync(
      path.join(ROOT_DIR, "assets/js/events-past-data.js"),
      "utf8"
    );
    const fixtureEventsSrc = fs.readFileSync(
      path.join(ROOT_DIR, "scripts/fixtures/catalog/events-data.js"),
      "utf8"
    );
    const parityIssues = checkEventsPastFixtureParity(
      fixturePastSrc,
      prodPastSrc,
      fixtureEventsSrc
    );
    if (parityIssues.length > 0) {
      assert.fail(`Events past fixture parity failed:\n  - ${parityIssues.join("\n  - ")}`);
    }
  });

  test("scripts/fixtures/catalog/site-reviews-data.js matches assets/js/site-reviews-data.js contract", () => {
    const fixtureSrc = fs.readFileSync(
      path.join(ROOT_DIR, "scripts/fixtures/catalog/site-reviews-data.js"),
      "utf8"
    );
    const prodSrc = fs.readFileSync(path.join(ROOT_DIR, "assets/js/site-reviews-data.js"), "utf8");
    const parityIssues = checkSiteReviewsFixtureParity(fixtureSrc, prodSrc);
    if (parityIssues.length > 0) {
      assert.fail(`Site reviews fixture parity failed:\n  - ${parityIssues.join("\n  - ")}`);
    }
  });

  test("scripts/fixtures/catalog/quiz-data.js matches assets/js/quiz-data.js contract and keys", () => {
    const fixtureSrc = fs.readFileSync(
      path.join(ROOT_DIR, "scripts/fixtures/catalog/quiz-data.js"),
      "utf8"
    );
    const prodSrc = fs.readFileSync(path.join(ROOT_DIR, "assets/js/quiz-data.js"), "utf8");
    const parityIssues = checkQuizFixtureParity(fixtureSrc, prodSrc);
    if (parityIssues.length > 0) {
      assert.fail(`Quiz fixture parity failed:\n  - ${parityIssues.join("\n  - ")}`);
    }
  });

  test("scripts/fixtures/catalog/journal-data.js matches assets/js/journal-data.js contract and keys", () => {
    const fixtureSrc = fs.readFileSync(
      path.join(ROOT_DIR, "scripts/fixtures/catalog/journal-data.js"),
      "utf8"
    );
    const prodSrc = fs.readFileSync(path.join(ROOT_DIR, "assets/js/journal-data.js"), "utf8");
    const parityIssues = checkJournalFixtureParity(fixtureSrc, prodSrc);
    if (parityIssues.length > 0) {
      assert.fail(`Journal fixture parity failed:\n  - ${parityIssues.join("\n  - ")}`);
    }
  });

  test("scripts/fixtures/catalog/social-feed-data.js matches assets/js/social-feed-data.js contract and keys", () => {
    const fixtureSrc = fs.readFileSync(
      path.join(ROOT_DIR, "scripts/fixtures/catalog/social-feed-data.js"),
      "utf8"
    );
    const prodSrc = fs.readFileSync(path.join(ROOT_DIR, "assets/js/social-feed-data.js"), "utf8");
    const parityIssues = checkSocialFeedFixtureParity(fixtureSrc, prodSrc);
    if (parityIssues.length > 0) {
      assert.fail(`Social feed fixture parity failed:\n  - ${parityIssues.join("\n  - ")}`);
    }
  });

  test("scripts/fixtures/catalog/search-data.js matches assets/js/search-data.js hydration IIFE contract and top-level keys", () => {
    const fixtureSearchSrc = fs.readFileSync(
      path.join(ROOT_DIR, "scripts/fixtures/catalog/search-data.js"),
      "utf8"
    );
    const prodSearchSrc = fs.readFileSync(path.join(ROOT_DIR, "assets/js/search-data.js"), "utf8");
    const parityIssues = checkSearchFixtureParity(fixtureSearchSrc, prodSearchSrc);
    if (parityIssues.length > 0) {
      assert.fail(`Search fixture parity failed:\n  - ${parityIssues.join("\n  - ")}`);
    }
  });

  test("scripts/fixtures/catalog/*.json and folder collections cover all live schema keys in assets/data/", () => {
    const allowedByTarget = parseCmsAllowedSchemaKeys();
    const schemaIssues = [];
    for (const filename of SCHEMA_PARITY_FILES) {
      const liveObj = JSON.parse(
        fs.readFileSync(path.join(ROOT_DIR, "assets", "data", filename), "utf8")
      );
      const fixObj = JSON.parse(
        fs.readFileSync(path.join(ROOT_DIR, "scripts", "fixtures", "catalog", filename), "utf8")
      );
      schemaIssues.push(
        ...checkFixtureJsonSchemaParity(liveObj, fixObj, filename, allowedByTarget.get(filename))
      );
    }
    for (const folder of SCHEMA_PARITY_FOLDERS) {
      const liveUnion = loadFolderJsonSchemaUnion(path.join(ROOT_DIR, "assets", "data", folder));
      const fixUnion = loadFolderJsonSchemaUnion(
        path.join(ROOT_DIR, "scripts", "fixtures", "catalog", folder)
      );
      const target = `${folder}/*.json`;
      schemaIssues.push(
        ...checkFixtureJsonSchemaParity(liveUnion, fixUnion, target, allowedByTarget.get(target))
      );
    }
    if (schemaIssues.length > 0) {
      assert.fail(`Fixture JSON schema parity failed:\n  - ${schemaIssues.join("\n  - ")}`);
    }
  });

  test("all 10 checked-in scripts/fixtures/catalog/*-data.js bundles are in exact sync with fixture JSON", () => {
    const {
      FIXTURE_BUNDLE_FILES,
      FIXTURE_CATALOG_DIR,
      compileFixtureCatalogBundles
    } = require("./build-fixture-catalog.js");
    const compiled = compileFixtureCatalogBundles();
    const driftIssues = [];
    for (const filename of FIXTURE_BUNDLE_FILES) {
      const onDisk = fs.readFileSync(path.join(FIXTURE_CATALOG_DIR, filename), "utf8");
      if (onDisk !== compiled[filename]) {
        driftIssues.push(
          `scripts/fixtures/catalog/${filename} is out of sync with fixture JSON (run \`npm run build:fixtures\`)`
        );
      }
    }
    if (driftIssues.length > 0) {
      assert.fail(`Fixture JSON-to-JS sync failed:\n  - ${driftIssues.join("\n  - ")}`);
    }
  });

  console.log(`\nlive-data-test-policy.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

module.exports = {
  BROWSER_LIVE_AUDIT_ALLOWLIST,
  LIVE_DATA_FILES,
  LIVE_DATA_SUBDIRS,
  SCHEMA_PARITY_FILES,
  SCHEMA_PARITY_FOLDERS,
  checkBrowserLiveReadAllowlist,
  checkCmsManifestCoverage,
  checkContentFixtureParity,
  checkEventsFixtureParity,
  checkEventsPastFixtureParity,
  checkFixtureJsonSchemaParity,
  checkFixtureOverlayRoutesCompleteness,
  checkJournalFixtureParity,
  checkProductsDetailsFixtureParity,
  checkProductsFixtureParity,
  checkQuizFixtureParity,
  checkSearchFixtureParity,
  checkSiteReviewsFixtureParity,
  checkSocialFeedFixtureParity,
  checkTestSourceForLiveSnapshotPins,
  collectDeepSchemaKeys,
  detectLiveBrowserRouteConsumers,
  detectLiveDataReads,
  loadFolderJsonSchemaUnion,
  mergeJsonSchemaUnion,
  parseCmsAllowedSchemaKeys,
  parseCmsDataManifest
};
