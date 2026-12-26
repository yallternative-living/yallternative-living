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

const GATES = [
  { name: "Unit suites", script: "run-unit-tests.js" },
  { name: "Static QA gate", script: "qa-check.js" }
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

function runGate(gate) {
  return new Promise((resolve) => {
    console.log(`\n########## ${gate.name} (scripts/${gate.script}) ##########\n`);
    const child = spawn(process.execPath, [path.join(SCRIPTS_DIR, gate.script)], {
      cwd: ROOT_DIR,
      stdio: ["inherit", "pipe", "pipe"],
      env: process.env
    });

    let combined = "";
    child.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      combined += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      process.stderr.write(chunk);
      combined += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      const msg = err && err.message ? err.message : String(err);
      console.error(`Failed to start ${gate.script}: ${msg}`);
      resolve({ ...gate, status: 1, signal: null, failureLines: [msg] });
    });
    child.on("close", (code, signal) => {
      const status = code === null ? 1 : code;
      const failureLines = status !== 0 || signal ? extractFailureLines(combined) : [];
      resolve({ ...gate, status, signal, failureLines });
    });
  });
}

(async () => {
  const results = [];
  for (const gate of GATES) {
    results.push(await runGate(gate));
  }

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
