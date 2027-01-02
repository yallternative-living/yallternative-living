/**
 * @fileoverview Holds the sharded integration pool together.
 *
 * CI runs `npm run test:integration` as eight uniform Chromium-only slices on
 * eight runners, while multi-engine Playwright suites (Firefox/WebKit) run in
 * `npm run test:cross-browser`. The failure this suite exists to prevent is the
 * quiet one: a suite that belongs to no gate or slice, or a slice no runner is
 * told to run, and a board that stays green because nothing that ran failed. So
 * it checks, against the real scripts/ directory and the real workflow file:
 *
 *   - every `*.browser.test.js` suite belongs to either `integration` or
 *     `cross-browser` with zero overlap and zero omissions;
 *   - every integration suite is in exactly one shard, for every shard count
 *     from 1 to 8;
 *   - a11y-check.js is in every shard, and its page slices are disjoint and
 *     together are the whole list;
 *   - the workflow's matrix and the `--shard=N/TOTAL` it passes name the same
 *     8 shards, and every integration shard uses the uniform Chromium-only
 *     cache and install steps;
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
  SPLIT_SUITE,
  SERIAL_SUITES,
  partitionBrowserSuites,
  parseShard,
  shardFrom,
  estimateShardLoad,
  planShards,
  sliceUnits,
  parseSuiteDurations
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

/* ---- the real suite list, read the way the runners build it ---- */
const runnerSource = fs.readFileSync(path.join(SCRIPTS, "run-integration-tests.js"), "utf8");
const crossRunnerSource = fs.readFileSync(path.join(SCRIPTS, "run-cross-browser-tests.js"), "utf8");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const fixedBlock = /const FIXED_SUITES = \[([^\]]*)\]/.exec(runnerSource);
const fixed = fixedBlock ? (fixedBlock[1].match(/"[^"]+"/g) || []).map((q) => q.slice(1, -1)) : [];
const { browserSuites, integrationBrowserSuites, crossBrowserSuites } =
  partitionBrowserSuites(SCRIPTS);
const all = fixed.concat(integrationBrowserSuites);

console.log("--- The subject exists ---");
ok(fixed.length >= 6, "FIXED_SUITES was read out of run-integration-tests.js", `${fixed.length}`);
ok(fixed.includes(SPLIT_SUITE), `${SPLIT_SUITE} is on the fixed list`);
ok(browserSuites.length > 0, "there are *.browser.test.js suites to place");
ok(
  integrationBrowserSuites.length > 0,
  "there are Chromium-only *.browser.test.js suites for integration",
  `${integrationBrowserSuites.length}`
);
ok(
  crossBrowserSuites.length > 0,
  "there are multi-engine *.browser.test.js suites routed to cross-browser",
  `${crossBrowserSuites.length}`
);
{
  const integSet = new Set(integrationBrowserSuites);
  const crossSet = new Set(crossBrowserSuites);
  const overlap = integrationBrowserSuites.filter((f) => crossSet.has(f));
  const union = new Set([...integSet, ...crossSet]);
  const omitted = browserSuites.filter((f) => !union.has(f));
  ok(
    overlap.length === 0 && omitted.length === 0 && union.size === browserSuites.length,
    `integration (${integrationBrowserSuites.length}) and cross-browser (${crossBrowserSuites.length}) form a disjoint, complete cover of all ${browserSuites.length} *.browser.test.js suites`,
    `overlap=${overlap.join(",")} omitted=${omitted.join(",")}`
  );
  ok(
    crossSet.has("challenger-m2-verification.browser.test.js") &&
      crossSet.has("m4-adversarial-challenger.browser.test.js"),
    "both Firefox/WebKit suites route to cross-browser",
    crossBrowserSuites.join(", ")
  );
  ok(
    pkg.scripts && pkg.scripts["test:cross-browser"] === "node scripts/run-cross-browser-tests.js",
    "package.json test:cross-browser invokes scripts/run-cross-browser-tests.js",
    pkg.scripts && pkg.scripts["test:cross-browser"]
  );
  ok(
    crossRunnerSource.includes('"cross-browser-check.js"') &&
      crossRunnerSource.includes("partitionBrowserSuites(SCRIPTS_DIR)"),
    "run-cross-browser-tests.js runs cross-browser-check.js and partitionBrowserSuites() multi-engine suites"
  );
}
ok(
  runnerSource.includes("partitionBrowserSuites(SCRIPTS_DIR)") &&
    runnerSource.includes("planShards(allSuites, shard.total)"),
  "the integration runner takes its Chromium-only slice from planShards() with zero shard 1 pinning"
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

console.log("\n--- parseSuiteDurations ---");
{
  const shard1Log = [
    "==================================================",
    "--- text-layout-wide.browser.test.js (34.10s) ---",
    "==================================================",
    "2026-12-31T22:29:45.1234567Z --- a11y-check.js (35.40s) ---",
    "--- sub-second.browser.test.js (0.24s) ---",
    "--- The subject exists ---",
    "--- bogus.browser.test.js (not-a-number) ---",
    "Some unrelated log output (12.34s)"
  ].join("\n");
  const shard2Log = [
    "2026-12-31T22:29:50.0000000Z --- a11y-check.js (34.80s) ---",
    "--- cms-editor-mobile-usability-editor.browser.test.js (79.80s) ---",
    "--- zero-time.browser.test.js (0.00s) ---"
  ].join("\r\n");

  const parsed = parseSuiteDurations([shard1Log, shard2Log]);
  ok(
    parsed["text-layout-wide.browser.test.js"] === 34,
    "parses and rounds a single-shard suite duration",
    `got ${parsed["text-layout-wide.browser.test.js"]}`
  );
  ok(
    parsed["cms-editor-mobile-usability-editor.browser.test.js"] === 80,
    "parses CRLF-delimited single-shard suite durations",
    `got ${parsed["cms-editor-mobile-usability-editor.browser.test.js"]}`
  );
  ok(
    parsed[SPLIT_SUITE] === 70,
    `sums repeated ${SPLIT_SUITE} slices across shards (35.40 + 34.80 -> 70)`,
    `got ${parsed[SPLIT_SUITE]}`
  );
  ok(
    parsed["sub-second.browser.test.js"] === 1 && parsed["zero-time.browser.test.js"] === 1,
    "rounds sub-second suites up to at least 1",
    `sub=${parsed["sub-second.browser.test.js"]} zero=${parsed["zero-time.browser.test.js"]}`
  );
  ok(
    Object.keys(parsed).length === 5,
    "ignores unrelated non-timing lines and malformed duration headers",
    `keys=${Object.keys(parsed).join(", ")}`
  );

  const fromSingleString = parseSuiteDurations(`${shard1Log}\n${shard2Log}`);
  ok(
    JSON.stringify(fromSingleString) === JSON.stringify(parsed),
    "accepts a single concatenated log string identically to an array of shard logs"
  );
  ok(
    Object.keys(parseSuiteDurations("")).length === 0 &&
      Object.keys(parseSuiteDurations(null)).length === 0,
    "returns an empty object for empty or non-string input"
  );
}

console.log("\n--- Every suite is in exactly one shard ---");
for (let total = 1; total <= 8; total++) {
  const bins = planShards(all, total);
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
}

console.log("\n--- The plan is the same on every runner ---");
{
  const forward = planShards(all, 8).map((b) => b.slice().sort().join("|"));
  const reversed = planShards(all.slice().reverse(), 8).map((b) => b.slice().sort().join("|"));
  ok(forward.join("#") === reversed.join("#"), "membership does not depend on listing order");
  ok(
    throws(() => planShards(all.concat(all[0]), 8)),
    "a suite listed twice is refused rather than run twice"
  );
  ok(
    throws(() => planShards(all, 0)),
    "zero shards is refused"
  );
}

console.log("\n--- Workflow shards are roughly even ---");
{
  const workflowSrc = fs.readFileSync(path.join(ROOT, ".github/workflows/test.yml"), "utf8");
  const workflowShardMatch = /--shard=\$\{\{ matrix\.shard \}\}\/(\d+)/.exec(workflowSrc);
  const workflowTotal = workflowShardMatch ? Number(workflowShardMatch[1]) : 0;
  ok(workflowTotal === 8, "test.yml integration job runs 8 shards", `got ${workflowTotal}`);
  const bins = planShards(all, workflowTotal || 8);
  const loads = bins.map((bin) =>
    estimateShardLoad(bin, {
      total: workflowTotal || 8
    })
  );
  const wallSeconds = loads.map((n) => n / POOL_WORKERS);
  const spreadSeconds = Math.max(...wallSeconds) - Math.min(...wallSeconds);
  ok(Math.min(...loads) > 0, "no shard is empty", loads.join(", "));
  ok(
    Math.max(...loads) / Math.min(...loads) < 1.5,
    "the heaviest shard is under 1.5x the lightest (including serial post-pool cost)",
    loads.map((n) => Math.round(n)).join(", ")
  );
  ok(
    spreadSeconds <= 1,
    `estimated wall-clock spread across ${workflowTotal || 8} shards is <= 1s (${spreadSeconds.toFixed(1)}s)`,
    wallSeconds.map((s) => `${s.toFixed(1)}s`).join(", ")
  );
  if ((workflowTotal || 8) >= 2) {
    const narrowShard = bins.findIndex((bin) => bin.includes("text-layout-narrow.browser.test.js"));
    const wideShard = bins.findIndex((bin) => bin.includes("text-layout-wide.browser.test.js"));
    ok(
      narrowShard !== -1 && wideShard !== -1 && narrowShard !== wideShard,
      "text-layout-narrow and text-layout-wide are assigned to different shards",
      `narrow=shard ${narrowShard + 1}, wide=shard ${wideShard + 1}`
    );
  }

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
    const [binA, binB] = planShards(synthetic, 2, [serialSuite]);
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
  const integrationBlock = workflow.split(/\n {2}integration:/)[1].split(/\n {2}cross-browser:/)[0];
  ok(
    /-\s*name:\s*Cache Playwright Chromium\n\s*uses:\s*actions\/cache@[^\n]*\n\s*id:\s*playwright-cache\b/.test(
      integrationBlock
    ) &&
      /key:\s*playwright-chromium-ubuntu-24\.04-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}-\$\{\{ hashFiles\('package-lock\.json'\) \}\}/.test(
        integrationBlock
      ) &&
      /restore-keys:\s*\|\n\s+playwright-chromium-ubuntu-24\.04-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}-/.test(
        integrationBlock
      ),
    "integration uses one uniform playwright-chromium cache key with id playwright-cache on every shard"
  );
  ok(
    !/matrix\.shard\s*[=!]=\s*1/.test(integrationBlock),
    "integration has no shard-1 conditional cache or install branch"
  );
  const chromiumInstallStep =
    integrationBlock
      .split(/-\s*name:\s*Install Playwright Chromium\b/)[1]
      ?.split(/\n\s*-\s*(?:name|run|uses):/)[0] || "";
  ok(
    !/^\s*if:\s*matrix\.shard\b/m.test(chromiumInstallStep) &&
      chromiumInstallStep.includes("steps.playwright-cache.outputs.cache-hit") &&
      chromiumInstallStep.includes('require("playwright").chromium.executablePath()') &&
      /! -x\s+"\$CHROMIUM_BIN"/.test(chromiumInstallStep) &&
      /\bnpx playwright install chromium\b/.test(chromiumInstallStep) &&
      !/\b(?:firefox|webkit)\b/.test(chromiumInstallStep) &&
      !/npx playwright install --with-deps chromium\b/.test(chromiumInstallStep),
    "every integration shard gates Playwright Chromium install on cache-hit and executable check"
  );
  ok(
    /\bldd\b/.test(chromiumInstallStep) &&
      chromiumInstallStep.includes("not found") &&
      /\bnpx playwright install-deps chromium\b/.test(chromiumInstallStep),
    "every integration shard gates npx playwright install-deps chromium on ldd missing-lib check"
  );
  ok(!workflow.includes("puppeteer/install.mjs"), "test.yml does not run puppeteer/install.mjs");
  const cmsWorkflow = fs.readFileSync(path.join(ROOT, ".github/workflows/cms-publish.yml"), "utf8");
  const cmsChromiumInstallStep =
    cmsWorkflow
      .split(/-\s*name:\s*Install Playwright Chromium\b/)[1]
      ?.split(/\n\s*-\s*(?:name|run|uses):/)[0] || "";
  ok(
    /id:\s*playwright-cache/.test(cmsWorkflow) &&
      cmsWorkflow.includes("path: ~/.cache/ms-playwright") &&
      /key:\s*playwright-chromium-ubuntu-24\.04-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}-\$\{\{ hashFiles\('package-lock\.json'\) \}\}/.test(
        cmsWorkflow
      ) &&
      /restore-keys:\s*\|\n\s+playwright-chromium-ubuntu-24\.04-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}-\n\s+playwright-ubuntu-24\.04-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}-/.test(
        cmsWorkflow
      ),
    "cms-publish.yml caches ~/.cache/ms-playwright with id playwright-cache and playwright-chromium key"
  );
  ok(
    cmsChromiumInstallStep.includes("steps.playwright-cache.outputs.cache-hit") &&
      cmsChromiumInstallStep.includes('require("playwright").chromium.executablePath()') &&
      /! -x\s+"\$CHROMIUM_BIN"/.test(cmsChromiumInstallStep) &&
      /\bnpx playwright install chromium\b/.test(cmsChromiumInstallStep) &&
      /\bldd\b/.test(cmsChromiumInstallStep) &&
      cmsChromiumInstallStep.includes("not found") &&
      /\bnpx playwright install-deps chromium\b/.test(cmsChromiumInstallStep) &&
      !/npx playwright install --with-deps chromium\b/.test(cmsWorkflow),
    "cms-publish.yml gates Playwright Chromium install on cache-hit, executable check, and ldd missing-lib check"
  );
  ok(
    !cmsWorkflow.includes("puppeteer/install.mjs"),
    "cms-publish.yml does not run puppeteer/install.mjs"
  );
  const lockfile = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));
  const playwrightVersion = lockfile.packages?.["node_modules/playwright"]?.version;
  ok(
    typeof playwrightVersion === "string" && /^\d+\.\d+\.\d+/.test(playwrightVersion),
    "package-lock.json resolves a valid playwright version",
    String(playwrightVersion)
  );
  const crossBrowserBlock = workflow.split(/\n {2}cross-browser:/)[1].split(/\n {2}browser:/)[0];
  const expectedImage = `mcr.microsoft.com/playwright:v${playwrightVersion}-noble`;
  const containerImageMatch =
    /container:\s*\n(?:\s+[^\n]*\n)*?\s+image:\s*['"]?([^\s'"#]+)['"]?/.exec(crossBrowserBlock);
  const actualImage = containerImageMatch ? containerImageMatch[1] : "(missing)";
  ok(
    actualImage === expectedImage,
    `cross-browser container.image pins ${expectedImage} matching package-lock.json playwright`,
    `got ${actualImage}`
  );
  ok(
    /container:\s*\n(?:\s+[^\n]*\n)*?\s+options:\s*--ipc=host\b/.test(crossBrowserBlock),
    "cross-browser container sets options: --ipc=host"
  );
  ok(
    !/actions\/cache@/.test(crossBrowserBlock) &&
      !/\bplaywright install(?:-deps)?\b/.test(crossBrowserBlock) &&
      !/\bapt-get\b/.test(crossBrowserBlock),
    "cross-browser avoids Playwright cache, playwright install, playwright install-deps, and apt-get"
  );
  const crossBrowserVerifyStep =
    crossBrowserBlock
      .split(/-\s*name:\s*Verify preinstalled Playwright engines\b/)[1]
      ?.split(/\n\s*-\s*(?:name|run|uses):/)[0] || "";
  ok(
    crossBrowserVerifyStep.includes('require("playwright").chromium.executablePath()') &&
      crossBrowserVerifyStep.includes('require("playwright").firefox.executablePath()') &&
      crossBrowserVerifyStep.includes('require("playwright").webkit.executablePath()') &&
      /! -x\s+"\$bin"/.test(crossBrowserVerifyStep),
    "cross-browser verifies preinstalled Chromium, Firefox, and WebKit executables before running tests"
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
    crossBrowserBlock.includes("npm run test:cross-browser"),
    "the cross-browser gate runs npm run test:cross-browser"
  );
  ok(
    /HOME:\s*\/root\b[\s\S]*npm run test:cross-browser/.test(crossBrowserBlock),
    "the cross-browser test step sets HOME: /root so Firefox can launch as root in the container"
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
