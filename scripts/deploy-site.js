#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Local-first build and Cloudflare Workers deploy CLI for
 * Y'allternative Living (`yallternative-site`, plus optional
 * `yallternative-checkout` and `yallternative-cms-auth`).
 *
 * Pipeline (`buildDist`):
 *   1. node scripts/optimize-images.js --require-sharp
 *   2. node scripts/generate-maskable-icons.js
 *   3. node scripts/generate-og-cards.js
 *   4. node scripts/build-site-data.js
 *   5. node scripts/build-security-headers.js
 *   6. node scripts/prepare-publish.js (copies allow-list into dist/)
 *   7. node scripts/minify-assets.js --root dist (never mutates tracked source)
 *   8. Write ephemeral dist/_version.txt with HEAD commit SHA
 *   9. Re-verify dist/ via verifyPublishDir()
 *
 * Usage:
 *   node scripts/deploy-site.js [options]
 *     --build-only       Build and verify dist/ without deploying
 *     --check-version    Compare HEAD against live _version.txt ancestry (skips downgrades)
 *     --allow-same-sha   With --check-version, permit redeploying when live _version.txt equals HEAD
 *     --verify-only      Verify live production matches HEAD, sw.js CACHE_NAME, minified CSS & /api/health
 *     --migrate-d1-only  Run the D1 schema_version probe/fresh-bootstrap check without deploying
 *     --dry-run          Build dist/ and run `wrangler deploy --dry-run`
 *     --skip-qa          Skip `npm run qa:local` before building
 *     --allow-dirty      Allow deploying with uncommitted git changes
 *     --staging          Deploy to `[env.staging]` (`yallternative-site-staging`)
 *     --deploy-worker    Also deploy `workers/` (`yallternative-checkout` + `yallternative-orders`)
 *     --deploy-cms-auth  Also deploy `cms-auth/` (`yallternative-cms-auth`)
 *     --skip-verify      Skip post-deploy live verification
 *     --skip-indexnow    Skip IndexNow ping after live verification
 *     --out <dir>        Custom output directory (defaults to `<root>/dist`)
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { isJournalEnabled, verifyPublishDir, PUBLISH_DIR_NAME } = require("./prepare-publish");
const { MARKER } = require("./minify-assets");

const DEFAULT_ROOT = path.resolve(__dirname, "..");
const WRANGLER_VERSION = "4.177.0";
const EXPECTED_ACCOUNT_ID = "82a609d5472582e7e8da06e7396002d0";
const EXPECTED_ACCOUNT_LABEL = "Y.allternative.living@gmail.com";
const SITE_ORIGIN = "https://yallternativeliving.com";
const VERSION_FILE_NAME = "_version.txt";
const PROJECT_ENV_KEYS = new Set(["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"]);

const BUILD_STEPS = [
  { name: "optimize-images", args: ["scripts/optimize-images.js", "--require-sharp"] },
  { name: "generate-maskable-icons", args: ["scripts/generate-maskable-icons.js"] },
  { name: "generate-og-cards", args: ["scripts/generate-og-cards.js"] },
  { name: "build-site-data", args: ["scripts/build-site-data.js"] },
  { name: "build-security-headers", args: ["scripts/build-security-headers.js"] }
];

/**
 * Parses CLI flags for `scripts/deploy-site.js`.
 *
 * @param {!Array<string>} argv
 * @returns {{
 *   buildOnly: boolean,
 *   checkVersion: boolean,
 *   allowSameSha: boolean,
 *   verifyOnly: boolean,
 *   migrateD1Only: boolean,
 *   dryRun: boolean,
 *   skipQa: boolean,
 *   allowDirty: boolean,
 *   staging: boolean,
 *   deployWorker: boolean,
 *   deployCmsAuth: boolean,
 *   skipVerify: boolean,
 *   skipIndexNow: boolean,
 *   outDir: (string|null)
 * }}
 */
function parseArgs(argv) {
  const opts = {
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
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--build-only") opts.buildOnly = true;
    else if (arg === "--check-version") opts.checkVersion = true;
    else if (arg === "--allow-same-sha") opts.allowSameSha = true;
    else if (arg === "--verify-only") opts.verifyOnly = true;
    else if (arg === "--migrate-d1-only") opts.migrateD1Only = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--skip-qa") opts.skipQa = true;
    else if (arg === "--allow-dirty") opts.allowDirty = true;
    else if (arg === "--staging") opts.staging = true;
    else if (arg === "--deploy-worker") opts.deployWorker = true;
    else if (arg === "--deploy-cms-auth") opts.deployCmsAuth = true;
    else if (arg === "--skip-verify") opts.skipVerify = true;
    else if (arg === "--skip-indexnow") opts.skipIndexNow = true;
    else if (arg === "--out" && argv[i + 1]) opts.outDir = argv[++i];
    else if (arg.startsWith("--out=")) opts.outDir = arg.slice("--out=".length);
    else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }
  return opts;
}

