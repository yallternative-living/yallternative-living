/**
 * @fileoverview Holds the sharded integration pool together.
 *
 * CI runs `npm run test:integration` as three slices on three runners. The
 * failure this suite exists to prevent is the quiet one: a suite that belongs
 * to no slice, or a slice no runner is told to run, and a board that stays
 * green because nothing that ran failed. So it checks, against the real
 * scripts/ directory and the real workflow file:
 *
 *   - every suite is in exactly one shard, for every shard count from 1 to 8;
 *   - a11y-check.js is in every shard, and its page slices are disjoint and
 *     together are the whole list;
 *   - suites that require Playwright are all in the shard that installs it;
 *   - the workflow's matrix and the `--shard=N/TOTAL` it passes name the same
 *     shards, and the Playwright install is on the shard the plan pins to;
 *   - an unreadable or out-of-range shard stops both runners with exit 1
 *     before a browser is opened.
 *
 * Node-only: nothing here launches a browser, so it belongs to the unit pool.
 *
 * Run: node scripts/integration-shards.test.js
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const {
  SUITE_SECONDS,
  POOL_WORKERS,
  PLAYWRIGHT_SETUP_WALL_SECONDS,
  SPLIT_SUITE,
  PLAYWRIGHT_SHARD,
  SERIAL_SUITES,
  parseShard,
  shardFrom,
  estimateShardLoad,
  planShards,
  sliceUnits
} = require("./integration-shards.js");

const SCRIPTS = __dirname;
const ROOT = path.resolve(SCRIPTS, "..");

let passed = 0;
let failed = 0;
function ok(cond, name, detail) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? ` -- ${detail}` : ""}`);
  }
}
function throws(fn) {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

/* ---- the real suite list, read the way the runner builds it ---- */
const runnerSource = fs.readFileSync(path.join(SCRIPTS, "run-integration-tests.js"), "utf8");
const fixedBlock = /const FIXED_SUITES = \[([^\]]*)\]/.exec(runnerSource);
const fixed = fixedBlock ? (fixedBlock[1].match(/"[^"]+"/g) || []).map((q) => q.slice(1, -1)) : [];
const browserSuites = fs
  .readdirSync(SCRIPTS)
  .filter((f) => f.endsWith(".browser.test.js"))
  .sort();
const all = fixed.concat(browserSuites);
const playwrightSuites = all.filter((f) =>
  /require\((["'])playwright\1\)/.test(fs.readFileSync(path.join(SCRIPTS, f), "utf8"))
);

console.log("--- The subject exists ---");
ok(fixed.length >= 6, "FIXED_SUITES was read out of run-integration-tests.js", `${fixed.length}`);
ok(fixed.includes(SPLIT_SUITE), `${SPLIT_SUITE} is on the fixed list`);
ok(browserSuites.length > 0, "there are *.browser.test.js suites to place");
ok(playwrightSuites.length > 0, "at least one integration suite requires Playwright");
ok(
  runnerSource.includes("planShards(allSuites, shard.total, playwrightSuites)"),
  "the runner takes its slice from the plan over the full list"
);
ok(
  runnerSource.includes("SERIAL_SUITES") &&
    !runnerSource.includes("const SERIAL_SUITES = new Set("),
  "the runner imports SERIAL_SUITES from integration-shards.js rather than duplicating it"
);

console.log("\n--- parseShard / shardFrom ---");
ok(
  parseShard("2/3").index === 2 && parseShard("2/3").total === 3,
  "2/3 parses to index 2 of total 3"
);
["0/3", "4/3", "3", "a/b", "", "1/0", "-1/3", "1/3/5", "1.5/3"].forEach((bad) =>
  ok(
    throws(() => parseShard(bad)),
    `"${bad}" is refused`
  )
);
ok(shardFrom([], {}, "X") === null, "no flag and no variable means no shard");
ok(shardFrom(["--shard=1/2"], { X: "2/2" }, "X").index === 1, "the flag wins over the variable");
ok(shardFrom([], { X: "2/2" }, "X").index === 2, "the variable is read when there is no flag");
ok(
  throws(() => shardFrom(["--shard"], {}, "X")),
  "a bare --shard is refused"
);
ok(
  throws(() => shardFrom([], { X: "nope" }, "X")),
  "a malformed variable is refused"
);

console.log("\n--- Every suite is in exactly one shard ---");
for (let total = 1; total <= 8; total++) {
  const bins = planShards(all, total, playwrightSuites);
  const where = {};
  bins.forEach((bin, i) =>
    bin.forEach((f) => {
      (where[f] = where[f] || []).push(i + 1);
    })
  );
  const lost = all.filter((f) => !where[f]);
  const doubled = all.filter((f) => f !== SPLIT_SUITE && where[f] && where[f].length !== 1);
  const strangers = Object.keys(where).filter((f) => !all.includes(f));
  ok(
    bins.length === total && !lost.length && !doubled.length && !strangers.length,
    `${total} shard(s): ${all.length} suites placed once each`,
    `lost ${lost.join(",")} doubled ${doubled.join(",")} strangers ${strangers.join(",")}`
  );
  ok(
    where[SPLIT_SUITE] && where[SPLIT_SUITE].length === total,
    `${total} shard(s): ${SPLIT_SUITE} runs in every shard`
  );
  ok(
    playwrightSuites.every(
      (f) => where[f].length === 1 && where[f][0] === Math.min(PLAYWRIGHT_SHARD, total)
    ),
    `${total} shard(s): every Playwright suite is in shard ${Math.min(PLAYWRIGHT_SHARD, total)}`
  );
}

console.log("\n--- The plan is the same on every runner ---");
{
  const forward = planShards(all, 3, playwrightSuites).map((b) => b.slice().sort().join("|"));
  const reversed = planShards(all.slice().reverse(), 3, playwrightSuites.slice().reverse()).map(
    (b) => b.slice().sort().join("|")
  );
  ok(forward.join("#") === reversed.join("#"), "membership does not depend on listing order");
  ok(
    throws(() => planShards(all.concat(all[0]), 3, playwrightSuites)),
    "a suite listed twice is refused rather than run twice"
  );
  ok(
    throws(() => planShards(all, 0, playwrightSuites)),
    "zero shards is refused"
  );
}

console.log("\n--- Workflow shards are roughly even ---");
{
  const workflowSrc = fs.readFileSync(path.join(ROOT, ".github/workflows/test.yml"), "utf8");
  const workflowShardMatch = /--shard=\$\{\{ matrix\.shard \}\}\/(\d+)/.exec(workflowSrc);
  const workflowTotal = workflowShardMatch ? Number(workflowShardMatch[1]) : 0;
  ok(workflowTotal === 5, "test.yml integration job runs 5 shards", `got ${workflowTotal}`);
  const bins = planShards(all, workflowTotal || 5, playwrightSuites);
  const loads = bins.map((bin, i) =>
    estimateShardLoad(bin, {
      total: workflowTotal || 5,
      shardIndex: i + 1,
      hasPlaywrightSetup: playwrightSuites.length > 0
    })
  );
  ok(Math.min(...loads) > 0, "no shard is empty", loads.join(", "));
  ok(
    Math.max(...loads) / Math.min(...loads) < 1.5,
    "the heaviest shard is under 1.5x the lightest (including Shard 1 Playwright setup & serial cost)",
    loads.map((n) => Math.round(n)).join(", ")
  );

  const suiteOnlyLoads = bins.map((bin, i) =>
    estimateShardLoad(bin, {
      total: workflowTotal || 5,
      shardIndex: i + 1,
      hasPlaywrightSetup: false
    })
  );
  const pwIdx = PLAYWRIGHT_SHARD - 1;
  const otherSuiteLoads = suiteOnlyLoads.filter((_, i) => i !== pwIdx);
  ok(
    PLAYWRIGHT_SETUP_WALL_SECONDS > 0 && suiteOnlyLoads[pwIdx] < Math.min(...otherSuiteLoads),
    `shard ${PLAYWRIGHT_SHARD} receives less suite load to offset its ${PLAYWRIGHT_SETUP_WALL_SECONDS}s Playwright setup`,
    suiteOnlyLoads.map((n) => Math.round(n)).join(", ")
  );

  /* Serial post-pool weighting: a shard carrying a serial suite must receive
     proportionally less parallel suite work. */
  const serialSuite = [...SERIAL_SUITES][0];
  ok(
    !!serialSuite && all.includes(serialSuite),
    "SERIAL_SUITES names an existing discovered integration suite",
    serialSuite || "(empty)"
  );
  if (serialSuite) {
    const synthetic = [
      serialSuite,
      "synthetic-a.browser.test.js",
      "synthetic-b.browser.test.js",
      "synthetic-c.browser.test.js",
      "synthetic-d.browser.test.js",
      "synthetic-e.browser.test.js",
      "synthetic-f.browser.test.js",
      "synthetic-g.browser.test.js"
    ];
    const [binA, binB] = planShards(synthetic, 2, [], [serialSuite]);
    const serialBin = binA.includes(serialSuite) ? binA : binB;
    const otherBin = serialBin === binA ? binB : binA;
    ok(
      POOL_WORKERS > 1 && serialBin.length - 1 < otherBin.length,
      "a shard carrying a serial post-pool suite receives fewer parallel suites",
      `serial shard has ${serialBin.length - 1} parallel suites vs ${otherBin.length}`
    );
  }

  const missing = all.filter((f) => !Object.hasOwn(SUITE_SECONDS, f));
  ok(
    !missing.length,
    "every discovered integration suite has a timing entry in SUITE_SECONDS (scripts/integration-shards.js)",
    `missing from SUITE_SECONDS in scripts/integration-shards.js: ${missing.join(", ")}`
  );
  const nonPositive = all.filter(
    (f) =>
      Object.hasOwn(SUITE_SECONDS, f) &&
      !(
        typeof SUITE_SECONDS[f] === "number" &&
        Number.isFinite(SUITE_SECONDS[f]) &&
        SUITE_SECONDS[f] > 0
      )
  );
  ok(
    !nonPositive.length,
    "every SUITE_SECONDS entry is a positive finite number",
    nonPositive.join(", ")
  );
  const stale = Object.keys(SUITE_SECONDS).filter((f) => !all.includes(f));
  ok(!stale.length, "every suite timed in SUITE_SECONDS still exists", stale.join(", "));
}

console.log("\n--- Slices of a split suite cover it exactly ---");
{
  const pages = fs
    .readdirSync(ROOT)
    .filter((f) => f.endsWith(".html"))
    .concat(
      fs
        .readdirSync(path.join(ROOT, "products"))
        .filter((f) => f.endsWith(".html"))
        .map((f) => `products/${f}`)
    );
  ok(pages.length > 20, "there is a real page list to slice", `${pages.length}`);
  for (let total = 1; total <= 8; total++) {
    const slices = [];
    for (let index = 1; index <= total; index++) slices.push(sliceUnits(pages, { index, total }));
    const seen = slices.flat();
    ok(
      seen.length === pages.length && new Set(seen).size === pages.length,
      `${total} slice(s): ${pages.length} pages, each scanned once`
    );
  }
  ok(sliceUnits(pages, null).length === pages.length, "no shard means every page");
  ok(
    sliceUnits(pages, { index: 2, total: 3 }).every((p, k) => p === pages[3 * k + 1]),
    "slice 2/3 is every third page starting from the second"
  );
}

console.log("\n--- The workflow runs the shards the plan makes ---");
{
  const workflow = fs.readFileSync(path.join(ROOT, ".github/workflows/test.yml"), "utf8");
  const matrix = /^\s*shard: \[([^\]]*)\]\s*$/m.exec(workflow);
  const commands = workflow.match(/--shard=\$\{\{ matrix\.shard \}\}\/(\d+)/g) || [];
  ok(!!matrix, "test.yml has a shard matrix");
  ok(commands.length === 1, "test.yml passes --shard to exactly one command", `${commands.length}`);
  const listed = matrix ? matrix[1].split(",").map((n) => Number(n.trim())) : [];
  const total = commands.length ? Number(/\/(\d+)$/.exec(commands[0])[1]) : 0;
  const expected = Array.from({ length: total }, (_, i) => i + 1);
  ok(
    total > 0 && listed.join(",") === expected.join(","),
    `the matrix lists exactly shards 1 to ${total}`,
    `matrix [${listed.join(", ")}] against a total of ${total}`
  );
  ok(
    workflow.includes("npm run test:integration -- --shard=${{ matrix.shard }}/"),
    "the shard is passed to npm run test:integration"
  );
  const install =
    /if: matrix\.shard == (\d+)\n\s*run: npx playwright install --with-deps chromium firefox webkit/.exec(
      workflow
    );
  ok(
    !!install && Number(install[1]) === PLAYWRIGHT_SHARD,
    `Playwright full engines are installed on shard ${PLAYWRIGHT_SHARD}, where its suites are pinned`
  );
  const integrationBlock = workflow.split(/\n {2}integration:/)[1].split(/\n {2}cross-browser:/)[0];
  ok(
    /-\s*name:\s*Cache Playwright engines\n\s*uses:\s*actions\/cache@[^\n]*\n\s*id:\s*playwright-cache\b/.test(
      integrationBlock
    ),
    "integration caches ~/.cache/ms-playwright on every shard with id playwright-cache"
  );
  ok(
    !/&&\s*''\s*\|\|/.test(integrationBlock),
    "integration cache key expression avoids falsy empty-string ternary branch"
  );
  const chromiumInstallStep =
    integrationBlock
      .split(/-\s*name:\s*Install Playwright Chromium\b/)[1]
      ?.split(/\n\s*-\s*(?:name|run|uses):/)[0] || "";
  ok(
    /^\s*if:\s*matrix\.shard != 1\b/m.test(chromiumInstallStep) &&
      chromiumInstallStep.includes("steps.playwright-cache.outputs.cache-hit") &&
      chromiumInstallStep.includes('require("playwright").chromium.executablePath()') &&
      /! -x\s+"\$CHROMIUM_BIN"/.test(chromiumInstallStep) &&
      /\bnpx playwright install chromium\b/.test(chromiumInstallStep) &&
      !/\b(?:firefox|webkit)\b/.test(chromiumInstallStep) &&
      !/npx playwright install --with-deps chromium\b/.test(chromiumInstallStep),
    "non-Playwright shards gate Playwright Chromium install on cache-hit and executable check"
  );
  ok(
    /\bldd\b/.test(chromiumInstallStep) &&
      chromiumInstallStep.includes("not found") &&
      /\bnpx playwright install-deps chromium\b/.test(chromiumInstallStep),
    "non-Playwright shards gate npx playwright install-deps chromium on missing shared libraries via ldd"
  );
  ok(!workflow.includes("puppeteer/install.mjs"), "test.yml does not run puppeteer/install.mjs");
  const cmsWorkflow = fs.readFileSync(path.join(ROOT, ".github/workflows/cms-publish.yml"), "utf8");
  ok(
    cmsWorkflow.includes("path: ~/.cache/ms-playwright") &&
      cmsWorkflow.includes("npx playwright install --with-deps chromium"),
    "cms-publish.yml caches ~/.cache/ms-playwright and installs Playwright Chromium"
  );
  ok(
    !cmsWorkflow.includes("puppeteer/install.mjs"),
    "cms-publish.yml does not run puppeteer/install.mjs"
  );
  ok(
    /\n {2}browser:\n\s+needs: \[changes, qa, integration, cross-browser\]/.test(workflow),
    "the browser check waits on integration and cross-browser"
  );
  ok(
    /\n {2}browser:\n[^\n]*\n\s+if: \$\{\{ !cancelled\(\) \}\}/.test(workflow),
    "the browser check runs even when a job before it failed or was skipped"
  );
  ok(
    workflow.includes("npm run test:cross-browser"),
    "the cross-browser gate is still run by the workflow"
  );
}

console.log("\n--- A bad shard stops the run before any browser opens ---");
{
  const run = (script, args, env) =>
    spawnSync(process.execPath, [path.join(SCRIPTS, script)].concat(args), {
      cwd: ROOT,
      env: Object.assign({}, process.env, env || {}),
      encoding: "utf8",
      timeout: 60000
    });
  ["--shard=0/3", "--shard=4/3", "--shard=two", "--shard"].forEach((arg) => {
    const r = run("run-integration-tests.js", [arg], { INTEGRATION_SHARD: "" });
    ok(
      r.status === 1 && !/Running \d+ integration test suites/.test(r.stdout),
      `run-integration-tests.js ${arg} exits 1 without starting a suite`,
      `status ${r.status}`
    );
  });
  const viaEnv = run("run-integration-tests.js", [], { INTEGRATION_SHARD: "9/3" });
  ok(viaEnv.status === 1, "INTEGRATION_SHARD=9/3 exits 1", `status ${viaEnv.status}`);
  const a11y = run("a11y-check.js", ["--shard=0/3"], { A11Y_SHARD: "" });
  ok(
    a11y.status === 1 && !/Starting Accessibility Gate/.test(a11y.stdout),
    "a11y-check.js --shard=0/3 exits 1 without scanning",
    `status ${a11y.status}`
  );
}

console.log(`\nintegration-shards.test.js: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
