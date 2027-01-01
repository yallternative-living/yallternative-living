/**
 * @fileoverview Splits the integration pool across CI runners.
 *
 * `npm run test:integration` is about 1,100 suite-seconds of Chromium browser
 * work. On one four-core runner the pool already runs four suites at a time, so
 * the only way left to make it faster is more runners: `--shard=2/8` runs the
 * second of eight slices, and the `integration` job in
 * .github/workflows/test.yml starts one uniform Chromium-only runner per slice.
 *
 * The rule a sharded gate has to keep is that nothing falls between the
 * slices. Three things hold that here:
 *
 *   - Every shard computes the plan from the same full suite list, so a suite
 *     is in exactly one slice by construction, never by agreement between
 *     runners. scripts/integration-shards.test.js asserts it for every shard
 *     count from 1 to 8 against the real scripts/ directory.
 *   - The runner still builds the full list first, so a fixed suite that has
 *     gone missing fails every shard by name, as it did before.
 *   - The same test reads the workflow and fails if its matrix and the
 *     `--shard=N/TOTAL` it passes disagree: a matrix of [1, 2] against a total
 *     of 3 would be a third of the gate silently never running.
 *
 * Multi-engine Playwright suites (any `*.browser.test.js` that requires
 * `playwright` and references `firefox` or `webkit`) are routed by
 * `partitionBrowserSuites()` to `scripts/run-cross-browser-tests.js`
 * (`npm run test:cross-browser`), which runs on the 3-engine `cross-browser`
 * CI runner. Every remaining `*.browser.test.js` suite runs Chromium-only in
 * the sharded `integration` pool with zero shard 1 pinning.
 *
 * One suite is placed by rule rather than by weight:
 *
 *   - a11y-check.js is the longest suite by far (one page at a time, every
 *     page in two themes), so it runs in EVERY shard and scans only its own
 *     slice of the pages (see sliceUnits; the runner passes A11Y_SHARD).
 *
 * Suites in SERIAL_SUITES run alone (maxWorkers: 1) after the parallel pool
 * finishes, so each second of serial runtime adds 1s of wall-clock time
 * (POOL_WORKERS parallel suite-seconds) to its shard.
 *
 * Everything else is packed longest-first into whichever shard is lightest.
 * Every discovered integration suite must have a positive entry in
 * SUITE_SECONDS; scripts/integration-shards.test.js fails `npm test` on any
 * missing or stale key so weights cannot silently drift to the fallback.
 */

const fs = require("fs");
const path = require("path");

