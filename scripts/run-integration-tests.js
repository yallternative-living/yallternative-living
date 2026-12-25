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
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { SPLIT_SUITE, shardFrom, planShards } = require("./integration-shards.js");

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

/* Suites that assert wall-clock SLA budgets run alone after the parallel
   browser pool drains. Running the 10-iteration smoke-test benchmark
   concurrently with three headless Chrome suites on a 4-core runner stretches
   an uncontended ~1.86s median past the 3000ms CI SLA without any code
   regression. The budget and median assertion stay unchanged; we remove the
   self-inflicted CPU contention instead. */
const SERIAL_SUITES = new Set(["test-challenger2-m3-m4-adversarial.browser.test.js"]);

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

const parallelSuites = suites.filter((f) => !SERIAL_SUITES.has(f));
const serialSuites = suites.filter((f) => SERIAL_SUITES.has(f));
const maxWorkers = parallelSuites.length
  ? Math.max(1, Math.min(os.cpus() ? os.cpus().length : 4, 4, parallelSuites.length))
  : 0;
if (shard) {
  console.log(
    `Shard ${shard.index}/${shard.total}: ${suites.length} of ${allSuites.length} integration test suites ` +
      `(${SPLIT_SUITE} runs its own slice in every shard).`
  );
  suites.forEach((f) => console.log(`  - ${f}`));
}
console.log(
  `Running ${suites.length} integration test suites` +
    (maxWorkers ? ` (${parallelSuites.length} in parallel across ${maxWorkers} workers` : " (") +
    (serialSuites.length ? `${maxWorkers ? ", then " : ""}${serialSuites.length} serial` : "") +
    `)...\n`
);

/* A suite that every shard runs a slice of is told which slice. */
function envFor(file) {
  if (!shard || file !== SPLIT_SUITE) return process.env;
  return Object.assign({}, process.env, { A11Y_SHARD: `${shard.index}/${shard.total}` });
}

function runSuite(file) {
  return new Promise((resolve) => {
    const startTime = Date.now();
    const child = spawn(process.execPath, [path.join(SCRIPTS_DIR, file)], {
      cwd: ROOT_DIR,
      stdio: ["ignore", "pipe", "pipe"],
      env: envFor(file)
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    child.on("close", (status, signal) => {
      const durationMs = Date.now() - startTime;
      resolve({
        file,
        status,
        signal,
        durationMs,
        stdout,
        stderr,
        ok: status === 0 && !signal
      });
    });

    child.on("error", (err) => {
      const durationMs = Date.now() - startTime;
      resolve({
        file,
        status: 1,
        signal: null,
        durationMs,
        stdout,
        stderr: stderr + "\n" + err.stack,
        ok: false
      });
    });
  });
}

(async () => {
  const queue = [...parallelSuites];
  const results = [];
  const failures = [];

  function recordResult(res) {
    results.push(res);

    console.log(`\n==================================================`);
    console.log(`--- ${res.file} (${(res.durationMs / 1000).toFixed(2)}s) ---`);
    console.log(`==================================================`);
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);
    if (!res.stdout.endsWith("\n") && !res.stderr.endsWith("\n")) {
      console.log();
    }

    if (!res.ok) {
      failures.push(
        `${res.file}${res.signal ? ` (killed by ${res.signal})` : ` (exit ${res.status})`}`
      );
    }
  }

  // Worker pool for parallel suites
  async function worker() {
    while (queue.length > 0) {
      const file = queue.shift();
      recordResult(await runSuite(file));
    }
  }

  const workers = Array.from({ length: maxWorkers }, () => worker());
  await Promise.all(workers);

  // Run timing-sensitive SLA suites alone after the parallel pool drains
  for (const file of serialSuites) {
    recordResult(await runSuite(file));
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
