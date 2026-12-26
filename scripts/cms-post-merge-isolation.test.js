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
  runPostMergeIsolation,
  extractGateFailureSummary,
  writeGitHubOutputs
} = require("./cms-post-merge-isolation.js");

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
      gateCalls.includes("smoke") && gateCalls.includes("unit-qa") && gateCalls.includes("a11y"),
      `Surviving subset must be re-verified against smoke, unit-qa, and a11y, got: ${gateCalls.join(", ")}`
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
    sanitySection.includes("node scripts/cms-post-merge-isolation.js") &&
      browserSection.includes("node scripts/cms-post-merge-isolation.js"),
    "Both post-merge gate steps must invoke scripts/cms-post-merge-isolation.js on failure"
  );
  assert(
    workflow.includes("steps.sanity-gates.outputs.rejected") &&
      workflow.includes("steps.browser-gates.outputs.rejected"),
    "Fail On Rejected CMS Branches must include post-merge rejected outputs"
  );

  // Verify extractGateFailureSummary fallback when no ::error line is present
  const fallback = extractGateFailureSummary("✗ shop.html missing alt attribute\n", "smoke");
  assert(
    fallback.includes("Page: shop.html") && fallback.includes("missing alt attribute"),
    `Unexpected fallback summary: ${fallback}`
  );
}
console.log("✓ cms-publish.yml credential boundary and post-merge isolation wiring verified");

console.log("==================================================");
console.log("cms-post-merge-isolation.test.js: All tests passed.");
console.log("==================================================");
