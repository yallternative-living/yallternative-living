#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Unit tests for repository hygiene gates (scripts/qa-check.js --hygiene-only,
 * scripts/lib/repo-hygiene.js), generated netlify.toml [build] ignore rules, and
 * .github/ workflow/action pinning and doc-hygiene routing.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");
const yaml = require("js-yaml");
const { WRANGLER_VERSION } = require("./deploy-site.js");

const ROOT = path.resolve(__dirname, "..");
// Scrub repo-local Git env vars so direct invocations with a leaked GIT_DIR
// (e.g., from a linked-worktree hook) never mutate the caller's repository.
const REPO_LOCAL_GIT_ENV_VARS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_PREFIX",
  "GIT_SUPER_PREFIX",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_GRAFT_FILE",
  "GIT_SHALLOW_FILE",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE"
];
for (const key of REPO_LOCAL_GIT_ENV_VARS) delete process.env[key];
for (const key of Object.keys(process.env)) {
  if (/^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(key)) delete process.env[key];
}
const QA_CHECK = path.join(ROOT, "scripts", "qa-check.js");
const repoHygiene = require("./lib/repo-hygiene.js");
const EXPECTED_SETUP_NODE_SHA = "8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce";
const EXPECTED_CACHE_SHA = "55cc8345863c7cc4c66a329aec7e433d2d1c52a9";

let passed = 0;
let failed = 0;

function ok(label) {
  passed++;
  console.log("  ✓ " + label);
}

function fail(label, detail) {
  failed++;
  console.error("  ✗ " + label + (detail ? " -- " + detail : ""));
}

function assert(cond, label, detail) {
  if (cond) ok(label);
  else fail(label, detail);
}

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  });
}

function makeTempGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yl-hygiene-test-"));
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  return dir;
}

function writeFile(dir, rel, content) {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function makeCleanHygieneFixture() {
  const dir = makeTempGitRepo();
  writeFile(
    dir,
    "package.json",
    JSON.stringify({ name: "fixture", version: "1.0.0", devDependencies: {} }, null, 2) + "\n"
  );
  writeFile(
    dir,
    "package-lock.json",
    JSON.stringify(
      {
        name: "fixture",
        version: "1.0.0",
        lockfileVersion: 3,
        packages: { "": { name: "fixture", version: "1.0.0", devDependencies: {} } }
      },
      null,
      2
    ) + "\n"
  );
  writeFile(
    dir,
    "README.md",
    [
      "# Fixture Repository",
      "",
      "This is a clean fixture documentation file with enough text to exceed one hundred characters cleanly.",
      "",
      "See [Guide](docs/GUIDE.md#getting-started) and [Local Section](#fixture-repository).",
      ""
    ].join("\n")
  );
  writeFile(
    dir,
    "docs/GUIDE.md",
    [
      "# Guide",
      "",
      "Detailed documentation guide for the fixture repository exceeding one hundred characters in length.",
      "",
      "## Getting Started",
      "",
      "Return to [README](../README.md).",
      ""
    ].join("\n")
  );
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "initial clean fixture"]);
  return dir;
}

function runHygieneOnly(dir, extraArgs) {
  const args = [QA_CHECK, "--hygiene-only", "--root", dir].concat(extraArgs || []);
  return spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: "utf8"
  });
}

function runHygieneInProcess(dir, extraOpts) {
  const passedLabels = [];
  const failedLines = [];
  const lines = [];
  repoHygiene.runHygieneChecks(
    dir,
    Object.assign(
      {
        ok: (label) => {
          passedLabels.push(label);
          lines.push("  ✓ " + label);
        },
        fail: (label, detail) => {
          const msg = label + (detail ? " -- " + detail : "");
          failedLines.push(msg);
          lines.push("  ✗ " + msg);
        }
      },
      extraOpts || {}
    )
  );
  return {
    status: failedLines.length ? 1 : 0,
    passed: passedLabels,
    failed: failedLines,
    output: lines.join("\n"),
    stdout: lines.join("\n")
  };
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ---------- 1) qa-check.js --hygiene-only fixture tests ---------- */
console.log("\n1. scripts/qa-check.js --hygiene-only fixture tests");

{
  const dir = makeCleanHygieneFixture();
  try {
    const cliRes = runHygieneOnly(dir);
    assert(
      cliRes.status === 0 && cliRes.stdout.includes("All good."),
      "clean fixture passes --hygiene-only CLI end-to-end",
      cliRes.stdout + cliRes.stderr
    );
    const inProcRes = runHygieneInProcess(dir);
    assert(
      inProcRes.status === 0,
      "clean fixture passes runHygieneChecks in-process",
      inProcRes.output
    );
  } finally {
    cleanup(dir);
  }
}

[
  { name: ".wrangler/ tracked file", rel: "workers/.wrangler/cache/wrangler-account.json" },
  { name: "*.tmp tracked file", rel: "scratch/output.tmp" },
  { name: "*.log tracked file", rel: "debug-run.log" },
  { name: ".DS_Store tracked file", rel: "assets/.DS_Store" }
].forEach(({ name, rel }) => {
  const dir = makeCleanHygieneFixture();
  try {
    writeFile(dir, rel, "junk\n");
    git(dir, ["add", "-f", rel]);
    const res = runHygieneInProcess(dir);
    assert(
      res.status === 1 && res.output.includes(rel),
      `fails when fixture tracks ${name} (${rel})`,
      res.output
    );
  } finally {
    cleanup(dir);
  }
});

{
  const dir = makeCleanHygieneFixture();
  try {
    writeFile(dir, "bun.lock", '{\n  "lockfileVersion": 1\n}\n');
    git(dir, ["add", "bun.lock"]);
    const res = runHygieneOnly(dir);
    assert(
      res.status === 1 && res.stdout.includes("bun.lock") && res.stdout.includes("FAILURES:"),
      "fails --hygiene-only CLI end-to-end when fixture contains bun.lock",
      res.stdout
    );
  } finally {
    cleanup(dir);
  }
}

{
  const dir = makeCleanHygieneFixture();
  try {
    // Non-image blob above custom 1024-byte cap fails
    writeFile(dir, "assets/data/oversized.json", "x".repeat(2048));
    git(dir, ["add", "assets/data/oversized.json"]);
    const failRes = runHygieneOnly(dir, ["--max-blob-bytes=1024"]);
    assert(
      failRes.status === 1 && failRes.stdout.includes("assets/data/oversized.json"),
      "fails when tracked non-image blob exceeds --max-blob-bytes cap",
      failRes.stdout
    );

    // Image blob above cap is exempted
    git(dir, ["rm", "-f", "-q", "assets/data/oversized.json"]);
    writeFile(dir, "assets/img/photo.jpg", Buffer.alloc(2048, 0xff));
    git(dir, ["add", "assets/img/photo.jpg"]);
    const passRes = runHygieneOnly(dir, ["--max-blob-bytes=1024"]);
    assert(
      passRes.status === 0,
      "allows image blobs above --max-blob-bytes cap",
      passRes.stdout + passRes.stderr
    );
  } finally {
    cleanup(dir);
  }
}

{
  const dir = makeCleanHygieneFixture();
  try {
    writeFile(
      dir,
      "docs/BROKEN-PATH.md",
      "# Broken Path Doc\n\n" +
        "This documentation file has enough body text to pass the length gate and links to [Missing](./does-not-exist.md).\n"
    );
    git(dir, ["add", "docs/BROKEN-PATH.md"]);
    const res = runHygieneInProcess(dir);
    assert(
      res.status === 1 && res.output.includes("does-not-exist.md"),
      "fails on broken relative Markdown file link",
      res.output
    );
  } finally {
    cleanup(dir);
  }
}

{
  const dir = makeCleanHygieneFixture();
  try {
    writeFile(
      dir,
      "docs/BROKEN-ANCHOR.md",
      "# Broken Anchor Doc\n\n" +
        "This documentation file has enough body text to pass the length gate and links to [Bad Anchor](GUIDE.md#no-such-heading).\n"
    );
    git(dir, ["add", "docs/BROKEN-ANCHOR.md"]);
    const res = runHygieneInProcess(dir);
    assert(
      res.status === 1 && res.output.includes("no-such-heading"),
      "fails on broken relative Markdown heading anchor",
      res.output
    );
  } finally {
    cleanup(dir);
  }
}

