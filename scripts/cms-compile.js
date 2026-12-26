#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Shared post-merge compile helper for CMS Auto-Publisher.
 *
 * Used by BOTH:
 * - `.github/workflows/cms-publish.yml` (`sanity-gates` step)
 * - `scripts/cms-post-merge-isolation.js` (`compileMergedTree`)
 *
 * Keeping the build step sequence and commit behavior in one place ensures
 * post-merge isolation always runs full incremental image optimization
 * (`scripts/optimize-images.js`) and prevents pipeline drift between normal
 * publishing and leave-one-out recovery.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const COMMIT_MESSAGE = "build(data): compile catalog, pages, and sitemap from batched CMS edits";

const POST_MERGE_COMPILE_STEPS = [
  {
    label: "Validating media naming and optimizing new images...",
    args: ["scripts/optimize-images.js"]
  },
  {
    label: "Stamping product ids...",
    args: ["scripts/stamp-product-ids.js"]
  },
  {
    label: "Stamping catalog config ids...",
    args: ["scripts/stamp-catalog-config-ids.js"]
  },
  {
    label: "Rebuilding site data and product pages...",
    args: ["scripts/build-site-data.js"]
  },
  {
    label: "Regenerating security headers and clean-URL redirects...",
    args: ["scripts/build-security-headers.js"]
  }
];

function runCmd(cmd, args, cwd, options) {
  const opts = options || {};
  const inheritStdio = Boolean(opts.inheritStdio);
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: inheritStdio ? "inherit" : "pipe",
    env: opts.extraEnv ? Object.assign({}, process.env, opts.extraEnv) : process.env,
    maxBuffer: 20 * 1024 * 1024
  });
  const status = res.status === null ? 1 : res.status;
  const stdout = res.stdout || "";
  const stderr = res.stderr || "";
  const output = `${stdout}\n${stderr}`;
  return {
    ok: status === 0 && !res.signal,
    status,
    signal: res.signal,
    stdout,
    stderr,
    output
  };
}

/**
 * Runs the post-merge CMS build pipeline and commits generated outputs when
 * the working tree has changes.
 *
 * @param {object} [options]
 * @param {string} [options.cwd] Working directory (defaults to process.cwd()).
 * @param {string} [options.baseHead] Pre-merge git ref used to extract previous events.json (defaults to "origin/main").
 * @param {function} [options.runner] Optional command runner override for testing.
 * @param {function} [options.log] Optional logger for step progress.
 * @param {boolean} [options.inheritStdio] Stream child build step stdout/stderr directly to parent stdio.
 * @returns {{ ok: boolean, status: number, output: string, committed?: boolean }}
 */
function compileCmsBatch(options) {
  const opts = options || {};
  const cwd = opts.cwd || process.cwd();
  const baseHead = opts.baseHead || "origin/main";
  const execCmd = opts.runner || runCmd;
  const log = typeof opts.log === "function" ? opts.log : null;
  const stepRunOpts = opts.inheritStdio ? { inheritStdio: true } : undefined;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cms-compile-"));
  const prevEventsPath = path.join(tmpDir, "prev-events.json");

  try {
    const showRes = execCmd("git", ["show", `${baseHead}:assets/data/events.json`], cwd);
    if (showRes.ok) {
      if (log) log("Stamping workshop ids...");
      const eventsPayload =
        typeof showRes.stdout === "string" ? showRes.stdout : showRes.output || "";
      fs.writeFileSync(prevEventsPath, eventsPayload, "utf8");
      const stampWorkshop = execCmd(
        process.execPath,
        ["scripts/stamp-workshop-ids.js", "--previous", prevEventsPath],
        cwd,
        stepRunOpts
      );
      if (!stampWorkshop.ok) return stampWorkshop;
    }

    for (const step of POST_MERGE_COMPILE_STEPS) {
      if (log) log(step.label);
      const res = execCmd(process.execPath, step.args, cwd, stepRunOpts);
      if (!res.ok) return res;
    }

    const statusRes = execCmd("git", ["status", "--porcelain"], cwd);
    if (!statusRes.ok) return statusRes;
    const statusText = (
      typeof statusRes.stdout === "string" ? statusRes.stdout : statusRes.output || ""
    ).trim();

    if (statusText) {
      if (log) log("Adding regenerated data files to commit...");
      const addRes = execCmd("git", ["add", "-A"], cwd, stepRunOpts);
      if (!addRes.ok) return addRes;
      const commitRes = execCmd("git", ["commit", "-q", "-m", COMMIT_MESSAGE], cwd, stepRunOpts);
      if (!commitRes.ok) return commitRes;
      return { ok: true, status: 0, output: "", committed: true };
    }

    return { ok: true, status: 0, output: "", committed: false };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--base-head") opts.baseHead = argv[++i];
    else if (arg === "--cwd") opts.cwd = argv[++i];
  }
  return opts;
}

if (require.main === module) {
  const cli = parseCliArgs(process.argv.slice(2));
  const result = compileCmsBatch({
    cwd: cli.cwd || process.cwd(),
    baseHead: cli.baseHead || "origin/main",
    log: console.log,
    inheritStdio: true
  });
  if (!result.ok) {
    process.exit(result.status || 1);
  }
  process.exit(0);
}

module.exports = {
  COMMIT_MESSAGE,
  POST_MERGE_COMPILE_STEPS,
  compileCmsBatch,
  parseCliArgs
};
