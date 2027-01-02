/**
 * @fileoverview Runs all integration test suites across isolated local server ports
 * in parallel using a worker pool and aggregates the results.
 *
 * Two sets of suites run concurrently:
 *
 * 1. A fixed list of browser gates that are not named `*.test.js`:
 *    - puppeteer_tests.js (port 8082)
 *    - extended_qa_test.js (port 8083)
 *    - a11y-check.js (port 8084)
 *    - test-m2-ugc-strip.js (port 8085)
 *    - security_stress_test.js (port 8086)
 *    - reveal-check.js (port 8087)
 *
 * 2. Every Chromium-only `scripts/*.browser.test.js`, discovered by
 *    `partitionBrowserSuites()` in `scripts/integration-shards.js`. That suffix
 *    is the contract: a suite that drives Puppeteer or Playwright carries it and
 *    is therefore excluded from the Node-only unit pool (run-unit-tests.js) and
 *    from the CI `qa` job, which installs no browsers. Audit H-16/H-17.
 *    Multi-engine Playwright suites (using Firefox or WebKit) auto-route to
 *    `scripts/run-cross-browser-tests.js` (`npm run test:cross-browser`).
 *
 * A suite in the fixed list that no longer exists is a hard failure, not a
 * silent skip -- the previous `.filter(existsSync)` meant deleting a gate made
 * the board greener (audit H-19).
 *
 * Output is buffered per suite so logs remain clean, readable, and non-interleaved.
 *
 * CI splits the pool across runners: `--shard=2/8` (or INTEGRATION_SHARD=2/8)
 * runs the second of eight slices. The plan, and the rules that keep a suite
 * from falling between slices, live in scripts/integration-shards.js. With no
 * shard this runs everything, which is what a local run and
 * `npm run test:integration` do.
 *
 * Run: node scripts/run-integration-tests.js [--shard=INDEX/TOTAL]
 */

const fs = require("fs");
const path = require("path");
const {
  SUITE_SECONDS,
  SPLIT_SUITE,
  SERIAL_SUITES,
  partitionBrowserSuites,
  shardFrom,
  planShards
} = require("./integration-shards.js");
const {
  runSuitePool,
  parseTimeoutMs,
  writeFailureExcerpts,
  appendStepSummary
} = require("./lib/parallel-test-runner.js");

const SCRIPTS_DIR = __dirname;
const ROOT_DIR = path.resolve(SCRIPTS_DIR, "..");

const FIXED_SUITES = [
  "puppeteer_tests.js",
  "extended_qa_test.js",
  "security_stress_test.js",
  "test-m2-ugc-strip.js",
  "reveal-check.js",
  "a11y-check.js"
];

/* Suites whose own resolvePoolConcurrency({ ciDefault }) is calibrated for
   isolated BrowserContexts on CI and should not be forced down to 1 when
   INTEGRATION_POOL_CONCURRENCY is unset. Currently empty: all suites
   serialize internal BrowserContexts on CI to avoid four-worker CDP contention. */
const CI_SELF_TUNED_CONCURRENCY_SUITES = new Set();

const DEFAULT_SUITE_SECONDS = 15;
const INTEGRATION_TIMEOUT_FLOOR_MS = 120_000;
const INTEGRATION_TIMEOUT_MULTIPLIER = 3;

function isCiEnv(env) {
  return Boolean(env && env.CI && env.CI !== "false" && env.CI !== "0");
}

function parseWorkers(argv, env) {
  let raw;
  for (const arg of argv) {
    if (arg === "--workers") {
      throw new Error("--workers requires a positive integer value (use --workers=N).");
    }
    if (arg.startsWith("--workers=")) {
      raw = arg.slice("--workers=".length);
    }
  }
  if (raw === undefined && Object.hasOwn(env, "INTEGRATION_WORKERS")) {
    raw = env.INTEGRATION_WORKERS;
  }
  if (raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    throw new Error(`Invalid worker count "${raw}": expected a positive integer.`);
  }
  return Number(trimmed);
}

/* A suite that every shard runs a slice of is told which slice. */
function envFor(file, options = {}) {
  const baseEnv = options.env || process.env;
  const ci = options.isCi !== undefined ? options.isCi : isCiEnv(baseEnv);
  const activeShard = options.shard !== undefined ? options.shard : null;
  const extra = {};
  if (activeShard && file === SPLIT_SUITE) {
    extra.A11Y_SHARD = `${activeShard.index}/${activeShard.total}`;
  }
  if (file === SPLIT_SUITE && !baseEnv.A11Y_CONCURRENCY) {
    extra.A11Y_CONCURRENCY = ci ? "1" : "2";
  }
  if (
    !baseEnv.INTEGRATION_POOL_CONCURRENCY &&
    !(ci && CI_SELF_TUNED_CONCURRENCY_SUITES.has(file))
  ) {
    extra.INTEGRATION_POOL_CONCURRENCY = ci ? "1" : "2";
  }
  return Object.keys(extra).length ? Object.assign({}, baseEnv, extra) : baseEnv;
}

function timeoutFor(file, options = {}) {
  const overrideMs = options.timeoutOverrideMs !== undefined ? options.timeoutOverrideMs : null;
  if (overrideMs !== null) return overrideMs;
  const activeShard = options.shard !== undefined ? options.shard : null;
  const baseSeconds = Object.hasOwn(SUITE_SECONDS, file)
    ? SUITE_SECONDS[file]
    : DEFAULT_SUITE_SECONDS;
  const expectedSeconds =
    activeShard && file === SPLIT_SUITE ? baseSeconds / activeShard.total : baseSeconds;
  return Math.max(
    INTEGRATION_TIMEOUT_FLOOR_MS,
    Math.ceil(expectedSeconds * INTEGRATION_TIMEOUT_MULTIPLIER) * 1000
  );
}

