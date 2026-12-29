/**
 * @fileoverview Splits the integration pool across CI runners.
 *
 * `npm run test:integration` is about 1,100 suite-seconds of browser work. On
 * one four-core runner the pool already runs four suites at a time, so the
 * only way left to make it faster is more runners: `--shard=2/3` runs the
 * second of three slices, and the `integration` job in
 * .github/workflows/test.yml starts one runner per slice.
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
 * Two suites are placed by rule rather than by weight:
 *
 *   - a11y-check.js is the longest suite by far (one page at a time, every
 *     page in two themes), so it runs in EVERY shard and scans only its own
 *     slice of the pages (see sliceUnits; the runner passes A11Y_SHARD).
 *   - Suites that drive Playwright are pinned to shard 1, the only shard whose
 *     runner installs the Playwright engines and the system libraries WebKit
 *     needs.
 *
 * Everything else is packed longest-first into whichever shard is lightest.
 * SUITE_SECONDS is only a balancing hint: a suite missing from it, or a stale
 * number, makes the shards uneven, never incomplete.
 */

/* Wall-clock seconds per suite, read off the CI run of 2026-12-10 (four
   workers on ubuntu-latest). Refresh from a run's "--- file (12.34s) ---"
   lines when the shards drift apart. */
const SUITE_SECONDS = {
  "a11y-check.js": 228,
  "text-layout.browser.test.js": 127,
  "cms-editor-mobile-usability.browser.test.js": 140,
  "puppeteer_tests.js": 95,
  "extended_qa_test.js": 68,
  "challenger-m2-verification.browser.test.js": 56,
  "m4-adversarial-challenger.browser.test.js": 48,
  "reveal-check.js": 47,
  "gift-card-layout.browser.test.js": 43,
  "shop-audit-fixes.browser.test.js": 40,
  "post-purchase-live-audit.browser.test.js": 39,
  "translation-privacy-flow.browser.test.js": 37,
  "cart-drawer-layout.browser.test.js": 35,
  "security_stress_test.js": 30,
  "promo-code-drawer.browser.test.js": 30,
  "challenger-search-interaction.browser.test.js": 29,
  "modal-cart-handoff.browser.test.js": 27,
  "challenger1-translation-adversarial.browser.test.js": 25,
  "gift-set-variants.browser.test.js": 24,
  "m2-search-variant-adversarial.browser.test.js": 23,
  "test-challenger2-m3-m4-adversarial.browser.test.js": 21,
  "test-challenger2-adversarial.browser.test.js": 20,
  "test-challenger-final-r3.browser.test.js": 20,
  "test-m2-ugc-strip.js": 16,
  "medical-query-router.browser.test.js": 15,
  "challenger-adversarial-suite.browser.test.js": 14,
  "orders-page.browser.test.js": 14,
  "challenger-r2-r5-adversarial.browser.test.js": 12,
  "cms-preview.browser.test.js": 11,
  "minified-build.browser.test.js": 11,
  "safety-report.browser.test.js": 20,
  "recently-viewed.browser.test.js": 25,
  "mobile-variant-select-font-size.browser.test.js": 55,
  "cms-new-entry-unsaved-guard.browser.test.js": 35,
  "mobile-touch-targets.browser.test.js": 35,
  "footer-mobile-layout.browser.test.js": 20
};
const DEFAULT_SUITE_SECONDS = 15;

/* The suite every shard runs a slice of. */
const SPLIT_SUITE = "a11y-check.js";

/* The shard whose runner has the Playwright engines. */
const PLAYWRIGHT_SHARD = 1;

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

/**
 * Plans every shard at once. Deterministic for a given suite list, so each
 * runner arrives at the same answer on its own.
 * @param {!Array<string>} suites Every suite, as the runner lists them.
 * @param {number} total Number of shards.
 * @param {!Array<string>=} playwrightSuites Suites that need Playwright.
 * @return {!Array<!Array<string>>} One list per shard; [0] is shard 1.
 */
function planShards(suites, total, playwrightSuites) {
  if (!Number.isInteger(total) || total < 1) throw new Error(`Bad shard count: ${total}`);
  if (new Set(suites).size !== suites.length) {
    throw new Error("The suite list names a suite twice; a shard plan needs each one once.");
  }
  const pinned = new Set(playwrightSuites || []);
  const bins = Array.from({ length: total }, () => []);
  const load = new Array(total).fill(0);

  if (suites.includes(SPLIT_SUITE)) {
    for (let i = 0; i < total; i++) {
      bins[i].push(SPLIT_SUITE);
      load[i] += secondsFor(SPLIT_SUITE) / total;
    }
  }
  const pinnedBin = Math.min(PLAYWRIGHT_SHARD, total) - 1;
  const rest = [];
  suites.forEach((file) => {
    if (file === SPLIT_SUITE) return;
    if (pinned.has(file)) {
      bins[pinnedBin].push(file);
      load[pinnedBin] += secondsFor(file);
    } else {
      rest.push(file);
    }
  });
  rest
    .sort((a, b) => secondsFor(b) - secondsFor(a) || (a < b ? -1 : a > b ? 1 : 0))
    .forEach((file) => {
      let lightest = 0;
      for (let i = 1; i < total; i++) if (load[i] < load[lightest]) lightest = i;
      bins[lightest].push(file);
      load[lightest] += secondsFor(file);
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

module.exports = {
  SUITE_SECONDS,
  SPLIT_SUITE,
  PLAYWRIGHT_SHARD,
  parseShard,
  shardFrom,
  planShards,
  sliceUnits
};
