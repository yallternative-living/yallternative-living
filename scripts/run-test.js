/**
 * @fileoverview `npm test` orchestrator.
 *
 * Runs the unit pool and the static QA gate and exits non-zero if EITHER
 * failed. The npm script used to be `run-unit-tests.js && qa-check.js`, so a
 * single broken unit suite meant the static QA gate (1,800+ assertions; 1,242
 * when this runner was written) never
 * ran at all -- during the 2026-09-01 audit `npm test` was red and nobody could
 * tell whether the static gate was green, because it had not executed (audit H-16).
 *
 * Written in Node rather than shell so it behaves the same on cmd.exe,
 * PowerShell and POSIX shells.
 *
 * Run: node scripts/run-test.js  (or: npm test)
 */

const path = require("path");
const { spawn } = require("child_process");
const { emitWorkflowError, extractMentionedPages } = require("./lib/gh-annotations.js");

const SCRIPTS_DIR = __dirname;
const ROOT_DIR = path.resolve(SCRIPTS_DIR, "..");

const PARALLEL_READONLY_GATES = [
  { name: "Unit test pool", script: "run-unit-tests.js", args: ["--pool-only"] },
  { name: "Static QA gate", script: "qa-check.js", args: [] }
];

const SEQUENTIAL_MUTATING_GATES = [
  { name: "Fixed unit gates", script: "run-unit-tests.js", args: ["--fixed-only"] }
];

function extractFailureLines(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const matching = lines.filter((line) =>
    /^(?:✗|✘|×|FAIL\b|Error:|AssertionError|TypeError|ReferenceError)/i.test(line)
  );
  if (matching.length) return matching.slice(0, 5);
  return lines.slice(-5);
}

function formatGateLabel(gate) {
  const extraArgs = gate.args && gate.args.length ? ` ${gate.args.join(" ")}` : "";
  return `scripts/${gate.script}${extraArgs}`;
}

function runGate(gate, options = {}) {
  const buffered = Boolean(options.buffered);
  const label = formatGateLabel(gate);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    if (!buffered) {
      console.log(`\n########## ${gate.name} (${label}) ##########\n`);
    }

    const child = spawn(
      process.execPath,
      [path.join(SCRIPTS_DIR, gate.script), ...(gate.args || [])],
      {
        cwd: ROOT_DIR,
        stdio: [buffered ? "ignore" : "inherit", "pipe", "pipe"],
        env: process.env
      }
    );

    let stdout = "";
    let stderr = "";
    let combined = "";

    child.stdout.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      if (buffered) {
        stdout += text;
      } else {
        process.stdout.write(chunk);
      }
      combined += text;
    });
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      if (buffered) {
        stderr += text;
      } else {
        process.stderr.write(chunk);
      }
      combined += text;
    });
    child.on("error", (err) => {
      const msg = err && err.message ? err.message : String(err);
      if (buffered) {
        console.log(`\n########## ${gate.name} (${label}) ##########\n`);
        if (stdout) process.stdout.write(stdout);
        if (stderr) process.stderr.write(stderr);
      }
      console.error(`Failed to start ${label}: ${msg}`);
      finish({ ...gate, status: 1, signal: null, failureLines: [msg] });
    });
    child.on("close", (code, signal) => {
      if (buffered) {
        console.log(`\n########## ${gate.name} (${label}) ##########\n`);
        if (stdout) process.stdout.write(stdout);
        if (stderr) process.stderr.write(stderr);
      }
      const status = code === null ? 1 : code;
      const failureLines = status !== 0 || signal ? extractFailureLines(combined) : [];
      finish({ ...gate, status, signal, failureLines });
    });
  });
}

(async () => {
  const parallelResults = await Promise.all(
    PARALLEL_READONLY_GATES.map((gate) => runGate(gate, { buffered: true }))
  );

  const sequentialResults = [];
  for (const gate of SEQUENTIAL_MUTATING_GATES) {
    sequentialResults.push(await runGate(gate, { buffered: false }));
  }

  const results = [...parallelResults, ...sequentialResults];

  console.log("\n##################################################");
  results.forEach((r) => {
    const detail = r.signal ? `killed by ${r.signal}` : `exit ${r.status}`;
    console.log(`  ${r.status === 0 && !r.signal ? "✓" : "✗"} ${r.name} (${detail})`);
  });
  console.log("##################################################");

  const failedResults = results.filter((r) => r.status !== 0 || r.signal);
  if (failedResults.length > 0) {
    const gateNames = failedResults.map((r) => r.name).join(", ");
    const allLines = failedResults.flatMap((r) => r.failureLines || []);
    const pages = extractMentionedPages(allLines);
    const pageLabel = pages.length ? pages.join(", ") : "site-wide";
    const reason = allLines.length
      ? allLines.slice(0, 3).join("; ")
      : failedResults
          .map((r) => `${r.name} (${r.signal ? `killed by ${r.signal}` : `exit ${r.status}`})`)
          .join("; ");
    emitWorkflowError("Unit & QA gate failed", `Page: ${pageLabel} - ${gateNames}: ${reason}`);
    process.exit(1);
  }
  process.exit(0);
})().catch((err) => {
  console.error("Fatal error in run-test.js:", err);
  emitWorkflowError(
    "Unit & QA gate failed",
    `Page: site-wide - Fatal error: ${err && err.message ? err.message : String(err)}`
  );
  process.exit(1);
});
