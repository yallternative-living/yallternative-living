/**
 * @fileoverview Shared worker-pool, concurrency-resolution, and buffered check
 * reporting utilities for browser test suites.
 */

const { AsyncLocalStorage } = require("async_hooks");
const { formatCollectedError } = require("./browser-error-collector.js");

function resolveErrorCollector(source) {
  if (!source || typeof source !== "object") return null;
  if (source.errorCollector && typeof source.errorCollector.consume === "function") {
    return source.errorCollector;
  }
  if (typeof source.consume === "function") {
    return source;
  }
  return null;
}

function drainCollectorErrors(source, recordFailure) {
  const collector = resolveErrorCollector(source);
  if (!collector) return [];
  const drained = collector.consume();
  if (!Array.isArray(drained) || drained.length === 0) {
    return [];
  }
  for (const entry of drained) {
    const label =
      entry && entry.type === "requestfailed"
        ? "no failed same-origin static asset request"
        : "no uncaught pageerror";
    const detail =
      typeof collector.formatError === "function"
        ? collector.formatError(entry)
        : formatCollectedError(entry);
    recordFailure(label, detail);
  }
  return drained;
}

function isCiEnvironment(env = process.env) {
  const ci = env && env.CI;
  return Boolean(ci && ci !== "false" && ci !== "0");
}

function resolvePoolConcurrency(options = {}) {
  const {
    env = process.env,
    envVar = "INTEGRATION_POOL_CONCURRENCY",
    ciDefault = 2,
    localDefault = 3,
    max
  } = options;

  const raw = env ? env[envVar] : undefined;
  const trimmed = raw !== undefined && raw !== null ? String(raw).trim() : "";
  const override = trimmed !== "" ? Number(trimmed) : NaN;
  const fallback = isCiEnvironment(env) ? ciDefault : localDefault;
  let concurrency = Number.isInteger(override) && override >= 1 ? override : fallback;

  if (Number.isInteger(max) && max >= 1) {
    concurrency = Math.min(max, concurrency);
  }

  return Math.max(1, concurrency);
}

async function runWorkerPool(items, concurrency, fn, options = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }

  const { stopOnError = false } = options;
  const normalizedConcurrency = Number.isInteger(concurrency) && concurrency >= 1 ? concurrency : 1;
  const workerCount = Math.min(normalizedConcurrency, items.length);
  const results = new Array(items.length);
  let nextIndex = 0;
  let hasError = false;
  let firstError = null;

  const worker = async (workerIndex) => {
    for (;;) {
      if (stopOnError && hasError) return;
      const index = nextIndex++;
      if (index >= items.length) return;
      try {
        results[index] = await fn(items[index], index, workerIndex);
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
        }
        if (stopOnError) return;
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, (_, workerIndex) => worker(workerIndex)));

  if (hasError) {
    throw firstError;
  }

  return results;
}

function createCheckRunner(suiteName, options = {}) {
  const {
    stdout = console.log,
    stderr = console.error,
    exit = process.exit,
    failOnZero = true,
    onFail
  } = options;

  let attachedCollector = resolveErrorCollector(options.errorCollector || options.browser);
  let passed = 0;
  let failed = 0;
  const errors = [];

  function check(desc, ok, extra = "") {
    if (ok) {
      passed++;
      stdout(`  ✓ ${desc}`);
    } else {
      failed++;
      const msg = `  ✗ ${desc}${extra ? " -- " + extra : ""}`;
      stderr(msg);
      errors.push(msg);
    }
  }

  function attachCollector(source) {
    attachedCollector = resolveErrorCollector(source);
    return attachedCollector;
  }

  function recordBrowserErrors(source = attachedCollector) {
    return drainCollectorErrors(source, (label, detail) => check(label, false, detail));
  }

  function getSummary() {
    return { passed, failed, errors: errors.slice() };
  }

  function finish(finishOptions = {}) {
    const effectiveFailOnZero =
      finishOptions.failOnZero !== undefined ? finishOptions.failOnZero : failOnZero;
    const effectiveOnFail = finishOptions.onFail !== undefined ? finishOptions.onFail : onFail;
    const collectorTarget =
      finishOptions.errorCollector || finishOptions.browser || attachedCollector;
    if (collectorTarget) {
      recordBrowserErrors(collectorTarget);
    }

    stdout("\n================================================================");
    stdout(`${suiteName}: ${passed} passed, ${failed} failed`);
    stdout("================================================================");
    if (effectiveFailOnZero && passed === 0 && failed === 0) {
      stderr("No assertions ran -- refusing to report a pass.");
      exit(1);
      return false;
    }
    if (failed > 0) {
      stderr("\nFAILURES:");
      errors.forEach((e) => stderr(e));
      if (typeof effectiveOnFail === "function") {
        effectiveOnFail({ passed, failed, errors: errors.slice() });
      }
      exit(1);
      return false;
    }
    return true;
  }

  return {
    check,
    finish,
    attachCollector,
    recordBrowserErrors,
    getSummary,
    get passed() {
      return passed;
    },
    get failed() {
      return failed;
    },
    errors
  };
}

