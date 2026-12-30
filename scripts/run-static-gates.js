/**
 * @fileoverview Concurrent static quality gate runner (`npm run qa:static`).
 *
 * Runs `npm run lint` and `npm run format:check` concurrently with buffered
 * per-gate stdout/stderr so output never interleaves, prints each gate cleanly,
 * and exits non-zero if either gate fails or terminates with an error/signal.
 *
 * Run: node scripts/run-static-gates.js  (or: npm run qa:static)
 */

const path = require("path");
const { spawn } = require("child_process");

const ROOT_DIR = path.resolve(__dirname, "..");

const GATES = [
  { name: "ESLint", command: "npm run lint", args: ["run", "lint"] },
  { name: "Prettier format check", command: "npm run format:check", args: ["run", "format:check"] }
];

function getNpmCommand() {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

function runStaticGate(gate, options = {}) {
  const cwd = options.cwd || ROOT_DIR;
  const env = options.env || process.env;
  const npmCmd = options.npmCmd || getNpmCommand();

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const startTime = Date.now();
    const child = spawn(npmCmd, gate.args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      const msg = err && err.message ? err.message : String(err);
      finish({
        ...gate,
        status: 1,
        signal: null,
        durationMs: Date.now() - startTime,
        stdout,
        stderr: stderr ? `${stderr}\n${msg}\n` : `${msg}\n`,
        ok: false
      });
    });

    child.on("close", (code, signal) => {
      const status = code === null ? 1 : code;
      finish({
        ...gate,
        status,
        signal,
        durationMs: Date.now() - startTime,
        stdout,
        stderr,
        ok: status === 0 && !signal
      });
    });
  });
}

async function runStaticGates(options = {}) {
  const gates = options.gates || GATES;
  const stdout = options.stdout || process.stdout;
  const stderr = options.stderr || process.stderr;

  const results = await Promise.all(gates.map((gate) => runStaticGate(gate, options)));

  results.forEach((res) => {
    const duration = (res.durationMs / 1000).toFixed(2);
    stdout.write(`\n########## ${res.name} (${res.command}, ${duration}s) ##########\n`);
    if (res.stdout) stdout.write(res.stdout);
    if (res.stderr) stderr.write(res.stderr);
  });

  stdout.write("\n##################################################\n");
  results.forEach((res) => {
    const detail = res.signal ? `killed by ${res.signal}` : `exit ${res.status}`;
    stdout.write(`  ${res.ok ? "✓" : "✗"} ${res.name} (${detail})\n`);
  });
  stdout.write("##################################################\n");

  const ok = results.every((res) => res.ok);
  return { ok, results };
}

if (require.main === module) {
  runStaticGates()
    .then(({ ok }) => {
      process.exit(ok ? 0 : 1);
    })
    .catch((err) => {
      console.error("Fatal error in run-static-gates.js:", err);
      process.exit(1);
    });
}

module.exports = {
  GATES,
  getNpmCommand,
  runStaticGate,
  runStaticGates
};
