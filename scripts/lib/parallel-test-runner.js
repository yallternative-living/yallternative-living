/**
 * @fileoverview Shared child-process suite runner and parallel worker pool for
 * `scripts/run-unit-tests.js` and `scripts/run-integration-tests.js`.
 *
 * Each suite runs in its own Node process with piped stdout/stderr buffered
 * until completion so concurrent workers never interleave output.
 */

const path = require("path");
const { spawn } = require("child_process");

const DEFAULT_KILL_GRACE_MS = 5000;
const SIGKILL_SETTLE_GRACE_MS = 100;

/**
 * Formats a millisecond timeout limit as a concise seconds string (e.g. "120s", "1.5s").
 *
 * @param {number} timeoutMs
 * @returns {string}
 */
function formatTimeoutSeconds(timeoutMs) {
  const secs = timeoutMs / 1000;
  if (Number.isInteger(secs)) return `${secs}s`;
  return `${Number(secs.toFixed(2))}s`;
}

/**
 * Parses an optional positive-integer timeout override in milliseconds from an
 * environment object. Returns `null` when unset or blank; throws on invalid values.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {string} envName
 * @returns {number | null}
 */
function parseTimeoutMs(env, envName) {
  if (!env || !Object.hasOwn(env, envName) || env[envName] === undefined) {
    return null;
  }
  const raw = env[envName];
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (!/^[1-9]\d*$/.test(trimmed)) {
    throw new Error(`Invalid ${envName} "${raw}": expected a positive integer in milliseconds.`);
  }
  return Number(trimmed);
}

/**
 * Sends a signal to the child's process group on POSIX when detached, falling
 * back to `child.kill(signal)` on non-POSIX platforms or non-ESRCH errors.
 *
 * @param {import("child_process").ChildProcess} child
 * @param {NodeJS.Signals} signal
 * @param {boolean} useProcessGroup
 */
function killProcessTree(child, signal, useProcessGroup) {
  if (useProcessGroup && child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch (err) {
      if (err && err.code === "ESRCH") {
        return;
      }
      // Fall back to direct child signaling when process-group signaling is unavailable.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Ignore ESRCH or already-exited child errors.
  }
}

/**
 * Formats a failed suite result identically across all runners.
 *
 * @param {{ file: string, status: number | null, signal: string | null, timedOut?: boolean, timeoutMs?: number | null }} res
 * @returns {string}
 */
function formatFailure(res) {
  if (res.timedOut) {
    const limit =
      typeof res.timeoutMs === "number" && Number.isFinite(res.timeoutMs) && res.timeoutMs > 0
        ? formatTimeoutSeconds(res.timeoutMs)
        : "configured limit";
    return `${res.file} (timed out after ${limit})`;
  }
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
 * When `timeoutMs` is positive, enforces a wall-clock deadline: signals the
 * child process group with `SIGTERM` (on POSIX via `detached: true`), waits
 * `killGraceMs`, then escalates to `SIGKILL`, destroys open stdio pipes if
 * needed, and settles with `ok: false`, `timedOut: true`, `timeoutMs`, and all
 * buffered output captured before termination.
 *
 * @param {string} file - Suite file name (resolved under `options.scriptsDir` if provided).
 * @param {object} [options]
 * @param {string} [options.scriptsDir] - Base directory containing `file`.
 * @param {string} [options.cwd] - Working directory for the child process.
 * @param {NodeJS.ProcessEnv} [options.env] - Environment variables for the child process.
 * @param {string} [options.execPath] - Node binary path (defaults to `process.execPath`).
 * @param {number | null} [options.timeoutMs] - Optional wall-clock timeout in milliseconds.
 * @param {number} [options.killGraceMs=5000] - Grace period in ms between SIGTERM and SIGKILL.
 * @returns {Promise<{ file: string, status: number | null, signal: string | null, durationMs: number, stdout: string, stderr: string, ok: boolean, timedOut: boolean, timeoutMs: number | null }>}
 */
function runSuite(file, options = {}) {
  const {
    scriptsDir,
    cwd = process.cwd(),
    env = process.env,
    execPath = process.execPath,
    timeoutMs,
    killGraceMs = DEFAULT_KILL_GRACE_MS
  } = options;
  const scriptPath = scriptsDir ? path.join(scriptsDir, file) : file;
  const hasTimeout = typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0;
  const effectiveTimeoutMs = hasTimeout ? timeoutMs : null;
  const effectiveKillGraceMs =
    typeof killGraceMs === "number" && Number.isFinite(killGraceMs) && killGraceMs >= 0
      ? killGraceMs
      : DEFAULT_KILL_GRACE_MS;
  const useProcessGroup = process.platform !== "win32";

  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let timeoutTimer = null;
    let killTimer = null;
    let settleTimer = null;

    const clearTimers = () => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      if (settleTimer) {
        clearTimeout(settleTimer);
        settleTimer = null;
      }
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimers();
      resolve(result);
    };

    const startTime = Date.now();
    const child = spawn(execPath, [scriptPath], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env,
      detached: useProcessGroup
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    if (hasTimeout) {
      timeoutTimer = setTimeout(() => {
        timeoutTimer = null;
        if (settled) return;
        timedOut = true;
        killProcessTree(child, "SIGTERM", useProcessGroup);

        killTimer = setTimeout(() => {
          killTimer = null;
          if (settled) return;
          killProcessTree(child, "SIGKILL", useProcessGroup);
          if (child.stdout && !child.stdout.destroyed) {
            child.stdout.destroy();
          }
          if (child.stderr && !child.stderr.destroyed) {
            child.stderr.destroy();
          }
          settleTimer = setTimeout(() => {
            settleTimer = null;
            const durationMs = Date.now() - startTime;
            finish({
              file,
              status: null,
              signal: "SIGKILL",
              durationMs,
              stdout,
              stderr,
              ok: false,
              timedOut: true,
              timeoutMs: effectiveTimeoutMs
            });
          }, SIGKILL_SETTLE_GRACE_MS);
          if (typeof settleTimer.unref === "function") settleTimer.unref();
        }, effectiveKillGraceMs);
        if (typeof killTimer.unref === "function") killTimer.unref();
      }, effectiveTimeoutMs);
      if (typeof timeoutTimer.unref === "function") timeoutTimer.unref();
    }

    child.on("close", (status, signal) => {
      const durationMs = Date.now() - startTime;
      finish({
        file,
        status,
        signal,
        durationMs,
        stdout,
        stderr,
        ok: !timedOut && status === 0 && !signal,
        timedOut,
        timeoutMs: effectiveTimeoutMs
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
        ok: false,
        timedOut: false,
        timeoutMs: effectiveTimeoutMs
      });
    });
  });
}