function defaultRunStep(cmd, args, cwd, capture, env) {
  const res = spawnSync(cmd, args, {
    cwd,
    env: env || process.env,
    encoding: "utf8",
    stdio: capture ? "pipe" : "inherit"
  });
  return {
    ok: res.status === 0 && !res.signal,
    status: res.status === null ? 1 : res.status,
    stdout: res.stdout || "",
    stderr: res.stderr || ""
  };
}

/**
 * Loads optional project-scoped Cloudflare credentials from gitignored
 * `.env.local` (or `.env`) without overriding keys already present in
 * `baseEnv`, and enforces `EXPECTED_ACCOUNT_ID` so deploys can never target a
 * different Cloudflare account.
 *
 * @param {string} root
 * @param {NodeJS.ProcessEnv} [baseEnv]
 * @returns {NodeJS.ProcessEnv}
 */
function loadProjectEnv(root, baseEnv) {
  const env = Object.assign({}, baseEnv || process.env);
  for (const filename of [".env.local", ".env"]) {
    const filePath = path.join(root, filename);
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed
        .slice(0, eq)
        .trim()
        .replace(/^export\s+/, "");
      if (!PROJECT_ENV_KEYS.has(key) || env[key]) continue;
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
        (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
      ) {
        val = val.slice(1, -1);
      }
      if (val) env[key] = val;
    }
  }
  if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_ACCOUNT_ID !== EXPECTED_ACCOUNT_ID) {
    throw new Error(
      `Refusing to deploy: CLOUDFLARE_ACCOUNT_ID (${env.CLOUDFLARE_ACCOUNT_ID}) does not match ` +
        `expected ${EXPECTED_ACCOUNT_LABEL} account (${EXPECTED_ACCOUNT_ID}).`
    );
  }
  env.CLOUDFLARE_ACCOUNT_ID = EXPECTED_ACCOUNT_ID;
  return env;
}

/**
 * Verifies the active Wrangler authentication has access to the pinned
 * Y'allternative Living Cloudflare account before attempting a live deploy.
 *
 * @param {string} root
 * @param {function} runStep
 * @param {NodeJS.ProcessEnv} [env]
 */
function verifyCloudflareAccount(root, runStep, env) {
  const activeEnv = env || process.env;
  if (activeEnv.CLOUDFLARE_ACCOUNT_ID && activeEnv.CLOUDFLARE_ACCOUNT_ID !== EXPECTED_ACCOUNT_ID) {
    throw new Error(
      `Refusing to deploy: CLOUDFLARE_ACCOUNT_ID (${activeEnv.CLOUDFLARE_ACCOUNT_ID}) does not match ` +
        `expected ${EXPECTED_ACCOUNT_LABEL} account (${EXPECTED_ACCOUNT_ID}).`
    );
  }
  const res = runStep(
    "npx",
    ["--yes", `wrangler@${WRANGLER_VERSION}`, "whoami"],
    root,
    true,
    activeEnv
  );
  const combined = `${res.stdout || ""}\n${res.stderr || ""}`;
  if (!res.ok || !combined.includes(EXPECTED_ACCOUNT_ID)) {
    throw new Error(
      `Refusing to deploy: Wrangler is not authenticated to ${EXPECTED_ACCOUNT_LABEL} ` +
        `(expected account ID ${EXPECTED_ACCOUNT_ID}). ` +
        `Wrangler OAuth logins are machine-global, so signing into another project overrides it. ` +
        `Recommended fix: put a scoped CLOUDFLARE_API_TOKEN for ${EXPECTED_ACCOUNT_LABEL} in ` +
        `gitignored .env.local (or run \`npx wrangler logout && npx wrangler login\`).`
    );
  }
}

function checkCleanTree(root, runStep) {
  const res = runStep("git", ["status", "--porcelain"], root, true);
  if (!res.ok) {
    throw new Error("Could not inspect git status before deploy.");
  }
  const dirty = res.stdout.trim();
  if (dirty) {
    throw new Error(
      "Refusing to deploy from a dirty working tree. Commit/stash changes or pass --allow-dirty:\n" +
        dirty
    );
  }
}

