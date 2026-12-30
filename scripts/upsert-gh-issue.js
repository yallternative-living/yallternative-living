#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Upserts a GitHub issue by exact open-issue title via the `gh` CLI.
 *
 * Reads the issue body from stdin and passes it through `--body-file -` so large
 * Markdown tables or special characters never break shell quoting or hit argv
 * length limits. Matches open issues by exact title equality rather than GitHub
 * search syntax (titles containing colons break `in:title`). When creating a new
 * issue with `--label`, checks `gh label list` first and applies `--label` only
 * if the repository already defines that label.
 *
 * Usage:
 *   printf '%s' "$BODY" | node scripts/upsert-gh-issue.js --title "<title>" [--label "<label>"]
 */

const fs = require("fs");
const { spawnSync } = require("child_process");

function defaultRunGh(args, options) {
  const res = spawnSync("gh", args, {
    encoding: "utf8",
    input: options && options.input !== undefined ? options.input : undefined,
    maxBuffer: 20 * 1024 * 1024
  });
  const status = res.status === null ? 1 : res.status;
  return {
    ok: status === 0 && !res.signal && !res.error,
    status,
    signal: res.signal || null,
    stdout: res.stdout || "",
    stderr: res.stderr || (res.error ? String(res.error.message || res.error) : "")
  };
}

function parseCliArgs(argv) {
  const opts = { title: "", label: "" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--title") {
      opts.title = argv[++i] || "";
    } else if (arg === "--label") {
      opts.label = argv[++i] || "";
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!opts.title.trim()) {
    throw new Error("--title is required");
  }
  return opts;
}

function upsertGhIssue(options) {
  const title = String((options && options.title) || "");
  const label = String((options && options.label) || "").trim();
  const body = String((options && options.body) || "");
  const runGh = (options && options.runGh) || defaultRunGh;
  const writeStdout =
    (options && options.writeStdout) ||
    ((text) => {
      if (text) process.stdout.write(text);
    });

  if (!title.trim()) {
    throw new Error("title is required");
  }

  // Matched on exact title rather than GitHub search syntax: titles with colons
  // are parsed as operators by `in:title`, and fuzzy matching can hit the wrong issue.
  const listRes = runGh([
    "issue",
    "list",
    "--state",
    "open",
    "--limit",
    "100",
    "--json",
    "number,title"
  ]);
  if (!listRes.ok) {
    throw new Error(`gh issue list failed (exit ${listRes.status}): ${listRes.stderr.trim()}`);
  }

  const issues = JSON.parse(listRes.stdout || "[]");
  const hit = issues.find((issue) => issue && issue.title === title);

  if (hit) {
    const commentRes = runGh(["issue", "comment", String(hit.number), "--body-file", "-"], {
      input: body
    });
    if (!commentRes.ok) {
      throw new Error(
        `gh issue comment #${hit.number} failed (exit ${commentRes.status}): ${commentRes.stderr.trim()}`
      );
    }
    writeStdout(commentRes.stdout);
    return { action: "commented", number: hit.number, labelApplied: false };
  }

  const createArgs = ["issue", "create", "--title", title, "--body-file", "-"];
  let labelApplied = false;

  if (label) {
    const labelRes = runGh(["label", "list", "--limit", "200", "--json", "name"]);
    if (labelRes.ok) {
      try {
        const labels = JSON.parse(labelRes.stdout || "[]");
        if (Array.isArray(labels) && labels.some((l) => l && l.name === label)) {
          createArgs.push("--label", label);
          labelApplied = true;
        }
      } catch (_err) {
        // Ignore malformed label output; creating the issue without a label is preferable to failing.
      }
    }
  }

  const createRes = runGh(createArgs, { input: body });
  if (!createRes.ok) {
    throw new Error(
      `gh issue create failed (exit ${createRes.status}): ${createRes.stderr.trim()}`
    );
  }
  writeStdout(createRes.stdout);
  return { action: "created", number: null, labelApplied };
}

if (require.main === module) {
  try {
    const cli = parseCliArgs(process.argv.slice(2));
    const body = fs.readFileSync(0, "utf8");
    upsertGhIssue({
      title: cli.title,
      label: cli.label,
      body
    });
    process.exit(0);
  } catch (err) {
    console.error(err && err.message ? err.message : String(err));
    process.exit(1);
  }
}

module.exports = {
  parseCliArgs,
  upsertGhIssue
};