/**
 * Runs a list of test suites across a bounded worker pool, flushing each
 * suite's buffered output atomically on completion (or immediately on timeout)
 * and collecting formatted failure descriptions.
 *
 * @param {object} options
 * @param {string[]} options.suites - Ordered list of suite file names.
 * @param {number} [options.maxWorkers=1] - Maximum concurrent child processes.
 * @param {string} [options.scriptsDir] - Base directory containing suite files.
 * @param {string} [options.cwd] - Working directory for child processes.
 * @param {NodeJS.ProcessEnv} [options.env] - Default environment for suites.
 * @param {(file: string) => NodeJS.ProcessEnv} [options.envFor] - Per-suite env selector.
 * @param {string} [options.execPath] - Optional Node binary override.
 * @param {number | null} [options.timeoutMs] - Default per-suite wall-clock timeout in ms.
 * @param {(file: string) => number | null | undefined} [options.timeoutFor] - Per-suite timeout selector.
 * @param {number} [options.killGraceMs] - Grace period in ms between SIGTERM and SIGKILL.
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
    timeoutMs,
    timeoutFor,
    killGraceMs,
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
      const suiteTimeoutMs = typeof timeoutFor === "function" ? timeoutFor(file) : timeoutMs;
      const res = await runSuite(file, {
        scriptsDir,
        cwd,
        env: envFor ? envFor(file) : env,
        execPath,
        timeoutMs: suiteTimeoutMs,
        killGraceMs
      });
      results.push(res);

      stdout.write(`${formatHeader(res)}\n`);
      if (res.stdout) stdout.write(res.stdout);
      if (res.stderr) stderr.write(res.stderr);
      if (!res.stdout.endsWith("\n") && !res.stderr.endsWith("\n")) {
        stdout.write("\n");
      }
      if (res.timedOut) {
        const prefix = res.stderr && !res.stderr.endsWith("\n") ? "\n" : "";
        stderr.write(`${prefix}[watchdog] ${formatFailure(res)}\n`);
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
  DEFAULT_KILL_GRACE_MS,
  parseTimeoutMs,
  runSuite,
  runSuitePool,
  formatFailure,
  defaultFormatHeader
};
