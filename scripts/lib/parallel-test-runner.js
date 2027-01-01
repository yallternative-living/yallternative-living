/**
 * @fileoverview Shared child-process suite runner and parallel worker pool for
 * `scripts/run-unit-tests.js` and `scripts/run-integration-tests.js`.
 *
 * Each suite runs in its own Node process with piped stdout/stderr buffered
 * until completion so concurrent workers never interleave output.
 */

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { sanitizeAnnotationText, formatWorkflowError } = require("./gh-annotations.js");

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
 * Returns true when running inside GitHub Actions (`GITHUB_ACTIONS === "true"`).
 *
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {boolean}
 */
function isGitHubActionsEnv(env = process.env) {
  return Boolean(env && env.GITHUB_ACTIONS === "true");
}

/**
 * Extracts a concise, sanitized single-line excerpt from a failed suite's
 * stderr (preferred) or trailing stdout.
 *
 * @param {{ file: string, status: number | null, signal: string | null, timedOut?: boolean, timeoutMs?: number | null, stdout?: string, stderr?: string }} res
 * @param {number} [maxLen=300]
 * @returns {string}
 */
function extractFailureExcerpt(res, maxLen = 300) {
  const stripAnsi = (text) =>
    // eslint-disable-next-line no-control-regex
    String(text || "").replace(/\x1b\[[0-9;]*m/g, "");
  const stderrLines = stripAnsi(res.stderr)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const stdoutLines = stripAnsi(res.stdout)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const chosen = stderrLines.length ? stderrLines.slice(-6) : stdoutLines.slice(-6);
  if (!chosen.length) {
    return sanitizeAnnotationText(formatFailure(res), maxLen);
  }
  return sanitizeAnnotationText(chosen.join(" | "), maxLen);
}

/**
 * Resolves a repository-relative annotation file path (`scripts/<file>`).
 *
 * @param {string} file
 * @param {string} [scriptsDir]
 * @param {string} [cwd]
 * @returns {string}
 */
function resolveSuiteAnnotationFile(file, scriptsDir, cwd) {
  const normalized = String(file || "").replace(/\\/g, "/");
  if (scriptsDir && cwd) {
    const rel = path.relative(cwd, path.join(scriptsDir, normalized));
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      return rel.split(path.sep).join("/");
    }
  }
  if (normalized.includes("/") && !normalized.startsWith("/")) {
    return normalized;
  }
  return `scripts/${path.basename(normalized)}`;
}

/**
 * Writes a completed suite's buffered output. In GitHub Actions mode, passing
 * suites are wrapped in `::group::`/`::endgroup::` while failing suites stay
 * unfolded and emit a sanitized `::error` workflow annotation. Local output is
 * unchanged.
 *
 * @param {object} res
 * @param {object} [options]
 * @param {(res: object) => string} [options.formatHeader]
 * @param {{ write: (chunk: string) => void }} [options.stdout]
 * @param {{ write: (chunk: string) => void }} [options.stderr]
 * @param {boolean} [options.githubActions]
 * @param {string} [options.scriptsDir]
 * @param {string} [options.cwd]
 */
function writeSuiteResult(res, options = {}) {
  const {
    formatHeader = defaultFormatHeader,
    stdout = process.stdout,
    stderr = process.stderr,
    githubActions = false,
    scriptsDir,
    cwd
  } = options;

  if (githubActions && res.ok) {
    const groupTitle = sanitizeAnnotationText(
      `${res.file} (${(res.durationMs / 1000).toFixed(2)}s)`
    );
    stdout.write(`::group::${groupTitle}\n`);
  }

  stdout.write(`${formatHeader(res)}\n`);
  if (res.stdout) stdout.write(res.stdout);
  if (res.stderr) stderr.write(res.stderr);
  if (!String(res.stdout || "").endsWith("\n") && !String(res.stderr || "").endsWith("\n")) {
    stdout.write("\n");
  }
  if (res.timedOut) {
    const prefix = res.stderr && !res.stderr.endsWith("\n") ? "\n" : "";
    stderr.write(`${prefix}[watchdog] ${formatFailure(res)}\n`);
  }

  if (githubActions) {
    if (res.ok) {
      stdout.write("::endgroup::\n");
    } else {
      const reason = formatFailure(res);
      const excerpt = extractFailureExcerpt(res);
      const message = excerpt && excerpt !== reason ? `${reason} — ${excerpt}` : reason;
      const annotationFile = resolveSuiteAnnotationFile(res.file, scriptsDir, cwd);
      stdout.write(`${formatWorkflowError(reason, message, { file: annotationFile })}\n`);
    }
  }
}

