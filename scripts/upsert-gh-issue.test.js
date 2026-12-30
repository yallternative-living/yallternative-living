/**
 * @fileoverview Unit tests for `scripts/upsert-gh-issue.js`.
 *
 * Covers exact-title matching (including colons and non-matching substrings),
 * commenting on an existing issue, creating a new issue with and without an
 * optional label lookup, stdin body passing with special characters, and error
 * handling.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const { parseCliArgs, upsertGhIssue } = require("./upsert-gh-issue.js");

console.log("Running upsert-gh-issue.js Test Suite...");

// 1. CLI argument parsing
{
  assert.deepStrictEqual(
    parseCliArgs([
      "--title",
      "Copy review: wording that may read as a claim",
      "--label",
      "copy-review"
    ]),
    {
      title: "Copy review: wording that may read as a claim",
      label: "copy-review"
    }
  );
  assert.deepStrictEqual(parseCliArgs(["--title", "Search enrichment: declined items"]), {
    title: "Search enrichment: declined items",
    label: ""
  });
  assert.throws(() => parseCliArgs([]), /--title is required/);
  assert.throws(() => parseCliArgs(["--title", "   "]), /--title is required/);
  assert.throws(() => parseCliArgs(["--title", "Ok", "--bogus"]), /Unknown argument: --bogus/);
}
console.log("✓ CLI argument parsing verified");

// 2. Exact-title match comments on the matched issue and ignores substring matches
{
  const calls = [];
  const printed = [];
  const body = '## Report\n\n| col | val |\n| --- | --- |\n| `a` | `$(rm -rf /)` & "quotes" |\n';
  const result = upsertGhIssue({
    title: "Copy review: wording that may read as a claim",
    label: "copy-review",
    body,
    writeStdout: (s) => printed.push(s),
    runGh: (args, opts) => {
      calls.push({ args, input: opts && opts.input });
      if (args[0] === "issue" && args[1] === "list") {
        return {
          ok: true,
          status: 0,
          stdout: JSON.stringify([
            { number: 10, title: "Copy review: wording that may read as a claim (archived)" },
            { number: 42, title: "Copy review: wording that may read as a claim" },
            { number: 99, title: "Copy review" }
          ]),
          stderr: ""
        };
      }
      if (args[0] === "issue" && args[1] === "comment") {
        return {
          ok: true,
          status: 0,
          stdout: "https://github.com/org/repo/issues/42#comment-1\n",
          stderr: ""
        };
      }
      throw new Error(`Unexpected gh call: ${args.join(" ")}`);
    }
  });

  assert.deepStrictEqual(result, { action: "commented", number: 42, labelApplied: false });
  assert.strictEqual(
    calls.length,
    2,
    "Comment path must only list issues and post comment (no label list)"
  );
  assert.deepStrictEqual(calls[0].args, [
    "issue",
    "list",
    "--state",
    "open",
    "--limit",
    "100",
    "--json",
    "number,title"
  ]);
  assert.deepStrictEqual(calls[1].args, ["issue", "comment", "42", "--body-file", "-"]);
  assert.strictEqual(calls[1].input, body, "Body must be passed verbatim via stdin");
  assert.deepStrictEqual(printed, ["https://github.com/org/repo/issues/42#comment-1\n"]);
}
console.log("✓ exact-title match comments via --body-file - without calling label list");

// 3. No match + no label creates issue without calling gh label list
{
  const calls = [];
  const body = "Declined items table\n";
  const result = upsertGhIssue({
    title: "Search enrichment: declined items",
    body,
    writeStdout: () => {},
    runGh: (args, opts) => {
      calls.push({ args, input: opts && opts.input });
      if (args[0] === "issue" && args[1] === "list") {
        return { ok: true, status: 0, stdout: "[]", stderr: "" };
      }
      if (args[0] === "issue" && args[1] === "create") {
        return {
          ok: true,
          status: 0,
          stdout: "https://github.com/org/repo/issues/101\n",
          stderr: ""
        };
      }
      throw new Error(`Unexpected gh call: ${args.join(" ")}`);
    }
  });

  assert.deepStrictEqual(result, { action: "created", number: null, labelApplied: false });
  assert.strictEqual(calls.length, 2);
  assert.deepStrictEqual(calls[1].args, [
    "issue",
    "create",
    "--title",
    "Search enrichment: declined items",
    "--body-file",
    "-"
  ]);
  assert.strictEqual(calls[1].input, body);
}
console.log("✓ create without label skips gh label list");

// 4. No match + --label applies label when repository defines it
{
  const calls = [];
  const result = upsertGhIssue({
    title: "Copy review: wording that may read as a claim",
    label: "copy-review",
    body: "Body text",
    writeStdout: () => {},
    runGh: (args, opts) => {
      calls.push({ args, input: opts && opts.input });
      if (args[0] === "issue" && args[1] === "list") {
        return { ok: true, status: 0, stdout: "[]", stderr: "" };
      }
      if (args[0] === "label" && args[1] === "list") {
        return {
          ok: true,
          status: 0,
          stdout: JSON.stringify([{ name: "bug" }, { name: "copy-review" }]),
          stderr: ""
        };
      }
      if (args[0] === "issue" && args[1] === "create") {
        return {
          ok: true,
          status: 0,
          stdout: "https://github.com/org/repo/issues/102\n",
          stderr: ""
        };
      }
      throw new Error(`Unexpected gh call: ${args.join(" ")}`);
    }
  });

  assert.deepStrictEqual(result, { action: "created", number: null, labelApplied: true });
  assert.strictEqual(calls.length, 3);
  assert.deepStrictEqual(calls[1].args, ["label", "list", "--limit", "200", "--json", "name"]);
  assert.deepStrictEqual(calls[2].args, [
    "issue",
    "create",
    "--title",
    "Copy review: wording that may read as a claim",
    "--body-file",
    "-",
    "--label",
    "copy-review"
  ]);
}
console.log("✓ create applies --label when present in gh label list");

// 5. No match + --label omits --label when label is absent or gh label list fails
{
  for (const labelListRes of [
    { ok: true, status: 0, stdout: JSON.stringify([{ name: "other-label" }]), stderr: "" },
    { ok: false, status: 1, stdout: "", stderr: "permission denied" }
  ]) {
    const calls = [];
    const result = upsertGhIssue({
      title: "Copy review: wording that may read as a claim",
      label: "copy-review",
      body: "Body text",
      writeStdout: () => {},
      runGh: (args, opts) => {
        calls.push({ args, input: opts && opts.input });
        if (args[0] === "issue" && args[1] === "list") {
          return { ok: true, status: 0, stdout: "[]", stderr: "" };
        }
        if (args[0] === "label" && args[1] === "list") {
          return labelListRes;
        }
        if (args[0] === "issue" && args[1] === "create") {
          return { ok: true, status: 0, stdout: "", stderr: "" };
        }
        throw new Error(`Unexpected gh call: ${args.join(" ")}`);
      }
    });

    assert.deepStrictEqual(result, { action: "created", number: null, labelApplied: false });
    assert.deepStrictEqual(calls[2].args, [
      "issue",
      "create",
      "--title",
      "Copy review: wording that may read as a claim",
      "--body-file",
      "-"
    ]);
  }
}
console.log("✓ create omits --label when absent or label lookup fails");

// 6. Non-zero gh issue list/comment/create failures propagate clearly
{
  assert.throws(
    () =>
      upsertGhIssue({
        title: "Test",
        body: "Body",
        runGh: () => ({ ok: false, status: 1, stdout: "", stderr: "auth error" })
      }),
    /gh issue list failed \(exit 1\): auth error/
  );

  assert.throws(
    () =>
      upsertGhIssue({
        title: "Test",
        body: "Body",
        runGh: (args) => {
          if (args[1] === "list") {
            return {
              ok: true,
              status: 0,
              stdout: JSON.stringify([{ number: 7, title: "Test" }]),
              stderr: ""
            };
          }
          return { ok: false, status: 1, stdout: "", stderr: "comment denied" };
        }
      }),
    /gh issue comment #7 failed \(exit 1\): comment denied/
  );

  assert.throws(
    () =>
      upsertGhIssue({
        title: "Test",
        body: "Body",
        runGh: (args) => {
          if (args[1] === "list") {
            return { ok: true, status: 0, stdout: "[]", stderr: "" };
          }
          return { ok: false, status: 1, stdout: "", stderr: "create denied" };
        }
      }),
    /gh issue create failed \(exit 1\): create denied/
  );
}
console.log("✓ gh CLI errors propagate with clear diagnostics");

// 7. End-to-end CLI invocation with stubbed `gh` executable on PATH
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "upsert-gh-issue-cli-"));
  try {
    const logPath = path.join(tmpDir, "gh-calls.jsonl");
    const fakeGh = path.join(tmpDir, "gh");
    fs.writeFileSync(
      fakeGh,
      `#!${process.execPath}
const fs = require("fs");
const args = process.argv.slice(2);
const stdin = args.includes("--body-file") ? fs.readFileSync(0, "utf8") : "";
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args, stdin }) + "\\n");
if (args[0] === "issue" && args[1] === "list") {
  process.stdout.write(JSON.stringify([{ number: 12, title: "Exact: Title" }]));
} else if (args[0] === "issue" && args[1] === "comment") {
  process.stdout.write("https://github.com/org/repo/issues/12#issuecomment-9\\n");
}
`,
      { mode: 0o755 }
    );

    const cliBody = "Line 1\n```js\nconst x = `$()`;\n```\n";
    const res = spawnSync(
      process.execPath,
      [path.join(__dirname, "upsert-gh-issue.js"), "--title", "Exact: Title"],
      {
        input: cliBody,
        encoding: "utf8",
        env: Object.assign({}, process.env, {
          PATH: `${tmpDir}${path.delimiter}${process.env.PATH || ""}`
        })
      }
    );
    assert.strictEqual(res.status, 0, `CLI exited non-zero: ${res.stderr}`);
    assert(res.stdout.includes("https://github.com/org/repo/issues/12#issuecomment-9"));
    const recorded = fs
      .readFileSync(logPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.strictEqual(recorded.length, 2);
    assert.deepStrictEqual(recorded[1].args, ["issue", "comment", "12", "--body-file", "-"]);
    assert.strictEqual(recorded[1].stdin, cliBody);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
console.log("✓ end-to-end CLI invocation with stdin body verified");

console.log("==================================================");
console.log("upsert-gh-issue.test.js: All tests passed.");
console.log("==================================================");
