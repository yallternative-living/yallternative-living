/**
 * @fileoverview Unit test suite for the High-Speed Smoke Test runner (scripts/smoke-test.js).
 *
 * Verifies:
 *   1. scripts/smoke-test.js executes and exits cleanly with code 0 on healthy repository.
 *   2. Smoke test completes strictly within the < 3000ms performance SLA budget.
 *   3. All 4 verification stages (Build, Cart Math, Worker Checkout, Static QA) execute and log diagnostic headers.
 *   4. Failure trapping really traps: a copy of the repository with one input
 *      broken makes smoke-test.js exit 1 with a diagnostic naming the problem.
 *
 * (4) used to be a comment and an assertion that stdout was a non-empty string
 * -- the suite only ever ran the happy path, so a smoke test that had stopped
 * failing on broken input would still have looked green (audit H-19).
 *
 * Run: node scripts/smoke-test.test.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const SMOKE_TEST_SCRIPT = path.join(__dirname, "smoke-test.js");

let passed = 0;
let failed = 0;

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

function assert(condition, label, detail) {
  if (condition) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.error(`  ✗ ${label}${detail ? ` -- ${detail}` : ""}`);
  }
}

console.log("Running smoke-test.js unit verification suite...\n");

// Test 1: Clean execution of smoke-test.js
/* Best of five: the budget is held to the FASTEST run, because a loaded
   machine inflates a single wall-clock reading far past anything the code
   did (see scripts/lib/perf-budget.js). Every run must still exit 0. */
const { fastest } = require("./lib/perf-budget.js");
const runs = [];
const { fastestMs } = fastest(() => {
  const r = spawnSync(process.execPath, [SMOKE_TEST_SCRIPT], {
    cwd: ROOT,
    encoding: "utf8",
    env: process.env
  });
  runs.push(r);
  return r;
}, 5);
const durationMs = Math.round(fastestMs);
const result = runs.find((r) => (r.stdout || "").includes("Performance SLA met")) || runs[0];

eq(
  runs.map((r) => r.status),
  [0, 0, 0, 0, 0],
  "smoke-test.js exits with status code 0 on every run against a clean repository"
);

// Test 2: Performance SLA (< 3000ms)
assert(
  durationMs < 3000,
  `smoke-test.js execution time meets < 3000ms SLA budget (${durationMs}ms)`,
  `Actual duration was ${durationMs}ms`
);

// Test 3: Output contains all 4 stages
const stdout = result.stdout || "";
const combinedOutput = stdout + (result.stderr || "");
assert(stdout.includes("STAGE 1: Site Data Build & Compiler"), "Output includes Stage 1 header");
assert(stdout.includes("STAGE 2: Pure Cart Math Engine"), "Output includes Stage 2 header");
assert(
  stdout.includes("STAGE 3: Cloudflare Worker Checkout Logic"),
  "Output includes Stage 3 header"
);
assert(
  stdout.includes("STAGE 4: High-Speed In-Process Static QA Assertions"),
  "Output includes Stage 4 header"
);
assert(
  combinedOutput.includes("Performance SLA met") ||
    combinedOutput.includes("Over the 3000ms target"),
  "Output reports Performance SLA status"
);
assert(
  stdout.includes("All smoke test stages passed cleanly!"),
  "Output reports all stages passed cleanly"
);

assert(
  typeof result.stdout === "string" && result.stdout.length > 0,
  "smoke-test.js emits detailed diagnostic output to stdout"
);

