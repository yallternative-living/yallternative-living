/**
 * @fileoverview Unit tests for parallel JS syntax checking in `scripts/qa-check.js`
 * and concurrent static gate execution in `scripts/run-static-gates.js`.
 *
 * Covers valid CommonJS, valid ESM (including top-level await), shebang scripts,
 * file paths with spaces, syntax failures, non-zero CLI exits, sorted output,
 * worker-count fallback when os.cpus() is empty, and child spawn error propagation.
 *
 * Node-only: runs inside the unit pool (scripts/run-unit-tests.js).
 *
 * Run: node scripts/qa-syntax-check.test.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const {
  collectJsFiles,
  resolveSyntaxWorkerCount,
  checkJsSyntaxFile,
  checkJsSyntaxPool
} = require("./qa-check.js");
const { runStaticGates } = require("./run-static-gates.js");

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

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yl-qa-syntax-check-"));
process.on("exit", () => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function writeFile(relPath, content) {
  const full = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
  return full;
}

(async () => {
  console.log("--- 1) resolveSyntaxWorkerCount & empty input ---");
  {
    ok(resolveSyntaxWorkerCount(0) === 0, "returns 0 workers for 0 files");
    ok(
      resolveSyntaxWorkerCount(10, null, () => []) === 4,
      "falls back to 4 workers when os.cpus() is empty"
    );
    ok(
      resolveSyntaxWorkerCount(2, null, () => []) === 2,
      "caps workers at fileCount when fileCount < 4"
    );
    ok(
      resolveSyntaxWorkerCount(10, null, () => new Array(8).fill({})) === 8,
      "uses os.cpus().length when available"
    );
    ok(
      resolveSyntaxWorkerCount(3, 6, () => new Array(8).fill({})) === 3,
      "caps explicit maxWorkers override at fileCount"
    );
    const emptyRes = await checkJsSyntaxPool([], tmpDir);
    ok(Array.isArray(emptyRes) && emptyRes.length === 0, "checkJsSyntaxPool handles empty list");
  }

  console.log("\n--- 2) Valid CJS, ESM, top-level await, shebang, and paths with spaces ---");
  {
    const cjsFile = writeFile(
      "z-valid-cjs.js",
      '"use strict";\nconst path = require("path");\nmodule.exports = { sep: path.sep };\n'
    );
    const esmPlainFile = writeFile(
      "m-valid-esm.js",
      "export const answer = 42;\nexport function double(n) { return n * 2; }\n"
    );
    writeFile("esm-pkg/package.json", JSON.stringify({ type: "module" }) + "\n");
    const esmTopLevelAwaitFile = writeFile(
      "esm-pkg/top-level-await.js",
      "const value = await Promise.resolve(7);\nexport default value;\n"
    );
    const shebangFile = writeFile(
      "a-shebang.js",
      '#!/usr/bin/env node\n"use strict";\nconst greeting = "howdy";\nconsole.log(greeting);\n'
    );
    const spacedFile = writeFile(
      "dir with spaces/file with spaces.js",
      "const okFlag = true;\nmodule.exports = okFlag;\n"
    );
    // Ignored directories and dotfiles must be skipped by collectJsFiles
    writeFile("node_modules/ignored/bad.js", "const = ;");
    writeFile(".hidden/bad.js", "const = ;");

    const collected = collectJsFiles(tmpDir);
    const expectedRels = [
      "a-shebang.js",
      path.join("dir with spaces", "file with spaces.js"),
      path.join("esm-pkg", "top-level-await.js"),
      "m-valid-esm.js",
      "z-valid-cjs.js"
    ].sort();
    const actualRels = collected.map((f) => path.relative(tmpDir, f));
    ok(
      JSON.stringify(actualRels) === JSON.stringify(expectedRels),
      "collectJsFiles skips node_modules/dotfiles and returns sorted paths",
      `got ${JSON.stringify(actualRels)}`
    );

    // Deliberately pass files in reverse order to verify checkJsSyntaxPool sorts results
    const reversedInput = [cjsFile, esmPlainFile, esmTopLevelAwaitFile, spacedFile, shebangFile];
    const results = await checkJsSyntaxPool(reversedInput, tmpDir, { maxWorkers: 3 });

    ok(results.length === 5, "checks all 5 valid files");
    ok(
      results.every((r) => r.ok === true),
      "valid CJS, ESM, top-level await, shebang, and spaced-path files all pass",
      JSON.stringify(results.filter((r) => !r.ok))
    );
    ok(
      JSON.stringify(results.map((r) => r.rel)) === JSON.stringify(expectedRels),
      "checkJsSyntaxPool returns results in deterministic sorted order",
      JSON.stringify(results.map((r) => r.rel))
    );
  }

  console.log("\n--- 3) Syntax failures, spawn errors, and non-zero CLI exit ---");
  {
    const brokenFile = writeFile("b-broken.js", "function oops( {\n  return 1;\n}\n");
    const validFile = writeFile("c-valid.js", "const x = 1 + 2;\nmodule.exports = x;\n");

    const results = await checkJsSyntaxPool([validFile, brokenFile], tmpDir, { maxWorkers: 2 });
    ok(results.length === 2, "returns results for both valid and broken files");
    ok(
      results[0].rel === "b-broken.js" && results[0].ok === false && results[0].detail.length > 0,
      "syntax error file fails with diagnostic detail",
      JSON.stringify(results[0])
    );
    ok(
      results[1].rel === "c-valid.js" && results[1].ok === true,
      "sibling valid file still passes",
      JSON.stringify(results[1])
    );

    // Spawn error propagation
    const spawnErrRes = await checkJsSyntaxFile(validFile, tmpDir, {
      execPath: path.join(tmpDir, "definitely-missing-node-binary")
    });
    ok(
      spawnErrRes.ok === false && spawnErrRes.detail.length > 0,
      "propagates child spawn errors as syntax check failures",
      JSON.stringify(spawnErrRes)
    );

    // End-to-end CLI invocation of scripts/qa-check.js against fixture root
    const cli = spawnSync(
      process.execPath,
      [path.join(__dirname, "qa-check.js"), "--root", tmpDir],
      { encoding: "utf8" }
    );
    ok(
      cli.status !== 0,
      "qa-check.js exits non-zero when a syntax check fails",
      `status=${cli.status}`
    );
    const syntaxHeaderIdx = cli.stdout.indexOf("JavaScript syntax");
    const aIdx = cli.stdout.indexOf("  ✓ a-shebang.js");
    const bIdx = cli.stdout.indexOf("  ✗ b-broken.js");
    const cIdx = cli.stdout.indexOf("  ✓ c-valid.js");
    const zIdx = cli.stdout.indexOf("  ✓ z-valid-cjs.js");
    ok(
      syntaxHeaderIdx !== -1 && aIdx > syntaxHeaderIdx && bIdx > aIdx && cIdx > bIdx && zIdx > cIdx,
      "qa-check.js prints JavaScript syntax results in sorted order",
      `indices: header=${syntaxHeaderIdx}, a=${aIdx}, b=${bIdx}, c=${cIdx}, z=${zIdx}`
    );
  }

  console.log("\n--- 4) runStaticGates concurrent execution and error propagation ---");
  {
    const outPass = makeBufferStream();
    const errPass = makeBufferStream();
    const passOutcome = await runStaticGates({
      cwd: tmpDir,
      npmCmd: process.execPath,
      stdout: outPass,
      stderr: errPass,
      gates: [
        { name: "Gate A", command: "gate-a", args: ["-e", 'console.log("alpha-ok")'] },
        { name: "Gate B", command: "gate-b", args: ["-e", 'console.log("beta-ok")'] }
      ]
    });
    ok(passOutcome.ok === true, "runStaticGates passes when all child gates exit 0");
    ok(
      outPass.read().includes("alpha-ok") && outPass.read().includes("beta-ok"),
      "runStaticGates prints buffered output for every gate"
    );

    const outFail = makeBufferStream();
    const errFail = makeBufferStream();
    const failOutcome = await runStaticGates({
      cwd: tmpDir,
      npmCmd: process.execPath,
      stdout: outFail,
      stderr: errFail,
      gates: [
        { name: "Gate Pass", command: "gate-pass", args: ["-e", 'console.log("pass-ok")'] },
        {
          name: "Gate Fail",
          command: "gate-fail",
          args: ["-e", 'console.error("lint-boom"); process.exit(2);']
        }
      ]
    });
    ok(failOutcome.ok === false, "runStaticGates returns ok=false if any child exits non-zero");
    ok(errFail.read().includes("lint-boom"), "runStaticGates flushes failing gate stderr");

    const outSpawnErr = makeBufferStream();
    const errSpawnErr = makeBufferStream();
    const spawnErrOutcome = await runStaticGates({
      cwd: tmpDir,
      npmCmd: path.join(tmpDir, "missing-npm-binary"),
      stdout: outSpawnErr,
      stderr: errSpawnErr,
      gates: [{ name: "Missing Bin", command: "missing", args: [] }]
    });
    ok(
      spawnErrOutcome.ok === false && errSpawnErr.read().length > 0,
      "runStaticGates propagates child spawn errors as failures"
    );
  }

  console.log(`\nqa-syntax-check.test.js: ${passed} passed, ${failed} failed.`);
  process.exit(failed > 0 ? 1 : 0);
})().catch((err) => {
  console.error("qa-syntax-check.test.js crashed:", err);
  process.exit(1);
});