const formatHeader = (res) =>
  `\n==================================================\n` +
  `--- ${res.file} (${(res.durationMs / 1000).toFixed(2)}s) ---\n` +
  `==================================================`;

module.exports = {
  FIXED_SUITES,
  CI_SELF_TUNED_CONCURRENCY_SUITES,
  parseWorkers,
  envFor,
  timeoutFor
};

if (require.main === module) {
  const missing = FIXED_SUITES.filter((f) => !fs.existsSync(path.join(SCRIPTS_DIR, f)));
  if (missing.length) {
    missing.forEach((f) =>
      console.error(
        `Integration suite scripts/${f} is listed in run-integration-tests.js but does not exist.`
      )
    );
    console.error("Refusing to report a pass on a gate that silently vanished.");
    process.exit(1);
  }

  const { integrationBrowserSuites: browserSuites } = partitionBrowserSuites(SCRIPTS_DIR);

  if (!browserSuites.length) {
    console.error(
      "No Chromium-only scripts/*.browser.test.js suites found -- the browser-driven suites were renamed or deleted."
    );
    process.exit(1);
  }

  /* The whole pool, always. A shard takes its slice from this list, never from
     a list of its own, so the missing-suite guard above runs in every shard and
     the slices cannot drift apart. */
  const allSuites = FIXED_SUITES.concat(browserSuites);

  let shard = null;
  try {
    shard = shardFrom(process.argv.slice(2), process.env, "INTEGRATION_SHARD");
  } catch (err) {
    console.error(`Integration test runner: ${err.message}`);
    process.exit(1);
  }

  const isCi = isCiEnv(process.env);
  let requestedWorkers = null;
  let timeoutOverrideMs = null;
  try {
    requestedWorkers = parseWorkers(process.argv.slice(2), process.env);
    timeoutOverrideMs = parseTimeoutMs(process.env, "INTEGRATION_SUITE_TIMEOUT_MS");
  } catch (err) {
    console.error(`Integration test runner: ${err.message}`);
    process.exit(1);
  }

  const suites = shard ? planShards(allSuites, shard.total)[shard.index - 1] : allSuites;
  if (!suites.length) {
    console.error(
      `Shard ${shard.index}/${shard.total} was planned with no suites: more shards than work. ` +
        "Lower the shard count rather than reporting a pass for a runner that tested nothing."
    );
    process.exit(1);
  }

  /* Suites in SERIAL_SUITES (imported from integration-shards.js so the planner
     and runner share one source of truth) run serially with maxWorkers: 1 after
     the parallel pool finishes. */
  const parallelSuites = suites
    .filter((f) => !SERIAL_SUITES.has(f))
    .sort((a, b) => {
      const diff = (SUITE_SECONDS[b] || 0) - (SUITE_SECONDS[a] || 0);
      return diff !== 0 ? diff : a.localeCompare(b);
    });
  const serialSuites = suites.filter((f) => SERIAL_SUITES.has(f));

  const defaultWorkers = 4;
  const maxWorkers = Math.max(
    1,
    Math.min(requestedWorkers ?? defaultWorkers, parallelSuites.length || 1)
  );
  if (shard) {
    console.log(
      `Shard ${shard.index}/${shard.total}: ${suites.length} of ${allSuites.length} integration test suites ` +
        `(${SPLIT_SUITE} runs its own slice in every shard).`
    );
    suites.forEach((f) => console.log(`  - ${f}`));
  }
  console.log(
    `Running ${suites.length} integration test suites (${parallelSuites.length} in parallel across ${maxWorkers} workers` +
      (serialSuites.length ? `, then ${serialSuites.length} serially` : "") +
      `)...\n`
  );

  const suiteEnvFor = (file) => envFor(file, { env: process.env, isCi, shard });
  const suiteTimeoutFor = (file) => timeoutFor(file, { shard, timeoutOverrideMs });

  (async () => {
    const results = [];
    const failures = [];
    if (parallelSuites.length) {
      const res = await runSuitePool({
        suites: parallelSuites,
        maxWorkers,
        scriptsDir: SCRIPTS_DIR,
        cwd: ROOT_DIR,
        envFor: suiteEnvFor,
        timeoutFor: suiteTimeoutFor,
        formatHeader
      });
      results.push(...res.results);
      failures.push(...res.failures);
    }
    if (serialSuites.length) {
      const res = await runSuitePool({
        suites: serialSuites,
        maxWorkers: 1,
        scriptsDir: SCRIPTS_DIR,
        cwd: ROOT_DIR,
        envFor: suiteEnvFor,
        timeoutFor: suiteTimeoutFor,
        formatHeader
      });
      results.push(...res.results);
      failures.push(...res.failures);
    }

    appendStepSummary(results, {
      title: shard ? `Integration tests (shard ${shard.index}/${shard.total})` : "Integration tests"
    });

    console.log("\n" + "=".repeat(50));
    if (shard) console.log(`Shard ${shard.index}/${shard.total} of the integration pool.`);
    if (failures.length) {
      console.log(
        `Integration test suites: ${suites.length - failures.length}/${suites.length} passed.`
      );
      failures.forEach((f) => console.log(`  ✗ ${f}`));
      writeFailureExcerpts(results);
      console.log("=".repeat(50));
      process.exit(1);
    }
    console.log(`Integration test suites: ${suites.length}/${suites.length} passed.`);
    console.log("=".repeat(50));
    process.exit(0);
  })().catch((err) => {
    console.error("Integration test runner crashed:", err);
    process.exit(1);
  });
}