function readGitSha(root, runStep) {
  const res = runStep("git", ["rev-parse", "HEAD"], root, true);
  const sha = res.ok ? res.stdout.trim() : "";
  if (!/^[0-9a-f]{40}$/i.test(sha)) {
    throw new Error(`Could not determine git HEAD commit SHA (got "${sha}").`);
  }
  return sha;
}

function readLocalCacheName(root) {
  const swText = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  const match = swText.match(
    /const\s+CACHE_NAME\s*=\s*['"](yallternative-cache-v[0-9a-f]{12})['"];/
  );
  if (!match) {
    throw new Error("Could not extract CACHE_NAME from local sw.js.");
  }
  return match[1];
}

/**
 * Runs the ordered build pipeline into `outDir`, minifies inside `outDir`,
 * stamps ephemeral `_version.txt`, and re-verifies the staged output.
 *
 * @param {object} [options]
 * @param {string} [options.root]
 * @param {string|null} [options.outDir]
 * @param {function} [options.runStep]
 * @param {string} [options.sha]
 * @returns {{ outDir: string, sha: string }}
 */
function buildDist(options) {
  const opts = options || {};
  const root = path.resolve(opts.root || DEFAULT_ROOT);
  const outDir = path.resolve(opts.outDir || path.join(root, PUBLISH_DIR_NAME));
  const runStep = opts.runStep || defaultRunStep;

  for (const step of BUILD_STEPS) {
    const res = runStep(process.execPath, step.args, root, false);
    if (!res.ok) {
      throw new Error(`Build step "${step.name}" failed (exit ${res.status}).`);
    }
  }

  const prepareArgs = ["scripts/prepare-publish.js"];
  if (opts.outDir) prepareArgs.push("--out", outDir);
  const prepRes = runStep(process.execPath, prepareArgs, root, false);
  if (!prepRes.ok) {
    throw new Error(`Build step "prepare-publish" failed (exit ${prepRes.status}).`);
  }

  const minifyRes = runStep(
    process.execPath,
    ["scripts/minify-assets.js", "--root", outDir],
    root,
    false
  );
  if (!minifyRes.ok) {
    throw new Error(`Build step "minify-assets" failed (exit ${minifyRes.status}).`);
  }

  const sha = opts.sha || readGitSha(root, runStep);
  const versionPath = path.join(outDir, VERSION_FILE_NAME);
  fs.writeFileSync(versionPath, sha + "\n", "utf8");

  const journalEnabled = isJournalEnabled(root);
  const problems = verifyPublishDir(outDir, { journalEnabled });
  try {
    if (fs.statSync(versionPath).size === 0) {
      problems.push(`empty in the publish directory: ${VERSION_FILE_NAME}`);
    }
  } catch {
    problems.push(`missing from the publish directory: ${VERSION_FILE_NAME}`);
  }
  if (problems.length) {
    throw new Error("dist/ verification failed:\n  - " + problems.join("\n  - "));
  }

  return { outDir, sha };
}

function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchText(url, fetchImpl) {
  const res = await fetchImpl(url, {
    headers: { "Cache-Control": "no-cache" },
    signal: AbortSignal.timeout(6000)
  });
  const text = await res.text();
  return { ok: res.ok, status: res.status, text };
}

/**
 * Compares local `HEAD` against live `https://yallternativeliving.com/_version.txt`
 * using `git merge-base --is-ancestor` so out-of-order runs never downgrade
 * production.
 *
 * - Unreachable / invalid `_version.txt`: logs a warning and proceeds so an
 *   outage never blocks recovery.
 * - `liveSha === headSha`: skips unless `allowSameSha` is true (e.g. event
 *   rollover rebuilds).
 * - `headSha` strictly behind `liveSha` (`merge-base --is-ancestor HEAD LIVE`):
 *   always skips, even when `allowSameSha` is true.
 * - `headSha` ahead of `liveSha` (or `liveSha` not in local git history):
 *   proceeds with deploy.
 *
 * @param {object} [options]
 * @param {string} [options.root]
 * @param {string} [options.sha]
 * @param {boolean} [options.allowSameSha]
 * @param {string} [options.origin]
 * @param {string} [options.githubRepository]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {function} [options.runStep]
 * @param {function(string): void} [options.log]
 * @param {function(string): void} [options.warn]
 * @returns {Promise<{
 *   shouldDeploy: boolean,
 *   status: ("ahead"|"equal"|"behind"|"unreachable"|"unknown-live"),
 *   headSha: string,
 *   liveSha: (string|null)
 * }>}
 */
async function checkLiveVersion(options) {
  const opts = options || {};
  const root = path.resolve(opts.root || DEFAULT_ROOT);
  const runStep = opts.runStep || defaultRunStep;
  const fetchImpl = opts.fetchImpl || fetch;
  const origin = (opts.origin || SITE_ORIGIN).replace(/\/+$/, "");
  const allowSameSha = Boolean(opts.allowSameSha);
  const githubRepository =
    opts.githubRepository !== undefined
      ? opts.githubRepository
      : process.env.GITHUB_REPOSITORY || "";
  const log = opts.log || console.log;
  const warn = opts.warn || console.warn;

  const headSha = (opts.sha || readGitSha(root, runStep)).trim().toLowerCase();
  const url = `${origin}/${VERSION_FILE_NAME}?ci=${encodeURIComponent(headSha)}`;

  let liveSha;
  try {
    const res = await fetchText(url, fetchImpl);
    if (!res.ok) {
      warn(
        `Warning: live ${VERSION_FILE_NAME} returned HTTP ${res.status}; proceeding with deploy.`
      );
      return { shouldDeploy: true, status: "unreachable", headSha, liveSha: null };
    }
    liveSha = res.text.trim().toLowerCase();
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    warn(`Warning: could not fetch live ${VERSION_FILE_NAME} (${msg}); proceeding with deploy.`);
    return { shouldDeploy: true, status: "unreachable", headSha, liveSha: null };
  }

  if (!/^[0-9a-f]{40}$/.test(liveSha)) {
    warn(
      `Warning: live ${VERSION_FILE_NAME} did not contain a 40-char commit SHA (got "${liveSha.slice(0, 60)}"); proceeding with deploy.`
    );
    return { shouldDeploy: true, status: "unreachable", headSha, liveSha: null };
  }

  log(`HEAD_SHA=${headSha}`);
  log(`LIVE_SHA=${liveSha}`);

  if (liveSha === headSha) {
    if (allowSameSha) {
      log(
        `Production is already at HEAD (${liveSha}), and --allow-same-sha is set; proceeding with deploy.`
      );
      return { shouldDeploy: true, status: "equal", headSha, liveSha };
    }
    log(`Production is already at HEAD (${liveSha}); skipping deploy.`);
    return { shouldDeploy: false, status: "equal", headSha, liveSha };
  }

  let liveCommitKnown = runStep("git", ["cat-file", "-e", `${liveSha}^{commit}`], root, true).ok;
  if (!liveCommitKnown) {
    const remote = githubRepository ? `https://github.com/${githubRepository}.git` : "origin";
    const shallowRes = runStep("git", ["rev-parse", "--is-shallow-repository"], root, true);
    const isShallow = shallowRes.ok && shallowRes.stdout.trim() === "true";
    const fetchArgs = ["fetch", "--no-tags", "--filter=blob:none"];
    if (isShallow) fetchArgs.push("--unshallow");
    fetchArgs.push(remote, "main");
    runStep("git", fetchArgs, root, true);
    liveCommitKnown = runStep("git", ["cat-file", "-e", `${liveSha}^{commit}`], root, true).ok;
  }

  if (!liveCommitKnown) {
    warn(
      `Warning: live commit ${liveSha} is not present in local git history; proceeding with deploy.`
    );
    return { shouldDeploy: true, status: "unknown-live", headSha, liveSha };
  }

  const ancestorRes = runStep("git", ["merge-base", "--is-ancestor", headSha, liveSha], root, true);
  if (ancestorRes.ok) {
    log(`Production (${liveSha}) is already ahead of HEAD (${headSha}); skipping deploy.`);
    return { shouldDeploy: false, status: "behind", headSha, liveSha };
  }

  log(`HEAD (${headSha}) is ahead of live (${liveSha}); proceeding with deploy.`);
  return { shouldDeploy: true, status: "ahead", headSha, liveSha };
}

/**
 * Verifies the live storefront serves the just-deployed commit, matching
 * service-worker `CACHE_NAME`, minified CSS marker, and healthy `/api/health`.
 *
 * @param {object} options
 * @param {string} options.sha
 * @param {string} options.cacheName
 * @param {string} [options.origin]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {number} [options.attempts]
 * @param {number} [options.delayMs]
 * @param {function(string): void} [options.log]
 */
async function verifyLiveDeploy(options) {
  const sha = options.sha;
  const cacheName = options.cacheName;
  const origin = (options.origin || SITE_ORIGIN).replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl || fetch;
  const attempts = options.attempts || 12;
  const delayMs = options.delayMs !== undefined ? options.delayMs : 5000;
  const log = options.log || console.log;

  const deadline = Date.now() + attempts * delayMs + 10000;
  let lastSummary = "";

  for (let i = 1; i <= attempts; i++) {
    if (i > 1 && Date.now() >= deadline) break;
    const qs = `?ci=${encodeURIComponent(sha)}`;
    try {
      const [verRes, swRes, cssRes, healthRes] = await Promise.all([
        fetchText(`${origin}/${VERSION_FILE_NAME}${qs}`, fetchImpl),
        fetchText(`${origin}/sw.js${qs}`, fetchImpl),
        fetchText(`${origin}/assets/css/styles.css${qs}`, fetchImpl),
        fetchText(`${origin}/api/health${qs}`, fetchImpl)
      ]);
      const gotVer = verRes.ok ? verRes.text.trim() : `HTTP ${verRes.status}`;
      const gotSwOk = swRes.ok && swRes.text.includes(cacheName);
      const gotCssOk = cssRes.ok && cssRes.text.includes(MARKER);
      let healthOk = false;
      if (healthRes.ok) {
        try {
          const parsed = JSON.parse(healthRes.text);
          healthOk = Boolean(parsed && parsed.ok === true);
        } catch {
          healthOk = false;
        }
      }

      if (gotVer === sha && gotSwOk && gotCssOk && healthOk) {
        log(`Verified live deploy: ${sha} (${cacheName}, minified CSS, /api/health ok)`);
        return true;
      }
      lastSummary = `version=${gotVer}, swMatch=${gotSwOk}, cssMinified=${gotCssOk}, healthOk=${healthOk}`;
      log(`Attempt ${i}/${attempts}: ${lastSummary}`);
    } catch (err) {
      lastSummary = err && err.message ? err.message : String(err);
      log(`Attempt ${i}/${attempts}: ${lastSummary}`);
    }
    if (i < attempts && delayMs > 0) await pause(delayMs);
  }

  throw new Error(`Live deploy verification failed for ${sha} (${lastSummary}).`);
}

function readSchemaVersion(root) {
  const migrationsPath = path.join(root, "workers", "state", "migrations.js");
  const src = fs.readFileSync(migrationsPath, "utf8");
  const match = /export\s+const\s+SCHEMA_VERSION\s*=\s*(\d+)\s*;/.exec(src);
  if (!match) {
    throw new Error(`Could not locate SCHEMA_VERSION in ${migrationsPath}.`);
  }
  return Number(match[1]);
}

function hasActiveStagingD1Binding(workersDir) {
  const tomlPath = path.join(workersDir, "wrangler.toml");
  if (!fs.existsSync(tomlPath)) return false;
  const toml = fs.readFileSync(tomlPath, "utf8");
  return /^\s*\[\[env\.staging\.d1_databases\]\]/m.test(toml);
}

function parseD1SchemaVersionJson(stdout) {
  const raw = String(stdout || "");
  const start = raw.indexOf("[");
  if (start === -1) {
    throw new Error(`Could not parse Wrangler D1 JSON output: ${raw.trim().slice(0, 200)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw.slice(start));
  } catch (err) {
    throw new Error(`Invalid Wrangler D1 JSON output: ${err && err.message}`, { cause: err });
  }
  const entry = Array.isArray(parsed) ? parsed[0] : null;
  if (!entry || entry.success === false || !Array.isArray(entry.results)) {
    throw new Error(`Unexpected Wrangler D1 JSON payload: ${raw.slice(start, start + 200)}`);
  }
  if (entry.results.length === 0) return 0;
  const version = Number(entry.results[0] && entry.results[0].version);
  if (!Number.isFinite(version)) {
    throw new Error(`Invalid schema_version row in D1 output: ${JSON.stringify(entry.results[0])}`);
  }
  return version;
}

function stampVersionSql(v) {
  return (
    `INSERT INTO schema_version (id, version, applied_at) VALUES (1, ${v}, CAST(strftime('%s','now') AS INTEGER) * 1000) ` +
    `ON CONFLICT(id) DO UPDATE SET version = excluded.version, applied_at = excluded.applied_at;`
  );
}

/**
 * Probes remote `schema_version` before applying `workers/schema.sql` or
 * explicit versioned upgrade files under `workers/migrations/v<N>.sql`.
 * Skips when already current (`current >= target`). When
 * `0 < current < target`, applies every consecutive `migrations/v<N>.sql` and
 * stamps `schema_version` after each step if the entire range is present;
 * otherwise refuses automatic apply because `schema.sql` is fresh-bootstrap
 * only. Applies `schema.sql` + upserts `schema_version` only on fresh empty
 * databases (`no such table` or empty `schema_version`).
 *
 * @param {string} workersDir
 * @param {{ staging?: boolean, dryRun?: boolean }} opts
 * @param {function} runStep
 * @param {number} [schemaVersion]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ skipped: boolean, dryRun?: boolean, alreadyCurrent?: boolean, upgraded?: boolean, fromVersion?: number, appliedVersions?: number[], currentVersion?: number, dbName?: string, version?: number }}
 */
function runD1SchemaMigration(workersDir, opts, runStep, schemaVersion, env) {
  const dbName = opts.staging ? "yallternative-state-staging" : "yallternative-state";
  if (opts.staging && !hasActiveStagingD1Binding(workersDir)) {
    console.log(
      `Skipping D1 schema migration for staging: [[env.staging.d1_databases]] is not bound in workers/wrangler.toml.`
    );
    return { skipped: true, dbName };
  }

  const version =
    typeof schemaVersion === "number" ? schemaVersion : readSchemaVersion(path.dirname(workersDir));

  const baseArgs = [
    "--yes",
    `wrangler@${WRANGLER_VERSION}`,
    "d1",
    "execute",
    dbName,
    "--remote",
    "--yes"
  ];
  if (opts.staging) baseArgs.push("--env", "staging");

  const probeArgs = [
    ...baseArgs,
    "--json",
    "--command",
    "SELECT version FROM schema_version WHERE id = 1;"
  ];
  const schemaArgs = [...baseArgs, "--file=schema.sql"];
  const versionArgs = [...baseArgs, "--command", stampVersionSql(version)];

  if (opts.dryRun) {
    console.log(`[dry-run] Would probe D1 schema_version: npx ${probeArgs.join(" ")}`);
    console.log(`[dry-run] Would apply D1 schema (if fresh): npx ${schemaArgs.join(" ")}`);
    console.log(
      `[dry-run] Would stamp schema_version=${version} (if fresh): npx ${versionArgs.join(" ")}`
    );
    return { skipped: true, dryRun: true, dbName, version };
  }

  const probeRes = runStep("npx", probeArgs, workersDir, true, env);
  if (probeRes.ok) {
    const currentVersion = parseD1SchemaVersionJson(probeRes.stdout);
    if (currentVersion >= version) {
      console.log(
        `D1 schema for ${dbName} is already at v${currentVersion} (>= v${version}); skipping migration.`
      );
      return { skipped: true, alreadyCurrent: true, dbName, currentVersion, version };
    }
    if (currentVersion > 0 && currentVersion < version) {
      const migrationsDir = path.join(workersDir, "migrations");
      const steps = [];
      for (let v = currentVersion + 1; v <= version; v += 1) {
        if (!fs.existsSync(path.join(migrationsDir, `v${v}.sql`))) {
          throw new Error(
            `Refusing automatic schema.sql apply on ${dbName}: remote D1 is at v${currentVersion}, target is v${version}. ` +
              `workers/schema.sql is fresh-bootstrap only (no ALTER/rebuild steps); run an explicit upgrade SQL migration ` +
              `for v${currentVersion}->v${version} before deploying.`
          );
        }
        steps.push(v);
      }
      for (const v of steps) {
        const sqlPath = path.join(migrationsDir, `v${v}.sql`);
        const rawSql = fs.readFileSync(sqlPath, "utf8").trim();
        const combinedSql = `${rawSql}${rawSql.endsWith(";") ? "" : ";"}\n${stampVersionSql(v)}\n`;
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yl-d1-mig-"));
        const tmpFile = path.join(tmpDir, `v${v}.sql`);
        fs.writeFileSync(tmpFile, combinedSql, "utf8");
        try {
          const migArgs = [...baseArgs, `--file=${tmpFile}`];
          const migRes = runStep("npx", migArgs, workersDir, true, env);
          if (migRes.stdout) process.stdout.write(migRes.stdout);
          if (migRes.stderr) process.stderr.write(migRes.stderr);
          if (!migRes.ok) {
            const output = `${migRes.stderr || ""}\n${migRes.stdout || ""}`;
            const alterMatches = [
              ...rawSql.matchAll(/ALTER\s+TABLE\s+(\w+)\s+ADD\s+COLUMN\s+(\w+)\b/gi)
            ];
            if (/duplicate column name/i.test(output) && alterMatches.length > 0) {
              // Verify every additive column in this step actually exists before stamping.
              const tables = [...new Set(alterMatches.map((m) => m[1]))];
              const existingByTable = new Map();
              for (const table of tables) {
                const infoRes = runStep(
                  "npx",
                  [...baseArgs, "--json", "--command", `PRAGMA table_info(${table});`],
                  workersDir,
                  true,
                  env
                );
                if (!infoRes.ok) {
                  throw new Error(
                    `wrangler d1 execute (PRAGMA table_info(${table})) failed for ${dbName} (exit ${infoRes.status}).`
                  );
                }
                const parsed = JSON.parse(infoRes.stdout || "[]");
                const rows =
                  Array.isArray(parsed) && parsed[0] && Array.isArray(parsed[0].results)
                    ? parsed[0].results
                    : [];
                existingByTable.set(
                  table.toLowerCase(),
                  new Set(rows.map((r) => String(r.name || "").toLowerCase()))
                );
              }
              const allPresent = alterMatches.every((m) =>
                existingByTable.get(m[1].toLowerCase())?.has(m[2].toLowerCase())
              );
              if (!allPresent) {
                throw new Error(
                  `wrangler d1 execute (migrations/v${v}.sql) failed for ${dbName} with duplicate column name, and not all expected columns are present.`
                );
              }
              // Re-run only non-ALTER statements plus the version stamp if any exist.
              const nonAlterSql = rawSql
                .replace(/--[^\n]*/g, "")
                .split(";")
                .map((s) => s.trim())
                .filter((s) => s && !/^ALTER\s+TABLE\s+\w+\s+ADD\s+COLUMN\b/i.test(s));
              const retrySql =
                nonAlterSql.length > 0
                  ? `${nonAlterSql.join(";\n")};\n${stampVersionSql(v)}\n`
                  : `${stampVersionSql(v)}\n`;
              const retryFile = path.join(tmpDir, `v${v}.retry.sql`);
              fs.writeFileSync(retryFile, retrySql, "utf8");
              const retryRes = runStep(
                "npx",
                [...baseArgs, `--file=${retryFile}`],
                workersDir,
                false,
                env
              );
              if (!retryRes.ok) {
                throw new Error(
                  `wrangler d1 execute (retry migrations/v${v}.sql + schema_version=${v}) failed for ${dbName} (exit ${retryRes.status}).`
                );
              }
            } else {
              throw new Error(
                `wrangler d1 execute (migrations/v${v}.sql + schema_version=${v}) failed for ${dbName} (exit ${migRes.status}).`
              );
            }
          }
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }
      return {
        skipped: false,
        upgraded: true,
        fromVersion: currentVersion,
        appliedVersions: steps,
        dbName,
        version
      };
    }
  } else if (!/no such table/i.test(`${probeRes.stderr || ""}\n${probeRes.stdout || ""}`)) {
    throw new Error(
      `wrangler d1 execute (schema_version probe) failed for ${dbName} (exit ${probeRes.status}).`
    );
  }

  const schemaRes = runStep("npx", schemaArgs, workersDir, false, env);
  if (!schemaRes.ok) {
    throw new Error(
      `wrangler d1 execute (schema.sql) failed for ${dbName} (exit ${schemaRes.status}).`
    );
  }

  const versionRes = runStep("npx", versionArgs, workersDir, false, env);
  if (!versionRes.ok) {
    throw new Error(
      `wrangler d1 execute (schema_version=${version}) failed for ${dbName} (exit ${versionRes.status}).`
    );
  }

  return { skipped: false, dbName, version };
}

function runWranglerDeploy(cwd, opts, runStep, env, configFile) {
  const args = ["--yes", `wrangler@${WRANGLER_VERSION}`, "deploy"];
  if (configFile) args.push("--config", configFile);
  if (opts.staging) args.push("--env", "staging");
  if (opts.dryRun) args.push("--dry-run");
  const res = runStep("npx", args, cwd, false, env);
  if (!res.ok) {
    throw new Error(
      `wrangler deploy${configFile ? ` (${configFile})` : ""} failed in ${cwd} (exit ${res.status}).`
    );
  }
}

/**
 * Deploys Cloudflare Worker targets in dependency order: D1 schema migration,
 * `yallternative-checkout` (`workers/wrangler.toml`), and `yallternative-orders`
 * (`workers/wrangler.orders.toml`) first when `--deploy-worker` is set
 * (`yallternative-checkout` must deploy before `yallternative-orders` because it
 * owns the shared Durable Object classes), then `yallternative-site` (`root`),
 * and finally `yallternative-cms-auth` (`cms-auth/`) when `--deploy-cms-auth` is
 * set.
 *
 * Any backend migration or Worker deploy error throws before the storefront is
 * published.
 *
 * @param {string} root
 * @param {{ deployWorker?: boolean, deployCmsAuth?: boolean, staging?: boolean, dryRun?: boolean }} opts
 * @param {function} [runStep]
 * @param {NodeJS.ProcessEnv} [env]
 */
function runDeployTargets(root, opts, runStep, env) {
  const step = runStep || defaultRunStep;

  if (opts.deployWorker) {
    const workersDir = path.join(root, "workers");
    console.log(`Applying D1 schema migrations via wrangler@${WRANGLER_VERSION}...`);
    runD1SchemaMigration(workersDir, opts, step, undefined, env);
    console.log(`Deploying checkout Worker (workers/) via wrangler@${WRANGLER_VERSION}...`);
    runWranglerDeploy(workersDir, opts, step, env);
    console.log(
      `Deploying orders Worker (workers/wrangler.orders.toml) via wrangler@${WRANGLER_VERSION}...`
    );
    runWranglerDeploy(workersDir, opts, step, env, "wrangler.orders.toml");
  }

  console.log(`Deploying storefront via wrangler@${WRANGLER_VERSION}...`);
  runWranglerDeploy(root, opts, step, env);

  if (opts.deployCmsAuth) {
    console.log(`Deploying CMS auth Worker (cms-auth/) via wrangler@${WRANGLER_VERSION}...`);
    runWranglerDeploy(
      path.join(root, "cms-auth"),
      Object.assign({}, opts, { staging: false }),
      step,
      env
    );
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const root = DEFAULT_ROOT;

  if (opts.checkVersion) {
    const result = await checkLiveVersion({
      root,
      allowSameSha: opts.allowSameSha,
      runStep: defaultRunStep
    });
    if (process.env.GITHUB_OUTPUT) {
      const lines = [
        `should_deploy=${result.shouldDeploy ? "true" : "false"}`,
        `status=${result.status}`,
        `head_sha=${result.headSha}`,
        `live_sha=${result.liveSha || ""}`
      ];
      fs.appendFileSync(process.env.GITHUB_OUTPUT, lines.join("\n") + "\n", "utf8");
    }
    return;
  }

  if (opts.verifyOnly) {
    const sha = readGitSha(root, defaultRunStep);
    const cacheName = readLocalCacheName(root);
    await verifyLiveDeploy({ sha, cacheName });
    return;
  }

  if (opts.migrateD1Only) {
    const deployEnv = loadProjectEnv(root);
    runD1SchemaMigration(path.join(root, "workers"), opts, defaultRunStep, undefined, deployEnv);
    return;
  }

  if (!opts.allowDirty && !opts.buildOnly && !opts.dryRun) {
    checkCleanTree(root, defaultRunStep);
  }

  let deployEnv = process.env;
  if (!opts.buildOnly) {
    deployEnv = loadProjectEnv(root);
    if (!opts.dryRun) {
      console.log(`Verifying Cloudflare account (${EXPECTED_ACCOUNT_ID})...`);
      verifyCloudflareAccount(root, defaultRunStep, deployEnv);
    }
  }

  if (!opts.skipQa && !opts.buildOnly) {
    console.log("Running npm run qa:local...");
    const qaRes = defaultRunStep("npm", ["run", "qa:local"], root, false);
    if (!qaRes.ok) {
      throw new Error(`npm run qa:local failed (exit ${qaRes.status}).`);
    }
  }

  console.log("Building dist/...");
  const { outDir, sha } = buildDist({ root, outDir: opts.outDir, runStep: defaultRunStep });
  console.log(`Built and verified ${outDir} for commit ${sha}.`);

  if (opts.buildOnly) return;

  runDeployTargets(root, opts, defaultRunStep, deployEnv);

  if (opts.dryRun || opts.staging || opts.skipVerify) return;

  const cacheName = readLocalCacheName(root);
  await verifyLiveDeploy({ sha, cacheName });

  if (!opts.skipIndexNow) {
    const idxRes = defaultRunStep(process.execPath, ["scripts/submit-indexnow.js"], root, false);
    if (!idxRes.ok) {
      console.warn(
        `Warning: IndexNow notification exited ${idxRes.status}; production deploy is already verified.`
      );
    }
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err && err.message ? err.message : String(err));
    process.exit(1);
  });
}

module.exports = {
  WRANGLER_VERSION,
  EXPECTED_ACCOUNT_ID,
  EXPECTED_ACCOUNT_LABEL,
  SITE_ORIGIN,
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
};