/**
 * Prints a compact recap of failing suites and their sanitized excerpts at the
 * end of a runner's output so `gh run view --log-failed` surfaces failures even
 * after long passing logs.
 *
 * @param {object[]} results
 * @param {{ stdout?: { write: (chunk: string) => void }, maxExcerptLen?: number }} [options]
 * @returns {boolean} True when at least one failing excerpt was written.
 */
function writeFailureExcerpts(results, options = {}) {
  const { stdout = process.stdout, maxExcerptLen = 240 } = options;
  const failed = (Array.isArray(results) ? results : []).filter((r) => r && !r.ok);
  if (!failed.length) return false;
  stdout.write("\nFailure excerpts:\n");
  for (const res of failed) {
    stdout.write(`  ✗ ${formatFailure(res)}\n`);
    const excerpt = extractFailureExcerpt(res, maxExcerptLen);
    if (excerpt) {
      stdout.write(`    ${excerpt}\n`);
    }
  }
  return true;
}

/**
 * Escapes text for inclusion in a GitHub-flavored Markdown table cell.
 *
 * @param {string} text
 * @returns {string}
 */
function escapeMarkdownCell(text) {
  return String(text == null ? "" : text)
    .replace(/[\r\n]+/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

/**
 * Appends a Markdown status and duration table to `GITHUB_STEP_SUMMARY` (when
 * set). Lists failed suites first, then passing suites sorted by duration
 * descending. Write errors are ignored so summary failures never mask test
 * results.
 *
 * @param {object[]} results
 * @param {object} [options]
 * @param {string} [options.title="Test suites"]
 * @param {string} [options.summaryPath]
 * @returns {boolean} True when a summary table was appended.
 */
function appendStepSummary(results, options = {}) {
  const summaryPath = Object.hasOwn(options, "summaryPath")
    ? options.summaryPath
    : process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath || typeof summaryPath !== "string" || !summaryPath.trim()) {
    return false;
  }

  const list = Array.isArray(results) ? results.slice() : [];
  list.sort((a, b) => {
    if (Boolean(a.ok) !== Boolean(b.ok)) return a.ok ? 1 : -1;
    const durDiff = (b.durationMs || 0) - (a.durationMs || 0);
    if (durDiff !== 0) return durDiff;
    return String(a.file || "").localeCompare(String(b.file || ""));
  });

  const passedCount = list.filter((r) => r && r.ok).length;
  const failedCount = list.length - passedCount;
  const heading = options.title || "Test suites";
  const lines = [
    `### ${escapeMarkdownCell(heading)}`,
    "",
    `Passed: **${passedCount}/${list.length}**${failedCount ? ` (${failedCount} failed)` : ""}`,
    "",
    "| Status | Suite | Duration | Details |",
    "| --- | --- | ---: | --- |"
  ];

  for (const res of list) {
    const status = res.ok ? "Pass" : "Fail";
    const suite = `\`${escapeMarkdownCell(res.file)}\``;
    const secs = `${((res.durationMs || 0) / 1000).toFixed(2)}s`;
    const details = res.ok
      ? "—"
      : escapeMarkdownCell(extractFailureExcerpt(res, 180) || formatFailure(res));
    lines.push(`| ${status} | ${suite} | ${secs} | ${details} |`);
  }

  try {
    fs.appendFileSync(summaryPath, lines.join("\n") + "\n\n", "utf8");
    return true;
  } catch {
    return false;
  }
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
    stderr = process.stderr,
    githubActions
  } = options;

  const isCiActions = typeof githubActions === "boolean" ? githubActions : isGitHubActionsEnv(env);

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

      writeSuiteResult(res, {
        formatHeader,
        stdout,
        stderr,
        githubActions: isCiActions,
        scriptsDir,
        cwd
      });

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
  defaultFormatHeader,
  isGitHubActionsEnv,
  extractFailureExcerpt,
  writeSuiteResult,
  writeFailureExcerpts,
  appendStepSummary
};