const DIRECT_PLAYWRIGHT_RE = /require\((["'])playwright\1\)/;
const MULTI_ENGINE_RE = /\b(?:firefox|webkit)\b/;

/**
 * Returns true when a browser suite source requires Playwright directly and
 * exercises Firefox or WebKit, meaning it must run on the 3-engine
 * `cross-browser` runner rather than the Chromium-only `integration` pool.
 * @param {string} source
 * @return {boolean}
 */
function isMultiEnginePlaywrightSource(source) {
  return DIRECT_PLAYWRIGHT_RE.test(source) && MULTI_ENGINE_RE.test(source);
}

/**
 * Partitions all `scripts/*.browser.test.js` suites into two disjoint,
 * exhaustive lists: Chromium-only suites for `run-integration-tests.js` and
 * multi-engine Playwright suites for `run-cross-browser-tests.js`.
 * @param {string} scriptsDir
 * @return {{browserSuites: !Array<string>, integrationBrowserSuites: !Array<string>, crossBrowserSuites: !Array<string>}}
 */
function partitionBrowserSuites(scriptsDir) {
  const browserSuites = fs
    .readdirSync(scriptsDir)
    .filter((f) => f.endsWith(".browser.test.js"))
    .sort();
  const integrationBrowserSuites = [];
  const crossBrowserSuites = [];
  for (const file of browserSuites) {
    const src = fs.readFileSync(path.join(scriptsDir, file), "utf8");
    if (isMultiEnginePlaywrightSource(src)) {
      crossBrowserSuites.push(file);
    } else {
      integrationBrowserSuites.push(file);
    }
  }
  return { browserSuites, integrationBrowserSuites, crossBrowserSuites };
}

/* Wall-clock seconds per suite, calibrated on 2027-01-01 post-Batch 72
   (commit 3932eb41; normalized to main CI runs 53142816889, 53144468929,
   53146134753, 53150754266, and 53181673309) across a four-worker pool
   (matching ubuntu-latest's four-core runner; conservative Math.ceil integer
   seconds from the measured 8-shard logs via parseSuiteDurations). Refresh
   from CI shard logs via parseSuiteDurations() when shards drift apart. */
const SUITE_SECONDS = {
  "a11y-check.js": 277,
  "shop-grid-ux.browser.test.js": 131,
  "mobile-touch-targets.browser.test.js": 103,
  "a11y-focus-live.browser.test.js": 102,
  "pdp-buy-box-sweep.browser.test.js": 102,
  "cart-drawer-layout-core.browser.test.js": 97,
  "quiz-flow.browser.test.js": 95,
  "thank-you-page.browser.test.js": 95,
  "reveal-check.js": 90,
  "puppeteer_tests.js": 86,
  "gift-card-layout.browser.test.js": 80,
  "cms-editor-mobile-usability-editor.browser.test.js": 85,
  "orders-page.browser.test.js": 79,
  "pdp-buy-box-interactions.browser.test.js": 79,
  "extended_qa_test.js": 76,
  "cart-drawer-layout-flows.browser.test.js": 69,
  "cms-editor-mobile-usability-overlays.browser.test.js": 65,
  "promo-code-drawer.browser.test.js": 56,
  "mobile-variant-select-font-size.browser.test.js": 55,
  "custom-box-mobile-sticky.browser.test.js": 53,
  "cms-new-entry-unsaved-guard.browser.test.js": 50,
  "post-purchase-live-audit.browser.test.js": 50,
  "compare-modal-layout.browser.test.js": 49,
  "challenger-search-interaction.browser.test.js": 47,
  "text-layout-wide.browser.test.js": 44,
  "translation-privacy-flow.browser.test.js": 40,
  "cart-entry-points.browser.test.js": 38,
  "mobile-shop-layout.browser.test.js": 38,
  "gift-set-variants.browser.test.js": 37,
  "i18n-five-flows.browser.test.js": 37,
  "wishlist-drawer-layout.browser.test.js": 36,
  "landscape-button-wrap.browser.test.js": 34,
  "welcome.browser.test.js": 33,
  "m2-search-variant-adversarial.browser.test.js": 32,
  "modal-cart-handoff.browser.test.js": 32,
  "loyalty-otp.browser.test.js": 30,
  "text-layout-narrow.browser.test.js": 30,
  "challenger1-translation-adversarial.browser.test.js": 28,
  "shop-audit-fixes.browser.test.js": 28,
  "pdp-bundles.browser.test.js": 27,
  "test-challenger2-m3-m4-adversarial.browser.test.js": 26,
  "cms-preview.browser.test.js": 25,
  "lazy-chunk-resilience.browser.test.js": 24,
  "cms-labels-dom-parity.browser.test.js": 23,
  "gift-card-eastern-cart.browser.test.js": 23,
  "security_stress_test.js": 23,
  "test-challenger-final-r3.browser.test.js": 23,
  "events-market-alert.browser.test.js": 22,
  "events-card-layout.browser.test.js": 21,
  "phase3-features.browser.test.js": 21,
  "test-challenger2-adversarial.browser.test.js": 19,
  "tablet-filter-layout.browser.test.js": 17,
  "pdp-mobile-touch-type-floor.browser.test.js": 16,
  "safety-report.browser.test.js": 16,
  "live-stock.browser.test.js": 15,
  "test-m2-ugc-strip.js": 15,
  "translator-lazy-locales.browser.test.js": 15,
  "challenger-adversarial-suite.browser.test.js": 14,
  "challenger-r2-r5-adversarial.browser.test.js": 14,
  "contact-form.browser.test.js": 14,
  "express-checkout-pdp.browser.test.js": 14,
  "gift-receipt.browser.test.js": 14,
  "minified-build.browser.test.js": 14,
  "hidden-attribute-safeguard.browser.test.js": 13,
  "medical-query-router.browser.test.js": 13,
  "referrals-ui.browser.test.js": 12,
  "quote-card-layout.browser.test.js": 11,
  "announcement-bar-crowding.browser.test.js": 10,
  "challenger-m3-stress.browser.test.js": 10,
  "review-photo-tray.browser.test.js": 10,
  "free-salve-promo.browser.test.js": 9,
  "recently-viewed.browser.test.js": 9,
  "per-size-stock.browser.test.js": 8,
  "recently-viewed-cta-wrap.browser.test.js": 8,
  "shop-pdp-live-audit.browser.test.js": 8,
  "admin-help-mobile-ergonomics.browser.test.js": 7,
  "ritual-variant-pickers.browser.test.js": 7,
  "translator-script-order.browser.test.js": 7,
  "service-worker-offline.browser.test.js": 6,
  "shop-hydration-lcp.browser.test.js": 6,
  "footer-mobile-layout.browser.test.js": 5,
  "restock-modal.browser.test.js": 5,
  "challenger-m4-stress.browser.test.js": 4,
  "faq-filter.browser.test.js": 4
};
const DEFAULT_SUITE_SECONDS = 15;

/* Parallel worker cap on CI (ubuntu-latest has 4 cores; run-integration-tests.js
   caps maxWorkers at 4). Used to convert wall-clock overhead and serial suite
   seconds into equivalent parallel suite-seconds. */
const POOL_WORKERS = 4;

/* The suite every shard runs a slice of. */
const SPLIT_SUITE = "a11y-check.js";

/* Suites that enforce wall-clock SLA budgets (e.g., smoke-test < 3000ms median
   on CI) measure CPU contention rather than code speed when run concurrently
   with three headless browser suites on a 4-core runner. Run them serially
   with maxWorkers: 1 after the parallel pool finishes. Exported as the single
   source of truth for both the planner and run-integration-tests.js. */
const SERIAL_SUITES = new Set(["test-challenger2-m3-m4-adversarial.browser.test.js"]);

/**
 * Parses "2/3" into { index: 2, total: 3 }. Anything else throws: a shard
 * spec that cannot be read must stop the run, because the two ways of
 * guessing (run everything, run nothing) are a slow gate and an empty one.
 * @param {string} spec
 * @return {{index: number, total: number}}
 */
function parseShard(spec) {
  const m = /^(\d+)\/(\d+)$/.exec(String(spec).trim());
  if (!m) throw new Error(`Shard "${spec}" is not of the form INDEX/TOTAL, e.g. 2/3.`);
  const index = Number(m[1]);
  const total = Number(m[2]);
  if (total < 1 || index < 1 || index > total) {
    throw new Error(`Shard "${spec}" is out of range: INDEX runs from 1 to TOTAL.`);
  }
  return { index, total };
}

/**
 * Reads the shard for this process: `--shard=I/N` on the command line wins,
 * then the named environment variable. Returns null when neither is set,
 * which means "run everything".
 * @param {!Array<string>} argv
 * @param {!Object<string, string|undefined>} env
 * @param {string} envName
 * @return {?{index: number, total: number}}
 */
function shardFrom(argv, env, envName) {
  const flag = argv.find((a) => a === "--shard" || a.startsWith("--shard="));
  if (flag) {
    if (flag === "--shard") throw new Error("Write the shard as --shard=INDEX/TOTAL.");
    return parseShard(flag.slice("--shard=".length));
  }
  const fromEnv = env[envName];
  return fromEnv ? parseShard(fromEnv) : null;
}

function secondsFor(file) {
  return Object.hasOwn(SUITE_SECONDS, file) ? SUITE_SECONDS[file] : DEFAULT_SUITE_SECONDS;
}

function effectiveWeightFor(file, serialSet) {
  const secs = secondsFor(file);
  return serialSet.has(file) ? secs * POOL_WORKERS : secs;
}

/**
 * Estimates a planned shard's effective load in equivalent parallel
 * suite-seconds, matching the model planShards() optimizes:
 *   - split suite (`a11y-check.js`): SUITE_SECONDS / total
 *   - serial post-pool suite: SUITE_SECONDS * POOL_WORKERS
 *   - parallel suite: SUITE_SECONDS
 * Dividing by POOL_WORKERS yields estimated wall-clock seconds.
 * @param {!Array<string>} bin
 * @param {{total: number, serialSuites?: !Iterable<string>}} opts
 * @return {number}
 */
function estimateShardLoad(bin, opts) {
  const total = opts.total;
  const serial = opts.serialSuites ? new Set(opts.serialSuites) : SERIAL_SUITES;
  let load = 0;
  for (const file of bin) {
    if (file === SPLIT_SUITE) {
      load += secondsFor(file) / total;
    } else {
      load += effectiveWeightFor(file, serial);
    }
  }
  return load;
}

/**
 * Plans every shard at once. Deterministic for a given suite list, so each
 * runner arrives at the same answer on its own.
 * @param {!Array<string>} suites Every suite, as the runner lists them.
 * @param {number} total Number of shards.
 * @param {!Iterable<string>=} serialSuites Suites run serially after the pool.
 * @return {!Array<!Array<string>>} One list per shard; [0] is shard 1.
 */
function planShards(suites, total, serialSuites) {
  if (!Number.isInteger(total) || total < 1) throw new Error(`Bad shard count: ${total}`);
  if (new Set(suites).size !== suites.length) {
    throw new Error("The suite list names a suite twice; a shard plan needs each one once.");
  }
  const serial = serialSuites === undefined ? SERIAL_SUITES : new Set(serialSuites);
  const bins = Array.from({ length: total }, () => []);
  const load = new Array(total).fill(0);

  if (suites.includes(SPLIT_SUITE)) {
    for (let i = 0; i < total; i++) {
      bins[i].push(SPLIT_SUITE);
      load[i] += secondsFor(SPLIT_SUITE) / total;
    }
  }
  const rest = [];
  suites.forEach((file) => {
    if (file === SPLIT_SUITE) return;
    rest.push(file);
  });
  rest
    .sort(
      (a, b) =>
        effectiveWeightFor(b, serial) - effectiveWeightFor(a, serial) ||
        (a < b ? -1 : a > b ? 1 : 0)
    )
    .forEach((file) => {
      let lightest = 0;
      for (let i = 1; i < total; i++) if (load[i] < load[lightest]) lightest = i;
      bins[lightest].push(file);
      load[lightest] += effectiveWeightFor(file, serial);
    });
  return bins;
}

/**
 * The slice of a split suite's work units that belongs to one shard: unit k
 * goes to shard (k mod total) + 1. Round-robin rather than contiguous so the
 * slow pages (the product pages sit together at the end of the list) are
 * spread across the shards. With no shard, everything.
 * @param {!Array<T>} units
 * @param {?{index: number, total: number}} shard
 * @return {!Array<T>}
 * @template T
 */
function sliceUnits(units, shard) {
  if (!shard) return units.slice();
  return units.filter((_, k) => k % shard.total === shard.index - 1);
}

const SUITE_DURATION_HEADER_RE =
  /(?:^|\s)---\s+([A-Za-z0-9._-]+\.js)\s+\((\d+(?:\.\d+)?)s\)\s+---$/;

/**
 * Parses `--- <file> (<secs>s) ---` duration headers emitted by
 * `scripts/run-integration-tests.js` across one or more shard logs.
 *
 * Repeated `SPLIT_SUITE` (`a11y-check.js`) slices are summed across shards to
 * produce the full suite weight; any other repeated suite entry is averaged.
 * Every returned weight is rounded to a positive integer (>= 1) so sub-second
 * suites satisfy the positive finite number gate in integration-shards.test.js.
 * Unrelated log lines are ignored.
 *
 * @param {string|!Array<string>} logs Raw stdout log text (or array of shard logs).
 * @return {!Object<string, number>} Map of suite filename to rounded integer seconds.
 */
function parseSuiteDurations(logs) {
  const chunks = typeof logs === "string" ? [logs] : Array.isArray(logs) ? logs : [];
  const totals = Object.create(null);
  const counts = Object.create(null);

  for (const chunk of chunks) {
    if (typeof chunk !== "string" || !chunk) continue;
    for (const rawLine of chunk.split(/\r?\n/)) {
      const match = SUITE_DURATION_HEADER_RE.exec(rawLine.trim());
      if (!match) continue;
      const file = match[1];
      const secs = Number(match[2]);
      if (!Number.isFinite(secs)) continue;
      totals[file] = (totals[file] || 0) + secs;
      counts[file] = (counts[file] || 0) + 1;
    }
  }

  const durations = {};
  for (const file of Object.keys(totals)) {
    const secs = file === SPLIT_SUITE ? totals[file] : totals[file] / counts[file];
    durations[file] = Math.max(1, Math.round(secs));
  }
  return durations;
}

module.exports = {
  DIRECT_PLAYWRIGHT_RE,
  MULTI_ENGINE_RE,
  SUITE_SECONDS,
  POOL_WORKERS,
  SPLIT_SUITE,
  SERIAL_SUITES,
  isMultiEnginePlaywrightSource,
  partitionBrowserSuites,
  parseShard,
  shardFrom,
  estimateShardLoad,
  planShards,
  sliceUnits,
  parseSuiteDurations
};
