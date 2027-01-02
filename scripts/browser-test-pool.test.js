/**
 * @fileoverview Node unit tests for scripts/lib/browser-test-pool.js.
 *
 * Covers concurrency resolution (including CI="false"/"0", invalid overrides,
 * and max caps), bounded worker pool execution (result ordering, workerIndex,
 * empty inputs, and stopOnError in-flight cleanup), AsyncLocalStorage buffered
 * suite reporting (ordered emitReport, log, and fatal rethrow), and direct
 * check runner formatting.
 *
 * Run: node scripts/browser-test-pool.test.js
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");
const {
  resolvePoolConcurrency,
  runWorkerPool,
  createCheckRunner,
  createBufferedSuiteReporter
} = require("./lib/browser-test-pool.js");
const {
  createBrowserErrorCollector,
  wrapBrowserWithErrorCollector
} = require("./lib/browser-error-collector.js");
const {
  formatWorkflowError,
  extractWorkflowErrorFromLog,
  sanitizeAnnotationFile
} = require("./lib/gh-annotations.js");
const {
  writeSuiteResult,
  writeFailureExcerpts,
  appendStepSummary
} = require("./lib/parallel-test-runner.js");
const { parseSuiteDurations } = require("./integration-shards.js");
const { envFor } = require("./run-integration-tests.js");
const {
  isTransientExecutionContextError,
  withTransientEvalRetry
} = require("./lib/cms-editor-mobile-usability-helpers.js");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const runner = createCheckRunner("browser-test-pool.test.js");
const { check } = runner;

async function test(name, fn) {
  try {
    await fn();
    check(name, true);
  } catch (err) {
    check(name, false, err && err.message ? err.message : String(err));
  }
}

async function run() {
  console.log("--- resolvePoolConcurrency ---");

  await test("uses localDefault when CI is unset and no override is set", () => {
    assert.strictEqual(resolvePoolConcurrency({ env: {} }), 3);
    assert.strictEqual(resolvePoolConcurrency({ env: {}, localDefault: 5 }), 5);
  });

  await test("uses ciDefault when CI is truthy", () => {
    assert.strictEqual(resolvePoolConcurrency({ env: { CI: "true" } }), 2);
    assert.strictEqual(resolvePoolConcurrency({ env: { CI: "1" }, ciDefault: 4 }), 4);
  });

  await test('treats CI="false" and CI="0" as non-CI', () => {
    assert.strictEqual(resolvePoolConcurrency({ env: { CI: "false" } }), 3);
    assert.strictEqual(resolvePoolConcurrency({ env: { CI: "0" } }), 3);
    assert.strictEqual(resolvePoolConcurrency({ env: { CI: "" } }), 3);
  });

  await test("honors valid positive integer INTEGRATION_POOL_CONCURRENCY overrides", () => {
    assert.strictEqual(
      resolvePoolConcurrency({ env: { CI: "true", INTEGRATION_POOL_CONCURRENCY: "4" } }),
      4
    );
    assert.strictEqual(resolvePoolConcurrency({ env: { INTEGRATION_POOL_CONCURRENCY: " 1 " } }), 1);
  });

  await test("falls back to defaults on invalid overrides", () => {
    for (const bad of ["", "0", "-2", "1.5", "abc", "NaN", "Infinity"]) {
      assert.strictEqual(
        resolvePoolConcurrency({ env: { INTEGRATION_POOL_CONCURRENCY: bad } }),
        3,
        `expected local default for ${JSON.stringify(bad)}`
      );
      assert.strictEqual(
        resolvePoolConcurrency({ env: { CI: "true", INTEGRATION_POOL_CONCURRENCY: bad } }),
        2,
        `expected CI default for ${JSON.stringify(bad)}`
      );
    }
  });

  await test("applies max cap to both defaults and overrides", () => {
    assert.strictEqual(resolvePoolConcurrency({ env: {}, max: 2 }), 2);
    assert.strictEqual(
      resolvePoolConcurrency({ env: { INTEGRATION_POOL_CONCURRENCY: "6" }, max: 2 }),
      2
    );
    assert.strictEqual(
      resolvePoolConcurrency({ env: { INTEGRATION_POOL_CONCURRENCY: "1" }, max: 2 }),
      1
    );
  });

  console.log("\n--- runWorkerPool ---");

  await test("returns empty array without invoking callback for empty items", async () => {
    let calls = 0;
    const out = await runWorkerPool([], 3, async () => {
      calls++;
    });
    assert.deepStrictEqual(out, []);
    assert.strictEqual(calls, 0);
  });

  await test("preserves input order, bounds concurrency, and passes workerIndex", async () => {
    const items = [40, 10, 30, 5, 20];
    let active = 0;
    let peakActive = 0;
    const seenWorkerIndices = new Set();

    const results = await runWorkerPool(items, 2, async (ms, index, workerIndex) => {
      active++;
      peakActive = Math.max(peakActive, active);
      seenWorkerIndices.add(workerIndex);
      try {
        await delay(ms);
        return { index, ms };
      } finally {
        active--;
      }
    });

    assert.strictEqual(peakActive, 2);
    assert.deepStrictEqual(Array.from(seenWorkerIndices).sort(), [0, 1]);
    assert.deepStrictEqual(
      results,
      items.map((ms, index) => ({ index, ms }))
    );
  });

  await test("stopOnError stops scheduling new items and waits for in-flight finally blocks", async () => {
    const started = [];
    const cleanedUp = [];
    const boom = new Error("worker boom");

    let caught = null;
    try {
      await runWorkerPool(
        [0, 1, 2, 3, 4],
        2,
        async (item) => {
          started.push(item);
          try {
            if (item === 0) {
              await delay(10);
              throw boom;
            }
            if (item === 1) {
              await delay(50);
              return "ok-1";
            }
            return `ok-${item}`;
          } finally {
            cleanedUp.push(item);
          }
        },
        { stopOnError: true }
      );
    } catch (err) {
      caught = err;
    }

    assert.strictEqual(caught, boom);
    assert.deepStrictEqual(started.slice().sort(), [0, 1]);
    assert.deepStrictEqual(cleanedUp.slice().sort(), [0, 1]);
  });

  await test("stopOnError: false finishes remaining items before rethrowing first error", async () => {
    const finished = [];
    const errA = new Error("err-a");
    const errB = new Error("err-b");

    let caught = null;
    try {
      await runWorkerPool(
        [0, 1, 2],
        2,
        async (item) => {
          if (item === 0) {
            await delay(10);
            finished.push(0);
            throw errA;
          }
          if (item === 1) {
            await delay(30);
            finished.push(1);
            throw errB;
          }
          await delay(5);
          finished.push(2);
          return "done";
        },
        { stopOnError: false }
      );
    } catch (err) {
      caught = err;
    }

    assert.strictEqual(caught, errA);
    assert.deepStrictEqual(finished.slice().sort(), [0, 1, 2]);
  });

  console.log("\n--- createBufferedSuiteReporter ---");

  await test("runSlottedPool returns empty Map for empty task list", async () => {
    const rep = createBufferedSuiteReporter({ stdout: () => {}, stderr: () => {} });
    const results = await rep.runSlottedPool([], 2);
    assert.ok(results instanceof Map);
    assert.strictEqual(results.size, 0);
  });

  await test("buffers logs and checks per slot and replays in deterministic emitReport order", async () => {
    const out = [];
    const err = [];
    const rep = createBufferedSuiteReporter({
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line)
    });

    const results = await rep.runSlottedPool(
      [
        {
          slot: "slow",
          fn: async () => {
            rep.log("slow-header");
            await delay(35);
            rep.check("slow passed", true);
          }
        },
        {
          slot: "fast",
          fn: async () => {
            rep.log("fast-header");
            await delay(5);
            rep.check("fast failed", false, "mismatch");
          }
        }
      ],
      2
    );

    assert.strictEqual(out.length, 0);
    assert.strictEqual(err.length, 0);

    rep.emitReport(results.get("slow"));
    rep.emitReport(results.get("fast"));
    rep.emitReport(null);

    assert.deepStrictEqual(out, ["slow-header", "  ✓ slow passed", "fast-header"]);
    assert.deepStrictEqual(err, ["  ✗ fast failed -- mismatch"]);
    assert.strictEqual(rep.passed, 1);
    assert.strictEqual(rep.failed, 1);
    assert.deepStrictEqual(rep.errors, ["  ✗ fast failed -- mismatch"]);

    rep.reset();
    assert.strictEqual(rep.passed, 0);
    assert.strictEqual(rep.failed, 0);
    assert.deepStrictEqual(rep.errors, []);
  });

  await test("emitReport flushes buffered logs before rethrowing fatal task error", async () => {
    const out = [];
    const err = [];
    const rep = createBufferedSuiteReporter({
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line)
    });
    const fatalErr = new Error("crash inside task");

    const results = await rep.runSlottedPool(
      [
        {
          slot: "boom",
          fn: async () => {
            rep.log("before-crash");
            rep.check("partial check", true);
            throw fatalErr;
          }
        }
      ],
      1
    );

    let caught = null;
    try {
      rep.emitReport(results.get("boom"));
    } catch (e) {
      caught = e;
    }

    assert.strictEqual(caught, fatalErr);
    assert.deepStrictEqual(out, ["before-crash", "  ✓ partial check"]);
    assert.strictEqual(rep.passed, 1);
    assert.strictEqual(rep.failed, 0);
  });

  await test("direct log and check outside runSlottedPool write immediately", () => {
    const out = [];
    const err = [];
    const rep = createBufferedSuiteReporter({
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line)
    });

    rep.log("direct-line");
    rep.check("direct pass", true);
    rep.check("direct fail", false, "reason");

    assert.deepStrictEqual(out, ["direct-line", "  ✓ direct pass"]);
    assert.deepStrictEqual(err, ["  ✗ direct fail -- reason"]);
    assert.strictEqual(rep.passed, 1);
    assert.strictEqual(rep.failed, 1);
  });

  console.log("\n--- createCheckRunner ---");

  await test("formats check lines, handles failOnZero, and invokes onFail hook", () => {
    const out = [];
    const err = [];
    const exits = [];
    const zeroRunner = createCheckRunner("zero-suite", {
      stdout: (l) => out.push(l),
      stderr: (l) => err.push(l),
      exit: (code) => exits.push(code)
    });
    assert.strictEqual(zeroRunner.finish(), false);
    assert.deepStrictEqual(exits, [1]);
    assert.ok(err.some((l) => l.includes("No assertions ran")));

    const out2 = [];
    const err2 = [];
    const exits2 = [];
    let onFailPayload = null;
    const failRunner = createCheckRunner("fail-suite", {
      stdout: (l) => out2.push(l),
      stderr: (l) => err2.push(l),
      exit: (code) => exits2.push(code)
    });
    failRunner.check("first ok", true);
    failRunner.check("second bad", false, "bad detail");
    const ok = failRunner.finish({
      onFail: (summary) => {
        onFailPayload = summary;
      }
    });
    assert.strictEqual(ok, false);
    assert.deepStrictEqual(exits2, [1]);
    assert.deepStrictEqual(onFailPayload, {
      passed: 1,
      failed: 1,
      errors: ["  ✗ second bad -- bad detail"]
    });
    assert.ok(out2.includes("fail-suite: 1 passed, 1 failed"));
    assert.ok(err2.includes("  ✗ second bad -- bad detail"));
  });

  await test("createCheckRunner records unconsumed collector errors before finish() and consumes them", async () => {
    const out = [];
    const err = [];
    const exits = [];
    const closeExitCodes = [];
    const fakePage = new EventEmitter();
    fakePage.url = () => "http://127.0.0.1:8080/shop.html";
    const fakeBrowser = wrapBrowserWithErrorCollector(
      {
        async newPage() {
          return fakePage;
        },
        async close() {}
      },
      {
        stderr: () => {},
        setExitCode: (code) => closeExitCodes.push(code)
      }
    );

    const checkRunner = createCheckRunner("collector-suite", {
      stdout: (l) => out.push(l),
      stderr: (l) => err.push(l),
      exit: (code) => exits.push(code),
      browser: fakeBrowser
    });

    await fakeBrowser.newPage();
    checkRunner.check("dom rendered", true);
    fakePage.emit("pageerror", new Error("boom in pooled page"));
    fakePage.emit("requestfailed", {
      url: () => "http://127.0.0.1:8080/assets/js/main.js",
      failure: () => ({ errorText: "net::ERR_FAILED" })
    });

    const ok = checkRunner.finish();
    assert.strictEqual(ok, false);
    assert.deepStrictEqual(exits, [1]);
    assert.strictEqual(checkRunner.passed, 1);
    assert.strictEqual(checkRunner.failed, 2);
    assert.ok(err.some((l) => l.includes("boom in pooled page")));
    assert.ok(err.some((l) => l.includes("/assets/js/main.js")));

    // Errors were consumed by finish(), so closing the browser does not double-fail
    await fakeBrowser.close();
    assert.deepStrictEqual(closeExitCodes, []);
  });

  await test("createBufferedSuiteReporter recordBrowserErrors reports unconsumed errors cleanly", () => {
    const out = [];
    const err = [];
    const collector = createBrowserErrorCollector();
    const fakePage = new EventEmitter();
    fakePage.url = () => "http://127.0.0.1:8080/cart.html";
    collector.attachPage(fakePage);

    const rep = createBufferedSuiteReporter({
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      errorCollector: collector
    });

    rep.check("drawer visible", true);
    fakePage.emit("pageerror", new Error("uncaught drawer crash"));
    fakePage.emit("requestfailed", {
      url: () => "http://127.0.0.1:8080/assets/css/cart.css",
      failure: () => ({ errorText: "net::ERR_FAILED" })
    });

    const recorded = rep.recordBrowserErrors();
    assert.strictEqual(recorded.length, 2);
    assert.strictEqual(rep.passed, 1);
    assert.strictEqual(rep.failed, 2);
    assert.strictEqual(collector.getErrors().length, 0);
    assert.ok(err.some((l) => l.includes("uncaught drawer crash")));
    assert.ok(err.some((l) => l.includes("/assets/css/cart.css")));
  });

  console.log("\n--- CI annotations, grouping, failure excerpts, and step summaries ---");

  await test("gh-annotations formats and parses sanitized file= property", () => {
    assert.strictEqual(
      sanitizeAnnotationFile("./scripts\\bad:file,name%\n.js"),
      "scripts/badfilename .js"
    );
    const line = formatWorkflowError("Suite failed", "boom\n::endgroup::", {
      file: "scripts/sample.browser.test.js"
    });
    assert.strictEqual(
      line,
      "::error file=scripts/sample.browser.test.js,title=Suite failed::boom : endgroup:"
    );
    assert.deepStrictEqual(extractWorkflowErrorFromLog(`prefix\n${line}\nsuffix`), {
      file: "scripts/sample.browser.test.js",
      title: "Suite failed",
      message: "boom : endgroup:"
    });
  });

  await test("writeSuiteResult wraps passing suites in ::group::/::endgroup:: and keeps parseSuiteDurations intact", () => {
    let out = "";
    let err = "";
    writeSuiteResult(
      {
        file: "pass-suite.browser.test.js",
        ok: true,
        status: 0,
        signal: null,
        durationMs: 12340,
        stdout: "all good\n",
        stderr: ""
      },
      {
        githubActions: true,
        stdout: { write: (s) => (out += s) },
        stderr: { write: (s) => (err += s) }
      }
    );
    assert.ok(out.startsWith("::group::pass-suite.browser.test.js (12.34s)\n"));
    assert.ok(out.includes("--- pass-suite.browser.test.js (12.34s) ---\n"));
    assert.ok(out.endsWith("::endgroup::\n"));
    assert.strictEqual(err, "");
    assert.deepStrictEqual(parseSuiteDurations(out), { "pass-suite.browser.test.js": 12 });
  });

  await test("writeSuiteResult leaves failing suites unfolded and emits sanitized ::error annotation", () => {
    let out = "";
    let err = "";
    writeSuiteResult(
      {
        file: "fail-suite.browser.test.js",
        ok: false,
        status: 1,
        signal: null,
        durationMs: 4500,
        stdout: "step 1\n",
        stderr: "AssertionError: boom\n::set-output::injected\n"
      },
      {
        githubActions: true,
        scriptsDir: path.join(os.tmpdir(), "scripts"),
        cwd: os.tmpdir(),
        stdout: { write: (s) => (out += s) },
        stderr: { write: (s) => (err += s) }
      }
    );
    assert.ok(!out.includes("::group::"));
    assert.ok(!out.includes("::endgroup::"));
    assert.ok(err.includes("AssertionError: boom"));
    const extracted = extractWorkflowErrorFromLog(out);
    assert.ok(extracted);
    assert.strictEqual(extracted.file, "scripts/fail-suite.browser.test.js");
    assert.ok(extracted.title.includes("fail-suite.browser.test.js (exit 1)"));
    assert.ok(extracted.message.includes("AssertionError: boom"));
    assert.ok(!extracted.message.includes("::"));
  });

  await test("writeSuiteResult leaves local output unchanged when githubActions is false", () => {
    let out = "";
    writeSuiteResult(
      {
        file: "local-suite.test.js",
        ok: true,
        status: 0,
        signal: null,
        durationMs: 1500,
        stdout: "ok\n",
        stderr: ""
      },
      {
        githubActions: false,
        stdout: { write: (s) => (out += s) },
        stderr: { write: () => {} }
      }
    );
    assert.strictEqual(out, "--- local-suite.test.js (1.50s) ---\nok\n");
  });

  await test("writeFailureExcerpts and appendStepSummary sort failures first and ignore write errors", () => {
    const tmpSummary = path.join(os.tmpdir(), `yl-step-summary-${process.pid}-${Date.now()}.md`);
    try {
      const results = [
        { file: "fast-pass.js", ok: true, durationMs: 1200, stdout: "", stderr: "" },
        { file: "slow-pass.js", ok: true, durationMs: 8500, stdout: "", stderr: "" },
        {
          file: "broken.js",
          ok: false,
          status: 1,
          signal: null,
          durationMs: 3200,
          stdout: "",
          stderr: "bad | pipe\nline two"
        }
      ];
      let excerptOut = "";
      assert.strictEqual(
        writeFailureExcerpts(results, { stdout: { write: (s) => (excerptOut += s) } }),
        true
      );
      assert.ok(excerptOut.includes("broken.js (exit 1)"));
      assert.ok(excerptOut.includes("bad | pipe"));

      assert.strictEqual(
        appendStepSummary(results, { title: "Integration shard 1/8", summaryPath: tmpSummary }),
        true
      );
      const md = fs.readFileSync(tmpSummary, "utf8");
      const rows = md
        .split("\n")
        .filter((l) => l.startsWith("| Fail |") || l.startsWith("| Pass |"));
      assert.strictEqual(rows.length, 3);
      assert.ok(rows[0].includes("`broken.js`") && rows[0].includes("bad \\| pipe"));
      assert.ok(rows[1].includes("`slow-pass.js`"));
      assert.ok(rows[2].includes("`fast-pass.js`"));

      // Unwritable directory must return false without throwing
      assert.strictEqual(
        appendStepSummary(results, {
          summaryPath: path.join(tmpSummary, "nonexistent", "file.md")
        }),
        false
      );
    } finally {
      fs.rmSync(tmpSummary, { force: true });
    }
  });

  console.log("\n--- Integration runner CI concurrency & CMS waitForFunction timeouts ---");

  await test("envFor sets CI concurrency=1 for cms-editor-mobile-usability-editor.browser.test.js when unset", () => {
    const cmsEnv = envFor("cms-editor-mobile-usability-editor.browser.test.js", {
      env: { CI: "true" },
      isCi: true
    });
    assert.strictEqual(cmsEnv.INTEGRATION_POOL_CONCURRENCY, "1");
    assert.strictEqual(
      resolvePoolConcurrency({ env: cmsEnv, ciDefault: 1, localDefault: 2, max: 2 }),
      1
    );

    const overlaysEnv = envFor("cms-editor-mobile-usability-overlays.browser.test.js", {
      env: { CI: "true" },
      isCi: true
    });
    assert.strictEqual(overlaysEnv.INTEGRATION_POOL_CONCURRENCY, "1");
    assert.strictEqual(
      resolvePoolConcurrency({ env: overlaysEnv, ciDefault: 1, localDefault: 2, max: 2 }),
      1
    );

    const otherEnv = envFor("shop-grid-ux.browser.test.js", {
      env: { CI: "true" },
      isCi: true
    });
    assert.strictEqual(otherEnv.INTEGRATION_POOL_CONCURRENCY, "1");

    const localCmsEnv = envFor("cms-editor-mobile-usability-editor.browser.test.js", {
      env: {},
      isCi: false
    });
    assert.strictEqual(localCmsEnv.INTEGRATION_POOL_CONCURRENCY, "2");
    assert.strictEqual(
      resolvePoolConcurrency({ env: localCmsEnv, ciDefault: 1, localDefault: 2, max: 2 }),
      2
    );
  });

  await test("envFor preserves explicit INTEGRATION_POOL_CONCURRENCY overrides for all suites", () => {
    const forcedDoubleCms = envFor("cms-editor-mobile-usability-editor.browser.test.js", {
      env: { CI: "true", INTEGRATION_POOL_CONCURRENCY: "2" },
      isCi: true
    });
    assert.strictEqual(forcedDoubleCms.INTEGRATION_POOL_CONCURRENCY, "2");
    assert.strictEqual(
      resolvePoolConcurrency({ env: forcedDoubleCms, ciDefault: 1, localDefault: 2, max: 2 }),
      2
    );

    const forcedDouble = envFor("shop-grid-ux.browser.test.js", {
      env: { CI: "true", INTEGRATION_POOL_CONCURRENCY: "2" },
      isCi: true
    });
    assert.strictEqual(forcedDouble.INTEGRATION_POOL_CONCURRENCY, "2");
    assert.strictEqual(
      resolvePoolConcurrency({ env: forcedDouble, ciDefault: 1, localDefault: 2, max: 2 }),
      2
    );
  });

  await test("withTransientEvalRetry retries transient execution-context teardown up to 2 times", async () => {
    let attempts = 0;
    const result = await withTransientEvalRetry(
      async () => {
        attempts++;
        if (attempts === 1) {
          throw new Error("Execution context was destroyed, most likely because of a navigation.");
        }
        if (attempts === 2) {
          throw new Error(
            "Protocol error (Runtime.callFunctionOn): Cannot find context with specified id"
          );
        }
        return "settled";
      },
      { maxRetries: 2, retryDelayMs: 0 }
    );
    assert.strictEqual(result, "settled");
    assert.strictEqual(attempts, 3);
  });

  await test("withTransientEvalRetry rethrows after retry exhaustion", async () => {
    let attempts = 0;
    await assert.rejects(
      () =>
        withTransientEvalRetry(
          async () => {
            attempts++;
            throw new Error(`Execution context was destroyed (attempt ${attempts})`);
          },
          { maxRetries: 2, retryDelayMs: 0 }
        ),
      /Execution context was destroyed \(attempt 3\)/
    );
    assert.strictEqual(attempts, 3);
  });

  await test("withTransientEvalRetry immediately rethrows non-transient errors without retrying", async () => {
    const nonTransientErrors = [
      new assert.AssertionError({ message: "expected width >= 44" }),
      new Error("Waiting failed: 5000ms exceeded"),
      new Error("Protocol error (Runtime.evaluate): Target closed"),
      new Error(
        "Protocol error (Runtime.evaluate): Session closed. Most likely the page has been closed."
      )
    ];
    for (const err of nonTransientErrors) {
      assert.strictEqual(
        isTransientExecutionContextError(err),
        false,
        `should not classify "${err.message}" as transient`
      );
      let attempts = 0;
      await assert.rejects(
        () =>
          withTransientEvalRetry(
            async () => {
              attempts++;
              throw err;
            },
            { maxRetries: 2, retryDelayMs: 0 }
          ),
        (caught) => caught === err
      );
      assert.strictEqual(attempts, 1, `should not retry "${err.message}"`);
    }
  });

  await test("every page.waitForFunction call in cms-editor-mobile-usability-helpers.js sets an explicit timeout", () => {
    const helperPath = path.join(__dirname, "lib", "cms-editor-mobile-usability-helpers.js");
    const src = fs.readFileSync(helperPath, "utf8");
    const callToken = "page.waitForFunction(";
    const missingTimeouts = [];
    let callCount = 0;
    let searchFrom = 0;

    while (true) {
      const idx = src.indexOf(callToken, searchFrom);
      if (idx === -1) break;
      callCount++;
      const argsStart = idx + callToken.length;
      let depth = 1;
      let inSingle = false;
      let inDouble = false;
      let inTemplate = false;
      let inLineComment = false;
      let inBlockComment = false;
      let escaped = false;
      const topLevelArgs = [];
      let currentArgStart = argsStart;
      let i = argsStart;

      for (; i < src.length && depth > 0; i++) {
        const ch = src[i];
        const next = src[i + 1];
        if (inLineComment) {
          if (ch === "\n") inLineComment = false;
          continue;
        }
        if (inBlockComment) {
          if (ch === "*" && next === "/") {
            inBlockComment = false;
            i++;
          }
          continue;
        }
        if (inSingle || inDouble || inTemplate) {
          if (escaped) {
            escaped = false;
            continue;
          }
          if (ch === "\\") {
            escaped = true;
            continue;
          }
          if (inSingle && ch === "'") inSingle = false;
          else if (inDouble && ch === '"') inDouble = false;
          else if (inTemplate && ch === "`") inTemplate = false;
          continue;
        }
        if (ch === "/" && next === "/") {
          inLineComment = true;
          i++;
          continue;
        }
        if (ch === "/" && next === "*") {
          inBlockComment = true;
          i++;
          continue;
        }
        if (ch === "'") {
          inSingle = true;
          continue;
        }
        if (ch === '"') {
          inDouble = true;
          continue;
        }
        if (ch === "`") {
          inTemplate = true;
          continue;
        }
        if (ch === "(" || ch === "{" || ch === "[") {
          depth++;
        } else if (ch === ")" || ch === "}" || ch === "]") {
          depth--;
          if (depth === 0) {
            topLevelArgs.push(src.slice(currentArgStart, i).trim());
            break;
          }
        } else if (ch === "," && depth === 1) {
          topLevelArgs.push(src.slice(currentArgStart, i).trim());
          currentArgStart = i + 1;
        }
      }

      const lineNumber = src.slice(0, idx).split("\n").length;
      const optionsArg = topLevelArgs[1] || "";
      if (
        !/^\{[^}]*\btimeout(?:\s*:\s*(?:[1-9]\d*|[A-Za-z_$][\w$]*))?\s*(?:,|\})/.test(optionsArg)
      ) {
        missingTimeouts.push(`line ${lineNumber}`);
      }
      searchFrom = i + 1;
    }

    assert.ok(callCount >= 19, `expected at least 19 waitForFunction calls, found ${callCount}`);
    assert.deepStrictEqual(
      missingTimeouts,
      [],
      `page.waitForFunction missing explicit timeout at: ${missingTimeouts.join(", ")}`
    );
  });

  runner.finish();
}

run().catch((err) => {
  console.error("FATAL ERROR IN browser-test-pool.test.js:", err);
  process.exit(1);
});
