#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Bounded leave-one-out post-merge gate isolation for CMS Auto-Publisher.
 *
 * Invoked by `.github/workflows/cms-publish.yml` ONLY when a post-merge gate
 * (`smoke-test.js`, `perf-budget-check.js`, `npm test`, `a11y-check.js`, or
 * `text-layout-check.js`) fails on the combined CMS batch. Healthy batches
 * never invoke this script.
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
const { spawn, spawnSync } = require("child_process");
const { compileCmsBatch } = require("./cms-compile.js");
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
  perf: {
    id: "perf",
    label: "performance budget gate",
    branchErrorTitle: "CMS branch failed performance budget gate",
    batchErrorTitle: "CMS batch failed performance budget gate",
    cmd: process.execPath,
    args: ["scripts/perf-budget-check.js"]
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
    args: ["scripts/text-layout-check.js"]
  }
};

const STAGE_GATES = {
  sanity: ["smoke", "perf", "unit-qa"],
  browser: ["smoke", "perf", "unit-qa", "a11y", "text-layout"]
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

function compileMergedTree(cwd, baseHead, options) {
  return compileCmsBatch(Object.assign({}, options, { cwd, baseHead }));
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
    /(?:^✗|^✘|^FAIL\b|^\[FAIL\]|Error:|Incomplete budget EXCEEDED|clipped text|orphaned last lines|\bexceeds\b)/i.test(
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
    .map((b) => String(b || "").trim())
    // eslint-disable-next-line no-control-regex
    .filter((b) => b && !/[\x00-\x1f\x7f\s]/.test(b));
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
    const safeOnlyBranch = sanitizeAnnotationText(onlyBranch, 200);
    log(
      `Single-branch batch (${safeOnlyBranch}) failed ${currentGate}; skipping leave-one-out retries.`
    );
    resetAndClean(cwd, baseHead);
    const gate = GATES[currentGate];
    emitError(
      gate.branchErrorTitle,
      `${safeOnlyBranch} was NOT merged: ${gate.label} failed (${currentReason}). Other valid CMS branches still publish; fix this entry in /admin and save again.`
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
      const safeOnlyBranch = sanitizeAnnotationText(onlyBranch, 200);
      log(`Last remaining branch (${safeOnlyBranch}) failed ${currentGate}; rejecting it.`);
      resetAndClean(cwd, baseHead);
      emitError(
        gate.branchErrorTitle,
        `${safeOnlyBranch} was NOT merged: ${gate.label} failed (${currentReason}). Other valid CMS branches still publish; fix this entry in /admin and save again.`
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
      const safeOmitted = sanitizeAnnotationText(omitted, 200);
      const subset = active.filter((_, idx) => idx !== i);
      log(
        `Testing batch without ${safeOmitted} against ${gate.label} (attempt ${attempts + 1}/${maxAttempts})...`
      );

      const buildRes = rebuildAndCompileBatch(cwd, baseHead, subset, compileFn);
      if (!buildRes.ok) {
        log(
          `  SKIP     could not rebuild/compile subset without ${safeOmitted}: ${sanitizeAnnotationText(buildRes.output, 200)}`
        );
        continue;
      }

      attempts += 1;
      const gateRes = gateRunner(currentGate, cwd);
      if (gateRes.ok) {
        isolated = true;
        log(
          `  ISOLATED omitting ${safeOmitted} cleared ${gate.label}; ${subset.length} branch(es) remain.`
        );
        emitError(
          gate.branchErrorTitle,
          `${safeOmitted} was NOT merged: ${gate.label} failed (${currentReason}). Other valid CMS branches still publish; fix this entry in /admin and save again.`
        );
        rejected.push(omitted);
        active = subset;
        verifiedOnCurrentActive = new Set([currentGate]);
        break;
      }
      log(`  FAILED   batch without ${safeOmitted} still failed ${gate.label}.`);
    }

    if (!isolated) {
      resetAndClean(cwd, baseHead);
      const stopReason = budgetExhausted
        ? `Automatic isolation stopped after reaching the retry budget (${attempts}/${maxAttempts} attempts).`
        : `Automatic isolation could not isolate a single failing branch (${attempts}/${maxAttempts} attempts).`;
      emitError(
        gate.batchErrorTitle,
        `No branches were published: ${gate.label} failed (${currentReason}). ${stopReason} Branches: ${active.map((b) => sanitizeAnnotationText(b, 200)).join(" ")}.`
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

function parseGateSpec(spec) {
  const raw = String(spec || "");
  const colonIdx = raw.indexOf(":");
  if (colonIdx <= 0) {
    throw new Error(`Invalid --gate specification (expected "<id>:<cmd>"): ${raw}`);
  }
  const id = raw.slice(0, colonIdx).trim();
  const cmdStr = raw.slice(colonIdx + 1).trim();
  const tokens = cmdStr.split(/\s+/).filter(Boolean);
  if (!id || tokens.length === 0) {
    throw new Error(`Invalid --gate specification (expected "<id>:<cmd>"): ${raw}`);
  }
  const cmd = tokens[0] === "node" ? process.execPath : tokens[0];
  return { id, cmd, args: tokens.slice(1) };
}

function sanitizeGateErrorLines(text) {
  return String(text || "").replace(/^::error /gm, "  [gate-error] ");
}

/**
 * Runs a sequence of stage gates in order without a shell. On pass, prints
 * each gate's output and returns a publishable stage result. On the first
 * failure, prints sanitized output (`^::error ` -> `  [gate-error] `) and
 * delegates to `runPostMergeIsolation`.
 *
 * @param {object} options
 * @returns {object}
 */
function runStage(options) {
  const cwd = options.cwd || process.cwd();
  const stage = options.stage;
  const baseHead = options.baseHead;
  const branches = (options.branches || [])
    .map((b) => String(b || "").trim())
    // eslint-disable-next-line no-control-regex
    .filter((b) => b && !/[\x00-\x1f\x7f\s]/.test(b));
  const rawGates = options.gates || [];
  const cmdRunner = options.cmdRunner || runCmd;
  const log = options.log || console.log;
  const writeOutput =
    options.writeOutput ||
    ((text) => {
      if (text) process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
    });

  if (!STAGE_GATES[stage]) {
    throw new Error(`Unsupported stage: ${stage}`);
  }
  if (!rawGates.length) {
    throw new Error(`At least one --gate "<id>:<cmd>" is required for --run-stage ${stage}`);
  }

  const parsedGates = rawGates.map((g) => (typeof g === "string" ? parseGateSpec(g) : g));

  for (const gate of parsedGates) {
    const gateMeta = GATES[gate.id];
    const label = (gateMeta && gateMeta.label) || gate.id;
    log(`Running ${label}...`);
    const res = cmdRunner(gate.cmd, gate.args, cwd);
    if (!res.ok) {
      writeOutput(sanitizeGateErrorLines(res.output));
      return runPostMergeIsolation({
        cwd,
        stage,
        failedGate: gate.id,
        baseHead,
        branches,
        initialLog: res.output || "",
        maxAttempts: options.maxAttempts,
        gateRunner: options.gateRunner,
        compileFn: options.compileFn,
        emitError: options.emitError,
        log
      });
    }
    writeOutput(res.output);
  }

  return {
    hasChanges: true,
    mergedBranches: branches,
    rejected: [],
    isolationHalted: false,
    attempts: 0
  };
}

function runCmdAsync(cmd, args, cwd, extraEnv) {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    let child;
    try {
      child = spawn(cmd, args, {
        cwd,
        env: extraEnv ? Object.assign({}, process.env, extraEnv) : process.env,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"]
      });
    } catch (err) {
      finish({
        ok: false,
        status: 1,
        signal: null,
        output: String(err && err.message ? err.message : err)
      });
      return;
    }

    if (child.stdout) {
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
    }
    if (child.stderr) {
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
    }

    child.on("error", (err) => {
      finish({
        ok: false,
        status: 1,
        signal: null,
        output: String(err && err.message ? err.message : err)
      });
    });

    child.on("close", (code, signal) => {
      const status = code === null ? 1 : code;
      finish({
        ok: status === 0 && !signal,
        status,
        signal,
        output: `${stdout}\n${stderr}`
      });
    });
  });
}

/**
 * Runs a sequence of stage gates concurrently without a shell, awaiting every
 * child process to exit before flushing buffered outputs in declared order or
 * triggering post-merge isolation on the first failing gate in declared order.
 *
 * @param {object} options
 * @returns {Promise<object>}
 */
async function runStageParallel(options) {
  const cwd = options.cwd || process.cwd();
  const stage = options.stage;
  const baseHead = options.baseHead;
  const branches = (options.branches || [])
    .map((b) => String(b || "").trim())
    // eslint-disable-next-line no-control-regex
    .filter((b) => b && !/[\x00-\x1f\x7f\s]/.test(b));
  const rawGates = options.gates || [];
  const asyncCmdRunner = options.asyncCmdRunner || runCmdAsync;
  const log = options.log || console.log;
  const writeOutput =
    options.writeOutput ||
    ((text) => {
      if (text) process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
    });

  if (!STAGE_GATES[stage]) {
    throw new Error(`Unsupported stage: ${stage}`);
  }
  if (!rawGates.length) {
    throw new Error(`At least one --gate "<id>:<cmd>" is required for --run-stage ${stage}`);
  }

  const parsedGates = rawGates.map((g) => (typeof g === "string" ? parseGateSpec(g) : g));
  const labels = parsedGates.map((g) => (GATES[g.id] && GATES[g.id].label) || g.id);
  log(`Running ${labels.join(", ")} in parallel...`);

  const results = await Promise.all(
    parsedGates.map((gate) => asyncCmdRunner(gate.cmd, gate.args, cwd))
  );

  const firstFailedIdx = results.findIndex((r) => !r.ok);
  if (firstFailedIdx === -1) {
    for (let i = 0; i < results.length; i++) {
      writeOutput(results[i].output);
    }
    return {
      hasChanges: true,
      mergedBranches: branches,
      rejected: [],
      isolationHalted: false,
      attempts: 0
    };
  }

  for (let i = 0; i < results.length; i++) {
    writeOutput(results[i].ok ? results[i].output : sanitizeGateErrorLines(results[i].output));
  }
  return runPostMergeIsolation({
    cwd,
    stage,
    failedGate: parsedGates[firstFailedIdx].id,
    baseHead,
    branches,
    initialLog: results[firstFailedIdx].output || "",
    maxAttempts: options.maxAttempts,
    gateRunner: options.gateRunner,
    compileFn: options.compileFn,
    emitError: options.emitError,
    log
  });
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--stage") opts.stage = argv[++i];
    else if (arg === "--run-stage") opts.runStage = argv[++i];
    else if (arg === "--parallel") opts.parallel = true;
    else if (arg === "--gate") {
      if (!opts.gates) opts.gates = [];
      opts.gates.push(argv[++i]);
    } else if (arg === "--failed-gate") opts.failedGate = argv[++i];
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
  (async () => {
    const cli = parseCliArgs(process.argv.slice(2));
    let result;
    if (cli.runStage && cli.parallel) {
      result = await runStageParallel({
        cwd: process.cwd(),
        stage: cli.runStage,
        gates: cli.gates || [],
        baseHead: cli.baseHead,
        branches: cli.branches || [],
        maxAttempts: Number.isFinite(cli.maxAttempts) ? cli.maxAttempts : undefined
      });
    } else if (cli.runStage) {
      result = runStage({
        cwd: process.cwd(),
        stage: cli.runStage,
        gates: cli.gates || [],
        baseHead: cli.baseHead,
        branches: cli.branches || [],
        maxAttempts: Number.isFinite(cli.maxAttempts) ? cli.maxAttempts : undefined
      });
    } else {
      const initialLog =
        cli.logPath && fs.existsSync(cli.logPath) ? fs.readFileSync(cli.logPath, "utf8") : "";
      result = runPostMergeIsolation({
        cwd: process.cwd(),
        stage: cli.stage,
        failedGate: cli.failedGate,
        baseHead: cli.baseHead,
        branches: cli.branches || [],
        initialLog,
        maxAttempts: Number.isFinite(cli.maxAttempts) ? cli.maxAttempts : undefined
      });
    }
    writeGitHubOutputs(cli.outputPath, result);
    process.exit(0);
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = {
  GATES,
  STAGE_GATES,
  DEFAULT_MAX_ATTEMPTS,
  compileMergedTree,
  extractGateFailureSummary,
  rebuildAndCompileBatch,
  runPostMergeIsolation,
  writeGitHubOutputs,
  parseCliArgs,
  parseGateSpec,
  sanitizeGateErrorLines,
  runCmdAsync,
  runStage,
  runStageParallel
};
