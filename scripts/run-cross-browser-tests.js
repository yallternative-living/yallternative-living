/**
 * @fileoverview Runs the full multi-engine cross-browser gate on Chromium,
 * Firefox, and WebKit via Playwright.
 *
 * Executes two phases and exits non-zero if any suite fails or any Playwright
 * engine is missing:
 *
 * 1. Fixed cross-browser gate (`cross-browser-check.js`), run alone
 *    (`maxWorkers: 1`) so its timing-sensitive rAF/hover frame sampling is
 *    isolated from CPU contention.
 * 2. Every multi-engine `scripts/*.browser.test.js` suite discovered by
 *    `partitionBrowserSuites()` (currently `challenger-m2-verification.browser.test.js`
 *    and `m4-adversarial-challenger.browser.test.js`), run concurrently in a
 *    bounded worker pool (`maxWorkers: 2` by default) after phase 1 completes.
 *
 * Both phases always run so a failure in phase 1 never hides regressions in
 * phase 2. Output is buffered per suite to prevent interleaved logs.
 *
 * Requires all three Playwright engines:
 *     npx playwright install --with-deps chromium firefox webkit
 *
 * Run: node scripts/run-cross-browser-tests.js [--workers=N]
 */

const fs = require("fs");
const path = require("path");
const { partitionBrowserSuites } = require("./integration-shards.js");
const {
  runSuitePool,
  parseTimeoutMs,
  writeFailureExcerpts,
  appendStepSummary
} = require("./lib/parallel-test-runner.js");

const SCRIPTS_DIR = __dirname;
const ROOT_DIR = path.resolve(SCRIPTS_DIR, "..");

const FIXED_SUITES = ["cross-browser-check.js"];

const missing = FIXED_SUITES.filter((f) => !fs.existsSync(path.join(SCRIPTS_DIR, f)));
if (missing.length) {
  missing.forEach((f) =>
    console.error(
      `Cross-browser suite scripts/${f} is listed in run-cross-browser-tests.js but does not exist.`
    )
  );
  console.error("Refusing to report a pass on a gate that silently vanished.");
  process.exit(1);
}

const { crossBrowserSuites } = partitionBrowserSuites(SCRIPTS_DIR);
if (!crossBrowserSuites.length) {
  console.error(
    "No multi-engine scripts/*.browser.test.js suites found -- check partitionBrowserSuites() in scripts/integration-shards.js."
  );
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
  if (raw === undefined && Object.hasOwn(env, "CROSS_BROWSER_WORKERS")) {
    raw = env.CROSS_BROWSER_WORKERS;
  }
  if (raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    throw new Error(`Invalid worker count "${raw}": expected a positive integer.`);
  }
  return Number(trimmed);
}

const DEFAULT_CROSS_BROWSER_TIMEOUT_MS = 300_000;

let requestedWorkers = null;
let suiteTimeoutMs = DEFAULT_CROSS_BROWSER_TIMEOUT_MS;
try {
  requestedWorkers = parseWorkers(process.argv.slice(2), process.env);
  suiteTimeoutMs =
    parseTimeoutMs(process.env, "CROSS_BROWSER_SUITE_TIMEOUT_MS") ??
    DEFAULT_CROSS_BROWSER_TIMEOUT_MS;
} catch (err) {
  console.error(`Cross-browser test runner: ${err.message}`);
  process.exit(1);
}

const totalSuites = FIXED_SUITES.length + crossBrowserSuites.length;
const defaultWorkers = 2;
const maxWorkers = Math.max(
  1,
  Math.min(requestedWorkers ?? defaultWorkers, crossBrowserSuites.length)
);

console.log(
  `Running ${totalSuites} cross-browser test suites (${FIXED_SUITES.length} isolated serial gate, ` +
    `then ${crossBrowserSuites.length} multi-engine suites across ${maxWorkers} worker${maxWorkers === 1 ? "" : "s"})...\n`
);

const formatHeader = (res) =>
  `\n==================================================\n` +
  `--- ${res.file} (${(res.durationMs / 1000).toFixed(2)}s) ---\n` +
  `==================================================`;

(async () => {
  const results = [];
  const failures = [];

  const serialRes = await runSuitePool({
    suites: FIXED_SUITES,
    maxWorkers: 1,
    scriptsDir: SCRIPTS_DIR,
    cwd: ROOT_DIR,
    timeoutMs: suiteTimeoutMs,
    formatHeader
  });
  results.push(...serialRes.results);
  failures.push(...serialRes.failures);

  const parallelRes = await runSuitePool({
    suites: crossBrowserSuites,
    maxWorkers,
    scriptsDir: SCRIPTS_DIR,
    cwd: ROOT_DIR,
    timeoutMs: suiteTimeoutMs,
    formatHeader
  });
  results.push(...parallelRes.results);
  failures.push(...parallelRes.failures);

  appendStepSummary(results, { title: "Cross-browser tests" });

  console.log("\n" + "=".repeat(50));
  if (failures.length) {
    console.log(
      `Cross-browser test suites: ${totalSuites - failures.length}/${totalSuites} passed.`
    );
    failures.forEach((f) => console.log(`  ✗ ${f}`));
    writeFailureExcerpts(results);
    console.log("=".repeat(50));
    process.exit(1);
  }
  console.log(`Cross-browser test suites: ${totalSuites}/${totalSuites} passed.`);
  console.log("=".repeat(50));
  process.exit(0);
})().catch((err) => {
  console.error("Cross-browser test runner crashed:", err);
  process.exit(1);
});