{
  const dir = makeCleanHygieneFixture();
  try {
    writeFile(
      dir,
      "workers/README.md",
      "# Worker Config\n\n" +
        "This Worker README exceeds one hundred characters and documents `EXAMPLE_DOCUMENTED_VAR` for operators.\n"
    );
    writeFile(
      dir,
      "workers/routes/sample.js",
      'export function handler(env) { return env.EXAMPLE_DOCUMENTED_VAR || ""; }\n'
    );
    git(dir, ["add", "workers/README.md", "workers/routes/sample.js"]);
    const passRes = runHygieneInProcess(dir);
    assert(
      passRes.status === 0,
      "passes runHygieneChecks when all Worker env.* keys are documented in workers/README.md",
      passRes.output
    );

    writeFile(
      dir,
      "workers/routes/sample.js",
      'export function handler(env) { return env.EXAMPLE_DOCUMENTED_VAR || env.EXAMPLE_TEST_VAR || ""; }\n'
    );
    git(dir, ["add", "workers/routes/sample.js"]);
    const failRes = runHygieneInProcess(dir);
    assert(
      failRes.status === 1 && failRes.output.includes("EXAMPLE_TEST_VAR"),
      "fails runHygieneChecks when workers/routes/ introduces an undocumented env.EXAMPLE_TEST_VAR",
      failRes.output
    );

    const allowlistFailures = [];
    const allowlistPasses = [];
    repoHygiene.runWorkerConfigHygiene(dir, {
      ok: (label) => allowlistPasses.push(label),
      fail: (label, detail) => allowlistFailures.push(label + ": " + detail),
      allowlist: new Set(["EXAMPLE_TEST_VAR"])
    });
    assert(
      allowlistFailures.length === 0 && allowlistPasses.length === 1,
      "exempts explicitly allowlisted Worker env keys in runWorkerConfigHygiene",
      allowlistFailures.join("; ")
    );

    // Regression: regex literals with unmatched quotes/comment tokens, template
    // expressions containing comments, CRLF line endings, and inline block comments.
    writeFile(
      dir,
      "workers/routes/sample.js",
      [
        "export function handler(env) {",
        "  const re = /can(?:'t|not)\\/\\/*/i;",
        "  // env.COMMENTED_AFTER_REGEX_VAR",
        "  const tpl = `ok-${/* env.COMMENTED_IN_TPL_VAR */ env.EXAMPLE_DOCUMENTED_VAR}`;",
        "  const inline = env/* inline comment */.EXAMPLE_INLINE_VAR;",
        "  return re.test(tpl) ? inline : '';",
        "}"
      ].join("\r\n") + "\r\n"
    );
    const collected = repoHygiene.collectWorkerEnvReads(dir);
    assert(
      !collected.keys.has("COMMENTED_AFTER_REGEX_VAR"),
      "ignores commented env.* after regex literal with unmatched quote"
    );
    assert(
      !collected.keys.has("COMMENTED_IN_TPL_VAR"),
      "ignores commented env.* inside template expression"
    );
    assert(
      collected.keys.has("EXAMPLE_DOCUMENTED_VAR") &&
        collected.keys.get("EXAMPLE_DOCUMENTED_VAR").includes("workers/routes/sample.js:4"),
      "collects env.* inside template expression with accurate CRLF line number",
      JSON.stringify(collected.keys.get("EXAMPLE_DOCUMENTED_VAR"))
    );
    assert(
      collected.keys.has("EXAMPLE_INLINE_VAR") &&
        collected.keys.get("EXAMPLE_INLINE_VAR").includes("workers/routes/sample.js:5"),
      "collects env.* across inline block comment with accurate CRLF line number",
      JSON.stringify(collected.keys.get("EXAMPLE_INLINE_VAR"))
    );
  } finally {
    cleanup(dir);
  }
}

{
  const dir = makeCleanHygieneFixture();
  try {
    writeFile(dir, ".nvmrc", "24\n");
    writeFile(
      dir,
      ".github/workflows/ci.yml",
      [
        "name: CI",
        "on: [push]",
        "jobs:",
        "  test:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
        `      - uses: actions/setup-node@${EXPECTED_SETUP_NODE_SHA}`,
        "        with:",
        '          node-version-file: ".nvmrc"',
        '          cache: "npm"',
        "      - run: npm test",
        ""
      ].join("\n")
    );
    git(dir, ["add", ".nvmrc", ".github/workflows/ci.yml"]);
    const passRes = runHygieneInProcess(dir);
    assert(
      passRes.status === 0,
      'passes runHygieneChecks when .nvmrc exists and actions/setup-node uses node-version-file: ".nvmrc"',
      passRes.output
    );

    // Hardcoded exact Node version pin fails
    writeFile(
      dir,
      ".github/workflows/ci.yml",
      [
        "name: CI",
        "on: [push]",
        "jobs:",
        "  test:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        `      - uses: actions/setup-node@${EXPECTED_SETUP_NODE_SHA}`,
        "        with:",
        '          node-version: "24.20.0"',
        ""
      ].join("\n")
    );
    git(dir, ["add", ".github/workflows/ci.yml"]);
    const hardcodedRes = runHygieneInProcess(dir);
    assert(
      hardcodedRes.status === 1 && hardcodedRes.output.includes("hardcoded `node-version`"),
      'fails runHygieneChecks when a workflow hardcodes node-version: "24.20.0"',
      hardcodedRes.output
    );

    // Hardcoded node-version alongside node-version-file also fails
    writeFile(
      dir,
      ".github/workflows/ci.yml",
      [
        "name: CI",
        "on: [push]",
        "jobs:",
        "  test:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        `      - uses: actions/setup-node@${EXPECTED_SETUP_NODE_SHA}`,
        "        with:",
        '          node-version-file: ".nvmrc"',
        '          node-version: "24"',
        ""
      ].join("\n")
    );
    git(dir, ["add", ".github/workflows/ci.yml"]);
    const dualRes = runHygieneInProcess(dir);
    assert(
      dualRes.status === 1 && dualRes.output.includes("hardcoded `node-version`"),
      "fails runHygieneChecks when a workflow includes both node-version-file and node-version",
      dualRes.output
    );

    // Missing node-version-file on actions/setup-node fails
    writeFile(
      dir,
      ".github/workflows/ci.yml",
      [
        "name: CI",
        "on: [push]",
        "jobs:",
        "  test:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        `      - uses: actions/setup-node@${EXPECTED_SETUP_NODE_SHA}`,
        "        with:",
        '          cache: "npm"',
        ""
      ].join("\n")
    );
    git(dir, ["add", ".github/workflows/ci.yml"]);
    const missingFileRes = runHygieneInProcess(dir);
    assert(
      missingFileRes.status === 1 &&
        missingFileRes.output.includes('missing `node-version-file: ".nvmrc"`'),
      'fails runHygieneChecks when actions/setup-node omits node-version-file: ".nvmrc"',
      missingFileRes.output
    );

    // Wrong node-version-file target fails
    writeFile(
      dir,
      ".github/workflows/ci.yml",
      [
        "name: CI",
        "on: [push]",
        "jobs:",
        "  test:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        `      - uses: actions/setup-node@${EXPECTED_SETUP_NODE_SHA}`,
        "        with:",
        '          node-version-file: ".node-version"',
        ""
      ].join("\n")
    );
    git(dir, ["add", ".github/workflows/ci.yml"]);
    const wrongTargetRes = runHygieneInProcess(dir);
    assert(
      wrongTargetRes.status === 1 && wrongTargetRes.output.includes(".node-version"),
      'fails runHygieneChecks when node-version-file points to a file other than ".nvmrc"',
      wrongTargetRes.output
    );

    // Missing .nvmrc fails even when workflow specifies node-version-file: ".nvmrc"
    writeFile(
      dir,
      ".github/workflows/ci.yml",
      [
        "name: CI",
        "on: [push]",
        "jobs:",
        "  test:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        `      - uses: actions/setup-node@${EXPECTED_SETUP_NODE_SHA}`,
        "        with:",
        '          node-version-file: ".nvmrc"',
        ""
      ].join("\n")
    );
    git(dir, ["rm", "-f", "-q", ".nvmrc"]);
    git(dir, ["add", ".github/workflows/ci.yml"]);
    const missingNvmrcRes = runHygieneInProcess(dir);
    assert(
      missingNvmrcRes.status === 1 && missingNvmrcRes.output.includes("missing .nvmrc"),
      "fails runHygieneChecks when .nvmrc is missing",
      missingNvmrcRes.output
    );
  } finally {
    cleanup(dir);
  }
}

