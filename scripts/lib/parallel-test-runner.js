/**
 * @fileoverview Shared child-process suite runner and parallel worker pool for
 * `scripts/run-unit-tests.js` and `scripts/run-integration-tests.js`.
 *
 * Each suite runs in its own Node process with piped stdout/stderr buffered
 * until completion so concurrent workers never interleave output.
 */

const path = require("path");
const { spawn } = require("child_process");

/**
 * Formats a failed suite result identically across both runners.
 *
 * @param {{ file: string, status: number | null, signal: string | null }} res
 * @returns {string}
 */
function formatFailure(res) {
  return `${res.file}${res.signal ? ` (killed by ${res.signal})` : ` (exit ${res.status})`}`;
}

/**
 * Default single-line suite banner header.
 *
 * @param {{ file: string, durationMs: number }} res
 * @returns {string}
 */
function defaultFormatHeader(res) {
  return `--- ${res.file} (${(res.durationMs / 1000).toFixed(2)}s) ---`;
}

/**
 * Spawns a single Node test suite with piped stdio, buffering stdout and stderr
 * and measuring elapsed wall-clock time. Never rejects on spawn errors.
 *
 * @param {string} file - Suite file name (resolved under `options.scriptsDir` if provided).
 * @param {object} [options]
 * @param {string} [options.scriptsDir] - Base directory containing `file`.
 * @param {string} [options.cwd] - Working directory for the child process.
 * @param {NodeJS.ProcessEnv} [options.env] - Environment variables for the child process.
 * @param {string} [options.execPath] - Node binary path (defaults to `process.execPath`).
 * @returns {Promise<{ file: string, status: number | null, signal: string | null, durationMs: number, stdout: string, stderr: string, ok: boolean }>}
 */
function runSuite(file, options = {}) {
  const {
    scriptsDir,
    cwd = process.cwd(),
    env = process.env,
    execPath = process.execPath
  } = options;
  const scriptPath = scriptsDir ? path.join(scriptsDir, file) : file;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const startTime = Date.now();
    const child = spawn(execPath, [scriptPath], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    child.on("close", (status, signal) => {
      const durationMs = Date.now() - startTime;
      finish({
        file,
        status,
        signal,
        durationMs,
        stdout,
        stderr,
        ok: status === 0 && !signal
      });
    });

    child.on("error", (err) => {
      const durationMs = Date.now() - startTime;
      finish({
        file,
        status: 1,
        signal: null,
        durationMs,
        stdout,
        stderr: stderr + "\n" + err.stack,
        ok: false
      });
    });
  });
}

/**
 * Runs a list of test suites across a bounded worker pool, flushing each
 * suite's buffered output atomically on completion and collecting formatted
 * failure descriptions.
 *
 * @param {object} options
 * @param {string[]} options.suites - Ordered list of suite file names.
 * @param {number} [options.maxWorkers=1] - Maximum concurrent child processes.
 * @param {string} [options.scriptsDir] - Base directory containing suite files.
 * @param {string} [options.cwd] - Working directory for child processes.
 * @param {NodeJS.ProcessEnv} [options.env] - Default environment for suites.
 * @param {(file: string) => NodeJS.ProcessEnv} [options.envFor] - Per-suite env selector.
 * @param {string} [options.execPath] - Optional Node binary override.
 * @param {(res: object) => string} [options.formatHeader] - Formats the banner printed before suite output.
 * @param {{ write: (chunk: string) => void }} [options.stdout] - Writable destination for headers and suite stdout.
 * @param {{ write: (chunk: string) => void }} [options.stderr] - Writable destination for suite stderr.
 * @returns {Promise<{ results: object[], failures: string[] }>}
 */
async function runSuitePool(options) {
  const {
    suites,
    maxWorkers = 1,
    scriptsDir,
    cwd,
    env = process.env,
    envFor,
    execPath,
    formatHeader = defaultFormatHeader,
    stdout = process.stdout,
    stderr = process.stderr
  } = options;

  const queue = [...suites];
  const results = [];
  const failures = [];

  if (!queue.length) {
    return { results, failures };
  }

  const workerCount = Math.max(1, Math.min(maxWorkers, queue.length));

  async function worker() {
    while (queue.length > 0) {
      const file = queue.shift();
      const res = await runSuite(file, {
        scriptsDir,
        cwd,
        env: envFor ? envFor(file) : env,
        execPath
      });
      results.push(res);

      stdout.write(`${formatHeader(res)}\n`);
      if (res.stdout) stdout.write(res.stdout);
      if (res.stderr) stderr.write(res.stderr);
      if (!res.stdout.endsWith("\n") && !res.stderr.endsWith("\n")) {
        stdout.write("\n");
      }

      if (!res.ok) {
        failures.push(formatFailure(res));
      }
    }
  }

  const workers = Array.from({ length: workerCount }, () => worker());
  await Promise.all(workers);

  return { results, failures };
}

module.exports = {
  runSuite,
  runSuitePool,
  formatFailure,
  defaultFormatHeader
};
