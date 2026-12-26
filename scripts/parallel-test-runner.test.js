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
const { runSuite, runSuitePool, formatFailure } = require("./lib/parallel-test-runner.js");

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
}, 80);`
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

  console.log(`\nparallel-test-runner.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error("parallel-test-runner.test.js crashed:", err);
  process.exit(1);
});
