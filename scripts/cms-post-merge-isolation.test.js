/**
 * @fileoverview Unit & integration tests for bounded post-merge gate isolation
 * (`scripts/cms-post-merge-isolation.js`), sanitized GitHub Actions annotations
 * (`scripts/lib/gh-annotations.js`), and workflow wiring in `.github/workflows/cms-publish.yml`.
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const {
  sanitizeAnnotationText,
  sanitizeAnnotationTitle,
  formatWorkflowError,
  extractWorkflowErrorFromLog,
  extractMentionedPages
} = require("./lib/gh-annotations.js");
const {
  GATES,
  STAGE_GATES,
  compileMergedTree,
  runPostMergeIsolation,
  extractGateFailureSummary,
  writeGitHubOutputs,
  parseCliArgs,
  parseGateSpec,
  sanitizeGateErrorLines,
  runStage
} = require("./cms-post-merge-isolation.js");
const { COMMIT_MESSAGE, POST_MERGE_COMPILE_STEPS } = require("./cms-compile.js");

console.log("Running CMS Post-Merge Gate Isolation & Annotations Test Suite...");

// 1. Annotation sanitization (workflow-command injection resistance)
{
  const malicious =
    "Bad copy\n::add-mask::secret\r\n::error title=Spoofed::pwned\x07 %0A::warning::injected";
  const safe = sanitizeAnnotationText(malicious);
  assert(
    !safe.includes("\n") && !safe.includes("\r"),
    "Sanitized message must contain no newlines"
  );
  assert(!safe.includes("::"), "Sanitized message must neutralize :: workflow command delimiters");
  assert(!safe.includes("%0A"), "Sanitized message must escape %0A percent-encoded newlines");
  assert(safe.includes("%250A"), "Sanitized message must preserve literal text via %25 escaping");

  const safeTitle = sanitizeAnnotationTitle("Bad:title,with%chars\n::injected");
  assert(
    !safeTitle.includes("\n") &&
      !safeTitle.includes(":") &&
      !safeTitle.includes(",") &&
      !safeTitle.includes("%"),
    `Sanitized title must strip property delimiters, got: ${safeTitle}`
  );

  const formatted = formatWorkflowError(
    "Text-layout gate failed",
    "Page: faq.html - clipped\n::set-output::x"
  );
  assert(
    formatted.startsWith("::error title=Text-layout gate failed::") &&
      !formatted.includes("\n") &&
      formatted.indexOf("::", 2) === "::error title=Text-layout gate failed".length,
    `formatWorkflowError must emit a single-line safe command, got: ${formatted}`
  );

  const extracted = extractWorkflowErrorFromLog(`some log\n${formatted}\nmore log`);
  assert.deepStrictEqual(extracted, {
    title: "Text-layout gate failed",
    message: "Page: faq.html - clipped : set-output: x"
  });

  assert.deepStrictEqual(
    extractMentionedPages([
      "Checking /products/miracle-balm.html and faq.html",
      "Duplicate faq.html plus journal/spring-notes.html"
    ]),
    ["products/miracle-balm.html", "faq.html", "journal/spring-notes.html"]
  );
}
console.log("✓ gh-annotations sanitization & extraction verified");

// Helper to create a real temporary git repo with base main + cms/* branches
function createTempCmsRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cms-isolation-test-"));
  const git = (args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

  git(["init", "-b", "main"]);
  git(["config", "user.name", "Test Bot"]);
  git(["config", "user.email", "bot@example.com"]);

  fs.mkdirSync(path.join(dir, "assets", "data"), { recursive: true });
  fs.writeFileSync(path.join(dir, "assets", "data", "content.json"), '{"title":"Base"}\n');
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "chore: initial main"]);
  const baseHead = git(["rev-parse", "HEAD"]);

  function addBranch(branchName, fileRelPath, content) {
    git(["checkout", "-q", "-b", branchName, baseHead]);
    const full = path.join(dir, fileRelPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    git(["add", "-A"]);
    git(["commit", "-q", "-m", `content: update ${fileRelPath}`]);
    git(["checkout", "-q", "main"]);
  }

  function mergeIntoMain(branchName) {
    git([
      "merge",
      "-q",
      "--no-ff",
      branchName,
      "-m",
      `content(cms): batch merge ${branchName} into main`
    ]);
  }

  return { dir, baseHead, git, addBranch, mergeIntoMain };
}

// 2. Multi-branch batch: 1 valid branch + 1 branch violating ORPHAN_BUDGET in text-layout
{
  const repo = createTempCmsRepo();
  try {
    repo.addBranch(
      "cms/products/valid-balm",
      "assets/data/valid-balm.json",
      '{"name":"Valid Balm"}\n'
    );
    repo.addBranch(
      "cms/pages/faq-orphan",
      "assets/data/faq-orphan.json",
      '{"orphanViolation":true}\n'
    );
    repo.mergeIntoMain("cms/products/valid-balm");
    repo.mergeIntoMain("cms/pages/faq-orphan");

    const emitted = [];
    const gateCalls = [];
    const result = runPostMergeIsolation({
      cwd: repo.dir,
      stage: "browser",
      failedGate: "text-layout",
      baseHead: repo.baseHead,
      branches: ["cms/products/valid-balm", "cms/pages/faq-orphan"],
      initialLog:
        '::error title=Text-layout gate failed::Page: faq.html - orphaned last lines 4/3 budget (faq.html @375px ("Long heading"))\n',
      compileFn: () => ({ ok: true, output: "" }),
      emitError: (title, message) => emitted.push({ title, message }),
      log: () => {},
      gateRunner: (gateId, cwd) => {
        gateCalls.push(gateId);
        const hasOrphanFile = fs.existsSync(path.join(cwd, "assets", "data", "faq-orphan.json"));
        if (gateId === "text-layout" && hasOrphanFile) {
          return {
            ok: false,
            status: 1,
            output:
              "::error title=Text-layout gate failed::Page: faq.html - orphaned last lines 4/3 budget\n"
          };
        }
        return { ok: true, status: 0, output: "PASS" };
      }
    });

    assert.strictEqual(result.hasChanges, true, "Valid sibling branch must remain publishable");
    assert.deepStrictEqual(result.mergedBranches, ["cms/products/valid-balm"]);
    assert.deepStrictEqual(result.rejected, ["cms/pages/faq-orphan"]);
    assert.strictEqual(result.isolationHalted, false);

    // Verify valid branch is ancestor of HEAD and failing branch is NOT
    const validMerged = spawnSync(
      "git",
      ["merge-base", "--is-ancestor", "cms/products/valid-balm", "HEAD"],
      { cwd: repo.dir }
    );
    const failingMerged = spawnSync(
      "git",
      ["merge-base", "--is-ancestor", "cms/pages/faq-orphan", "HEAD"],
      { cwd: repo.dir }
    );
    assert.strictEqual(validMerged.status, 0, "Valid branch must be merged into HEAD");
    assert.notStrictEqual(failingMerged.status, 0, "Failing branch must NOT be merged into HEAD");

    // Verify surviving subset was re-verified against all remaining browser-stage gates
    assert(
      gateCalls.includes("smoke") &&
        gateCalls.includes("perf") &&
        gateCalls.includes("unit-qa") &&
        gateCalls.includes("a11y"),
      `Surviving subset must be re-verified against smoke, perf, unit-qa, and a11y, got: ${gateCalls.join(", ")}`
    );

    // Verify structured ::error annotation
    assert.strictEqual(emitted.length, 1);
    assert.strictEqual(emitted[0].title, "CMS branch failed text-layout gate");
    assert(
      emitted[0].message.includes("cms/pages/faq-orphan was NOT merged") &&
        emitted[0].message.includes("faq.html") &&
        emitted[0].message.includes("orphaned last lines 4/3 budget"),
      `Unexpected annotation message: ${emitted[0].message}`
    );

    // Verify GITHUB_OUTPUT formatting
    const outFile = path.join(repo.dir, "gh-out.txt");
    writeGitHubOutputs(outFile, result);
    const outContent = fs.readFileSync(outFile, "utf8");
    assert(outContent.includes("has_changes=true"));
    assert(outContent.includes("merged_branches=cms/products/valid-balm"));
    assert(outContent.includes("rejected=cms/pages/faq-orphan"));
    assert(outContent.includes("isolation_halted=false"));
  } finally {
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
}
console.log("✓ multi-branch ORPHAN_BUDGET isolation, re-verification, and git state verified");

// 3. Single-branch failure skips leave-one-out retries and emits entry-specific error
{
  const repo = createTempCmsRepo();
  try {
    repo.addBranch("cms/pages/about", "assets/data/about-bad.json", '{"contrast":false}\n');
    repo.mergeIntoMain("cms/pages/about");

    const emitted = [];
    let runnerCalls = 0;
    const result = runPostMergeIsolation({
      cwd: repo.dir,
      stage: "browser",
      failedGate: "a11y",
      baseHead: repo.baseHead,
      branches: ["cms/pages/about"],
      initialLog:
        "::error title=Accessibility gate failed::Page: about.html - Incomplete accessibility budget exceeded\n",
      compileFn: () => ({ ok: true, output: "" }),
      emitError: (title, message) => emitted.push({ title, message }),
      log: () => {},
      gateRunner: () => {
        runnerCalls += 1;
        return { ok: false, status: 1, output: "should not be called" };
      }
    });

    assert.strictEqual(runnerCalls, 0, "Single-branch failure must skip leave-one-out retries");
    assert.strictEqual(result.attempts, 0);
    assert.strictEqual(result.hasChanges, false);
    assert.deepStrictEqual(result.rejected, ["cms/pages/about"]);
    assert.strictEqual(result.isolationHalted, false);
    assert.strictEqual(
      repo.git(["rev-parse", "HEAD"]),
      repo.baseHead,
      "HEAD must reset to baseHead"
    );
    assert.strictEqual(emitted.length, 1);
    assert.strictEqual(emitted[0].title, "CMS branch failed accessibility gate");
    assert(
      emitted[0].message.includes("cms/pages/about was NOT merged") &&
        emitted[0].message.includes("about.html"),
      `Unexpected single-branch error: ${emitted[0].message}`
    );
  } finally {
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
}
console.log("✓ single-branch failure skips leave-one-out retries and emits entry-specific error");

// 4. Multiple broken branches exceeding retry budget halt safely without pushing broken content
{
  const repo = createTempCmsRepo();
  try {
    repo.addBranch("cms/pages/bad-1", "assets/data/bad-1.json", '{"bad":1}\n');
    repo.addBranch("cms/pages/bad-2", "assets/data/bad-2.json", '{"bad":2}\n');
    repo.addBranch("cms/pages/bad-3", "assets/data/bad-3.json", '{"bad":3}\n');
    repo.mergeIntoMain("cms/pages/bad-1");
    repo.mergeIntoMain("cms/pages/bad-2");
    repo.mergeIntoMain("cms/pages/bad-3");

    const emitted = [];
    const result = runPostMergeIsolation({
      cwd: repo.dir,
      stage: "browser",
      failedGate: "text-layout",
      baseHead: repo.baseHead,
      branches: ["cms/pages/bad-1", "cms/pages/bad-2", "cms/pages/bad-3"],
      initialLog:
        "::error title=Text-layout gate failed::Page: index.html - clipped text on multiple pages\n",
      maxAttempts: 2,
      compileFn: () => ({ ok: true, output: "" }),
      emitError: (title, message) => emitted.push({ title, message }),
      log: () => {},
      gateRunner: () => ({ ok: false, status: 1, output: "still failing" })
    });

    assert.strictEqual(result.attempts, 2, "Must stop strictly at maxAttempts budget");
    assert.strictEqual(result.hasChanges, false, "Must not publish when isolation fails");
    assert.strictEqual(result.isolationHalted, true);
    assert.strictEqual(
      repo.git(["rev-parse", "HEAD"]),
      repo.baseHead,
      "HEAD must reset to baseHead"
    );
    assert.strictEqual(emitted.length, 1);
    assert.strictEqual(emitted[0].title, "CMS batch failed text-layout gate");
    assert(
      emitted[0].message.includes("retry budget (2/2 attempts)") &&
        emitted[0].message.includes("cms/pages/bad-1"),
      `Unexpected budget-halt message: ${emitted[0].message}`
    );
  } finally {
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
}
console.log("✓ bounded retry cap and safe halt verified");

// 5. All four post-merge gate scripts emit structured ::error annotations on non-zero exit
{
  // Runtime check on a11y-check.js with invalid shard argument (fast, no browser launch)
  const a11yRes = spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts", "a11y-check.js"), "--shard=bad"],
    {
      cwd: ROOT,
      encoding: "utf8"
    }
  );
  assert.notStrictEqual(a11yRes.status, 0, "a11y-check.js --shard=bad must exit non-zero");
  const a11yAnn = extractWorkflowErrorFromLog(`${a11yRes.stdout}\n${a11yRes.stderr}`);
  assert(
    a11yAnn && a11yAnn.title === "Accessibility gate failed",
    `a11y-check.js must emit Accessibility gate failed annotation on non-zero exit, got: ${a11yRes.stdout}`
  );

  // Verify all four scripts import and call emitWorkflowError with their expected titles
  const expectedScripts = [
    ["smoke-test.js", "Smoke test gate failed"],
    ["run-test.js", "Unit & QA gate failed"],
    ["a11y-check.js", "Accessibility gate failed"],
    ["text-layout.browser.test.js", "Text-layout gate failed"]
  ];
  for (const [file, title] of expectedScripts) {
    const src = fs.readFileSync(path.join(ROOT, "scripts", file), "utf8");
    assert(
      src.includes("./lib/gh-annotations.js") && src.includes(`"${title}"`),
      `scripts/${file} must emit structured ::error title "${title}" via gh-annotations.js`
    );
  }
}
console.log("✓ all four post-merge gate scripts verified for structured ::error emission");

// 6. Workflow credential boundary & post-merge isolation wiring in .github/workflows/cms-publish.yml
{
  const workflow = fs.readFileSync(
    path.join(ROOT, ".github", "workflows", "cms-publish.yml"),
    "utf8"
  );
  const sanityStart = workflow.indexOf("- name: Compile Data & Run Sanity Gates");
  const browserStart = workflow.indexOf("- name: Accessibility & Text-Layout Gates");
  const pushStart = workflow.indexOf("- name: Push to Main & Clean Up CMS Branches");
  assert(sanityStart > 0 && browserStart > sanityStart && pushStart > browserStart);

  const sanitySection = workflow.slice(sanityStart, browserStart);
  const browserSection = workflow.slice(browserStart, pushStart);
  const stripComments = (s) =>
    s
      .split("\n")
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");

  assert(
    !stripComments(sanitySection).includes("GITHUB_TOKEN") &&
      !stripComments(sanitySection).includes("GH_TOKEN"),
    "Compile Data & Run Sanity Gates must NOT receive GITHUB_TOKEN or GH_TOKEN"
  );
  assert(
    !stripComments(browserSection).includes("GITHUB_TOKEN") &&
      !stripComments(browserSection).includes("GH_TOKEN"),
    "Accessibility & Text-Layout Gates must NOT receive GITHUB_TOKEN or GH_TOKEN"
  );
  assert(
    sanitySection.includes('node scripts/cms-compile.js --base-head "$BASE_HEAD"') &&
      !stripComments(sanitySection).includes("node scripts/optimize-images.js") &&
      !stripComments(sanitySection).includes("node scripts/build-site-data.js"),
    "Compile Data & Run Sanity Gates must invoke shared scripts/cms-compile.js instead of duplicating build steps"
  );
  assert(
    sanitySection.includes("node scripts/cms-post-merge-isolation.js") &&
      browserSection.includes("node scripts/cms-post-merge-isolation.js"),
    "Both post-merge gate steps must invoke scripts/cms-post-merge-isolation.js on failure"
  );
  assert(
    sanitySection.includes('--gate "perf:npm run test:perf"'),
    'Compile Data & Run Sanity Gates must pass --gate "perf:npm run test:perf" to cms-post-merge-isolation.js'
  );
  assert(
    workflow.includes("steps.sanity-gates.outputs.rejected") &&
      workflow.includes("steps.browser-gates.outputs.rejected"),
    "Fail On Rejected CMS Branches must include post-merge rejected outputs"
  );

  // Verify search-enrich.yml runs npm run test:perf after build-site-data.js and before npm test / Commit and push
  const searchEnrichWorkflow = fs.readFileSync(
    path.join(ROOT, ".github", "workflows", "search-enrich.yml"),
    "utf8"
  );
  const buildDataIdx = searchEnrichWorkflow.indexOf("run: node scripts/build-site-data.js");
  const perfGateIdx = searchEnrichWorkflow.indexOf("run: npm run test:perf");
  const npmTestIdx = searchEnrichWorkflow.indexOf("run: npm test");
  const commitPushIdx = searchEnrichWorkflow.indexOf("- name: Commit and push");
  assert(
    buildDataIdx > 0 &&
      perfGateIdx > buildDataIdx &&
      npmTestIdx > perfGateIdx &&
      commitPushIdx > npmTestIdx,
    "search-enrich.yml must run npm run test:perf right after node scripts/build-site-data.js and before npm test and Commit and push"
  );

  // Verify extractGateFailureSummary fallback when no ::error line is present
  const fallback = extractGateFailureSummary("✗ shop.html missing alt attribute\n", "smoke");
  assert(
    fallback.includes("Page: shop.html") && fallback.includes("missing alt attribute"),
    `Unexpected fallback summary: ${fallback}`
  );
}
console.log("✓ cms-publish.yml credential boundary and post-merge isolation wiring verified");

// 6b. Performance budget gate registration, summary extraction, and multi-branch isolation
{
  assert(
    GATES.perf &&
      GATES.perf.id === "perf" &&
      GATES.perf.cmd === process.execPath &&
      Array.isArray(GATES.perf.args) &&
      GATES.perf.args[0] === "scripts/perf-budget-check.js",
    "GATES.perf must run scripts/perf-budget-check.js"
  );
  assert(
    STAGE_GATES.sanity.includes("perf") && STAGE_GATES.browser.includes("perf"),
    "STAGE_GATES.sanity and STAGE_GATES.browser must include perf"
  );

  const perfLog = [
    "Performance & Bundle Budget Gate",
    "  [PASS] assets/css/styles.css       raw=42.0KB min=35.0KB gz=12.1KB (limit 22KB)",
    "  [FAIL] assets/js/products-data.js  raw=95.0KB min=80.0KB gz=21.4KB (limit 20KB)",
    "",
    "Performance budget failures:",
    "  - assets/js/products-data.js: 21.4KB gz exceeds 20KB budget"
  ].join("\n");
  const perfSummary = extractGateFailureSummary(perfLog, "perf");
  assert(
    perfSummary.includes("[FAIL] assets/js/products-data.js") &&
      perfSummary.includes("exceeds 20KB budget") &&
      !perfSummary.includes("[PASS]"),
    `extractGateFailureSummary must extract [FAIL] and exceeds lines from perf output, got: ${perfSummary}`
  );

  const perfRepo = createTempCmsRepo();
  try {
    perfRepo.addBranch(
      "cms/products/small-edit",
      "assets/data/small-edit.json",
      '{"name":"Small Edit"}\n'
    );
    perfRepo.addBranch(
      "cms/products/oversized-product",
      "assets/data/oversized-product.json",
      '{"oversized":true}\n'
    );
    perfRepo.mergeIntoMain("cms/products/small-edit");
    perfRepo.mergeIntoMain("cms/products/oversized-product");

    const emitted = [];
    const reverifyCalls = [];
    const perfResult = runStage({
      cwd: perfRepo.dir,
      stage: "sanity",
      baseHead: perfRepo.baseHead,
      branches: ["cms/products/small-edit", "cms/products/oversized-product"],
      gates: ["smoke:node scripts/smoke-test.js", "perf:npm run test:perf", "unit-qa:npm test"],
      log: () => {},
      writeOutput: () => {},
      cmdRunner: (cmd, args) => {
        if (cmd === "npm" && args.join(" ") === "run test:perf") {
          return { ok: false, status: 1, output: perfLog };
        }
        return { ok: true, status: 0, output: "PASS" };
      },
      compileFn: () => ({ ok: true, output: "" }),
      emitError: (title, message) => emitted.push({ title, message }),
      gateRunner: (gateId, cwd) => {
        reverifyCalls.push(gateId);
        const hasOversized = fs.existsSync(
          path.join(cwd, "assets", "data", "oversized-product.json")
        );
        if (gateId === "perf" && hasOversized) {
          return { ok: false, status: 1, output: perfLog };
        }
        return { ok: true, status: 0, output: "PASS" };
      }
    });

    assert.strictEqual(perfResult.hasChanges, true, "Valid sibling branch must publish");
    assert.deepStrictEqual(perfResult.mergedBranches, ["cms/products/small-edit"]);
    assert.deepStrictEqual(perfResult.rejected, ["cms/products/oversized-product"]);
    assert.strictEqual(perfResult.isolationHalted, false);
    assert(
      reverifyCalls.includes("smoke") &&
        reverifyCalls.includes("perf") &&
        reverifyCalls.includes("unit-qa"),
      `Surviving subset must be re-verified against smoke, perf, and unit-qa, got: ${reverifyCalls.join(", ")}`
    );
    assert.strictEqual(emitted.length, 1);
    assert.strictEqual(emitted[0].title, "CMS branch failed performance budget gate");
    assert(
      emitted[0].message.includes("cms/products/oversized-product was NOT merged") &&
        emitted[0].message.includes("exceeds 20KB budget"),
      `Unexpected perf isolation error message: ${emitted[0].message}`
    );
  } finally {
    fs.rmSync(perfRepo.dir, { recursive: true, force: true });
  }
}
console.log("✓ perf gate registration, summary extraction, and multi-branch isolation verified");

// 7. Shared compile helper order, commit behavior, and --check rejection
{
  const isolationSrc = fs.readFileSync(
    path.join(ROOT, "scripts", "cms-post-merge-isolation.js"),
    "utf8"
  );
  const compileSrc = fs.readFileSync(path.join(ROOT, "scripts", "cms-compile.js"), "utf8");
  assert(
    !isolationSrc.includes("optimize-images.js --check") &&
      !isolationSrc.includes('"--check"') &&
      !compileSrc.includes("--check"),
    "Neither cms-post-merge-isolation.js nor cms-compile.js may pass --check to optimize-images.js"
  );
  assert(
    isolationSrc.includes('require("./cms-compile.js")'),
    "cms-post-merge-isolation.js must delegate post-merge compilation to scripts/cms-compile.js"
  );
  assert.deepStrictEqual(
    POST_MERGE_COMPILE_STEPS.map((s) => s.args),
    [
      ["scripts/optimize-images.js"],
      ["scripts/stamp-product-ids.js"],
      ["scripts/stamp-catalog-config-ids.js"],
      ["scripts/build-site-data.js"],
      ["scripts/build-security-headers.js"]
    ],
    "POST_MERGE_COMPILE_STEPS must run incremental optimize-images.js (without --check) and remaining build steps in order"
  );

  const calls = [];
  const res = compileMergedTree(ROOT, "abc1234", {
    runner: (cmd, args) => {
      calls.push({ cmd, args: args.slice() });
      if (cmd === "git" && args[0] === "show") {
        return { ok: true, status: 0, stdout: "[]\n", stderr: "", output: "[]\n" };
      }
      if (cmd === "git" && args[0] === "status") {
        return {
          ok: true,
          status: 0,
          stdout: " M assets/js/image-manifest.js\n",
          stderr: "",
          output: " M assets/js/image-manifest.js\n"
        };
      }
      return { ok: true, status: 0, stdout: "", stderr: "", output: "" };
    }
  });

  assert.strictEqual(res.ok, true, "compileMergedTree must succeed when all steps succeed");
  assert.strictEqual(
    res.committed,
    true,
    "compileMergedTree must commit when working tree is dirty"
  );

  const nodeSteps = calls.filter((c) => c.cmd === process.execPath).map((c) => c.args[0]);
  assert.deepStrictEqual(
    nodeSteps,
    [
      "scripts/stamp-workshop-ids.js",
      "scripts/optimize-images.js",
      "scripts/stamp-product-ids.js",
      "scripts/stamp-catalog-config-ids.js",
      "scripts/build-site-data.js",
      "scripts/build-security-headers.js"
    ],
    `compileMergedTree must invoke build steps in exact order, got: ${nodeSteps.join(", ")}`
  );

  const optimizeCall = calls.find(
    (c) => c.cmd === process.execPath && c.args[0] === "scripts/optimize-images.js"
  );
  assert(
    optimizeCall && !optimizeCall.args.includes("--check"),
    "compileMergedTree must invoke scripts/optimize-images.js without --check"
  );

  const commitCall = calls.find((c) => c.cmd === "git" && c.args[0] === "commit");
  assert(
    commitCall && commitCall.args.includes(COMMIT_MESSAGE),
    "compileMergedTree must commit generated build outputs with the standard commit message"
  );
}
console.log("✓ shared cms-compile.js step order, commit behavior, and --check rejection verified");

// 8. End-to-end multi-branch isolation with a new static photo + failing sibling branch
async function runStaticPhotoIsolationRegression() {
  const sharp = require("sharp");
  const repo = createTempCmsRepo();
  try {
    // Keep node_modules gitignored so resetAndClean (`git clean -q -fd`) preserves it
    fs.writeFileSync(path.join(repo.dir, ".gitignore"), "node_modules/\n", "utf8");
    fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(repo.dir, "node_modules"), "dir");

    // Copy real optimize-images.js and add lightweight stubs for the other build scripts
    const scriptsDir = path.join(repo.dir, "scripts");
    fs.mkdirSync(scriptsDir, { recursive: true });
    fs.copyFileSync(
      path.join(ROOT, "scripts", "optimize-images.js"),
      path.join(scriptsDir, "optimize-images.js")
    );
    for (const stubName of [
      "stamp-workshop-ids.js",
      "stamp-product-ids.js",
      "stamp-catalog-config-ids.js",
      "build-site-data.js",
      "build-security-headers.js"
    ]) {
      fs.writeFileSync(path.join(scriptsDir, stubName), '"use strict";\n', "utf8");
    }

    fs.mkdirSync(path.join(repo.dir, "assets", "img"), { recursive: true });
    fs.mkdirSync(path.join(repo.dir, "assets", "js"), { recursive: true });
    fs.writeFileSync(path.join(repo.dir, "assets", "data", "events.json"), "[]\n", "utf8");
    fs.writeFileSync(
      path.join(repo.dir, "assets", "js", "image-manifest.js"),
      "window.YL_IMAGES = {};\n",
      "utf8"
    );
    repo.git(["add", "-A"]);
    repo.git(["commit", "-q", "-m", "chore: add build scripts and base assets"]);
    const baseHead = repo.git(["rev-parse", "HEAD"]);

    // Branch 1: valid branch uploading a new static page photo referenced by home.heroImage
    const photoRel = "assets/img/new-hero-photo.jpg";
    repo.git(["checkout", "-q", "-b", "cms/pages/home-hero", baseHead]);
    await sharp({
      create: { width: 160, height: 100, channels: 3, background: { r: 92, g: 45, b: 110 } }
    })
      .jpeg({ quality: 80 })
      .toFile(path.join(repo.dir, photoRel));
    fs.writeFileSync(
      path.join(repo.dir, "assets", "data", "content.json"),
      JSON.stringify({ home: { heroImage: photoRel } }, null, 2) + "\n",
      "utf8"
    );
    repo.git(["add", "-A"]);
    repo.git(["commit", "-q", "-m", "content(cms): update home hero photo"]);
    repo.git(["checkout", "-q", "main"]);

    // Branch 2: unrelated failing sibling branch
    repo.git(["checkout", "-q", "-b", "cms/pages/broken-faq", baseHead]);
    fs.writeFileSync(
      path.join(repo.dir, "assets", "data", "broken-faq.json"),
      '{"broken":true}\n',
      "utf8"
    );
    repo.git(["add", "-A"]);
    repo.git(["commit", "-q", "-m", "content(cms): broken faq edit"]);
    repo.git(["checkout", "-q", "main"]);

    repo.mergeIntoMain("cms/pages/home-hero");
    repo.mergeIntoMain("cms/pages/broken-faq");

    const emitted = [];
    const result = runPostMergeIsolation({
      cwd: repo.dir,
      stage: "sanity",
      failedGate: "unit-qa",
      baseHead,
      branches: ["cms/pages/home-hero", "cms/pages/broken-faq"],
      initialLog: "::error title=Unit & QA gate failed::Page: faq.html - broken FAQ entry\n",
      // Deliberately omit compileFn so real compileMergedTree -> cms-compile.js -> optimize-images.js runs
      emitError: (title, message) => emitted.push({ title, message }),
      log: () => {},
      gateRunner: (gateId, cwd) => {
        if (fs.existsSync(path.join(cwd, "assets", "data", "broken-faq.json"))) {
          return {
            ok: false,
            status: 1,
            output: "::error title=Unit & QA gate failed::Page: faq.html - broken FAQ entry\n"
          };
        }
        if (gateId === "unit-qa") {
          const content = JSON.parse(
            fs.readFileSync(path.join(cwd, "assets", "data", "content.json"), "utf8")
          );
          const heroPath = content.home && content.home.heroImage;
          if (heroPath) {
            const manifestSrc = fs.readFileSync(
              path.join(cwd, "assets", "js", "image-manifest.js"),
              "utf8"
            );
            const sandboxWindow = {};
            new Function("window", manifestSrc)(sandboxWindow);
            const entry = sandboxWindow.YL_IMAGES && sandboxWindow.YL_IMAGES[heroPath];
            if (!entry) {
              return {
                ok: false,
                status: 1,
                output: `✗ CMS static image home.heroImage (${heroPath}) is missing from image-manifest.js\n`
              };
            }
            const avif = (entry.variants && entry.variants.avif) || [];
            const webp = (entry.variants && entry.variants.webp) || [];
            const variants = [...avif, ...webp];
            if (
              !avif.length ||
              !webp.length ||
              !variants.every((v) => fs.existsSync(path.join(cwd, v.file)))
            ) {
              return {
                ok: false,
                status: 1,
                output: `✗ Missing optimized AVIF/WebP variant files for ${heroPath}\n`
              };
            }
          }
        }
        return { ok: true, status: 0, output: "PASS" };
      }
    });

    assert.strictEqual(result.hasChanges, true, "Surviving static-photo branch must publish");
    assert.deepStrictEqual(result.mergedBranches, ["cms/pages/home-hero"]);
    assert.deepStrictEqual(result.rejected, ["cms/pages/broken-faq"]);
    assert.strictEqual(result.isolationHalted, false);

    // Verify generated manifest entry and AVIF/WebP variant files exist and are committed
    const manifestSrc = fs.readFileSync(
      path.join(repo.dir, "assets", "js", "image-manifest.js"),
      "utf8"
    );
    const sandboxWindow = {};
    new Function("window", manifestSrc)(sandboxWindow);
    const entry = sandboxWindow.YL_IMAGES && sandboxWindow.YL_IMAGES[photoRel];
    assert(entry, `image-manifest.js must include generated entry for ${photoRel}`);
    const avifVariants = (entry.variants && entry.variants.avif) || [];
    const webpVariants = (entry.variants && entry.variants.webp) || [];
    assert(avifVariants.length > 0, "Generated manifest entry must include AVIF variants");
    assert(webpVariants.length > 0, "Generated manifest entry must include WebP variants");
    for (const variant of [...avifVariants, ...webpVariants]) {
      assert(
        fs.existsSync(path.join(repo.dir, variant.file)),
        `Optimized variant file must exist on disk: ${variant.file}`
      );
    }
    assert.strictEqual(
      repo.git(["status", "--porcelain"]),
      "",
      "Generated image variants and manifest must be committed cleanly"
    );
    assert.strictEqual(
      repo.git(["log", "-1", "--format=%s"]),
      COMMIT_MESSAGE,
      "Latest commit must be the shared compile commit"
    );
  } finally {
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
}

// 9. --run-stage CLI parsing, gate spec parsing, pass path, and failure isolation path
{
  const parsed = parseCliArgs([
    "--run-stage",
    "sanity",
    "--base-head",
    "deadbeef",
    "--branches",
    "cms/products/a cms/products/b",
    "--output",
    "/tmp/gh-out.txt",
    "--gate",
    "smoke:node scripts/smoke-test.js",
    "--gate",
    "unit-qa:npm test"
  ]);
  assert.strictEqual(parsed.runStage, "sanity");
  assert.strictEqual(parsed.baseHead, "deadbeef");
  assert.deepStrictEqual(parsed.branches, ["cms/products/a", "cms/products/b"]);
  assert.strictEqual(parsed.outputPath, "/tmp/gh-out.txt");
  assert.deepStrictEqual(parsed.gates, ["smoke:node scripts/smoke-test.js", "unit-qa:npm test"]);

  const smokeSpec = parseGateSpec("smoke:node scripts/smoke-test.js");
  assert.deepStrictEqual(smokeSpec, {
    id: "smoke",
    cmd: process.execPath,
    args: ["scripts/smoke-test.js"]
  });
  const npmSpec = parseGateSpec("unit-qa:npm test");
  assert.deepStrictEqual(npmSpec, {
    id: "unit-qa",
    cmd: "npm",
    args: ["test"]
  });
  assert.throws(() => parseGateSpec("missing-colon"), /Invalid --gate specification/);
  assert.throws(() => parseGateSpec("smoke:   "), /Invalid --gate specification/);

  assert.strictEqual(
    sanitizeGateErrorLines("line1\n::error title=Foo::bar\nnot ::error here\n::error baz"),
    "line1\n  [gate-error] title=Foo::bar\nnot ::error here\n  [gate-error] baz"
  );

  // 9a. runStage pass path: runs all gates in order, prints raw output, returns publishable result
  const passCalls = [];
  const passPrinted = [];
  const passResult = runStage({
    cwd: ROOT,
    stage: "sanity",
    baseHead: "abc1234",
    branches: ["cms/products/a", "cms/products/b"],
    gates: ["smoke:node scripts/smoke-test.js", "unit-qa:npm test"],
    log: () => {},
    writeOutput: (text) => passPrinted.push(text),
    cmdRunner: (cmd, args) => {
      passCalls.push({ cmd, args });
      return { ok: true, status: 0, output: `OK ${args.join(" ")}\n` };
    }
  });
  assert.deepStrictEqual(passCalls, [
    { cmd: process.execPath, args: ["scripts/smoke-test.js"] },
    { cmd: "npm", args: ["test"] }
  ]);
  assert.deepStrictEqual(passPrinted, ["OK scripts/smoke-test.js\n", "OK test\n"]);
  assert.deepStrictEqual(passResult, {
    hasChanges: true,
    mergedBranches: ["cms/products/a", "cms/products/b"],
    rejected: [],
    isolationHalted: false,
    attempts: 0
  });

  // 9b. runStage failure path: sanitizes ::error lines, triggers isolation, skips subsequent gates
  const repo = createTempCmsRepo();
  try {
    repo.addBranch("cms/products/good", "assets/data/good.json", '{"ok":true}\n');
    repo.addBranch("cms/products/bad", "assets/data/bad.json", '{"ok":false}\n');
    repo.mergeIntoMain("cms/products/good");
    repo.mergeIntoMain("cms/products/bad");

    const stageCmdCalls = [];
    const stagePrinted = [];
    const emitted = [];
    const failResult = runStage({
      cwd: repo.dir,
      stage: "sanity",
      baseHead: repo.baseHead,
      branches: ["cms/products/good", "cms/products/bad"],
      gates: ["smoke:node scripts/smoke-test.js", "unit-qa:npm test"],
      log: () => {},
      writeOutput: (text) => stagePrinted.push(text),
      cmdRunner: (cmd, args) => {
        stageCmdCalls.push({ cmd, args });
        if (args[0] === "scripts/smoke-test.js") {
          return {
            ok: false,
            status: 1,
            output:
              "Running smoke checks...\n::error title=Smoke test gate failed::Page: shop.html - broken link\n"
          };
        }
        return { ok: true, status: 0, output: "should not run" };
      },
      compileFn: () => ({ ok: true, output: "" }),
      emitError: (title, message) => emitted.push({ title, message }),
      gateRunner: (gateId, cwd) => {
        if (fs.existsSync(path.join(cwd, "assets", "data", "bad.json"))) {
          return { ok: false, status: 1, output: "still broken" };
        }
        return { ok: true, status: 0, output: "PASS" };
      }
    });

    assert.strictEqual(
      stageCmdCalls.length,
      1,
      "runStage must stop after the first failing gate and hand off to isolation"
    );
    assert(
      stagePrinted.length === 1 &&
        stagePrinted[0].includes("  [gate-error] title=Smoke test gate failed::") &&
        !/^::error /m.test(stagePrinted[0]),
      `runStage must sanitize ^::error prefixes before printing, got: ${stagePrinted[0]}`
    );
    assert.strictEqual(failResult.hasChanges, true);
    assert.deepStrictEqual(failResult.mergedBranches, ["cms/products/good"]);
    assert.deepStrictEqual(failResult.rejected, ["cms/products/bad"]);
    assert.strictEqual(failResult.isolationHalted, false);
    assert.strictEqual(emitted.length, 1);
    assert.strictEqual(emitted[0].title, "CMS branch failed smoke test gate");
  } finally {
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }

  // 9c. CLI --run-stage end-to-end pass writes GITHUB_OUTPUT keys
  const cliTmp = fs.mkdtempSync(path.join(os.tmpdir(), "cms-run-stage-cli-"));
  try {
    const outFile = path.join(cliTmp, "github-output.txt");
    const okScript = path.join(cliTmp, "pass.js");
    fs.writeFileSync(okScript, 'console.log("gate-passed-ok");\n', "utf8");
    const cliRes = spawnSync(
      process.execPath,
      [
        path.join(ROOT, "scripts", "cms-post-merge-isolation.js"),
        "--run-stage",
        "sanity",
        "--base-head",
        "abc1234",
        "--branches",
        "cms/products/a",
        "--output",
        outFile,
        "--gate",
        `smoke:node ${okScript}`
      ],
      { cwd: ROOT, encoding: "utf8" }
    );
    assert.strictEqual(cliRes.status, 0, `CLI --run-stage failed: ${cliRes.stderr}`);
    assert(cliRes.stdout.includes("gate-passed-ok"), "CLI --run-stage must print gate stdout");
    const outText = fs.readFileSync(outFile, "utf8");
    assert(outText.includes("has_changes=true\n"));
    assert(outText.includes("merged_branches=cms/products/a\n"));
    assert(outText.includes("rejected=\n"));
    assert(outText.includes("isolation_halted=false\n"));
  } finally {
    fs.rmSync(cliTmp, { recursive: true, force: true });
  }
}
console.log(
  "✓ --run-stage pass, failure sanitization, isolation handoff, and CLI outputs verified"
);

runStaticPhotoIsolationRegression()
  .then(() => {
    console.log(
      "✓ multi-branch isolation with new static photo generates AVIF/WebP variants, updates manifest, and passes QA"
    );
    console.log("==================================================");
    console.log("cms-post-merge-isolation.test.js: All tests passed.");
    console.log("==================================================");
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
