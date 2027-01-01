/**
 * @fileoverview Unit tests for `scripts/deploy-site.js`.
 *
 * Covers:
 *   - parseArgs (every supported flag, --out / --out=, unknown flag error)
 *   - checkCleanTree (clean, dirty, git error)
 *   - buildDist (step ordering: prepare-publish before minify-assets --root <outDir>,
 *     _version.txt written with HEAD SHA, verifyPublishDir enforcement)
 *   - runDeployTargets (backend-first deploy order, abort before storefront on D1/Worker
 *     failure, storefront-only deploys, --dry-run and --staging edge cases)
 *   - verifyLiveDeploy (all checks passing, retry before succeeding, timeout/failure)
 *
 * Run: node scripts/deploy-site.test.js
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  EXPECTED_ACCOUNT_ID,
  VERSION_FILE_NAME,
  BUILD_STEPS,
  parseArgs,
  checkCleanTree,
  loadProjectEnv,
  verifyCloudflareAccount,
  checkLiveVersion,
  buildDist,
  runD1SchemaMigration,
  runDeployTargets,
  verifyLiveDeploy
} = require("./deploy-site.js");
const { REQUIRED_OUTPUT } = require("./prepare-publish.js");
const { MARKER } = require("./minify-assets.js");

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  ✓ " + name);
  } catch (err) {
    failed++;
    console.error("  ✗ " + name);
    console.error("    " + (err && err.stack ? err.stack : String(err)));
  }
}

function seedPublishDir(outDir) {
  for (const rel of REQUIRED_OUTPUT) {
    const full = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, "ok\n", "utf8");
  }
}

(async () => {
  console.log("Testing scripts/deploy-site.js...");

  await test("parseArgs handles defaults and every supported flag", () => {
    assert.deepStrictEqual(parseArgs([]), {
      buildOnly: false,
      checkVersion: false,
      allowSameSha: false,
      verifyOnly: false,
      migrateD1Only: false,
      dryRun: false,
      skipQa: false,
      allowDirty: false,
      staging: false,
      deployWorker: false,
      deployCmsAuth: false,
      skipVerify: false,
      skipIndexNow: false,
      outDir: null
    });

    const parsed = parseArgs([
      "--build-only",
      "--check-version",
      "--allow-same-sha",
      "--verify-only",
      "--migrate-d1-only",
      "--dry-run",
      "--skip-qa",
      "--allow-dirty",
      "--staging",
      "--deploy-worker",
      "--deploy-cms-auth",
      "--skip-verify",
      "--skip-indexnow",
      "--out",
      "tmp/custom-dist"
    ]);
    assert.deepStrictEqual(parsed, {
      buildOnly: true,
      checkVersion: true,
      allowSameSha: true,
      verifyOnly: true,
      migrateD1Only: true,
      dryRun: true,
      skipQa: true,
      allowDirty: true,
      staging: true,
      deployWorker: true,
      deployCmsAuth: true,
      skipVerify: true,
      skipIndexNow: true,
      outDir: "tmp/custom-dist"
    });

    assert.strictEqual(parseArgs(["--out=/tmp/alt"]).outDir, "/tmp/alt");
  });

  await test("parseArgs throws on unknown flags", () => {
    assert.throws(() => parseArgs(["--bogus"]), /Unknown flag: --bogus/);
    assert.throws(() => parseArgs(["--out"]), /Unknown flag: --out/);
  });

  await test("checkCleanTree passes on clean repo and rejects dirty/erroring git", () => {
    checkCleanTree("/repo", () => ({ ok: true, status: 0, stdout: "   \n", stderr: "" }));

    assert.throws(
      () =>
        checkCleanTree("/repo", () => ({
          ok: true,
          status: 0,
          stdout: " M index.html\n",
          stderr: ""
        })),
      /dirty working tree/i
    );

    assert.throws(
      () => checkCleanTree("/repo", () => ({ ok: false, status: 128, stdout: "", stderr: "fail" })),
      /Could not inspect git status/i
    );
  });

  await test("buildDist runs BUILD_STEPS, prepare-publish, minify-assets --root, stamps _version.txt, and verifies", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yl-deploy-dist-"));
    try {
      const root = path.join(tmp, "repo");
      const outDir = path.join(tmp, "out-dist");
      fs.mkdirSync(path.join(root, "assets/data"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "assets/data/content.json"),
        JSON.stringify({ site: { enableJournal: true } }),
        "utf8"
      );

      const calls = [];
      const sha = "a".repeat(40);
      const runStep = (cmd, args) => {
        calls.push({ cmd, args });
        if (args[0] === "scripts/prepare-publish.js") {
          seedPublishDir(outDir);
        }
        return { ok: true, status: 0, stdout: sha + "\n", stderr: "" };
      };

      const result = buildDist({ root, outDir, runStep });
      assert.strictEqual(result.outDir, path.resolve(outDir));
      assert.strictEqual(result.sha, sha);

      const scriptOrder = calls.map((c) => c.args[0]);
      const expectedOrder = [
        ...BUILD_STEPS.map((s) => s.args[0]),
        "scripts/prepare-publish.js",
        "scripts/minify-assets.js",
        "rev-parse"
      ];
      assert.deepStrictEqual(scriptOrder, expectedOrder);

      const prepCall = calls.find((c) => c.args[0] === "scripts/prepare-publish.js");
      assert.deepStrictEqual(prepCall.args, [
        "scripts/prepare-publish.js",
        "--out",
        path.resolve(outDir)
      ]);

      const minifyCall = calls.find((c) => c.args[0] === "scripts/minify-assets.js");
      assert.deepStrictEqual(minifyCall.args, [
        "scripts/minify-assets.js",
        "--root",
        path.resolve(outDir)
      ]);

      const versionContent = fs.readFileSync(path.join(outDir, VERSION_FILE_NAME), "utf8");
      assert.strictEqual(versionContent, sha + "\n");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test("buildDist fails when verifyPublishDir reports a problem", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yl-deploy-bad-"));
    try {
      const root = path.join(tmp, "repo");
      const outDir = path.join(tmp, "out-dist");
      fs.mkdirSync(path.join(root, "assets/data"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "assets/data/content.json"),
        JSON.stringify({ site: { enableJournal: false } }),
        "utf8"
      );

      const runStep = (_cmd, args) => {
        if (args[0] === "scripts/prepare-publish.js") {
          seedPublishDir(outDir);
          fs.writeFileSync(path.join(outDir, "journal.html"), "<html></html>", "utf8");
        }
        return { ok: true, status: 0, stdout: "", stderr: "" };
      };

      assert.throws(
        () => buildDist({ root, outDir, sha: "b".repeat(40), runStep }),
        /disabled journal entry was published: journal\.html/
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test("verifyLiveDeploy passes when version, sw CACHE_NAME, minified CSS, and /api/health all match", async () => {
    const sha = "c".repeat(40);
    const cacheName = "yallternative-cache-v0123456789ab";
    const seen = [];
    const fetchImpl = async (url) => {
      seen.push(url);
      if (url.includes(`/${VERSION_FILE_NAME}`)) return new Response(sha + "\n", { status: 200 });
      if (url.includes("/sw.js")) {
        return new Response(`const CACHE_NAME = '${cacheName}';`, { status: 200 });
      }
      if (url.includes("/assets/css/styles.css")) {
        return new Response(`body{color:#fff}${MARKER}`, { status: 200 });
      }
      if (url.includes("/api/health")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response("nope", { status: 404 });
    };

    const ok = await verifyLiveDeploy({
      sha,
      cacheName,
      origin: "https://example.test/",
      fetchImpl,
      attempts: 2,
      delayMs: 0,
      log: () => {}
    });
    assert.strictEqual(ok, true);
    assert.strictEqual(seen.length, 4);
    assert.ok(seen.every((u) => u.startsWith("https://example.test/")));
  });

  await test("verifyLiveDeploy retries on transient mismatch and succeeds", async () => {
    const sha = "d".repeat(40);
    const cacheName = "yallternative-cache-vabcdef012345";
    let round = 0;
    const fetchImpl = async (url) => {
      if (url.includes(`/${VERSION_FILE_NAME}`)) {
        round++;
        return new Response(round === 1 ? "stale-sha\n" : sha + "\n", { status: 200 });
      }
      if (url.includes("/sw.js")) {
        return new Response(`const CACHE_NAME = '${cacheName}';`, { status: 200 });
      }
      if (url.includes("/assets/css/styles.css")) {
        return new Response(`body{}${MARKER}`, { status: 200 });
      }
      if (url.includes("/api/health")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response("nope", { status: 404 });
    };

    const ok = await verifyLiveDeploy({
      sha,
      cacheName,
      fetchImpl,
      attempts: 3,
      delayMs: 0,
      log: () => {}
    });
    assert.strictEqual(ok, true);
    assert.strictEqual(round, 2);
  });

  await test("verifyLiveDeploy throws after exhausting attempts on unhealthy/mismatched live response", async () => {
    const sha = "e".repeat(40);
    const cacheName = "yallternative-cache-vfedcba987654";
    const fetchImpl = async (url) => {
      if (url.includes("/api/health")) {
        return new Response(JSON.stringify({ ok: false }), { status: 503 });
      }
      if (url.includes(`/${VERSION_FILE_NAME}`)) return new Response(sha + "\n", { status: 200 });
      if (url.includes("/sw.js"))
        return new Response(`const CACHE_NAME = '${cacheName}';`, { status: 200 });
      return new Response(`body{}${MARKER}`, { status: 200 });
    };

    await assert.rejects(
      () =>
        verifyLiveDeploy({
          sha,
          cacheName,
          fetchImpl,
          attempts: 2,
          delayMs: 0,
          log: () => {}
        }),
      /Live deploy verification failed.*healthOk=false/
    );
  });

  await test("checkLiveVersion proceeds when HEAD is ahead of live _version.txt", async () => {
    const headSha = "1".repeat(40);
    const liveSha = "2".repeat(40);
    const gitCalls = [];
    const res = await checkLiveVersion({
      root: "/repo",
      sha: headSha,
      fetchImpl: async () => new Response(liveSha + "\n", { status: 200 }),
      runStep: (cmd, args) => {
        gitCalls.push([cmd, ...args]);
        if (args[0] === "cat-file") return { ok: true, status: 0, stdout: "", stderr: "" };
        if (args[0] === "merge-base") return { ok: false, status: 1, stdout: "", stderr: "" };
        return { ok: true, status: 0, stdout: "", stderr: "" };
      },
      log: () => {},
      warn: () => {}
    });
    assert.deepStrictEqual(res, { shouldDeploy: true, status: "ahead", headSha, liveSha });
    assert.ok(
      gitCalls.some(
        (c) =>
          c[0] === "git" &&
          c[1] === "merge-base" &&
          c[2] === "--is-ancestor" &&
          c[3] === headSha &&
          c[4] === liveSha
      )
    );
  });

  await test("checkLiveVersion handles equal SHA with and without --allow-same-sha", async () => {
    const sha = "3".repeat(40);
    const skipped = await checkLiveVersion({
      root: "/repo",
      sha,
      allowSameSha: false,
      fetchImpl: async () => new Response(sha.toUpperCase() + "\n", { status: 200 }),
      runStep: () => {
        throw new Error("should not shell out to git when SHAs match");
      },
      log: () => {},
      warn: () => {}
    });
    assert.deepStrictEqual(skipped, {
      shouldDeploy: false,
      status: "equal",
      headSha: sha,
      liveSha: sha
    });

    const allowed = await checkLiveVersion({
      root: "/repo",
      sha,
      allowSameSha: true,
      fetchImpl: async () => new Response(sha + "\n", { status: 200 }),
      runStep: () => {
        throw new Error("should not shell out to git when SHAs match");
      },
      log: () => {},
      warn: () => {}
    });
    assert.deepStrictEqual(allowed, {
      shouldDeploy: true,
      status: "equal",
      headSha: sha,
      liveSha: sha
    });
  });

  await test("checkLiveVersion blocks downgrades when HEAD is behind live (even with --allow-same-sha)", async () => {
    const headSha = "4".repeat(40);
    const liveSha = "5".repeat(40);
    for (const allowSameSha of [false, true]) {
      const res = await checkLiveVersion({
        root: "/repo",
        sha: headSha,
        allowSameSha,
        fetchImpl: async () => new Response(liveSha + "\n", { status: 200 }),
        runStep: (_cmd, args) => {
          if (args[0] === "cat-file") return { ok: true, status: 0, stdout: "", stderr: "" };
          if (args[0] === "merge-base") return { ok: true, status: 0, stdout: "", stderr: "" };
          return { ok: true, status: 0, stdout: "", stderr: "" };
        },
        log: () => {},
        warn: () => {}
      });
      assert.deepStrictEqual(res, { shouldDeploy: false, status: "behind", headSha, liveSha });
    }
  });

  await test("checkLiveVersion warns and proceeds when live _version.txt is unreachable or invalid", async () => {
    const headSha = "6".repeat(40);
    const warnings = [];

    const netErr = await checkLiveVersion({
      root: "/repo",
      sha: headSha,
      fetchImpl: async () => {
        throw new Error("ECONNRESET");
      },
      runStep: () => ({ ok: true, status: 0, stdout: "", stderr: "" }),
      log: () => {},
      warn: (m) => warnings.push(m)
    });
    assert.deepStrictEqual(netErr, {
      shouldDeploy: true,
      status: "unreachable",
      headSha,
      liveSha: null
    });

    const http503 = await checkLiveVersion({
      root: "/repo",
      sha: headSha,
      fetchImpl: async () => new Response("unavailable", { status: 503 }),
      runStep: () => ({ ok: true, status: 0, stdout: "", stderr: "" }),
      log: () => {},
      warn: (m) => warnings.push(m)
    });
    assert.deepStrictEqual(http503, {
      shouldDeploy: true,
      status: "unreachable",
      headSha,
      liveSha: null
    });

    const badBody = await checkLiveVersion({
      root: "/repo",
      sha: headSha,
      fetchImpl: async () => new Response("<html>404</html>", { status: 200 }),
      runStep: () => ({ ok: true, status: 0, stdout: "", stderr: "" }),
      log: () => {},
      warn: (m) => warnings.push(m)
    });
    assert.deepStrictEqual(badBody, {
      shouldDeploy: true,
      status: "unreachable",
      headSha,
      liveSha: null
    });
    assert.strictEqual(warnings.length, 3);
  });

  await test("checkLiveVersion warns and proceeds when live commit is missing from local git history", async () => {
    const headSha = "7".repeat(40);
    const liveSha = "8".repeat(40);
    const warnings = [];
    let fetchAttempted = false;
    const res = await checkLiveVersion({
      root: "/repo",
      sha: headSha,
      fetchImpl: async () => new Response(liveSha + "\n", { status: 200 }),
      runStep: (_cmd, args) => {
        if (args[0] === "cat-file") return { ok: false, status: 1, stdout: "", stderr: "" };
        if (args[0] === "fetch") {
          fetchAttempted = true;
          return { ok: false, status: 1, stdout: "", stderr: "" };
        }
        return { ok: true, status: 0, stdout: "", stderr: "" };
      },
      log: () => {},
      warn: (m) => warnings.push(m)
    });
    assert.strictEqual(fetchAttempted, true);
    assert.strictEqual(warnings.length, 1);
    assert.deepStrictEqual(res, { shouldDeploy: true, status: "unknown-live", headSha, liveSha });
  });

  await test("checkLiveVersion passes --unshallow with --filter=blob:none on shallow clones", async () => {
    const headSha = "9".repeat(40);
    const liveSha = "a".repeat(40);
    let fetchArgs = null;
    let catFileCalls = 0;
    const res = await checkLiveVersion({
      root: "/repo",
      sha: headSha,
      githubRepository: "yallternative-living/yallternative-living",
      fetchImpl: async () => new Response(liveSha + "\n", { status: 200 }),
      runStep: (_cmd, args) => {
        if (args[0] === "cat-file") {
          catFileCalls += 1;
          return { ok: catFileCalls > 1, status: catFileCalls > 1 ? 0 : 1, stdout: "", stderr: "" };
        }
        if (args[0] === "rev-parse" && args[1] === "--is-shallow-repository") {
          return { ok: true, status: 0, stdout: "true\n", stderr: "" };
        }
        if (args[0] === "fetch") {
          fetchArgs = args;
          return { ok: true, status: 0, stdout: "", stderr: "" };
        }
        if (args[0] === "merge-base") {
          return { ok: false, status: 1, stdout: "", stderr: "" };
        }
        return { ok: true, status: 0, stdout: "", stderr: "" };
      },
      log: () => {},
      warn: () => {}
    });
    assert.deepStrictEqual(fetchArgs, [
      "fetch",
      "--no-tags",
      "--filter=blob:none",
      "--unshallow",
      "https://github.com/yallternative-living/yallternative-living.git",
      "main"
    ]);
    assert.deepStrictEqual(res, { shouldDeploy: true, status: "ahead", headSha, liveSha });
  });

  await test("checkLiveVersion omits --unshallow when repository is already complete", async () => {
    const headSha = "b".repeat(40);
    const liveSha = "c".repeat(40);
    let fetchArgs = null;
    let catFileCalls = 0;
    const res = await checkLiveVersion({
      root: "/repo",
      sha: headSha,
      githubRepository: "",
      fetchImpl: async () => new Response(liveSha + "\n", { status: 200 }),
      runStep: (_cmd, args) => {
        if (args[0] === "cat-file") {
          catFileCalls += 1;
          return { ok: catFileCalls > 1, status: catFileCalls > 1 ? 0 : 1, stdout: "", stderr: "" };
        }
        if (args[0] === "rev-parse" && args[1] === "--is-shallow-repository") {
          return { ok: true, status: 0, stdout: "false\n", stderr: "" };
        }
        if (args[0] === "fetch") {
          fetchArgs = args;
          return { ok: true, status: 0, stdout: "", stderr: "" };
        }
        if (args[0] === "merge-base") {
          return { ok: true, status: 0, stdout: "", stderr: "" };
        }
        return { ok: true, status: 0, stdout: "", stderr: "" };
      },
      log: () => {},
      warn: () => {}
    });
    assert.deepStrictEqual(fetchArgs, [
      "fetch",
      "--no-tags",
      "--filter=blob:none",
      "origin",
      "main"
    ]);
    assert.deepStrictEqual(res, { shouldDeploy: false, status: "behind", headSha, liveSha });
  });

  await test("loadProjectEnv loads .env.local token, pins EXPECTED_ACCOUNT_ID, and rejects wrong account", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yl-deploy-env-"));
    try {
      fs.writeFileSync(
        path.join(tmp, ".env.local"),
        [
          "# local cloudflare token",
          'CLOUDFLARE_API_TOKEN="tok_from_env_local"',
          `CLOUDFLARE_ACCOUNT_ID=${EXPECTED_ACCOUNT_ID}`,
          "UNRELATED_KEY=ignored"
        ].join("\n") + "\n",
        "utf8"
      );

      const envFromLocal = loadProjectEnv(tmp, {});
      assert.strictEqual(envFromLocal.CLOUDFLARE_API_TOKEN, "tok_from_env_local");
      assert.strictEqual(envFromLocal.CLOUDFLARE_ACCOUNT_ID, EXPECTED_ACCOUNT_ID);
      assert.strictEqual(envFromLocal.UNRELATED_KEY, undefined);

      const envPreserved = loadProjectEnv(tmp, { CLOUDFLARE_API_TOKEN: "tok_from_shell" });
      assert.strictEqual(envPreserved.CLOUDFLARE_API_TOKEN, "tok_from_shell");
      assert.strictEqual(envPreserved.CLOUDFLARE_ACCOUNT_ID, EXPECTED_ACCOUNT_ID);

      assert.throws(
        () => loadProjectEnv(tmp, { CLOUDFLARE_ACCOUNT_ID: "6bb5efe501f77807ab56926e5b7bde27" }),
        /does not match expected/i
      );

      fs.writeFileSync(
        path.join(tmp, ".env.local"),
        "CLOUDFLARE_ACCOUNT_ID=6bb5efe501f77807ab56926e5b7bde27\n",
        "utf8"
      );
      assert.throws(() => loadProjectEnv(tmp, {}), /does not match expected/i);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test("verifyCloudflareAccount accepts pinned account and rejects wrong account or failed whoami", () => {
    verifyCloudflareAccount(
      "/repo",
      () => ({
        ok: true,
        status: 0,
        stdout: `| Y.allternative.living@gmail.com's Account | ${EXPECTED_ACCOUNT_ID} |\n`,
        stderr: ""
      }),
      { CLOUDFLARE_ACCOUNT_ID: EXPECTED_ACCOUNT_ID }
    );

    assert.throws(
      () =>
        verifyCloudflareAccount(
          "/repo",
          () => ({
            ok: true,
            status: 0,
            stdout: "| Stevenmglenn0@gmail.com's Account | 6bb5efe501f77807ab56926e5b7bde27 |\n",
            stderr: ""
          }),
          { CLOUDFLARE_ACCOUNT_ID: EXPECTED_ACCOUNT_ID }
        ),
      /not authenticated to Y\.allternative\.living@gmail\.com/i
    );

    assert.throws(
      () =>
        verifyCloudflareAccount(
          "/repo",
          () => ({ ok: false, status: 1, stdout: "", stderr: "Not logged in" }),
          { CLOUDFLARE_ACCOUNT_ID: EXPECTED_ACCOUNT_ID }
        ),
      /not authenticated to Y\.allternative\.living@gmail\.com/i
    );
  });

  await test("runD1SchemaMigration probes and applies schema.sql + schema_version on fresh empty DB", () => {
    const calls = [];
    const customEnv = {
      CLOUDFLARE_API_TOKEN: "tok_test",
      CLOUDFLARE_ACCOUNT_ID: EXPECTED_ACCOUNT_ID
    };
    const runStep = (cmd, args, cwd, capture, env) => {
      calls.push({ cmd, args, cwd, capture, env });
      if (calls.length === 1) {
        return { ok: false, status: 1, stdout: "", stderr: "no such table: schema_version" };
      }
      return { ok: true, status: 0, stdout: "", stderr: "" };
    };
    const workersDir = path.resolve(__dirname, "..", "workers");
    const res = runD1SchemaMigration(
      workersDir,
      { staging: false, dryRun: false },
      runStep,
      26,
      customEnv
    );
    assert.strictEqual(res.skipped, false);
    assert.strictEqual(res.dbName, "yallternative-state");
    assert.strictEqual(res.version, 26);
    assert.strictEqual(calls.length, 3);
    assert.strictEqual(calls[0].cmd, "npx");
    assert.strictEqual(calls[0].cwd, workersDir);
    assert.strictEqual(calls[0].capture, true);
    assert.strictEqual(calls[0].env, customEnv);
    assert.ok(calls[0].args.includes("--json"));
    assert.ok(calls[0].args.includes("--remote"));
    assert.strictEqual(calls[0].args.filter((a) => a === "--yes").length, 2);
    assert.ok(calls[1].args.includes("--file=schema.sql"));
    assert.ok(calls[1].args.includes("yallternative-state"));
    assert.ok(calls[1].args.includes("--remote"));
    assert.strictEqual(calls[1].args.filter((a) => a === "--yes").length, 2);
    assert.strictEqual(calls[1].env, customEnv);
    assert.ok(calls[2].args.includes("--command"));
    assert.ok(calls[2].args.some((a) => /INSERT INTO schema_version.*26/.test(a)));
    assert.strictEqual(calls[2].args.filter((a) => a === "--yes").length, 2);
    assert.strictEqual(calls[2].env, customEnv);
  });

  await test("runD1SchemaMigration skips migration when remote D1 is already current", () => {
    const calls = [];
    const runStep = (cmd, args) => {
      calls.push({ cmd, args });
      return {
        ok: true,
        status: 0,
        stdout: 'warning preamble\n[{"results":[{"version":26}],"success":true}]',
        stderr: ""
      };
    };
    const workersDir = path.resolve(__dirname, "..", "workers");
    const res = runD1SchemaMigration(workersDir, { staging: false, dryRun: false }, runStep, 26);
    assert.strictEqual(res.skipped, true);
    assert.strictEqual(res.alreadyCurrent, true);
    assert.strictEqual(res.currentVersion, 26);
    assert.strictEqual(res.version, 26);
    assert.strictEqual(calls.length, 1);
  });

  await test("runD1SchemaMigration refuses automatic schema.sql apply when 0 < current < target", () => {
    const calls = [];
    const runStep = (cmd, args) => {
      calls.push({ cmd, args });
      return {
        ok: true,
        status: 0,
        stdout: '[{"results":[{"version":25}],"success":true}]',
        stderr: ""
      };
    };
    const workersDir = path.resolve(__dirname, "..", "workers");
    assert.throws(
      () => runD1SchemaMigration(workersDir, { staging: false, dryRun: false }, runStep, 26),
      /Refusing automatic schema\.sql apply/
    );
    assert.strictEqual(calls.length, 1);
  });

  await test("runD1SchemaMigration applies explicit migrations/v29.sql and v30.sql atomically with version stamps for 28 -> 30", () => {
    const calls = [];
    const fileContents = [];
    const runStep = (cmd, args, cwd, capture, env) => {
      calls.push({ cmd, args, cwd, capture, env });
      const fileArg = args.find((a) => a.startsWith("--file="));
      if (fileArg) {
        fileContents.push(fs.readFileSync(fileArg.slice("--file=".length), "utf8"));
      }
      if (calls.length === 1) {
        return {
          ok: true,
          status: 0,
          stdout: '[{"results":[{"version":28}],"success":true}]',
          stderr: ""
        };
      }
      return { ok: true, status: 0, stdout: "", stderr: "" };
    };
    const customEnv = { CLOUDFLARE_API_TOKEN: "test-token" };
    const workersDir = path.resolve(__dirname, "..", "workers");
    const res = runD1SchemaMigration(
      workersDir,
      { staging: false, dryRun: false },
      runStep,
      30,
      customEnv
    );
    assert.deepStrictEqual(res, {
      skipped: false,
      upgraded: true,
      fromVersion: 28,
      appliedVersions: [29, 30],
      dbName: "yallternative-state",
      version: 30
    });
    assert.strictEqual(calls.length, 3);
    assert.strictEqual(calls[1].env, customEnv);
    assert.ok(fileContents[0].includes("order_signals_email_hash_placed"));
    assert.ok(/INSERT INTO schema_version.*VALUES \(1, 29,/.test(fileContents[0]));
    assert.strictEqual(calls[2].env, customEnv);
    assert.ok(fileContents[1].includes("CREATE TABLE IF NOT EXISTS product_questions"));
    assert.ok(/INSERT INTO schema_version.*VALUES \(1, 30,/.test(fileContents[1]));
  });

  await test("runD1SchemaMigration recovers cleanly on retry when v31.sql hits duplicate column name", () => {
    const calls = [];
    const fileContents = [];
    const runStep = (cmd, args) => {
      calls.push({ cmd, args });
      const fileArg = args.find((a) => a.startsWith("--file="));
      if (fileArg) {
        fileContents.push(fs.readFileSync(fileArg.slice("--file=".length), "utf8"));
      }
      if (calls.length === 1) {
        return {
          ok: true,
          status: 0,
          stdout: '[{"results":[{"version":30}],"success":true}]',
          stderr: ""
        };
      }
      if (calls.length === 2) {
        return {
          ok: false,
          status: 1,
          stdout: "",
          stderr: "SQLITE_ERROR: duplicate column name: resolution_note"
        };
      }
      if (calls.length === 3) {
        return {
          ok: true,
          status: 0,
          stdout: JSON.stringify([
            {
              results: [{ name: "id" }, { name: "resolution_note" }, { name: "is_gift_recipient" }],
              success: true
            }
          ]),
          stderr: ""
        };
      }
      return { ok: true, status: 0, stdout: "", stderr: "" };
    };
    const workersDir = path.resolve(__dirname, "..", "workers");
    const res = runD1SchemaMigration(workersDir, { staging: false, dryRun: false }, runStep, 31);
    assert.strictEqual(res.upgraded, true);
    assert.deepStrictEqual(res.appliedVersions, [31]);
    assert.strictEqual(calls.length, 4);
    assert.ok(calls[2].args.some((a) => /PRAGMA table_info\(order_claims\);/.test(a)));
    assert.ok(/INSERT INTO schema_version.*VALUES \(1, 31,/.test(fileContents[1]));
    assert.ok(!/ALTER TABLE/i.test(fileContents[1]));
  });

  await test("runD1SchemaMigration throws on duplicate column retry if a required column is missing", () => {
    let step = 0;
    const runStep = () => {
      step += 1;
      if (step === 1) {
        return {
          ok: true,
          status: 0,
          stdout: '[{"results":[{"version":30}],"success":true}]',
          stderr: ""
        };
      }
      if (step === 2) {
        return {
          ok: false,
          status: 1,
          stdout: "",
          stderr: "SQLITE_ERROR: duplicate column name: resolution_note"
        };
      }
      return {
        ok: true,
        status: 0,
        stdout: JSON.stringify([
          { results: [{ name: "id" }, { name: "resolution_note" }], success: true }
        ]),
        stderr: ""
      };
    };
    const workersDir = path.resolve(__dirname, "..", "workers");
    assert.throws(
      () => runD1SchemaMigration(workersDir, { staging: false, dryRun: false }, runStep, 31),
      /not all expected columns are present/
    );
  });

  await test("workers/migrations/v29.sql and v30.sql upgrade a v28-shaped SQLite database cleanly", () => {
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE order_signals (
        order_id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        email_hash TEXT NOT NULL,
        product_ids TEXT,
        categories TEXT,
        placed_at INTEGER NOT NULL
      );
      CREATE TABLE email_queue (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        email TEXT NOT NULL,
        payload TEXT,
        send_after INTEGER NOT NULL,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        sent_at INTEGER
      );
    `);
    const migDir = path.resolve(__dirname, "..", "workers", "migrations");
    db.exec(fs.readFileSync(path.join(migDir, "v29.sql"), "utf8"));
    db.exec(fs.readFileSync(path.join(migDir, "v30.sql"), "utf8"));
    const objects = db
      .prepare("SELECT type, name FROM sqlite_master WHERE type IN ('table', 'index')")
      .all()
      .map((r) => `${r.type}:${r.name}`);
    assert.ok(objects.includes("index:order_signals_email_hash_placed"));
    assert.ok(objects.includes("index:email_queue_kind_email_created"));
    assert.ok(objects.includes("table:product_questions"));
    assert.ok(objects.includes("index:product_questions_pub"));
    assert.ok(objects.includes("index:product_questions_status"));
    assert.ok(objects.includes("table:subscriptions"));
    assert.ok(objects.includes("index:subscriptions_email"));
    assert.ok(objects.includes("index:subscriptions_customer"));
    // Re-applying must remain idempotent.
    db.exec(fs.readFileSync(path.join(migDir, "v29.sql"), "utf8"));
    db.exec(fs.readFileSync(path.join(migDir, "v30.sql"), "utf8"));
    db.close();
  });

  await test("workers/migrations/v31.sql upgrades a canonical v30 order_claims table cleanly", () => {
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE order_claims (
        id                TEXT PRIMARY KEY,
        session_id        TEXT NOT NULL,
        email_hash        TEXT NOT NULL,
        claim_type        TEXT NOT NULL CHECK (claim_type IN ('damaged','wrong_item','exchange')),
        resolution        TEXT NOT NULL CHECK (resolution IN ('replacement','refund','exchange')),
        items_json        TEXT NOT NULL,
        notes             TEXT NOT NULL DEFAULT '',
        photo_count       INTEGER NOT NULL DEFAULT 0,
        status            TEXT NOT NULL DEFAULT 'submitted',
        created_at        INTEGER NOT NULL,
        updated_at        INTEGER NOT NULL
      );
      CREATE INDEX order_claims_session ON order_claims (session_id, created_at);
      CREATE INDEX order_claims_email_hash ON order_claims (email_hash, created_at);
      CREATE UNIQUE INDEX order_claims_active_unique ON order_claims (session_id, claim_type) WHERE status NOT IN ('resolved', 'closed', 'rejected');
    `);
    const migDir = path.resolve(__dirname, "..", "workers", "migrations");
    const v31Sql = fs.readFileSync(path.join(migDir, "v31.sql"), "utf8");
    db.exec(v31Sql);
    const cols = db
      .prepare("PRAGMA table_info(order_claims)")
      .all()
      .map((r) => ({ name: r.name, dflt_value: r.dflt_value }));
    const colMap = new Map(cols.map((c) => [c.name, c.dflt_value]));
    assert.strictEqual(colMap.get("status"), "'submitted'");
    assert.strictEqual(colMap.get("notes"), "''");
    assert.strictEqual(colMap.get("resolution_note"), "''");
    assert.strictEqual(colMap.get("is_gift_recipient"), "0");
    const indexes = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='order_claims' AND sql IS NOT NULL"
      )
      .all()
      .map((r) => r.name)
      .sort();
    assert.deepStrictEqual(indexes, [
      "order_claims_active_unique",
      "order_claims_email_hash",
      "order_claims_session"
    ]);
    // Verify CHECK constraint remains enforced after ALTER.
    assert.throws(() =>
      db
        .prepare(
          "INSERT INTO order_claims (id, session_id, email_hash, claim_type, resolution, items_json, created_at, updated_at) VALUES ('c1','s1','h1','invalid','refund','[]',1,1)"
        )
        .run()
    );
    // Re-running raw v31.sql fails with duplicate column name (guarded by runD1SchemaMigration retry logic).
    assert.throws(() => db.exec(v31Sql), /duplicate column name/i);
    db.close();
  });

  await test("runD1SchemaMigration throws on non-missing-table probe failure", () => {
    const calls = [];
    const workersDir = path.resolve(__dirname, "..", "workers");
    assert.throws(
      () =>
        runD1SchemaMigration(
          workersDir,
          { staging: false, dryRun: false },
          (cmd, args) => {
            calls.push({ cmd, args });
            return { ok: false, status: 1, stdout: "", stderr: "APIError [code: 7403]" };
          },
          26
        ),
      /schema_version probe.*failed/
    );
    assert.strictEqual(calls.length, 1);
  });

  await test("runD1SchemaMigration skips remote execution on --dry-run and unbound staging D1", () => {
    const calls = [];
    const runStep = (cmd, args) => {
      calls.push({ cmd, args });
      return { ok: true, status: 0, stdout: "", stderr: "" };
    };
    const workersDir = path.resolve(__dirname, "..", "workers");
    const dryRes = runD1SchemaMigration(workersDir, { staging: false, dryRun: true }, runStep, 26);
    assert.strictEqual(dryRes.skipped, true);
    assert.strictEqual(dryRes.dryRun, true);
    assert.strictEqual(calls.length, 0);

    const stagingRes = runD1SchemaMigration(
      workersDir,
      { staging: true, dryRun: false },
      runStep,
      26
    );
    assert.strictEqual(stagingRes.skipped, true);
    assert.strictEqual(calls.length, 0);
  });

  await test("runD1SchemaMigration throws when schema.sql execution fails on fresh DB", () => {
    let n = 0;
    const workersDir = path.resolve(__dirname, "..", "workers");
    assert.throws(
      () =>
        runD1SchemaMigration(
          workersDir,
          { staging: false, dryRun: false },
          () => {
            n += 1;
            if (n === 1) {
              return { ok: false, status: 1, stdout: "", stderr: "no such table: schema_version" };
            }
            return { ok: false, status: 1, stdout: "", stderr: "d1 err" };
          },
          26
        ),
      /wrangler d1 execute \(schema\.sql\) failed/
    );
  });

  await test("runDeployTargets runs D1 migration and checkout Worker before storefront when --deploy-worker is set", () => {
    const repoRoot = path.resolve(__dirname, "..");
    const workersDir = path.join(repoRoot, "workers");
    const cmsAuthDir = path.join(repoRoot, "cms-auth");
    const customEnv = {
      CLOUDFLARE_API_TOKEN: "tok_order",
      CLOUDFLARE_ACCOUNT_ID: EXPECTED_ACCOUNT_ID
    };
    const calls = [];
    const runStep = (cmd, args, cwd, capture, env) => {
      calls.push({ cmd, args, cwd, capture, env });
      if (args.includes("d1") && args.includes("--json")) {
        return {
          ok: true,
          status: 0,
          stdout: '[{"results":[{"version":9999}],"success":true}]',
          stderr: ""
        };
      }
      return { ok: true, status: 0, stdout: "", stderr: "" };
    };

    runDeployTargets(
      repoRoot,
      { deployWorker: true, deployCmsAuth: true, staging: false, dryRun: false },
      runStep,
      customEnv
    );

    assert.strictEqual(calls.length, 5);
    assert.strictEqual(calls[0].cwd, workersDir);
    assert.ok(calls[0].args.includes("d1"));
    assert.strictEqual(calls[0].env, customEnv);

    assert.strictEqual(calls[1].cwd, workersDir);
    assert.ok(calls[1].args.includes("deploy"));
    assert.ok(!calls[1].args.includes("--config"));
    assert.strictEqual(calls[1].env, customEnv);

    assert.strictEqual(calls[2].cwd, workersDir);
    assert.ok(calls[2].args.includes("deploy"));
    assert.ok(calls[2].args.includes("--config"));
    assert.ok(calls[2].args.includes("wrangler.orders.toml"));
    assert.strictEqual(calls[2].env, customEnv);

    assert.strictEqual(calls[3].cwd, repoRoot);
    assert.ok(calls[3].args.includes("deploy"));
    assert.strictEqual(calls[3].env, customEnv);

    assert.strictEqual(calls[4].cwd, cmsAuthDir);
    assert.ok(calls[4].args.includes("deploy"));
    assert.strictEqual(calls[4].env, customEnv);
  });

  await test("runDeployTargets aborts before storefront deploy when D1 migration fails", () => {
    const repoRoot = path.resolve(__dirname, "..");
    const workersDir = path.join(repoRoot, "workers");
    const calls = [];
    const runStep = (cmd, args, cwd) => {
      calls.push({ cmd, args, cwd });
      if (args.includes("d1") && args.includes("--json")) {
        return {
          ok: true,
          status: 0,
          stdout: '[{"results":[{"version":1}],"success":true}]',
          stderr: ""
        };
      }
      return { ok: true, status: 0, stdout: "", stderr: "" };
    };

    assert.throws(
      () =>
        runDeployTargets(
          repoRoot,
          { deployWorker: true, deployCmsAuth: true, staging: false, dryRun: false },
          runStep
        ),
      /Refusing automatic schema\.sql apply/
    );

    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].cwd, workersDir);
    assert.ok(calls[0].args.includes("d1"));
  });

  await test("runDeployTargets aborts before storefront deploy when checkout Worker deploy fails", () => {
    const repoRoot = path.resolve(__dirname, "..");
    const workersDir = path.join(repoRoot, "workers");
    const calls = [];
    const runStep = (cmd, args, cwd) => {
      calls.push({ cmd, args, cwd });
      if (args.includes("d1") && args.includes("--json")) {
        return {
          ok: true,
          status: 0,
          stdout: '[{"results":[{"version":9999}],"success":true}]',
          stderr: ""
        };
      }
      if (cwd === workersDir && args.includes("deploy")) {
        return { ok: false, status: 1, stdout: "", stderr: "worker deploy failed" };
      }
      return { ok: true, status: 0, stdout: "", stderr: "" };
    };

    assert.throws(
      () =>
        runDeployTargets(
          repoRoot,
          { deployWorker: true, deployCmsAuth: true, staging: false, dryRun: false },
          runStep
        ),
      /wrangler deploy failed/
    );

    assert.strictEqual(calls.length, 2);
    assert.strictEqual(calls[0].cwd, workersDir);
    assert.ok(calls[0].args.includes("d1"));
    assert.strictEqual(calls[1].cwd, workersDir);
    assert.ok(calls[1].args.includes("deploy"));
    assert.ok(!calls.some((c) => c.cwd === repoRoot));
  });

  await test("runDeployTargets deploys storefront only when --deploy-worker is not set", () => {
    const repoRoot = path.resolve(__dirname, "..");
    const calls = [];
    const runStep = (cmd, args, cwd) => {
      calls.push({ cmd, args, cwd });
      return { ok: true, status: 0, stdout: "", stderr: "" };
    };

    runDeployTargets(
      repoRoot,
      { deployWorker: false, deployCmsAuth: false, staging: false, dryRun: false },
      runStep
    );

    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].cwd, repoRoot);
    assert.ok(calls[0].args.includes("deploy"));
    assert.ok(!calls[0].args.includes("--dry-run"));
    assert.ok(!calls[0].args.includes("--env"));
  });

  await test("runDeployTargets preserves --dry-run and --staging backend-first ordering", () => {
    const repoRoot = path.resolve(__dirname, "..");
    const workersDir = path.join(repoRoot, "workers");
    const cmsAuthDir = path.join(repoRoot, "cms-auth");

    const dryCalls = [];
    runDeployTargets(
      repoRoot,
      { deployWorker: true, deployCmsAuth: false, staging: false, dryRun: true },
      (cmd, args, cwd) => {
        dryCalls.push({ cmd, args, cwd });
        return { ok: true, status: 0, stdout: "", stderr: "" };
      }
    );
    assert.strictEqual(dryCalls.length, 3);
    assert.strictEqual(dryCalls[0].cwd, workersDir);
    assert.ok(dryCalls[0].args.includes("--dry-run"));
    assert.ok(!dryCalls[0].args.includes("--config"));
    assert.strictEqual(dryCalls[1].cwd, workersDir);
    assert.ok(dryCalls[1].args.includes("--dry-run"));
    assert.ok(dryCalls[1].args.includes("wrangler.orders.toml"));
    assert.strictEqual(dryCalls[2].cwd, repoRoot);
    assert.ok(dryCalls[2].args.includes("--dry-run"));

    const stagingCalls = [];
    runDeployTargets(
      repoRoot,
      { deployWorker: true, deployCmsAuth: true, staging: true, dryRun: false },
      (cmd, args, cwd) => {
        stagingCalls.push({ cmd, args, cwd });
        return { ok: true, status: 0, stdout: "", stderr: "" };
      }
    );
    assert.strictEqual(stagingCalls.length, 4);
    assert.strictEqual(stagingCalls[0].cwd, workersDir);
    assert.ok(stagingCalls[0].args.includes("--env"));
    assert.ok(stagingCalls[0].args.includes("staging"));
    assert.ok(!stagingCalls[0].args.includes("--config"));
    assert.strictEqual(stagingCalls[1].cwd, workersDir);
    assert.ok(stagingCalls[1].args.includes("--env"));
    assert.ok(stagingCalls[1].args.includes("staging"));
    assert.ok(stagingCalls[1].args.includes("wrangler.orders.toml"));
    assert.strictEqual(stagingCalls[2].cwd, repoRoot);
    assert.ok(stagingCalls[2].args.includes("--env"));
    assert.ok(stagingCalls[2].args.includes("staging"));
    assert.strictEqual(stagingCalls[3].cwd, cmsAuthDir);
    assert.ok(!stagingCalls[3].args.includes("--env"));
  });

  console.log(`\ndeploy-site.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
