#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Bounded leave-one-out post-merge gate isolation for CMS Auto-Publisher.
 *
 * Invoked by `.github/workflows/cms-publish.yml` ONLY when a post-merge gate
 * (`smoke-test.js`, `npm test`, `a11y-check.js`, or `text-layout.browser.test.js`)
 * fails on the combined CMS batch. Healthy batches never invoke this script.
 *
 * Behavior:
 * - Single-branch batch: skips leave-one-out retries, resets to `base_head`,
 *   emits a structured `::error` annotation naming the branch, gate, page, and
 *   reason, and records the branch as rejected.
 * - Multi-branch batch: rebuilds from `base_head` omitting one candidate branch
 *   at a time (capped by a strict retry budget), re-running ONLY the failing
 *   gate first. Once omitting a branch clears the failing gate, re-verifies the
 *   surviving subset against all remaining post-merge gates for the stage before
 *   allowing the workflow to proceed.
 * - Budget exhausted / unisolatable multi-branch failure: resets safely to
 *   `base_head` without pushing broken content and emits a structured `::error`
 *   annotation explaining which gate failed and why isolation stopped.
 *
 * Security: runs in the same credential-free step as the post-merge gates (no
 * GITHUB_TOKEN / GH_TOKEN). All emitted `::error` annotations are sanitized via
 * `scripts/lib/gh-annotations.js`.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const {
  emitWorkflowError,
  extractMentionedPages,
  extractWorkflowErrorFromLog,
  sanitizeAnnotationText
} = require("./lib/gh-annotations.js");

const GATES = {
  smoke: {
    id: "smoke",
    label: "smoke test gate",
    branchErrorTitle: "CMS branch failed smoke test gate",
    batchErrorTitle: "CMS batch failed smoke test gate",
    cmd: process.execPath,
    args: ["scripts/smoke-test.js"]
  },
  "unit-qa": {
    id: "unit-qa",
    label: "unit & QA gate",
    branchErrorTitle: "CMS branch failed unit & QA gate",
    batchErrorTitle: "CMS batch failed unit & QA gate",
    cmd: process.execPath,
    args: ["scripts/run-test.js"]
  },
  a11y: {
    id: "a11y",
    label: "accessibility gate",
    branchErrorTitle: "CMS branch failed accessibility gate",
    batchErrorTitle: "CMS batch failed accessibility gate",
    cmd: process.execPath,
    args: ["scripts/a11y-check.js"]
  },
  "text-layout": {
    id: "text-layout",
    label: "text-layout gate",
    branchErrorTitle: "CMS branch failed text-layout gate",
    batchErrorTitle: "CMS batch failed text-layout gate",
    cmd: process.execPath,
    args: ["scripts/text-layout.browser.test.js"]
  }
};

const STAGE_GATES = {
  sanity: ["smoke", "unit-qa"],
  browser: ["smoke", "unit-qa", "a11y", "text-layout"]
};

const DEFAULT_MAX_ATTEMPTS = {
  sanity: 6,
  browser: 4
};

function runCmd(cmd, args, cwd, extraEnv) {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    env: extraEnv ? Object.assign({}, process.env, extraEnv) : process.env,
    maxBuffer: 20 * 1024 * 1024
  });
  const status = res.status === null ? 1 : res.status;
  const output = `${res.stdout || ""}\n${res.stderr || ""}`;
  return { ok: status === 0 && !res.signal, status, signal: res.signal, output };
}

function resetAndClean(cwd, baseHead) {
  const resetRes = runCmd("git", ["reset", "-q", "--hard", baseHead], cwd);
  if (!resetRes.ok) {
    throw new Error(`Failed to reset to ${baseHead}: ${resetRes.output.trim()}`);
  }
  runCmd("git", ["checkout", "-q", "--", "."], cwd);
  runCmd("git", ["clean", "-q", "-fd"], cwd);
}

function abortMerge(cwd) {
  const abortRes = runCmd("git", ["merge", "--abort"], cwd);
  if (!abortRes.ok) {
    runCmd("git", ["reset", "-q", "--hard", "HEAD"], cwd);
  }
}

