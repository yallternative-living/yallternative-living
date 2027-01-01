/**
 * @fileoverview Runs every Node-only scripts/*.test.js unit suite across a
 * parallel worker pool and aggregates the results.
 *
 * These suites cover cart pricing, the Cloudflare Worker's checkout/tax/
 * gift-card math, the build-data compiler, main.js behaviour, the social-feed
 * sync, global search, and the translator.
 *
 * SCOPE: `*.browser.test.js` is deliberately excluded. Those suites drive a
 * real Chromium (Puppeteer) or all three Playwright engines, so they belong to
 * `scripts/run-integration-tests.js` and the CI `browser` job that installs
 * the engines -- not to this pool, which the CI `qa` job runs with
 * PUPPETEER_SKIP_DOWNLOAD set. Seven browser-driven suites used to be globbed
 * in here, which is why the `qa` job could not pass (audit H-16/H-17).
 *
 * Suites are run concurrently across CPU cores using a worker pool.
 * Output is cleanly buffered per test suite and printed on completion so
 * log messages never interleave, and exit codes accurately reflect failures.
 *
 * Every suite runs even when an earlier one fails -- one broken file should
 * still report the state of the rest, not hide it.
 *
 * Run: node scripts/run-unit-tests.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  runSuite,
  runSuitePool,
  formatFailure,
  parseTimeoutMs,
  isGitHubActionsEnv,
  writeSuiteResult,
  writeFailureExcerpts,
  appendStepSummary
} = require("./lib/parallel-test-runner.js");

const SCRIPTS_DIR = __dirname;
const ROOT_DIR = path.resolve(SCRIPTS_DIR, "..");

/**
 * Node-only gates that predate the `*.test.js` convention and were therefore
 * referenced by nothing (audit H-19: ~126 KB of tests wired into no npm
 * script). They run sequentially after the pool because
 * verify-build-reproducibility.js shells out to the site build six times and
 * must not race the suites that read generated files.
 */
const FIXED_GATES = [
  // smoke-test.test.js spawns scripts/smoke-test.js, whose first stage runs the
  // real build-site-data.js against the live tree. Inside the parallel pool
  // that rewrote every top-level page (twice: footer injection, then the
  // global-config pass) while the other suites were reading them, and any
  // suite that read thank-you.html between the two writes failed on copy
  // that was mid-rewrite (worker-retention's footer-form assertion, found
  // 2026-09-02). It runs here, after the pool, for the same reason
  // verify-build-reproducibility.js does.
  "smoke-test.test.js",
  // Same hazard, found the same way (2026-09-02 live-audit fix pass): this one
  // calls buildScript.buildSiteData() in-process rather than spawning
  // scripts/smoke-test.js, so the grep that caught smoke-test.test.js -- for
  // suites that shell out -- missed it. It is the same full site build,
  // rewriting every top-level page twice while the pool reads them, and it is
  // what made worker-retention.test.js's footer-form assertion fail
  // intermittently: it read thank-you.html in the window after the footer
  // block was injected and before the kitFormAction marker was resolved. Any
  // future suite that runs the real build belongs on this list, whether it
  // spawns it or requires it.
  "m1-compilation-challenger.test.js",
  "verify-pdp-metadata.js",
  // Asserts determinism: verifies that five successive rebuilds produce zero
  // diffs across all generated files (products, journal pages, sitemap, feed,
  // assets, etc.). Runs sequentially after the parallel pool to avoid filesystem races.
  "verify-build-reproducibility.js"
];

const HEAVY_FIRST = [
  "cms-post-merge-isolation.test.js",
  "doc-parity.test.js",
  "repo-hygiene.test.js",
  "live-data-test-policy.test.js",
  "build-site-data.test.js",
  "express-checkout.test.js",
  "storefront-upgrades.test.js",
  "worker-alerts.test.js",
  "worker-gift-note.test.js"
];
const heavyRank = new Map(HEAVY_FIRST.map((f, i) => [f, i]));

const suites = fs
  .readdirSync(SCRIPTS_DIR)
  .filter(
    (f) =>
      f.endsWith(".test.js") && !f.endsWith(".browser.test.js") && FIXED_GATES.indexOf(f) === -1
  )
  .sort((a, b) => {
    const ra = heavyRank.has(a) ? heavyRank.get(a) : HEAVY_FIRST.length;
    const rb = heavyRank.has(b) ? heavyRank.get(b) : HEAVY_FIRST.length;
    if (ra !== rb) return ra - rb;
    return a.localeCompare(b);
  });