/* ---------- 2) Cloudflare Workers Static Assets & Worker config checks ---------- */
console.log("\n2. Cloudflare Workers config invariants (wrangler.toml + workers/wrangler.toml)");

{
  assert(
    !fs.existsSync(path.join(ROOT, "netlify.toml")),
    "retired netlify.toml is absent from repository root"
  );

  const rootWrangler = fs.readFileSync(path.join(ROOT, "wrangler.toml"), "utf8");
  assert(
    /^\s*html_handling\s*=\s*"none"/m.test(rootWrangler),
    'root wrangler.toml sets html_handling = "none"'
  );
  assert(
    /^\s*not_found_handling\s*=\s*"none"/m.test(rootWrangler),
    'root wrangler.toml sets not_found_handling = "none"'
  );
  assert(
    /^\s*directory\s*=\s*"\.\/dist"/m.test(rootWrangler),
    'root wrangler.toml sets directory = "./dist"'
  );

  const workerWrangler = fs.readFileSync(path.join(ROOT, "workers/wrangler.toml"), "utf8");
  assert(
    /compatibility_flags\s*=\s*\[[^\]]*"global_fetch_strictly_public"/.test(workerWrangler),
    'workers/wrangler.toml enables compatibility_flags = ["global_fetch_strictly_public"]'
  );
  assert(
    /pattern\s*=\s*"yallternativeliving\.com\/api\/\*"/.test(workerWrangler),
    "workers/wrangler.toml declares yallternativeliving.com/api/* route"
  );

  const ordersWrangler = fs.readFileSync(path.join(ROOT, "workers/wrangler.orders.toml"), "utf8");
  assert(
    /compatibility_flags\s*=\s*\[[^\]]*"global_fetch_strictly_public"/.test(ordersWrangler),
    'workers/wrangler.orders.toml enables compatibility_flags = ["global_fetch_strictly_public"]'
  );
  assert(
    /^\s*workers_dev\s*=\s*false\b/m.test(ordersWrangler),
    "workers/wrangler.orders.toml sets workers_dev = false"
  );
  assert(
    /^\s*preview_urls\s*=\s*false\b/m.test(ordersWrangler),
    "workers/wrangler.orders.toml sets preview_urls = false"
  );
  for (const pat of [
    "yallternativeliving.com/api/orders",
    "yallternativeliving.com/api/orders/*",
    "yallternativeliving.com/api/order-status",
    "yallternativeliving.com/api/order-summary",
    "yallternativeliving.com/api/gift-receipt",
    "yallternativeliving.com/api/subscribe-checkout"
  ]) {
    assert(
      ordersWrangler.includes(`pattern = "${pat}"`),
      `workers/wrangler.orders.toml declares ${pat} route`
    );
  }
}

/* ---------- 3) .github/ workflow & action hygiene ---------- */
console.log("\n3. .github/ workflow and action pins & routing");