function compileMergedTree(cwd, baseHead) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cms-post-merge-"));
  const prevEventsPath = path.join(tmpDir, "prev-events.json");
  try {
    const showRes = runCmd("git", ["show", `${baseHead}:assets/data/events.json`], cwd);
    if (showRes.ok) {
      fs.writeFileSync(prevEventsPath, showRes.output, "utf8");
      const stampWorkshop = runCmd(
        process.execPath,
        ["scripts/stamp-workshop-ids.js", "--previous", prevEventsPath],
        cwd
      );
      if (!stampWorkshop.ok) return stampWorkshop;
    }

    const steps = [
      ["scripts/optimize-images.js", "--check"],
      ["scripts/stamp-product-ids.js"],
      ["scripts/stamp-catalog-config-ids.js"],
      ["scripts/build-site-data.js"],
      ["scripts/build-security-headers.js"]
    ];
    for (const args of steps) {
      const res = runCmd(process.execPath, args, cwd);
      if (!res.ok) return res;
    }

    const statusRes = runCmd("git", ["status", "--porcelain"], cwd);
    if (statusRes.ok && statusRes.output.trim()) {
      const addRes = runCmd("git", ["add", "-A"], cwd);
      if (!addRes.ok) return addRes;
      const commitRes = runCmd(
        "git",
        [
          "commit",
          "-q",
          "-m",
          "build(data): compile catalog, pages, and sitemap from batched CMS edits"
        ],
        cwd
      );
      if (!commitRes.ok) return commitRes;
    }
    return { ok: true, output: "" };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function rebuildAndCompileBatch(cwd, baseHead, branches, compileFn) {
  resetAndClean(cwd, baseHead);
  for (const branch of branches) {
    const mergeRes = runCmd("git", ["merge", "--no-ff", "--no-commit", branch], cwd);
    if (!mergeRes.ok) {
      abortMerge(cwd);
      resetAndClean(cwd, baseHead);
      return { ok: false, output: `merge conflict rebuilding subset with ${branch}` };
    }
    const commitRes = runCmd(
      "git",
      ["commit", "-q", "-m", `content(cms): batch merge ${branch} into main`],
      cwd
    );
    if (!commitRes.ok) {
      resetAndClean(cwd, baseHead);
      return { ok: false, output: commitRes.output };
    }
  }
  if (typeof compileFn === "function") {
    return compileFn(cwd, baseHead, branches);
  }
  return compileMergedTree(cwd, baseHead);
}

/**
 * Extracts a concise, sanitized failure reason (including affected page) from
 * a gate's captured log output.
 *
 * @param {string} logText
 * @param {string} gateId
 * @returns {string}
 */
function extractGateFailureSummary(logText, gateId) {
  const extracted = extractWorkflowErrorFromLog(logText);
  if (extracted && extracted.message) {
    return sanitizeAnnotationText(extracted.message, 300);
  }

  const lines = String(logText || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const interesting = lines.filter((line) =>
    /(?:^✗|^✘|^FAIL\b|Error:|Incomplete budget EXCEEDED|clipped text|orphaned last lines)/i.test(
      line
    )
  );
  const chosen = interesting.length ? interesting.slice(0, 3) : lines.slice(-3);
  const pages = extractMentionedPages(chosen);
  const pageLabel = pages.length ? pages.join(", ") : "site-wide";
  const detail = chosen.length
    ? chosen.join("; ")
    : `${(GATES[gateId] && GATES[gateId].label) || gateId} exited non-zero`;
  return sanitizeAnnotationText(`Page: ${pageLabel} - ${detail}`, 300);
}

function defaultGateRunner(gateId, cwd) {
  const gate = GATES[gateId];
  if (!gate) {
    return { ok: false, status: 1, output: `Unknown gate: ${gateId}` };
  }
  return runCmd(gate.cmd, gate.args, cwd);
}

function defaultEmitError(title, message) {
  return emitWorkflowError(title, message);
}

/**
 * Runs bounded leave-one-out post-merge isolation and re-verification.
 *
 * @param {object} options
 * @returns {object}
 */
function runPostMergeIsolation(options) {
  const cwd = options.cwd || process.cwd();
  const stage = options.stage;
  const failedGate = options.failedGate;
  const baseHead = options.baseHead;
  const branches = (options.branches || [])
    .map((b) => sanitizeAnnotationText(b, 200))
    .filter(Boolean);
  const initialLog = options.initialLog || "";
  const maxAttempts =
    typeof options.maxAttempts === "number" && options.maxAttempts >= 0
      ? options.maxAttempts
      : DEFAULT_MAX_ATTEMPTS[stage] || 4;
  const gateRunner = options.gateRunner || defaultGateRunner;
  const compileFn = options.compileFn || null;
  const emitError = options.emitError || defaultEmitError;
  const log = options.log || console.log;

  if (!STAGE_GATES[stage]) {
    throw new Error(`Unsupported stage: ${stage}`);
  }
  if (!GATES[failedGate]) {
    throw new Error(`Unsupported gate: ${failedGate}`);
  }
  if (!baseHead) {
    throw new Error("baseHead is required for post-merge isolation");
  }

  let currentGate = failedGate;
  let currentReason = extractGateFailureSummary(initialLog, failedGate);
  const rejected = [];
  let attempts = 0;

  if (branches.length === 0) {
    resetAndClean(cwd, baseHead);
    const gate = GATES[currentGate];
    emitError(
      gate.batchErrorTitle,
      `No branches were published: ${gate.label} failed (${currentReason}). No candidate branches were available to isolate.`
    );
    return {
      hasChanges: false,
      mergedBranches: [],
      rejected,
      isolationHalted: true,
      attempts
    };
  }

  // Single-branch failure: skip leave-one-out retries and emit entry-specific error.
  if (branches.length === 1) {
    const onlyBranch = branches[0];
    log(
      `Single-branch batch (${onlyBranch}) failed ${currentGate}; skipping leave-one-out retries.`
    );
    resetAndClean(cwd, baseHead);
    const gate = GATES[currentGate];
    emitError(
      gate.branchErrorTitle,
      `${onlyBranch} was NOT merged: ${gate.label} failed (${currentReason}). Other valid CMS branches still publish; fix this entry in /admin and save again.`
    );
    rejected.push(onlyBranch);
    return {
      hasChanges: false,
      mergedBranches: [],
      rejected,
      isolationHalted: false,
      attempts
    };
  }

  let active = branches.slice();
  let verifiedOnCurrentActive = new Set();

  while (currentGate) {
    const gate = GATES[currentGate];

    if (active.length === 1) {
      const onlyBranch = active[0];
      log(`Last remaining branch (${onlyBranch}) failed ${currentGate}; rejecting it.`);
      resetAndClean(cwd, baseHead);
      emitError(
        gate.branchErrorTitle,
        `${onlyBranch} was NOT merged: ${gate.label} failed (${currentReason}). Other valid CMS branches still publish; fix this entry in /admin and save again.`
      );
      rejected.push(onlyBranch);
      return {
        hasChanges: false,
        mergedBranches: [],
        rejected,
        isolationHalted: false,
        attempts
      };
    }

    log(
      `Running bounded leave-one-out isolation for ${gate.label} across ${active.length} branch(es) (budget: ${attempts}/${maxAttempts})...`
    );

    let isolated = false;
    let budgetExhausted = false;

    for (let i = 0; i < active.length; i++) {
      if (attempts >= maxAttempts) {
        budgetExhausted = true;
        log(`Reached post-merge isolation retry budget (${maxAttempts} attempt(s)).`);
        break;
      }

      const omitted = active[i];
      const subset = active.filter((_, idx) => idx !== i);
      log(
        `Testing batch without ${omitted} against ${gate.label} (attempt ${attempts + 1}/${maxAttempts})...`
      );

      const buildRes = rebuildAndCompileBatch(cwd, baseHead, subset, compileFn);
      if (!buildRes.ok) {
        log(
          `  SKIP     could not rebuild/compile subset without ${omitted}: ${sanitizeAnnotationText(buildRes.output, 200)}`
        );
        continue;
      }

      attempts += 1;
      const gateRes = gateRunner(currentGate, cwd);
      if (gateRes.ok) {
        isolated = true;
        log(
          `  ISOLATED omitting ${omitted} cleared ${gate.label}; ${subset.length} branch(es) remain.`
        );
        emitError(
          gate.branchErrorTitle,
          `${omitted} was NOT merged: ${gate.label} failed (${currentReason}). Other valid CMS branches still publish; fix this entry in /admin and save again.`
        );
        rejected.push(omitted);
        active = subset;
        verifiedOnCurrentActive = new Set([currentGate]);
        break;
      }
      log(`  FAILED   batch without ${omitted} still failed ${gate.label}.`);
    }

    if (!isolated) {
      resetAndClean(cwd, baseHead);
      const stopReason = budgetExhausted
        ? `Automatic isolation stopped after reaching the retry budget (${attempts}/${maxAttempts} attempts).`
        : `Automatic isolation could not isolate a single failing branch (${attempts}/${maxAttempts} attempts).`;
      emitError(
        gate.batchErrorTitle,
        `No branches were published: ${gate.label} failed (${currentReason}). ${stopReason} Branches: ${active.join(" ")}.`
      );
      return {
        hasChanges: false,
        mergedBranches: [],
        rejected: rejected.concat(active),
        isolationHalted: true,
        attempts
      };
    }

    // Re-verify the surviving subset against all remaining gates for this stage.
    let nextFailedGate = null;
    for (const gateId of STAGE_GATES[stage]) {
      if (verifiedOnCurrentActive.has(gateId)) continue;
      log(
        `Re-verifying surviving batch (${active.length} branch(es)) with ${GATES[gateId].label}...`
      );
      const verifyRes = gateRunner(gateId, cwd);
      if (verifyRes.ok) {
        log(`  PASS     ${GATES[gateId].label} passed on surviving batch.`);
        verifiedOnCurrentActive.add(gateId);
      } else {
        log(`  FAILED   ${GATES[gateId].label} failed on surviving batch.`);
        nextFailedGate = gateId;
        currentReason = extractGateFailureSummary(verifyRes.output, gateId);
        break;
      }
    }

    currentGate = nextFailedGate;
  }

  return {
    hasChanges: active.length > 0,
    mergedBranches: active,
    rejected,
    isolationHalted: false,
    attempts
  };
}

function writeGitHubOutputs(outputPath, result) {
  if (!outputPath) return;
  const lines = [
    `has_changes=${result.hasChanges ? "true" : "false"}`,
    `merged_branches=${result.mergedBranches.join(" ")}`,
    `rejected=${result.rejected.join(" ")}`,
    `isolation_halted=${result.isolationHalted ? "true" : "false"}`
  ];
  fs.appendFileSync(outputPath, lines.join("\n") + "\n", "utf8");
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--stage") opts.stage = argv[++i];
    else if (arg === "--failed-gate") opts.failedGate = argv[++i];
    else if (arg === "--base-head") opts.baseHead = argv[++i];
    else if (arg === "--branches")
      opts.branches = (argv[++i] || "").trim().split(/\s+/).filter(Boolean);
    else if (arg === "--log") opts.logPath = argv[++i];
    else if (arg === "--output") opts.outputPath = argv[++i];
    else if (arg === "--max-attempts") opts.maxAttempts = Number(argv[++i]);
  }
  return opts;
}

if (require.main === module) {
  const cli = parseCliArgs(process.argv.slice(2));
  const initialLog =
    cli.logPath && fs.existsSync(cli.logPath) ? fs.readFileSync(cli.logPath, "utf8") : "";
  const result = runPostMergeIsolation({
    cwd: process.cwd(),
    stage: cli.stage,
    failedGate: cli.failedGate,
    baseHead: cli.baseHead,
    branches: cli.branches || [],
    initialLog,
    maxAttempts: Number.isFinite(cli.maxAttempts) ? cli.maxAttempts : undefined
  });
  writeGitHubOutputs(cli.outputPath, result);
  process.exit(0);
}

module.exports = {
  GATES,
  STAGE_GATES,
  DEFAULT_MAX_ATTEMPTS,
  extractGateFailureSummary,
  rebuildAndCompileBatch,
  runPostMergeIsolation,
  writeGitHubOutputs,
  parseCliArgs
};
