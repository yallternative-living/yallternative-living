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
 *     --dry-run          Build dist/ and run `wrangler deploy --dry-run`
 *     --skip-qa          Skip `npm run qa:local` before building
 *     --allow-dirty      Allow deploying with uncommitted git changes
 *     --staging          Deploy to `[env.staging]` (`yallternative-site-staging`)
 *     --deploy-worker    Also deploy `workers/` (`yallternative-checkout`)
 *     --deploy-cms-auth  Also deploy `cms-auth/` (`yallternative-cms-auth`)
 *     --skip-verify      Skip post-deploy live verification
 *     --skip-indexnow    Skip IndexNow ping after live verification
 *     --out <dir>        Custom output directory (defaults to `<root>/dist`)
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { isJournalEnabled, verifyPublishDir, PUBLISH_DIR_NAME } = require("./prepare-publish");
const { MARKER } = require("./minify-assets");

const DEFAULT_ROOT = path.resolve(__dirname, "..");
const WRANGLER_VERSION = "4.177.0";
const SITE_ORIGIN = "https://yallternativeliving.com";
const VERSION_FILE_NAME = "_version.txt";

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

function defaultRunStep(cmd, args, cwd, capture) {
  const res = spawnSync(cmd, args, {
    cwd,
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

/**
 * Applies `workers/schema.sql` and upserts `schema_version` to `SCHEMA_VERSION`
 * against the target remote D1 database before deploying the checkout Worker.
 *
 * @param {string} workersDir
 * @param {{ staging?: boolean, dryRun?: boolean }} opts
 * @param {function} runStep
 * @param {number} [schemaVersion]
 * @returns {{ skipped: boolean, dryRun?: boolean, dbName?: string, version?: number }}
 */
function runD1SchemaMigration(workersDir, opts, runStep, schemaVersion) {
  const dbName = opts.staging ? "yallternative-state-staging" : "yallternative-state";
  if (opts.staging && !hasActiveStagingD1Binding(workersDir)) {
    console.log(
      `Skipping D1 schema migration for staging: [[env.staging.d1_databases]] is not bound in workers/wrangler.toml.`
    );
    return { skipped: true, dbName };
  }

  const version =
    typeof schemaVersion === "number" ? schemaVersion : readSchemaVersion(path.dirname(workersDir));

  const baseArgs = ["--yes", `wrangler@${WRANGLER_VERSION}`, "d1", "execute", dbName, "--remote"];
  if (opts.staging) baseArgs.push("--env", "staging");

  const schemaArgs = [...baseArgs, "--file=schema.sql"];
  const versionSql =
    `INSERT INTO schema_version (id, version, applied_at) VALUES (1, ${version}, CAST(strftime('%s','now') AS INTEGER) * 1000) ` +
    `ON CONFLICT(id) DO UPDATE SET version = excluded.version, applied_at = excluded.applied_at;`;
  const versionArgs = [...baseArgs, "--command", versionSql];

  if (opts.dryRun) {
    console.log(`[dry-run] Would apply D1 schema: npx ${schemaArgs.join(" ")}`);
    console.log(`[dry-run] Would stamp schema_version=${version}: npx ${versionArgs.join(" ")}`);
    return { skipped: true, dryRun: true, dbName, version };
  }

  const schemaRes = runStep("npx", schemaArgs, workersDir, false);
  if (!schemaRes.ok) {
    throw new Error(
      `wrangler d1 execute (schema.sql) failed for ${dbName} (exit ${schemaRes.status}).`
    );
  }

  const versionRes = runStep("npx", versionArgs, workersDir, false);
  if (!versionRes.ok) {
    throw new Error(
      `wrangler d1 execute (schema_version=${version}) failed for ${dbName} (exit ${versionRes.status}).`
    );
  }

  return { skipped: false, dbName, version };
}

function runWranglerDeploy(cwd, opts, runStep) {
  const args = ["--yes", `wrangler@${WRANGLER_VERSION}`, "deploy"];
  if (opts.staging) args.push("--env", "staging");
  if (opts.dryRun) args.push("--dry-run");
  const res = runStep("npx", args, cwd, false);
  if (!res.ok) {
    throw new Error(`wrangler deploy failed in ${cwd} (exit ${res.status}).`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const root = DEFAULT_ROOT;

  if (!opts.allowDirty && !opts.buildOnly && !opts.dryRun) {
    checkCleanTree(root, defaultRunStep);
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

  console.log(`Deploying storefront via wrangler@${WRANGLER_VERSION}...`);
  runWranglerDeploy(root, opts, defaultRunStep);

  if (opts.deployWorker) {
    const workersDir = path.join(root, "workers");
    console.log(`Applying D1 schema migrations via wrangler@${WRANGLER_VERSION}...`);
    runD1SchemaMigration(workersDir, opts, defaultRunStep);
    console.log(`Deploying checkout Worker (workers/) via wrangler@${WRANGLER_VERSION}...`);
    runWranglerDeploy(workersDir, opts, defaultRunStep);
  }

  if (opts.deployCmsAuth) {
    console.log(`Deploying CMS auth Worker (cms-auth/) via wrangler@${WRANGLER_VERSION}...`);
    runWranglerDeploy(
      path.join(root, "cms-auth"),
      Object.assign({}, opts, { staging: false }),
      defaultRunStep
    );
  }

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
  SITE_ORIGIN,
  VERSION_FILE_NAME,
  BUILD_STEPS,
  parseArgs,
  checkCleanTree,
  buildDist,
  runD1SchemaMigration,
  verifyLiveDeploy
};
