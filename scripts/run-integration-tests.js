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
 * 2. Every `scripts/*.browser.test.js`, discovered by glob. That suffix is the
 *    contract: a suite that drives Puppeteer or Playwright carries it and is
 *    therefore excluded from the Node-only unit pool (run-unit-tests.js) and
 *    from the CI `qa` job, which sets PUPPETEER_SKIP_DOWNLOAD. Audit H-16/H-17.
 *
 * A suite in the fixed list that no longer exists is a hard failure, not a
 * silent skip -- the previous `.filter(existsSync)` meant deleting a gate made
 * the board greener (audit H-19).
 *
 * Output is buffered per suite so logs remain clean, readable, and non-interleaved.
 *
 * CI splits the pool across runners: `--shard=2/3` (or INTEGRATION_SHARD=2/3)
 * runs the second of three slices. The plan, and the rules that keep a suite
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
  shardFrom,
  planShards
} = require("./integration-shards.js");
const { runSuitePool } = require("./lib/parallel-test-runner.js");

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

const browserSuites = fs
  .readdirSync(SCRIPTS_DIR)
  .filter((f) => f.endsWith(".browser.test.js"))
  .sort();

if (!browserSuites.length) {
  console.error(
    "No scripts/*.browser.test.js suites found -- the browser-driven suites were renamed or deleted."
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

const isCi = Boolean(process.env.CI && process.env.CI !== "false" && process.env.CI !== "0");
let requestedWorkers = null;
try {
  requestedWorkers = parseWorkers(process.argv.slice(2), process.env);
} catch (err) {
  console.error(`Integration test runner: ${err.message}`);
  process.exit(1);
}

/* Suites that drive Playwright go to the one shard whose runner installs its
   engines. Detected from the source, so a new Playwright suite is pinned
   without anyone remembering to list it. */
const playwrightSuites = allSuites.filter((f) =>
  /require\((["'])playwright\1\)/.test(fs.readFileSync(path.join(SCRIPTS_DIR, f), "utf8"))
);

const suites = shard
  ? planShards(allSuites, shard.total, playwrightSuites)[shard.index - 1]
  : allSuites;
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

/* A suite that every shard runs a slice of is told which slice. */
function envFor(file) {
  const extra = {};
  if (shard && file === SPLIT_SUITE) {
    extra.A11Y_SHARD = `${shard.index}/${shard.total}`;
  }
  if (file === SPLIT_SUITE && !process.env.A11Y_CONCURRENCY) {
    extra.A11Y_CONCURRENCY = isCi ? "1" : "2";
  }
  if (!process.env.INTEGRATION_POOL_CONCURRENCY) {
    extra.INTEGRATION_POOL_CONCURRENCY = isCi ? "1" : "2";
  }
  return Object.keys(extra).length ? Object.assign({}, process.env, extra) : process.env;
}

const formatHeader = (res) =>
  `\n==================================================\n` +
  `--- ${res.file} (${(res.durationMs / 1000).toFixed(2)}s) ---\n` +
  `==================================================`;

(async () => {
  const failures = [];
  if (parallelSuites.length) {
    const res = await runSuitePool({
      suites: parallelSuites,
      maxWorkers,
      scriptsDir: SCRIPTS_DIR,
      cwd: ROOT_DIR,
      envFor,
      formatHeader
    });
    failures.push(...res.failures);
  }
  if (serialSuites.length) {
    const res = await runSuitePool({
      suites: serialSuites,
      maxWorkers: 1,
      scriptsDir: SCRIPTS_DIR,
      cwd: ROOT_DIR,
      envFor,
      formatHeader
    });
    failures.push(...res.failures);
  }

  console.log("\n" + "=".repeat(50));
  if (shard) console.log(`Shard ${shard.index}/${shard.total} of the integration pool.`);
  if (failures.length) {
    console.log(
      `Integration test suites: ${suites.length - failures.length}/${suites.length} passed.`
    );
    failures.forEach((f) => console.log(`  ✗ ${f}`));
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