function createBufferedSuiteReporter(options = {}) {
  const { stdout = console.log, stderr = console.error } = options;
  const reporterStore = new AsyncLocalStorage();

  let attachedCollector = resolveErrorCollector(options.errorCollector || options.browser);
  let passed = 0;
  let failed = 0;
  const errors = [];

  function createReporter() {
    const logs = [];
    let taskPassed = 0;
    let taskFailed = 0;
    const taskErrors = [];
    return {
      logs,
      errors: taskErrors,
      fatal: null,
      get passed() {
        return taskPassed;
      },
      get failed() {
        return taskFailed;
      },
      log(text) {
        logs.push({ level: "log", text });
      },
      record(desc, ok, extra = "") {
        if (ok) {
          taskPassed++;
          logs.push({ level: "log", text: `  ✓ ${desc}` });
        } else {
          taskFailed++;
          const msg = `  ✗ ${desc}${extra ? " -- " + extra : ""}`;
          logs.push({ level: "error", text: msg });
          taskErrors.push(msg);
        }
      }
    };
  }

  function emitReport(rep) {
    if (!rep) return;
    for (const entry of rep.logs) {
      if (entry.level === "error") stderr(entry.text);
      else stdout(entry.text);
    }
    passed += rep.passed;
    failed += rep.failed;
    errors.push(...rep.errors);
    if (rep.fatal) throw rep.fatal;
  }

  async function runSlottedPool(tasks, concurrency) {
    const results = new Map();
    if (!Array.isArray(tasks) || tasks.length === 0) {
      return results;
    }
    await runWorkerPool(tasks, concurrency, async (task) => {
      const rep = createReporter();
      await reporterStore.run(rep, async () => {
        try {
          await task.fn();
        } catch (err) {
          rep.fatal = err;
        }
      });
      results.set(task.slot, rep);
    });
    return results;
  }

  function log(text) {
    const rep = reporterStore.getStore();
    if (rep) rep.log(text);
    else stdout(text);
  }

  function check(desc, ok, extra = "") {
    const rep = reporterStore.getStore();
    if (rep) {
      rep.record(desc, ok, extra);
      return;
    }
    if (ok) {
      passed++;
      stdout(`  ✓ ${desc}`);
    } else {
      failed++;
      const msg = `  ✗ ${desc}${extra ? " -- " + extra : ""}`;
      stderr(msg);
      errors.push(msg);
    }
  }

  function attachCollector(source) {
    attachedCollector = resolveErrorCollector(source);
    return attachedCollector;
  }

  function recordBrowserErrors(source = attachedCollector) {
    return drainCollectorErrors(source, (label, detail) => check(label, false, detail));
  }

  function reset() {
    passed = 0;
    failed = 0;
    errors.length = 0;
  }

  function getSummary() {
    return { passed, failed, errors: errors.slice() };
  }

  return {
    createReporter,
    emitReport,
    runSlottedPool,
    log,
    check,
    attachCollector,
    recordBrowserErrors,
    reset,
    getSummary,
    get passed() {
      return passed;
    },
    get failed() {
      return failed;
    },
    errors
  };
}

module.exports = {
  isCiEnvironment,
  resolvePoolConcurrency,
  runWorkerPool,
  createCheckRunner,
  createBufferedSuiteReporter
};