const cliArgs = process.argv.slice(2);
const POOL_ONLY = cliArgs.includes("--pool-only");
const FIXED_ONLY = cliArgs.includes("--fixed-only");

if (POOL_ONLY && FIXED_ONLY) {
  console.error("Cannot pass both --pool-only and --fixed-only to scripts/run-unit-tests.js.");
  process.exit(1);
}

const runPool = !FIXED_ONLY;
const runFixed = !POOL_ONLY;

if (runPool && !suites.length) {
  console.error("No *.test.js suites found in scripts/ -- did they get moved or deleted?");
  process.exit(1);
}

if (runFixed) {
  const missingGates = FIXED_GATES.filter((f) => !fs.existsSync(path.join(SCRIPTS_DIR, f)));
  if (missingGates.length) {
    missingGates.forEach((f) =>
      console.error(`Unit gate scripts/${f} is listed in run-unit-tests.js but does not exist.`)
    );
    console.error("Refusing to report a pass on a gate that silently vanished.");
    process.exit(1);
  }
}

const DEFAULT_UNIT_TIMEOUT_MS = 120_000;
let suiteTimeoutMs = DEFAULT_UNIT_TIMEOUT_MS;
try {
  suiteTimeoutMs = parseTimeoutMs(process.env, "UNIT_SUITE_TIMEOUT_MS") ?? DEFAULT_UNIT_TIMEOUT_MS;
} catch (err) {
  console.error(`Unit test runner: ${err.message}`);
  process.exit(1);
}

const cpus = typeof os.cpus === "function" ? os.cpus() : [];
const cpuCount = Array.isArray(cpus) && cpus.length > 0 ? cpus.length : 4;
const maxWorkers = Math.max(1, Math.min(cpuCount, Math.max(1, suites.length)));

if (runPool && runFixed) {
  console.log(
    `Running ${suites.length} unit test suites in parallel across ${maxWorkers} workers, ` +
      `then ${FIXED_GATES.length} Node-only gates sequentially...\n`
  );
} else if (runPool) {
  console.log(
    `Running ${suites.length} unit test suites in parallel across ${maxWorkers} workers...\n`
  );
} else {
  console.log(`Running ${FIXED_GATES.length} Node-only fixed gates sequentially...\n`);
}

(async () => {
  const results = [];
  const failures = [];

  if (runPool) {
    const poolOutcome = await runSuitePool({
      suites,
      maxWorkers,
      scriptsDir: SCRIPTS_DIR,
      cwd: ROOT_DIR,
      env: process.env,
      timeoutMs: suiteTimeoutMs,
      formatHeader: (res) => `--- ${res.file} (${(res.durationMs / 1000).toFixed(2)}s) ---`
    });
    results.push(...poolOutcome.results);
    failures.push(...poolOutcome.failures);
  }

  // Sequential Node-only gates. They are not `*.test.js` and are run last so
  // the build-driving one cannot race the pool.
  if (runFixed) {
    const githubActions = isGitHubActionsEnv(process.env);
    for (const file of FIXED_GATES) {
      const res = await runSuite(file, {
        scriptsDir: SCRIPTS_DIR,
        cwd: ROOT_DIR,
        env: process.env,
        timeoutMs: suiteTimeoutMs
      });
      results.push(res);
      writeSuiteResult(res, {
        githubActions,
        scriptsDir: SCRIPTS_DIR,
        cwd: ROOT_DIR
      });
      if (!res.ok) {
        failures.push(formatFailure(res));
      }
    }
  }

  appendStepSummary(results, {
    title: POOL_ONLY ? "Unit tests (pool)" : FIXED_ONLY ? "Unit tests (fixed gates)" : "Unit tests"
  });

  const total = (runPool ? suites.length : 0) + (runFixed ? FIXED_GATES.length : 0);
  console.log("\n==================================================");
  if (failures.length) {
    console.log(`Unit suites: ${total - failures.length}/${total} passed.`);
    failures.forEach((f) => console.log(`  ✗ ${f}`));
    if (failures.some((f) => f.startsWith("verify-build-reproducibility.js"))) {
      console.log(
        "  note: verify-build-reproducibility.js fails while the build stamps wall-clock\n" +
          "        time into feed.xml <lastBuildDate> and sw.js CACHE_NAME (audit H-20)."
      );
    }
    writeFailureExcerpts(results);
    console.log("==================================================");
    process.exit(1);
  }
  console.log(`Unit suites: ${total}/${total} passed.`);
  console.log("==================================================");
  process.exit(0);
})().catch((err) => {
  console.error("Test runner crashed:", err);
  process.exit(1);
});
