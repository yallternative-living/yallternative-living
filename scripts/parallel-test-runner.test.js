/**
 * @fileoverview Unit tests for scripts/lib/parallel-test-runner.js.
 *
 * Covers passing suites, non-zero exit codes, signal termination, spawn errors,
 * per-suite envFor overrides, maxWorkers concurrency bounds, trailing newline
 * flushing, and custom header formatting.
 *
 * Node-only: runs inside the unit pool (scripts/run-unit-tests.js).
 *
 * Run: node scripts/parallel-test-runner.test.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  runSuite,
  runSuitePool,
  formatFailure,
  parseTimeoutMs
} = require("./lib/parallel-test-runner.js");

let passed = 0;
let failed = 0;

function ok(cond, name, detail) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? ` -- ${detail}` : ""}`);
  }
}

function makeBufferStream() {
  let text = "";
  return {
    write(chunk) {
      text += String(chunk);
    },
    read() {
      return text;
    }
  };
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yl-parallel-runner-"));
process.on("exit", () => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function writeFixture(name, body) {
  fs.writeFileSync(path.join(tmpDir, name), body, "utf8");
  return name;
}

(async () => {
  console.log("--- runSuite: passing, failing, signal, spawn error ---");
  {
    const passFile = writeFixture(
      "pass.js",
      'process.stdout.write("hello stdout\\n"); process.stderr.write("hello stderr\\n");'
    );
    const res = await runSuite(passFile, { scriptsDir: tmpDir, cwd: tmpDir });
    ok(res.file === passFile, "preserves suite file name");
    ok(
      res.ok === true && res.status === 0 && res.signal === null,
      "passing suite resolves ok=true"
    );
    ok(res.stdout === "hello stdout\n", "buffers stdout", JSON.stringify(res.stdout));
    ok(res.stderr === "hello stderr\n", "buffers stderr", JSON.stringify(res.stderr));
    ok(
      typeof res.durationMs === "number" && res.durationMs >= 0,
      "records non-negative durationMs"
    );
  }

  {
    const failFile = writeFixture("fail.js", 'process.stderr.write("boom\\n"); process.exit(3);');
    const res = await runSuite(failFile, { scriptsDir: tmpDir, cwd: tmpDir });
    ok(
      res.ok === false && res.status === 3 && res.signal === null,
      "non-zero exit resolves ok=false"
    );
    ok(
      formatFailure(res) === "fail.js (exit 3)",
      "formats non-zero exit failure",
      formatFailure(res)
    );
  }

  {
    const sigFile = writeFixture("sig.js", 'process.kill(process.pid, "SIGTERM");');
    const res = await runSuite(sigFile, { scriptsDir: tmpDir, cwd: tmpDir });
    ok(
      res.ok === false && res.signal === "SIGTERM",
      "signal termination records signal",
      String(res.signal)
    );
    ok(
      formatFailure(res) === "sig.js (killed by SIGTERM)",
      "formats signal-terminated failure",
      formatFailure(res)
    );
  }

  {
    const missingExec = path.join(tmpDir, "nonexistent-node-binary");
    const res = await runSuite("pass.js", {
      scriptsDir: tmpDir,
      cwd: tmpDir,
      execPath: missingExec
    });
    ok(
      res.ok === false && res.status === 1 && res.signal === null,
      "spawn error resolves cleanly without rejecting"
    );
    ok(
      res.stderr.includes("ENOENT") || res.stderr.includes(missingExec),
      "spawn error captures error stack in stderr",
      res.stderr.trim()
    );
  }

  console.log("\n--- runSuitePool: per-suite envFor overrides ---");
  {
    const envA = writeFixture(
      "env-a.js",
      'process.stdout.write(`A=${process.env.TEST_SLOT || ""}\\n`);'
    );
    const envB = writeFixture(
      "env-b.js",
      'process.stdout.write(`B=${process.env.TEST_SLOT || ""}\\n`);'
    );
    const out = makeBufferStream();
    const err = makeBufferStream();
    const input = [envA, envB];
    const { results, failures } = await runSuitePool({
      suites: input,
      maxWorkers: 2,
      scriptsDir: tmpDir,
      cwd: tmpDir,
      envFor: (file) =>
        Object.assign({}, process.env, {
          TEST_SLOT: file === envA ? "alpha" : "beta"
        }),
      stdout: out,
      stderr: err
    });
    ok(input.length === 2, "does not mutate caller suites array");
    ok(failures.length === 0 && results.length === 2, "both envFor suites pass");
    const byFile = Object.fromEntries(results.map((r) => [r.file, r.stdout]));
    ok(byFile[envA] === "A=alpha\n", "env-a received alpha", JSON.stringify(byFile[envA]));
    ok(byFile[envB] === "B=beta\n", "env-b received beta", JSON.stringify(byFile[envB]));
  }

  console.log("\n--- runSuitePool: maxWorkers concurrency bounds ---");
  {
    const activeDir = path.join(tmpDir, "active");
    fs.mkdirSync(activeDir);
    const peakFile = path.join(tmpDir, "peak.log");
    const workerScript = (id) =>
      writeFixture(
        `worker-${id}.js`,
        `const fs = require("fs");
const path = require("path");
const marker = path.join(${JSON.stringify(activeDir)}, "w-${id}");
fs.writeFileSync(marker, "1");
const count = fs.readdirSync(${JSON.stringify(activeDir)}).length;
fs.appendFileSync(${JSON.stringify(peakFile)}, count + "\\n");
setTimeout(() => {
  fs.unlinkSync(marker);
  process.stdout.write("done-${id}\\n");
}, 350);`
      );

    const files = [1, 2, 3, 4, 5].map(workerScript);
    const out = makeBufferStream();
    const err = makeBufferStream();
    const { results, failures } = await runSuitePool({
      suites: files,
      maxWorkers: 2,
      scriptsDir: tmpDir,
      cwd: tmpDir,
      stdout: out,
      stderr: err
    });

    const counts = fs.readFileSync(peakFile, "utf8").trim().split("\n").map(Number);
    const peak = Math.max(...counts);
    ok(failures.length === 0 && results.length === 5, "all 5 bounded-worker suites complete");
    ok(peak <= 2, "never exceeds maxWorkers=2", `peak=${peak}`);
    ok(peak === 2, "runs multiple workers concurrently up to maxWorkers", `peak=${peak}`);
  }

  console.log("\n--- runSuitePool: trailing newline flushing and custom header ---");
  {
    const noNewline = writeFixture("no-nl.js", 'process.stdout.write("bare");');
    const withNewline = writeFixture("with-nl.js", 'process.stdout.write("terminated\\n");');
    const stderrNewline = writeFixture("err-nl.js", 'process.stderr.write("errline\\n");');
    const silent = writeFixture("silent.js", "");

    // Trailing newline added when neither stdout nor stderr ends with \n
    {
      const out = makeBufferStream();
      const err = makeBufferStream();
      await runSuitePool({
        suites: [noNewline],
        maxWorkers: 1,
        scriptsDir: tmpDir,
        cwd: tmpDir,
        githubActions: false,
        formatHeader: (res) => `=== ${res.file} ===`,
        stdout: out,
        stderr: err
      });
      ok(
        out.read() === "=== no-nl.js ===\nbare\n",
        "appends trailing newline when output lacks one and uses custom header",
        JSON.stringify(out.read())
      );
    }

    // No extra blank line when stdout already ends with \n
    {
      const out = makeBufferStream();
      const err = makeBufferStream();
      await runSuitePool({
        suites: [withNewline],
        maxWorkers: 1,
        scriptsDir: tmpDir,
        cwd: tmpDir,
        githubActions: false,
        formatHeader: (res) => `=== ${res.file} ===`,
        stdout: out,
        stderr: err
      });
      ok(
        out.read() === "=== with-nl.js ===\nterminated\n",
        "does not append extra newline when stdout already ends with newline",
        JSON.stringify(out.read())
      );
    }

    // No extra newline when stderr ends with \n
    {
      const out = makeBufferStream();
      const err = makeBufferStream();
      await runSuitePool({
        suites: [stderrNewline],
        maxWorkers: 1,
        scriptsDir: tmpDir,
        cwd: tmpDir,
        githubActions: false,
        formatHeader: (res) => `=== ${res.file} ===`,
        stdout: out,
        stderr: err
      });
      ok(
        out.read() === "=== err-nl.js ===\n" && err.read() === "errline\n",
        "does not append extra newline when stderr ends with newline",
        `out=${JSON.stringify(out.read())} err=${JSON.stringify(err.read())}`
      );
    }

    // Empty output gets trailing newline (matches original runners) and default header works
    {
      const out = makeBufferStream();
      const err = makeBufferStream();
      await runSuitePool({
        suites: [silent],
        maxWorkers: 1,
        scriptsDir: tmpDir,
        cwd: tmpDir,
        githubActions: false,
        stdout: out,
        stderr: err
      });
      ok(
        /^--- silent\.js \(\d+\.\d{2}s\) ---\n\n$/.test(out.read()),
        "default header format and empty-output newline guard match original runners",
        JSON.stringify(out.read())
      );
    }
  }

  console.log("\n--- runSuitePool: failure collection and empty queue ---");
  {
    const out = makeBufferStream();
    const err = makeBufferStream();
    const empty = await runSuitePool({
      suites: [],
      maxWorkers: 4,
      scriptsDir: tmpDir,
      cwd: tmpDir,
      stdout: out,
      stderr: err
    });
    ok(
      empty.results.length === 0 && empty.failures.length === 0 && out.read() === "",
      "empty suite list resolves to empty results and failures"
    );

    const mixed = await runSuitePool({
      suites: ["pass.js", "fail.js", "sig.js"],
      maxWorkers: 2,
      scriptsDir: tmpDir,
      cwd: tmpDir,
      stdout: out,
      stderr: err
    });
    ok(mixed.results.length === 3, "runs every suite even when one fails");
    ok(
      mixed.failures.includes("fail.js (exit 3)") &&
        mixed.failures.includes("sig.js (killed by SIGTERM)") &&
        mixed.failures.length === 2,
      "collects formatted exit and signal failures",
      JSON.stringify(mixed.failures)
    );
  }

  console.log("\n--- parseTimeoutMs and formatFailure: timeout formatting ---");
  {
    ok(parseTimeoutMs({}, "UNIT_SUITE_TIMEOUT_MS") === null, "unset timeout env returns null");
    ok(
      parseTimeoutMs({ UNIT_SUITE_TIMEOUT_MS: "   " }, "UNIT_SUITE_TIMEOUT_MS") === null,
      "blank timeout env returns null"
    );
    ok(
      parseTimeoutMs({ UNIT_SUITE_TIMEOUT_MS: "45000" }, "UNIT_SUITE_TIMEOUT_MS") === 45000,
      "parses positive integer timeout env"
    );
    for (const bad of ["0", "-100", "abc", "12.5"]) {
      let threw = false;
      try {
        parseTimeoutMs({ UNIT_SUITE_TIMEOUT_MS: bad }, "UNIT_SUITE_TIMEOUT_MS");
      } catch {
        threw = true;
      }
      ok(threw, `rejects invalid timeout env "${bad}"`);
    }

    ok(
      formatFailure({
        file: "hung.js",
        status: null,
        signal: "SIGTERM",
        timedOut: true,
        timeoutMs: 120000
      }) === "hung.js (timed out after 120s)",
      "formats integer-second timeout failure distinctly from signals"
    );
    ok(
      formatFailure({
        file: "hung.js",
        status: null,
        signal: "SIGKILL",
        timedOut: true,
        timeoutMs: 250
      }) === "hung.js (timed out after 0.25s)",
      "formats sub-second timeout failure cleanly"
    );
  }

  console.log("\n--- runSuite: passing suite under timeout ---");
  {
    const res = await runSuite("pass.js", {
      scriptsDir: tmpDir,
      cwd: tmpDir,
      timeoutMs: 5000,
      killGraceMs: 200
    });
    ok(
      res.ok === true && res.timedOut === false && res.timeoutMs === 5000,
      "passing suite under timeout resolves ok=true and timedOut=false",
      JSON.stringify({ ok: res.ok, timedOut: res.timedOut, timeoutMs: res.timeoutMs })
    );
  }

  console.log("\n--- runSuitePool: hung suite times out and flushes partial stdout/stderr ---");
  {
    const hungFile = writeFixture(
      "hung-partial.js",
      `process.stdout.write("partial stdout before hang\\n");
process.stderr.write("partial stderr before hang");
setInterval(() => {}, 10000);`
    );
    const out = makeBufferStream();
    const err = makeBufferStream();
    const startedAt = Date.now();
    const poolRes = await runSuitePool({
      suites: [hungFile, "pass.js"],
      maxWorkers: 1,
      scriptsDir: tmpDir,
      cwd: tmpDir,
      timeoutFor: (file) => (file === hungFile ? 250 : 5000),
      killGraceMs: 150,
      stdout: out,
      stderr: err
    });
    const elapsedMs = Date.now() - startedAt;
    const hungRes = poolRes.results.find((r) => r.file === hungFile);
    const passRes = poolRes.results.find((r) => r.file === "pass.js");
    ok(
      hungRes && hungRes.ok === false && hungRes.timedOut === true && hungRes.timeoutMs === 250,
      "hung suite resolves with ok=false, timedOut=true, and timeoutMs",
      JSON.stringify(hungRes)
    );
    ok(
      elapsedMs < 3000,
      "hung suite settles promptly within bounded timeout",
      `elapsedMs=${elapsedMs}`
    );
    ok(
      out.read().includes("--- hung-partial.js (") &&
        out.read().includes("partial stdout before hang\n"),
      "flushes suite banner and partial buffered stdout on timeout",
      JSON.stringify(out.read())
    );
    ok(
      err.read().includes("partial stderr before hang") &&
        err.read().includes("[watchdog] hung-partial.js (timed out after 0.25s)"),
      "flushes partial buffered stderr and watchdog notice on timeout",
      JSON.stringify(err.read())
    );
    ok(
      poolRes.failures.length === 1 &&
        poolRes.failures[0] === "hung-partial.js (timed out after 0.25s)",
      "records formatted timeout failure",
      JSON.stringify(poolRes.failures)
    );
    ok(
      passRes && passRes.ok === true && passRes.timedOut === false,
      "subsequent suites in the pool still execute and pass after a timeout"
    );
  }

  console.log("\n--- runSuite: SIGTERM escalation to SIGKILL with grandchild cleanup ---");
  {
    const grandchildPidFile = path.join(tmpDir, "grandchild.pid");
    const stubbornFile = writeFixture(
      "stubborn-grandchild.js",
      `const fs = require("fs");
const { spawn } = require("child_process");
process.on("SIGTERM", () => {
  process.stderr.write("ignored SIGTERM\\n");
});
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 10000);"], {
  stdio: "ignore"
});
fs.writeFileSync(${JSON.stringify(grandchildPidFile)}, String(child.pid), "utf8");
process.stdout.write("spawned grandchild\\n");
setInterval(() => {}, 10000);`
    );

    const res = await runSuite(stubbornFile, {
      scriptsDir: tmpDir,
      cwd: tmpDir,
      timeoutMs: 300,
      killGraceMs: 150
    });
    ok(
      res.ok === false && res.timedOut === true && res.timeoutMs === 300,
      "stubborn suite escalates to SIGKILL and resolves timedOut=true",
      JSON.stringify({ ok: res.ok, timedOut: res.timedOut, signal: res.signal })
    );
    ok(
      res.stdout.includes("spawned grandchild\n"),
      "preserves stdout captured before SIGKILL",
      JSON.stringify(res.stdout)
    );
    ok(
      res.stderr.includes("ignored SIGTERM\n"),
      "preserves stderr emitted during SIGTERM grace period",
      JSON.stringify(res.stderr)
    );

    if (process.platform !== "win32") {
      const grandchildPid = Number(fs.readFileSync(grandchildPidFile, "utf8").trim());
      ok(
        Number.isInteger(grandchildPid) && grandchildPid > 0,
        "recorded valid grandchild PID",
        String(grandchildPid)
      );
      let grandchildAlive = true;
      const deadline = Date.now() + 1000;
      while (Date.now() < deadline) {
        try {
          process.kill(grandchildPid, 0);
          await new Promise((r) => setTimeout(r, 25));
        } catch (err) {
          if (err && err.code === "ESRCH") {
            grandchildAlive = false;
            break;
          }
          break;
        }
      }
      if (grandchildAlive) {
        try {
          process.kill(grandchildPid, "SIGKILL");
        } catch {
          // Best-effort cleanup if assertion fails.
        }
      }
      ok(
        !grandchildAlive,
        "SIGKILL process-group teardown leaves no surviving grandchild process",
        `pid=${grandchildPid}`
      );
    }
  }

  console.log("\n--- runSuitePool: per-suite timeoutFor overrides ---");
  {
    const quickSlowFile = writeFixture(
      "quick-120ms.js",
      'setTimeout(() => { process.stdout.write("finished 120ms\\n"); }, 120);'
    );
    const overLimitFile = writeFixture(
      "over-limit.js",
      'process.stdout.write("about to hang\\n"); setInterval(() => {}, 10000);'
    );
    const out = makeBufferStream();
    const err = makeBufferStream();
    const poolRes = await runSuitePool({
      suites: [quickSlowFile, overLimitFile],
      maxWorkers: 2,
      scriptsDir: tmpDir,
      cwd: tmpDir,
      timeoutFor: (file) => (file === quickSlowFile ? 3000 : 200),
      killGraceMs: 100,
      stdout: out,
      stderr: err
    });
    const quickRes = poolRes.results.find((r) => r.file === quickSlowFile);
    const overRes = poolRes.results.find((r) => r.file === overLimitFile);
    ok(
      quickRes &&
        quickRes.ok === true &&
        quickRes.timedOut === false &&
        quickRes.timeoutMs === 3000,
      "timeoutFor allows generous deadline for quick-120ms.js",
      JSON.stringify(quickRes)
    );
    ok(
      overRes && overRes.ok === false && overRes.timedOut === true && overRes.timeoutMs === 200,
      "timeoutFor enforces tight deadline for over-limit.js",
      JSON.stringify(overRes)
    );
    ok(
      poolRes.failures.length === 1 &&
        poolRes.failures[0] === "over-limit.js (timed out after 0.2s)",
      "reports per-suite timeoutFor limit in failure summary",
      JSON.stringify(poolRes.failures)
    );
  }

  console.log(`\nparallel-test-runner.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error("parallel-test-runner.test.js crashed:", err);
  process.exit(1);
});