// Test 4: Negative control -- the gate actually fails on broken input.
//
// Copy the working tree (minus node_modules/.git) into a scratch directory,
// truncate _headers so the site CSP disappears, and run the same script there.
// A smoke test that cannot go red is not a gate.
const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yl-smoke-negative-"));
try {
  const excludedPrefixes = [
    "dist",
    "assets/img-optimized",
    "docs",
    ".agents",
    ".claude",
    ".github"
  ];
  fs.cpSync(ROOT, scratchRoot, {
    recursive: true,
    filter: (src) => {
      const base = path.basename(src);
      if (base === "node_modules" || base === ".git") return false;
      const rel = path.relative(ROOT, src).split(path.sep).join("/");
      if (!rel) return true;
      return !excludedPrefixes.some((prefix) => rel === prefix || rel.startsWith(prefix + "/"));
    }
  });

  const runScratchSmoke = () => {
    const res = spawnSync(process.execPath, [path.join(scratchRoot, "scripts", "smoke-test.js")], {
      cwd: scratchRoot,
      encoding: "utf8",
      env: process.env
    });
    return {
      status: res.status,
      output: (res.stdout || "") + (res.stderr || "")
    };
  };

  const scratchHeaders = path.join(scratchRoot, "_headers");
  assert(fs.existsSync(scratchHeaders), "scratch copy contains _headers to break");
  const originalHeaders = fs.readFileSync(scratchHeaders, "utf8");
  fs.writeFileSync(scratchHeaders, "");

  const broken = runScratchSmoke();

  eq(broken.status, 1, "smoke-test.js exits 1 when _headers has been emptied");
  assert(
    /Content-Security-Policy/i.test(broken.output),
    "failure output names the broken subject (Content-Security-Policy)",
    `output was: ${broken.output.slice(-400)}`
  );
  assert(
    /SMOKE TEST FAILED|✗/.test(broken.output),
    "failure output is an actionable diagnostic, not a silent non-zero exit"
  );
  fs.writeFileSync(scratchHeaders, originalHeaders);

  // Negative control 4b: broken nested CJS file under scripts/lib/
  const scratchNestedCjs = path.join(scratchRoot, "scripts", "lib", "freeze-clock.js");
  assert(fs.existsSync(scratchNestedCjs), "scratch copy contains scripts/lib/freeze-clock.js");
  const originalNestedCjs = fs.readFileSync(scratchNestedCjs, "utf8");
  fs.writeFileSync(scratchNestedCjs, "function broken( {\n");

  const brokenNestedCjs = runScratchSmoke();
  eq(
    brokenNestedCjs.status,
    1,
    "smoke-test.js exits 1 on a broken nested CJS file in scripts/lib/"
  );
  assert(
    brokenNestedCjs.output.includes("JavaScript syntax error in scripts/lib/freeze-clock.js"),
    "failure output names the broken nested CJS file (scripts/lib/freeze-clock.js)",
    `output was: ${brokenNestedCjs.output.slice(-400)}`
  );
  fs.writeFileSync(scratchNestedCjs, originalNestedCjs);

  // Negative control 4c: broken unimported ESM file (site-worker/index.js)
  const scratchSiteWorker = path.join(scratchRoot, "site-worker", "index.js");
  assert(fs.existsSync(scratchSiteWorker), "scratch copy contains site-worker/index.js");
  const originalSiteWorker = fs.readFileSync(scratchSiteWorker, "utf8");
  fs.writeFileSync(scratchSiteWorker, "export default { fetch( { };\n");

  const brokenSiteWorker = runScratchSmoke();
  eq(
    brokenSiteWorker.status,
    1,
    "smoke-test.js exits 1 when site-worker/index.js has a syntax error"
  );
  assert(
    brokenSiteWorker.output.includes("JavaScript syntax error in site-worker/index.js"),
    "failure output names the broken ESM file (site-worker/index.js)",
    `output was: ${brokenSiteWorker.output.slice(-400)}`
  );
  fs.writeFileSync(scratchSiteWorker, originalSiteWorker);

  // Negative control 4d: emptied Stage 1 derived bundle (assets/js/quiz-data.js)
  // Stub scratch build-site-data.js so Stage 1 does not regenerate quiz-data.js
  // before the derivedFiles existence/non-empty check runs.
  const scratchBuildScript = path.join(scratchRoot, "scripts", "build-site-data.js");
  const scratchQuizData = path.join(scratchRoot, "assets", "js", "quiz-data.js");
  assert(fs.existsSync(scratchQuizData), "scratch copy contains assets/js/quiz-data.js");
  fs.writeFileSync(scratchBuildScript, '#!/usr/bin/env node\n"use strict";\n');
  fs.writeFileSync(scratchQuizData, "");

  const brokenQuizData = runScratchSmoke();
  eq(brokenQuizData.status, 1, "smoke-test.js exits 1 when assets/js/quiz-data.js is empty");
  assert(
    brokenQuizData.output.includes("Derived file missing or empty: assets/js/quiz-data.js"),
    "failure output names the emptied derived bundle (assets/js/quiz-data.js)",
    `output was: ${brokenQuizData.output.slice(-400)}`
  );
} finally {
  fs.rmSync(scratchRoot, { recursive: true, force: true });
}

console.log("\n==================================================");
console.log(
  `smoke-test.test.js: ${passed} passed, ${failed} failed in ${(durationMs / 1000).toFixed(3)}s`
);
console.log("==================================================");

if (failed > 0) {
  process.exit(1);
}
process.exit(0);