{
  const testYml = fs.readFileSync(path.join(ROOT, ".github/workflows/test.yml"), "utf8");
  const searchEnrichYml = fs.readFileSync(
    path.join(ROOT, ".github/workflows/search-enrich.yml"),
    "utf8"
  );

  assert(
    !testYml.includes("paths-ignore"),
    "test.yml does not use paths-ignore to skip Markdown/docs PRs"
  );
  assert(
    /\n {2}doc-hygiene:[\s\S]*?node scripts\/qa-check\.js --hygiene-only/.test(testYml),
    "test.yml defines doc-hygiene job running node scripts/qa-check.js --hygiene-only"
  );
  const docHygieneBlock = testYml.split(/\n {2}doc-hygiene:/)[1].split(/\n {2}qa:/)[0];
  assert(
    !/npm ci|npm install/.test(docHygieneBlock),
    "doc-hygiene job runs without npm ci / npm install"
  );
  const changesBlock = testYml.split(/\n {2}changes:/)[1].split(/\n {2}doc-hygiene:/)[0];
  assert(
    /^\s+if:\s*github\.event_name == 'pull_request'\s*$/m.test(changesBlock),
    "changes job is gated to pull_request events so main pushes skip it"
  );
  const coreFilterBlock = changesBlock.split(/\n\s+core:\n/)[1] || "";
  assert(
    /^\s+-\s*['"]?\.nvmrc['"]?\s*$/m.test(coreFilterBlock),
    "test.yml core path filter includes .nvmrc"
  );
  assert(
    /\n {2}qa:\n\s+needs: \[changes\]\n\s+if: \$\{\{ !cancelled\(\) && \(github\.ref == 'refs\/heads\/main' \|\| \(needs\.changes\.result == 'success' && needs\.changes\.outputs\.code == 'true'\)\) \}\}/.test(
      testYml
    ),
    "qa job is gated on main pushes or non-doc changes with !cancelled()"
  );
  assert(
    /\n {2}integration:\n\s+needs: \[changes\]\n\s+if: \$\{\{ !cancelled\(\) && \(github\.ref == 'refs\/heads\/main' \|\| \(needs\.changes\.result == 'success' && needs\.changes\.outputs\.core == 'true'\)\) \}\}/.test(
      testYml
    ),
    "integration job is gated on main pushes or core changes with !cancelled()"
  );
  assert(
    /\n {2}cross-browser:\n\s+needs: \[changes\]\n\s+if: \$\{\{ !cancelled\(\) && \(github\.ref == 'refs\/heads\/main' \|\| \(needs\.changes\.result == 'success' && needs\.changes\.outputs\.core == 'true'\)\) \}\}/.test(
      testYml
    ),
    "cross-browser job is gated on main pushes or core changes with !cancelled()"
  );
  const browserBlock = testYml.split(/\n {2}browser:/)[1] || "";
  assert(
    browserBlock.includes("want_changes=success") && browserBlock.includes("want_changes=skipped"),
    "browser aggregator requires changes=success on pull_request and changes=skipped on main push"
  );
  const workflowFiles = fs
    .readdirSync(path.join(ROOT, ".github/workflows"))
    .filter((f) => f.endsWith(".yml"))
    .sort();
  assert(workflowFiles.length > 0, "discovered .github/workflows/*.yml files for runner pin check");
  workflowFiles.forEach((file) => {
    const wf = fs.readFileSync(path.join(ROOT, ".github/workflows", file), "utf8");
    const hasUnpinnedRunner = /^\s*runs-on:\s*ubuntu-latest\b/m.test(wf);
    assert(
      !hasUnpinnedRunner,
      `.github/workflows/${file} does not declare unpinned runs-on: ubuntu-latest`
    );
  });
  assert(
    /\nconcurrency:\n\s+group: qa-\$\{\{ github\.ref \}\}\n\s+cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/.test(
      testYml
    ),
    "test.yml scopes cancel-in-progress to pull_request events"
  );

  assert(
    searchEnrichYml.includes(`actions/setup-node@${EXPECTED_SETUP_NODE_SHA}`),
    "search-enrich.yml pins actions/setup-node at v7.2.0 SHA"
  );
  assert(
    testYml.includes(`actions/setup-node@${EXPECTED_SETUP_NODE_SHA}`),
    "test.yml pins actions/setup-node at v7.2.0 SHA"
  );

  // Verify no other setup-node SHA exists anywhere in .github/
  const ghFiles = execFileSync("git", ["ls-files", ".github"], {
    cwd: ROOT,
    encoding: "utf8"
  })
    .trim()
    .split("\n")
    .filter(Boolean);

  ghFiles.forEach((rel) => {
    const content = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const setupNodePins = content.match(/actions\/setup-node@[0-9a-f]{40}/g) || [];
    setupNodePins.forEach((pin) => {
      assert(
        pin === `actions/setup-node@${EXPECTED_SETUP_NODE_SHA}`,
        `${rel} pins setup-node to v7.2.0 (${pin})`
      );
    });
    assert(!/i18n[- ]bot/i.test(content), `${rel} contains no stale i18n-bot references`);
  });

  // Also explicitly verify search-enrich.yml has no i18n bot comments
  assert(
    !/i18n[- ]bot/i.test(searchEnrichYml),
    "search-enrich.yml contains no stale i18n-bot comments"
  );

  // Verify qa job runs npm run audit:deps right after npm ci --no-audit --no-fund
  const qaBlock = testYml.split(/\n {2}qa:/)[1].split(/\n {2}integration:/)[0];
  assert(
    /- run: npm ci --no-audit --no-fund\n\s+- name: Dependency Vulnerability Audit\n\s+run: npm run audit:deps/.test(
      qaBlock
    ),
    "test.yml qa job runs Dependency Vulnerability Audit (npm run audit:deps) right after npm ci"
  );

  // Verify qa job caches ESLint and Prettier files with pinned actions/cache after npm ci and before npm run qa:static
  const npmCiIdx = qaBlock.indexOf("- run: npm ci --no-audit --no-fund");
  const qaCacheIdx = qaBlock.indexOf(`uses: actions/cache@${EXPECTED_CACHE_SHA}`);
  const qaStaticIdx = qaBlock.indexOf("run: npm run qa:static");
  assert(
    qaCacheIdx !== -1 &&
      npmCiIdx !== -1 &&
      qaStaticIdx !== -1 &&
      qaCacheIdx > npmCiIdx &&
      qaCacheIdx < qaStaticIdx,
    "test.yml qa job uses pinned actions/cache after npm ci and before npm run qa:static"
  );
  const qaCacheBlock =
    qaCacheIdx !== -1 && qaStaticIdx !== -1 ? qaBlock.slice(qaCacheIdx, qaStaticIdx) : "";
  assert(
    qaCacheBlock.includes("node_modules/.cache/eslint/cache") &&
      qaCacheBlock.includes("node_modules/.cache/prettier/cache"),
    "test.yml qa job caches node_modules/.cache/eslint/cache and node_modules/.cache/prettier/cache"
  );

  // Verify cms-publish.yml does NOT block shop publishes on npm audit
  const cmsPublishYml = fs.readFileSync(
    path.join(ROOT, ".github/workflows/cms-publish.yml"),
    "utf8"
  );
  assert(
    !/npm\s+(?:run\s+audit:deps|audit\b)/.test(cmsPublishYml),
    "cms-publish.yml does not run a blocking npm audit step"
  );

  // Verify claims-review.yml runs without npm ci, npm install, or cache: "npm"
  const claimsReviewYml = fs.readFileSync(
    path.join(ROOT, ".github/workflows/claims-review.yml"),
    "utf8"
  );
  assert(
    !/npm ci|npm install/.test(claimsReviewYml),
    "claims-review.yml runs without npm ci / npm install"
  );
  assert(
    !/cache:\s*["']?npm["']?/.test(claimsReviewYml),
    'claims-review.yml does not configure cache: "npm"'
  );

  // Verify all Node-configured workflows use node-version-file: ".nvmrc" and zero node-version: inputs
  const nodeWorkflows = [
    ".github/workflows/test.yml",
    ".github/workflows/deploy.yml",
    ".github/workflows/cms-publish.yml",
    ".github/workflows/claims-review.yml",
    ".github/workflows/ruleset-drift.yml",
    ".github/workflows/search-enrich.yml",
    ".github/workflows/daily-build-hook.yml"
  ];
  nodeWorkflows.forEach((rel) => {
    const wf = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert(
      /^\s*node-version-file:\s*["']?\.nvmrc["']?\s*$/m.test(wf),
      `${rel} configures actions/setup-node with node-version-file: ".nvmrc"`
    );
    assert(!/^\s*node-version:/m.test(wf), `${rel} contains zero hardcoded node-version: inputs`);
  });

  // Verify ruleset-drift.yml is read-only, scheduled + workflow_dispatch, SHA-pinned,
  // zero-install, and runs scripts/check-ruleset-drift.js against ruleset 23845255.
  const rulesetDriftYml = fs.readFileSync(
    path.join(ROOT, ".github/workflows/ruleset-drift.yml"),
    "utf8"
  );
  assert(
    /^\s*schedule:\s*$/m.test(rulesetDriftYml) &&
      /^\s*workflow_dispatch:\s*$/m.test(rulesetDriftYml),
    "ruleset-drift.yml triggers on schedule and workflow_dispatch"
  );
  assert(
    /^permissions:\n {2}contents: read\s*$/m.test(rulesetDriftYml) &&
      !/:\s*write\b/.test(rulesetDriftYml),
    "ruleset-drift.yml declares read-only permissions (contents: read only)"
  );
  assert(
    rulesetDriftYml.includes("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1"),
    "ruleset-drift.yml pins actions/checkout to the same full SHA as test.yml"
  );
  assert(
    rulesetDriftYml.includes(`actions/setup-node@${EXPECTED_SETUP_NODE_SHA} # v7.2.0`),
    "ruleset-drift.yml pins actions/setup-node to the same full SHA as test.yml"
  );
  assert(
    rulesetDriftYml.includes("persist-credentials: false"),
    "ruleset-drift.yml sets persist-credentials: false on checkout"
  );
  assert(
    !/npm ci|npm install/.test(rulesetDriftYml),
    "ruleset-drift.yml runs without npm ci / npm install"
  );
  assert(
    /^\s*runs-on:\s*ubuntu-24\.04\s*$/m.test(rulesetDriftYml),
    "ruleset-drift.yml pins runs-on: ubuntu-24.04"
  );
  assert(
    rulesetDriftYml.includes('RULESET_ID: "23845255"') &&
      rulesetDriftYml.includes('EXPECTED_BYPASS_APP_ID: "6469588"') &&
      rulesetDriftYml.includes(
        "node scripts/check-ruleset-drift.js --allow-redacted-bypass-actors"
      ),
    "ruleset-drift.yml runs scripts/check-ruleset-drift.js --allow-redacted-bypass-actors against ruleset ID 23845255 and expected App ID 6469588"
  );

  // Verify deploy.yml runs after QA checks on main (plus workflow_dispatch),
  // uses read-only GITHUB_TOKEN in main-publish, serializes deploys, checks
  // full git history, skips bot publishers, deploys workers/ before site, and
  // verifies live production via deploy-site.js --verify-only.
  const deployYml = fs.readFileSync(path.join(ROOT, ".github/workflows/deploy.yml"), "utf8");
  assert(
    /^\s*workflow_run:\s*$/m.test(deployYml) &&
      deployYml.includes('workflows: ["QA checks"]') &&
      /^\s*workflow_dispatch:\s*$/m.test(deployYml),
    "deploy.yml triggers on QA checks workflow_run (main) and workflow_dispatch"
  );
  assert(
    /^permissions:\n {2}contents: read\s*$/m.test(deployYml) && !/:\s*write\b/.test(deployYml),
    "deploy.yml declares read-only permissions (contents: read only)"
  );
  assert(
    /^\s*environment:\s*main-publish\s*$/m.test(deployYml),
    "deploy.yml scopes deploy job to the main-publish environment"
  );
  assert(
    /\nconcurrency:\n\s+group:\s*deploy-production\n\s+cancel-in-progress:\s*false\b/.test(
      deployYml
    ),
    "deploy.yml serializes production deploys with cancel-in-progress: false"
  );
  assert(
    /^\s*runs-on:\s*ubuntu-24\.04\s*$/m.test(deployYml),
    "deploy.yml pins runs-on: ubuntu-24.04"
  );
  assert(
    deployYml.includes("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1") &&
      deployYml.includes("fetch-depth: 1") &&
      !deployYml.includes("fetch-depth: 0") &&
      deployYml.includes("persist-credentials: false"),
    "deploy.yml pins actions/checkout with fetch-depth: 1 (never fetch-depth: 0) and persist-credentials: false"
  );
  assert(
    deployYml.includes("--filter=blob:none") &&
      deployYml.includes("--unshallow") &&
      deployYml.includes("git merge-base --is-ancestor"),
    "deploy.yml keeps blobless --unshallow main fetch and git merge-base --is-ancestor checks"
  );
  assert(
    deployYml.includes(`actions/setup-node@${EXPECTED_SETUP_NODE_SHA} # v7.2.0`) &&
      /^\s*cache:\s*["']?npm["']?\s*$/m.test(deployYml),
    'deploy.yml pins actions/setup-node with cache: "npm"'
  );
  assert(
    deployYml.includes("!endsWith(github.event.workflow_run.actor.login, '[bot]')") &&
      deployYml.includes(
        "github.event.workflow_run.head_commit.committer.name != 'Y''allternative CMS Publisher'"
      ),
    "deploy.yml skips bot publishers on workflow_run to avoid duplicate deploys"
  );
  assert(
    deployYml.indexOf("Deploy Checkout Worker to Cloudflare Workers") !== -1 &&
      deployYml.indexOf("Deploy Storefront to Cloudflare Workers") !== -1 &&
      deployYml.indexOf("Deploy Checkout Worker to Cloudflare Workers") <
        deployYml.indexOf("Deploy Storefront to Cloudflare Workers"),
    "deploy.yml deploys checkout Worker before storefront"
  );
  assert(
    deployYml.includes("node scripts/deploy-site.js --migrate-d1-only") &&
      deployYml.includes("node scripts/deploy-site.js --build-only") &&
      deployYml.includes("node scripts/deploy-site.js --verify-only") &&
      deployYml.includes(
        "cloudflare/wrangler-action@953926a2e2182532811c01a25e53647d93bf07c0 # v4.1.3"
      ),
    "deploy.yml uses pinned wrangler-action and deploy-site.js --migrate-d1-only / --build-only / --verify-only"
  );

  // Verify deploy-storefront.yml is retired and deploy.yml supports storefront-only
  // workflow_dispatch inputs, _version.txt ancestry checks, and IndexNow gating.
  assert(
    !fs.existsSync(path.join(ROOT, ".github/workflows/deploy-storefront.yml")),
    "deploy-storefront.yml is retired (deploy.yml is the sole production deploy workflow)"
  );
  assert(
    /^\s*storefront_only:\s*$/m.test(deployYml) &&
      /^\s*allow_same_sha:\s*$/m.test(deployYml) &&
      /^\s*notify_indexnow:\s*$/m.test(deployYml) &&
      /^\s*target_sha:\s*$/m.test(deployYml),
    "deploy.yml declares workflow_dispatch inputs storefront_only, allow_same_sha, notify_indexnow, and target_sha"
  );
  assert(
    deployYml.includes("Validate Target Commit SHA") &&
      deployYml.includes("inputs.target_sha != '' && inputs.target_sha || github.ref") &&
      deployYml.includes("STOREFRONT_ONLY: ${{ inputs.storefront_only == true }}") &&
      deployYml.includes("ALLOW_SAME_SHA: ${{ inputs.allow_same_sha == true }}") &&
      deployYml.includes('[ "$STOREFRONT_ONLY" != "true" ]') &&
      deployYml.includes("Refusing storefront_only deploy: undeployed backend changes") &&
      deployYml.includes('git merge-base --is-ancestor "$HEAD_SHA" "$LIVE_SHA"'),
    "deploy.yml validates target_sha, guards storefront_only skips against backend diffs, and enforces _version.txt ancestry"
  );
  const verifyStepStart = deployYml.indexOf("- name: Verify Live Production Deploy");
  const indexNowStepStart = deployYml.indexOf("- name: Notify IndexNow");
  assert(
    verifyStepStart !== -1 && indexNowStepStart !== -1 && verifyStepStart < indexNowStepStart,
    "deploy.yml declares Verify Live Production Deploy before Notify IndexNow"
  );
  const verifyStepBlock = deployYml.slice(verifyStepStart, indexNowStepStart);
  const indexNowStepBlock = deployYml.slice(indexNowStepStart);
  assert(
    !verifyStepBlock.includes("notify_indexnow"),
    "deploy.yml Verify Live Production Deploy runs regardless of notify_indexnow"
  );
  assert(
    indexNowStepBlock.includes("inputs.notify_indexnow != false"),
    "deploy.yml gates Notify IndexNow on inputs.notify_indexnow != false"
  );

  // Verify daily-build-hook.yml splits rollover detection from storefront deployment,
  // preserves event-rollover-deploy job concurrency, and dispatches deploy.yml via
  // workflow_dispatch with storefront_only=true, allow_same_sha=true, notify_indexnow=false.
  const dailyBuildHookYml = fs.readFileSync(
    path.join(ROOT, ".github/workflows/daily-build-hook.yml"),
    "utf8"
  );
  assert(
    cmsPublishYml.includes('-f target_sha="$PUBLISHED_HEAD"') &&
      searchEnrichYml.includes('-f target_sha="$PUBLISHED_HEAD"') &&
      dailyBuildHookYml.includes('-f target_sha="$LIVE_SHA"'),
    "cms-publish.yml, search-enrich.yml, and daily-build-hook.yml pin target_sha when dispatching deploy.yml"
  );
  assert(
    /\n {4}concurrency:\n {6}group:\s*event-rollover-deploy\n {6}cancel-in-progress:\s*false\b/.test(
      dailyBuildHookYml
    ),
    "daily-build-hook.yml serializes rollover checks with job-level event-rollover-deploy concurrency and cancel-in-progress: false"
  );
  assert(
    /^\s*runs-on:\s*ubuntu-24\.04\s*$/m.test(dailyBuildHookYml),
    "daily-build-hook.yml pins runs-on: ubuntu-24.04"
  );
  assert(
    /^\s*cache:\s*["']?npm["']?\s*$/m.test(dailyBuildHookYml),
    'daily-build-hook.yml configures actions/setup-node with cache: "npm"'
  );
  assert(
    dailyBuildHookYml.includes(
      "gh workflow run deploy.yml --ref main -f storefront_only=true -f allow_same_sha=true -f notify_indexnow=false"
    ) &&
      !dailyBuildHookYml.includes("deploy-storefront.yml") &&
      !dailyBuildHookYml.includes("cloudflare/wrangler-action") &&
      !/secrets\.CLOUDFLARE_/.test(dailyBuildHookYml),
    "daily-build-hook.yml dispatches deploy.yml via workflow_dispatch with allow_same_sha=true, zero Cloudflare secret mappings, and no inline wrangler-action"
  );

  // Verify cms-publish.yml and search-enrich.yml mint short-lived GitHub App tokens
  // in the `main-publish` environment using a full-SHA-pinned action and never push
  // to `main` with `secrets.GITHUB_TOKEN`.
  const EXPECTED_APP_TOKEN_SHA = "acaece7d8da19e4b5d04e168913c70a76932682e";

  [
    { name: "cms-publish.yml", content: cmsPublishYml },
    { name: "search-enrich.yml", content: searchEnrichYml }
  ].forEach(({ name, content }) => {
    assert(
      /^\s*environment:\s*main-publish\s*$/m.test(content),
      `${name} scopes its publishing job to the main-publish environment`
    );
    assert(
      content.includes(`actions/create-github-app-token@${EXPECTED_APP_TOKEN_SHA} # v3.5.0`),
      `${name} pins actions/create-github-app-token to full SHA ${EXPECTED_APP_TOKEN_SHA} (v3.5.0)`
    );
    assert(
      content.includes("persist-credentials: false"),
      `${name} sets persist-credentials: false on checkout`
    );
    assert(
      content.includes("steps.app-token.outputs.token"),
      `${name} passes the minted GitHub App token to its push step`
    );
  });

  const cmsPushBlock = cmsPublishYml
    .split("- name: Push to Main & Clean Up CMS Branches")[1]
    .split("- name: Fail On Rejected CMS Branches")[0];
  assert(
    !cmsPushBlock.includes("secrets.GITHUB_TOKEN"),
    "cms-publish.yml push step uses the minted GitHub App token instead of secrets.GITHUB_TOKEN"
  );

  const enrichPushBlock = searchEnrichYml
    .split("- name: Commit and push")[1]
    .split("- name: File or update the declined-items issue")[0];
  assert(
    !enrichPushBlock.includes("secrets.GITHUB_TOKEN"),
    "search-enrich.yml push step uses the minted GitHub App token instead of secrets.GITHUB_TOKEN"
  );
  assert(
    !/\[skip netlify\]/i.test(searchEnrichYml),
    "search-enrich.yml contains no stale [skip netlify] comment"
  );
  assert(
    enrichPushBlock.includes("id: commit-push") &&
      enrichPushBlock.includes('echo "pushed=false" >> "$GITHUB_OUTPUT"') &&
      enrichPushBlock.includes('echo "pushed=true" >> "$GITHUB_OUTPUT"') &&
      enrichPushBlock.includes('echo "published_head=$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"'),
    "search-enrich.yml Commit and push step sets id and emits pushed and published_head outputs"
  );
  assert(
    /\n {4}concurrency:\n {6}group:\s*search-enrich-main\n {6}queue:\s*max\b/.test(searchEnrichYml),
    "search-enrich.yml keeps search-enrich-main (queue: max) concurrency on the enrich job"
  );

  // Verify cms-publish.yml, search-enrich.yml, and daily-build-hook.yml all route
  // storefront deployment to deploy.yml via checkout-free workflow_dispatch jobs with
  // isolated actions: write permissions, zero Cloudflare secret mappings, and zero
  // inline cloudflare/wrangler-action steps.
  [
    {
      name: "cms-publish.yml",
      content: cmsPublishYml,
      dispatchJobId: "notify-downstream",
      nonDispatchJobId: "batch-and-publish",
      expectedCmd:
        "gh workflow run deploy.yml --ref main -f storefront_only=true -f allow_same_sha=false -f notify_indexnow=true"
    },
    {
      name: "search-enrich.yml",
      content: searchEnrichYml,
      dispatchJobId: "dispatch-deploy",
      nonDispatchJobId: "enrich",
      expectedCmd:
        "gh workflow run deploy.yml --ref main -f storefront_only=true -f allow_same_sha=false -f notify_indexnow=false"
    },
    {
      name: "daily-build-hook.yml",
      content: dailyBuildHookYml,
      dispatchJobId: "dispatch-deploy",
      nonDispatchJobId: "check-rollover",
      expectedCmd:
        "gh workflow run deploy.yml --ref main -f storefront_only=true -f allow_same_sha=true -f notify_indexnow=false"
    }
  ].forEach(({ name, content, dispatchJobId, nonDispatchJobId, expectedCmd }) => {
    const parsed = yaml.load(content);
    const dispatchJob = parsed && parsed.jobs && parsed.jobs[dispatchJobId];
    const nonDispatchJob = parsed && parsed.jobs && parsed.jobs[nonDispatchJobId];
    const dispatchPermKeys =
      dispatchJob && dispatchJob.permissions ? Object.keys(dispatchJob.permissions) : [];
    assert(
      !content.includes("uses: ./.github/workflows/deploy-storefront.yml") &&
        !content.includes("cloudflare/wrangler-action") &&
        !/secrets\.CLOUDFLARE_/.test(content) &&
        content.includes(expectedCmd),
      `${name} routes storefront deploys to deploy.yml via workflow_dispatch with zero Cloudflare secret mappings and zero inline wrangler-action`
    );
    assert(
      dispatchJob &&
        dispatchPermKeys.length === 1 &&
        dispatchPermKeys[0] === "actions" &&
        dispatchJob.permissions.actions === "write" &&
        Array.isArray(dispatchJob.steps) &&
        !dispatchJob.steps.some(
          (s) => s && typeof s.uses === "string" && s.uses.includes("checkout")
        ) &&
        !(nonDispatchJob && nonDispatchJob.permissions && nonDispatchJob.permissions.actions),
      `${name} isolates permissions: actions: write to checkout-free ${dispatchJobId} job (not ${nonDispatchJobId})`
    );
  });

  // Verify downstream workflows skip bot pushes on `on: push` to avoid duplicate runs
  // when cms-publish.yml pushes with a GitHub App token and dispatches workflow_dispatch.
  [
    { name: "search-enrich.yml", content: searchEnrichYml },
    { name: "claims-review.yml", content: claimsReviewYml }
  ].forEach(({ name, content }) => {
    assert(
      content.includes("!endsWith(github.actor, '[bot]')"),
      `${name} skips [bot] actors on push events to prevent duplicate runs`
    );
    assert(
      content.includes(
        "github.event.head_commit.committer.name != 'Y''allternative CMS Publisher'"
      ),
      `${name} skips CMS Publisher committer on push events`
    );
  });

  // Verify Cloudflare deploy secrets are scoped directly to cloudflare/wrangler-action
  // steps and never exported to $GITHUB_ENV in deploy.yml.
  [
    {
      name: "deploy.yml",
      content: deployYml,
      deployStep: "Deploy Storefront to Cloudflare Workers"
    }
  ].forEach(({ name, content, deployStep }) => {
    const checkSecretsBlock = content
      .split("- name: Check Cloudflare Secrets")[1]
      .split(/\n {6}- name:/)[0];
    assert(
      !checkSecretsBlock.includes("GITHUB_ENV"),
      `${name} Check Cloudflare Secrets step does not write to GITHUB_ENV`
    );
    assert(
      !/CF_API_TOKEN|CF_ACCOUNT_ID/.test(content),
      `${name} does not export or reference CF_API_TOKEN / CF_ACCOUNT_ID env vars`
    );
    assert(
      checkSecretsBlock.includes('echo "configured=false" >> "$GITHUB_OUTPUT"') &&
        checkSecretsBlock.includes('echo "configured=true" >> "$GITHUB_OUTPUT"'),
      `${name} Check Cloudflare Secrets step outputs configured boolean to GITHUB_OUTPUT`
    );

    const deployBlock = content.split(`- name: ${deployStep}`)[1].split(/\n {6}- name:/)[0];
    assert(
      /uses:\s*cloudflare\/wrangler-action@/.test(deployBlock) &&
        /apiToken:\s*\$\{\{\s*secrets\.CLOUDFLARE_API_TOKEN\s*\}\}/.test(deployBlock) &&
        /accountId:\s*\$\{\{\s*secrets\.CLOUDFLARE_ACCOUNT_ID\s*\}\}/.test(deployBlock),
      `${name} ${deployStep} step passes secrets.CLOUDFLARE_API_TOKEN and secrets.CLOUDFLARE_ACCOUNT_ID directly`
    );
  });
}

/* ---------- 4) .githooks/pre-push linked-worktree GIT_DIR isolation ---------- */
console.log("\n4. .githooks/pre-push linked-worktree GIT_DIR isolation");

{
  const prePushPath = path.join(ROOT, ".githooks", "pre-push");
  const prePushSrc = fs.readFileSync(prePushPath, "utf8");
  assert(
    prePushSrc.includes("git rev-parse --local-env-vars") && /\bunset\b/.test(prePushSrc),
    ".githooks/pre-push scrubs git rev-parse --local-env-vars"
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yl-pre-push-wt-test-"));
  const primaryDir = path.join(tmpRoot, "primary");
  const wtDir = path.join(tmpRoot, "linked-wt");
  const binDir = path.join(tmpRoot, "bin");
  const bareProbeDir = path.join(tmpRoot, "bare-probe");
  const logFile = path.join(tmpRoot, "npm-env.log");

  try {
    fs.mkdirSync(primaryDir, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(bareProbeDir, { recursive: true });

    git(primaryDir, ["init", "-q", "-b", "main"]);
    git(primaryDir, ["config", "user.email", "test@example.com"]);
    git(primaryDir, ["config", "user.name", "Test"]);
    writeFile(primaryDir, "README.md", "# Temp Repo\n");
    git(primaryDir, ["add", "README.md"]);
    git(primaryDir, ["commit", "-q", "-m", "chore: initial main"]);
    const originalMainSha = git(primaryDir, ["rev-parse", "HEAD"]).trim();

    git(primaryDir, ["worktree", "add", "-q", wtDir, "-b", "wt-branch"]);
    const wtGitDir = git(wtDir, ["rev-parse", "--absolute-git-dir"]).trim();

    const stubNpmPath = path.join(binDir, "npm");
    fs.writeFileSync(
      stubNpmPath,
      `#!/usr/bin/env bash
set -euo pipefail
{
  printf 'GIT_DIR=%s\\n' "\${GIT_DIR:-<unset>}"
  printf 'GIT_INDEX_FILE=%s\\n' "\${GIT_INDEX_FILE:-<unset>}"
} > "${logFile}"
git init -q --bare -b main "${bareProbeDir}"
`,
      { mode: 0o755 }
    );

    const hookEnv = {
      ...process.env,
      PATH: binDir + path.delimiter + (process.env.PATH || ""),
      GIT_DIR: wtGitDir,
      GIT_INDEX_FILE: path.join(wtGitDir, "index")
    };
    const res = spawnSync("bash", [prePushPath], {
      cwd: wtDir,
      env: hookEnv,
      encoding: "utf8",
      input:
        "refs/heads/wt-branch 1111111111111111111111111111111111111111 refs/heads/wt-branch 2222222222222222222222222222222222222222\n"
    });
    assert(
      res.status === 0,
      ".githooks/pre-push exits 0 when run in a linked worktree with GIT_DIR/GIT_INDEX_FILE set",
      `exit ${res.status}: ${res.stderr}`
    );
    const stubLog = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "";
    assert(
      stubLog.includes("GIT_DIR=<unset>") && stubLog.includes("GIT_INDEX_FILE=<unset>"),
      "stub npm run by .githooks/pre-push sees GIT_DIR=<unset> and GIT_INDEX_FILE=<unset>",
      stubLog.trim()
    );
    const coreBare = git(primaryDir, ["config", "--local", "--get", "core.bare"]).trim();
    const afterMainSha = git(primaryDir, ["rev-parse", "refs/heads/main"]).trim();
    assert(
      coreBare === "false",
      "primary repo core.bare remains false after git init --bare inside hook child",
      `core.bare=${coreBare}`
    );
    assert(
      afterMainSha === originalMainSha,
      "primary repo refs/heads/main stays untouched after linked-worktree pre-push",
      `expected ${originalMainSha}, got ${afterMainSha}`
    );
  } finally {
    cleanup(tmpRoot);
  }
}

/* ---------- 5) Cross-file Wrangler version parity ---------- */
console.log("\n5. Cross-file Wrangler version parity");

const STRICT_SEMVER_RE = /^\d+\.\d+\.\d+$/;
const EXPECTED_WRANGLER_WORKFLOWS = ["deploy.yml"];

/**
 * Verifies exact Wrangler version parity across `expectedVersion` (sourced from
 * `scripts/deploy-site.js`), `package.json` (`scripts["preview:cf"]`), and every
 * `cloudflare/wrangler-action` step in `.github/workflows/*.yml`.
 *
 * @param {string} root
 * @param {string} expectedVersion
 * @param {{ minWorkflowSteps?: number, requiredWorkflows?: string[] }} [options]
 * @returns {{
 *   ok: boolean,
 *   errors: string[],
 *   checkedSteps: Array<{ file: string, job: string, step: string, version: (string|undefined) }>,
 *   workflowFiles: string[]
 * }}
 */
function checkWranglerVersionParity(root, expectedVersion, options) {
  const opts = options || {};
  const minWorkflowSteps = typeof opts.minWorkflowSteps === "number" ? opts.minWorkflowSteps : 3;
  const requiredWorkflows = Array.isArray(opts.requiredWorkflows) ? opts.requiredWorkflows : [];
  const errors = [];
  const checkedSteps = [];
  const workflowFiles = [];

  if (typeof expectedVersion !== "string" || !STRICT_SEMVER_RE.test(expectedVersion)) {
    errors.push(
      `scripts/deploy-site.js WRANGLER_VERSION must be a strict semver (X.Y.Z) with no range prefix; got ${JSON.stringify(expectedVersion)}`
    );
    return { ok: false, errors, checkedSteps, workflowFiles };
  }

  // 1. Check package.json scripts["preview:cf"]
  const pkgPath = path.join(root, "package.json");
  if (!fs.existsSync(pkgPath)) {
    errors.push("package.json is missing");
  } else {
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    } catch (err) {
      errors.push(`package.json is not valid JSON: ${err.message}`);
    }
    if (pkg) {
      const previewScript = pkg.scripts && pkg.scripts["preview:cf"];
      if (typeof previewScript !== "string" || !previewScript.trim()) {
        errors.push(
          `package.json scripts["preview:cf"] is missing (expected wrangler@${expectedVersion})`
        );
      } else {
        const matches = [...previewScript.matchAll(/(?:^|\s)wrangler@([^\s"']+)(?=\s|$)/g)];
        if (matches.length === 0) {
          errors.push(
            `package.json scripts["preview:cf"] does not invoke wrangler@${expectedVersion} (got ${JSON.stringify(previewScript)})`
          );
        } else {
          for (const m of matches) {
            if (m[1] !== expectedVersion) {
              errors.push(
                `package.json scripts["preview:cf"] pins wrangler@${m[1]} (expected wrangler@${expectedVersion})`
              );
            }
          }
        }
      }
    }
  }

  // 2. Parse all .github/workflows/*.yml (and *.yaml) files with js-yaml
  const workflowsDir = path.join(root, ".github", "workflows");
  if (!fs.existsSync(workflowsDir)) {
    errors.push(".github/workflows directory is missing");
  } else {
    const files = fs
      .readdirSync(workflowsDir)
      .filter((f) => /\.ya?ml$/i.test(f))
      .sort();

    for (const file of files) {
      const relPath = `.github/workflows/${file}`;
      let doc;
      try {
        doc = yaml.load(fs.readFileSync(path.join(workflowsDir, file), "utf8"));
      } catch (err) {
        errors.push(`${relPath}: failed to parse YAML: ${err.message}`);
        continue;
      }

      const jobs =
        doc && typeof doc === "object" && doc.jobs && typeof doc.jobs === "object" ? doc.jobs : {};
      let fileHasWranglerStep = false;

      for (const [jobId, job] of Object.entries(jobs)) {
        const steps = job && Array.isArray(job.steps) ? job.steps : [];
        steps.forEach((step, idx) => {
          if (!step || typeof step !== "object" || typeof step.uses !== "string") return;
          if (!/^cloudflare\/wrangler-action(?:@|$)/.test(step.uses.trim())) return;

          fileHasWranglerStep = true;
          const stepName =
            typeof step.name === "string" && step.name.trim()
              ? step.name.trim()
              : `step #${idx + 1}`;
          const withBlock = step.with && typeof step.with === "object" ? step.with : null;
          const actual = withBlock ? withBlock.wranglerVersion : undefined;

          checkedSteps.push({
            file,
            job: jobId,
            step: stepName,
            version: typeof actual === "string" ? actual : undefined
          });

          if (actual === undefined || actual === null || actual === "") {
            errors.push(
              `${relPath} (job "${jobId}", step "${stepName}"): missing with.wranglerVersion (expected "${expectedVersion}")`
            );
          } else if (typeof actual !== "string" || actual !== expectedVersion) {
            errors.push(
              `${relPath} (job "${jobId}", step "${stepName}"): with.wranglerVersion is ${JSON.stringify(actual)} (expected "${expectedVersion}")`
            );
          }
        });
      }

      if (fileHasWranglerStep) workflowFiles.push(file);
    }
  }

  if (checkedSteps.length < minWorkflowSteps) {
    errors.push(
      `Expected at least ${minWorkflowSteps} cloudflare/wrangler-action steps across .github/workflows/, found ${checkedSteps.length}`
    );
  }

  for (const reqFile of requiredWorkflows) {
    if (!workflowFiles.includes(reqFile)) {
      errors.push(
        `Expected .github/workflows/${reqFile} to contain at least one cloudflare/wrangler-action step`
      );
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    checkedSteps,
    workflowFiles
  };
}

function bumpPatchSemver(version) {
  const parts = String(version).split(".").map(Number);
  return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}

{
  // Live repository parity check against WRANGLER_VERSION from scripts/deploy-site.js
  assert(
    typeof WRANGLER_VERSION === "string" && STRICT_SEMVER_RE.test(WRANGLER_VERSION),
    `scripts/deploy-site.js WRANGLER_VERSION (${WRANGLER_VERSION}) matches strict semver (X.Y.Z)`
  );

  const liveResult = checkWranglerVersionParity(ROOT, WRANGLER_VERSION, {
    minWorkflowSteps: 3,
    requiredWorkflows: EXPECTED_WRANGLER_WORKFLOWS
  });
  assert(
    liveResult.ok,
    `package.json preview:cf and all ${liveResult.checkedSteps.length} cloudflare/wrangler-action workflow steps match WRANGLER_VERSION (${WRANGLER_VERSION})`,
    liveResult.errors.join("; ")
  );
  assert(
    liveResult.checkedSteps.length >= 3,
    `workflow scan found at least 3 cloudflare/wrangler-action steps (found ${liveResult.checkedSteps.length})`
  );
  assert(
    EXPECTED_WRANGLER_WORKFLOWS.every((f) => liveResult.workflowFiles.includes(f)),
    `workflow scan covers deploy workflow (${EXPECTED_WRANGLER_WORKFLOWS.join(", ")})`,
    `found: ${liveResult.workflowFiles.join(", ")}`
  );

  // Negative unit test 1: invalid WRANGLER_VERSION formats fail strict semver validation
  for (const badVersion of [
    `^${WRANGLER_VERSION}`,
    `~${WRANGLER_VERSION}`,
    `v${WRANGLER_VERSION}`,
    "latest",
    ""
  ]) {
    const res = checkWranglerVersionParity(ROOT, badVersion);
    assert(
      !res.ok && res.errors.some((e) => e.includes("WRANGLER_VERSION")),
      `parity helper rejects non-strict WRANGLER_VERSION (${JSON.stringify(badVersion)})`,
      res.errors.join("; ")
    );
  }

  // Negative unit test 2: drifting WRANGLER_VERSION (site #1: scripts/deploy-site.js) reports package.json + all 4 workflow steps
  const bumpedVersion = bumpPatchSemver(WRANGLER_VERSION);
  const bumpedRes = checkWranglerVersionParity(ROOT, bumpedVersion, {
    minWorkflowSteps: 4,
    requiredWorkflows: EXPECTED_WRANGLER_WORKFLOWS
  });
  assert(
    !bumpedRes.ok &&
      bumpedRes.errors.some((e) => e.includes("package.json") && e.includes("preview:cf")) &&
      EXPECTED_WRANGLER_WORKFLOWS.every((f) => bumpedRes.errors.some((e) => e.includes(f))) &&
      bumpedRes.errors.length === 5,
    "bumping WRANGLER_VERSION without updating downstream sites reports package.json and all 4 workflow steps",
    `got ${bumpedRes.errors.length} error(s): ${bumpedRes.errors.join("; ")}`
  );

  // Helper to copy real package.json + .github/workflows/*.yml into an isolated temp dir
  function makeWranglerParityFixture() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yl-wrangler-parity-"));
    writeFile(dir, "package.json", fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    const srcWorkflowsDir = path.join(ROOT, ".github", "workflows");
    for (const file of fs.readdirSync(srcWorkflowsDir)) {
      if (!/\.ya?ml$/i.test(file)) continue;
      writeFile(
        dir,
        path.join(".github", "workflows", file),
        fs.readFileSync(path.join(srcWorkflowsDir, file), "utf8")
      );
    }
    return dir;
  }

  // Negative unit test 3: drifted package.json preview:cf (site #2)
  {
    const dir = makeWranglerParityFixture();
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
      pkg.scripts["preview:cf"] = `npx --yes wrangler@${bumpedVersion} dev`;
      writeFile(dir, "package.json", JSON.stringify(pkg, null, 2) + "\n");
      const res = checkWranglerVersionParity(dir, WRANGLER_VERSION);
      assert(
        !res.ok &&
          res.errors.length === 1 &&
          res.errors[0].includes("package.json") &&
          res.errors[0].includes("preview:cf"),
        "drifted package.json preview:cf fails naming package.json and preview:cf",
        res.errors.join("; ")
      );
    } finally {
      cleanup(dir);
    }
  }

  // Negative unit test 4: missing wranglerVersion input on a cloudflare/wrangler-action step
  {
    const dir = makeWranglerParityFixture();
    try {
      writeFile(
        dir,
        ".github/workflows/future-deploy.yml",
        [
          "name: Future Deploy",
          "on: workflow_dispatch",
          "jobs:",
          "  deploy:",
          "    runs-on: ubuntu-24.04",
          "    steps:",
          "      - name: Deploy Future Worker",
          "        uses: cloudflare/wrangler-action@953926a2e2182532811c01a25e53647d93bf07c0",
          "        with:",
          "          command: deploy",
          ""
        ].join("\n")
      );
      const res = checkWranglerVersionParity(dir, WRANGLER_VERSION);
      assert(
        !res.ok &&
          res.errors.some(
            (e) =>
              e.includes("future-deploy.yml") &&
              e.includes("Deploy Future Worker") &&
              e.includes("missing with.wranglerVersion")
          ),
        "new workflow omitting with.wranglerVersion fails naming workflow file and step name",
        res.errors.join("; ")
      );
    } finally {
      cleanup(dir);
    }
  }

  // Negative unit test 5: drifting any single workflow step (sites #3-#6, including each of the 3 steps in deploy.yml)
  for (const target of liveResult.checkedSteps) {
    const dir = makeWranglerParityFixture();
    try {
      const wfRel = path.join(".github", "workflows", target.file);
      const wfFull = path.join(dir, wfRel);
      const doc = yaml.load(fs.readFileSync(wfFull, "utf8"));
      const steps = doc.jobs[target.job].steps;
      const stepObj = steps.find((s) => s && s.name === target.step);
      stepObj.with.wranglerVersion = bumpedVersion;
      writeFile(dir, wfRel, yaml.dump(doc));

      const res = checkWranglerVersionParity(dir, WRANGLER_VERSION);
      assert(
        !res.ok &&
          res.errors.length === 1 &&
          res.errors[0].includes(target.file) &&
          res.errors[0].includes(target.step),
        `drifting ${target.file} step "${target.step}" fails naming the offending file and step`,
        res.errors.join("; ")
      );
    } finally {
      cleanup(dir);
    }
  }

  // Negative unit test 6: minimum workflow step floor catches vacuous passes when steps disappear
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yl-wrangler-floor-"));
    try {
      writeFile(dir, "package.json", fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
      writeFile(
        dir,
        ".github/workflows/only-one.yml",
        [
          "name: Single Deploy",
          "on: workflow_dispatch",
          "jobs:",
          "  deploy:",
          "    runs-on: ubuntu-24.04",
          "    steps:",
          "      - name: Deploy Only One",
          "        uses: cloudflare/wrangler-action@953926a2e2182532811c01a25e53647d93bf07c0",
          "        with:",
          `          wranglerVersion: "${WRANGLER_VERSION}"`,
          "          command: deploy",
          ""
        ].join("\n")
      );
      const res = checkWranglerVersionParity(dir, WRANGLER_VERSION, { minWorkflowSteps: 3 });
      assert(
        !res.ok && res.errors.some((e) => e.includes("at least 3")),
        "parity helper fails when fewer than 3 cloudflare/wrangler-action steps are discovered",
        res.errors.join("; ")
      );
    } finally {
      cleanup(dir);
    }
  }
}

console.log("\n" + "=".repeat(50));
console.log(`${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
