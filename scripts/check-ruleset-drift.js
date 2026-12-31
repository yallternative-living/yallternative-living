#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Zero-dependency drift check for the live GitHub `protect-main`
 * repository ruleset (ID 23845255).
 *
 * Queries `GET /repos/{owner}/{repo}/rulesets/{id}` (or reads a local JSON
 * payload via `--input <path>` for offline verification and unit tests) and
 * fails non-zero if enforcement mode, branch targeting, required rules,
 * required status check contexts (`doc-hygiene`, `browser`, strict policy),
 * or `bypass_actors` constraints have drifted from `AGENTS.md`.
 */

const fs = require("fs");
const path = require("path");

const DEFAULT_REPO = "yallternative-living/yallternative-living";
const DEFAULT_RULESET_ID = 23845255;
const DEFAULT_EXPECTED_APP_ID = 6469588;
const EXPECTED_RULESET_NAME = "protect-main";
const EXPECTED_TARGET = "branch";
const EXPECTED_INCLUDE_REF = "~DEFAULT_BRANCH";
const REQUIRED_RULE_TYPES = [
  "deletion",
  "non_fast_forward",
  "pull_request",
  "required_status_checks"
];
const REQUIRED_STATUS_CHECKS = ["doc-hygiene", "browser"];
const REQUEST_TIMEOUT_MS = 15000;

/**
 * Validates a GitHub Repository Ruleset API payload against the expected
 * `protect-main` security contract.
 *
 * @param {unknown} ruleset
 * @param {{ expectedId?: number, expectedName?: string, expectedAppId?: number|null, allowRedactedBypassActors?: boolean }} [options]
 * @returns {{ ok: boolean, failures: string[], summary: { id: number|null, name: string|null, enforcement: string|null, ruleTypes: string[], statusChecks: string[], bypassActors: Array<{ actor_type: string|null, actor_id: number|null, bypass_mode: string|null }>, bypassActorsRedacted: boolean } }}
 */
function validateRuleset(ruleset, options = {}) {
  const expectedId =
    options.expectedId === undefined ? DEFAULT_RULESET_ID : Number(options.expectedId);
  const expectedName =
    options.expectedName === undefined ? EXPECTED_RULESET_NAME : options.expectedName;
  const expectedAppId =
    options.expectedAppId === undefined
      ? DEFAULT_EXPECTED_APP_ID
      : options.expectedAppId === null
        ? null
        : Number(options.expectedAppId);
  const allowRedactedBypassActors = options.allowRedactedBypassActors === true;

  const failures = [];
  const summary = {
    id: null,
    name: null,
    enforcement: null,
    ruleTypes: [],
    statusChecks: [],
    bypassActors: [],
    bypassActorsRedacted: false
  };

  if (!ruleset || typeof ruleset !== "object" || Array.isArray(ruleset)) {
    failures.push("Ruleset payload is missing or not a JSON object.");
    return { ok: false, failures, summary };
  }

  summary.id = typeof ruleset.id === "number" ? ruleset.id : null;
  summary.name = typeof ruleset.name === "string" ? ruleset.name : null;
  summary.enforcement = typeof ruleset.enforcement === "string" ? ruleset.enforcement : null;

  if (Number.isFinite(expectedId) && Number(ruleset.id) !== expectedId) {
    failures.push(`Expected ruleset id ${expectedId}, got ${JSON.stringify(ruleset.id)}.`);
  }

  if (expectedName && ruleset.name !== expectedName) {
    failures.push(
      `Expected ruleset name ${JSON.stringify(expectedName)}, got ${JSON.stringify(ruleset.name)}.`
    );
  }

  if (ruleset.enforcement !== "active") {
    failures.push(`Expected enforcement "active", got ${JSON.stringify(ruleset.enforcement)}.`);
  }

  if (ruleset.target !== EXPECTED_TARGET) {
    failures.push(
      `Expected target ${JSON.stringify(EXPECTED_TARGET)}, got ${JSON.stringify(ruleset.target)}.`
    );
  }

  const refName =
    ruleset.conditions &&
    typeof ruleset.conditions === "object" &&
    ruleset.conditions.ref_name &&
    typeof ruleset.conditions.ref_name === "object"
      ? ruleset.conditions.ref_name
      : null;
  const includeRefs = refName && Array.isArray(refName.include) ? refName.include : [];
  const excludeRefs = refName && Array.isArray(refName.exclude) ? refName.exclude : [];

  if (!includeRefs.includes(EXPECTED_INCLUDE_REF)) {
    failures.push(
      `Expected conditions.ref_name.include to contain ${JSON.stringify(EXPECTED_INCLUDE_REF)}, got ${JSON.stringify(includeRefs)}.`
    );
  }

  if (excludeRefs.includes(EXPECTED_INCLUDE_REF) || excludeRefs.includes("refs/heads/main")) {
    failures.push(
      `conditions.ref_name.exclude must not exclude default branch or main, got ${JSON.stringify(excludeRefs)}.`
    );
  }

  const rules = Array.isArray(ruleset.rules) ? ruleset.rules : null;
  if (!rules) {
    failures.push("Expected ruleset.rules to be an array.");
  } else {
    const ruleMap = new Map();
    for (const rule of rules) {
      if (rule && typeof rule === "object" && typeof rule.type === "string") {
        ruleMap.set(rule.type, rule);
        summary.ruleTypes.push(rule.type);
      }
    }

    for (const reqType of REQUIRED_RULE_TYPES) {
      if (!ruleMap.has(reqType)) {
        failures.push(`Missing required rule "${reqType}".`);
      }
    }

    const statusRule = ruleMap.get("required_status_checks");
    if (statusRule) {
      const params =
        statusRule.parameters && typeof statusRule.parameters === "object"
          ? statusRule.parameters
          : {};
      if (params.strict_required_status_checks_policy !== true) {
        failures.push(
          `Expected required_status_checks.parameters.strict_required_status_checks_policy to be true, got ${JSON.stringify(params.strict_required_status_checks_policy)}.`
        );
      }

      const checks = Array.isArray(params.required_status_checks)
        ? params.required_status_checks
        : [];
      const contexts = checks
        .map((entry) => (entry && typeof entry.context === "string" ? entry.context : null))
        .filter(Boolean);
      summary.statusChecks = contexts;

      for (const reqContext of REQUIRED_STATUS_CHECKS) {
        if (!contexts.includes(reqContext)) {
          failures.push(
            `Missing required status check context "${reqContext}" (found: ${JSON.stringify(contexts)}).`
          );
        }
      }
    }
  }

  const hasBypassActorsField =
    Object.hasOwn(ruleset, "bypass_actors") && ruleset.bypass_actors !== undefined;
  if (!hasBypassActorsField) {
    if (allowRedactedBypassActors) {
      summary.bypassActorsRedacted = true;
    } else {
      failures.push(
        "Expected ruleset.bypass_actors to be an array (omitted by GitHub for read-only tokens; run with a ruleset-admin token or pass --allow-redacted-bypass-actors for read-only CI checks)."
      );
    }
  } else if (!Array.isArray(ruleset.bypass_actors)) {
    failures.push("Expected ruleset.bypass_actors to be an array.");
  } else {
    const bypassActors = ruleset.bypass_actors;
    summary.bypassActors = bypassActors.map((actor) => ({
      actor_type: actor && typeof actor.actor_type === "string" ? actor.actor_type : null,
      actor_id: actor && typeof actor.actor_id === "number" ? actor.actor_id : null,
      bypass_mode: actor && typeof actor.bypass_mode === "string" ? actor.bypass_mode : null
    }));

    if (bypassActors.length === 0) {
      failures.push(
        'bypass_actors is empty; expected the scoped main-publish GitHub App (actor_type: "Integration", bypass_mode: "always").'
      );
    }

    const nonIntegrationActors = [];
    for (const actor of bypassActors) {
      if (!actor || typeof actor !== "object") {
        nonIntegrationActors.push(JSON.stringify(actor));
        continue;
      }
      if (actor.actor_type !== "Integration") {
        nonIntegrationActors.push(
          `${JSON.stringify(actor.actor_type)} (actor_id=${JSON.stringify(actor.actor_id)})`
        );
      }
      if (actor.bypass_mode !== "always") {
        failures.push(
          `Expected Integration bypass actor (actor_id=${JSON.stringify(actor.actor_id)}) to have bypass_mode "always", got ${JSON.stringify(actor.bypass_mode)}.`
        );
      }
      if (!Number.isInteger(actor.actor_id) || actor.actor_id <= 0) {
        failures.push(
          `Expected bypass actor to have a positive integer actor_id, got ${JSON.stringify(actor.actor_id)}.`
        );
      }
    }

    if (nonIntegrationActors.length > 0) {
      failures.push(
        `bypass_actors contains forbidden non-Integration actor(s): ${nonIntegrationActors.join(", ")}. Only the scoped main-publish GitHub App may bypass protect-main.`
      );
    }

    if (bypassActors.length > 1) {
      failures.push(
        `Expected exactly 1 Integration actor in bypass_actors (the main-publish GitHub App), got ${bypassActors.length}.`
      );
    }

    if (expectedAppId !== null && Number.isInteger(expectedAppId)) {
      const hasExpected = bypassActors.some(
        (actor) => actor && actor.actor_type === "Integration" && actor.actor_id === expectedAppId
      );
      if (!hasExpected) {
        failures.push(
          `Expected Integration actor_id ${expectedAppId} in bypass_actors, got ${JSON.stringify(summary.bypassActors)}.`
        );
      }
    }
  }

  return {
    ok: failures.length === 0,
    failures,
    summary
  };
}

/**
 * Fetches a repository ruleset JSON payload from the GitHub REST API.
 *
 * @param {{ repo: string, rulesetId: number, token?: string, fetchImpl?: typeof fetch }} params
 * @returns {Promise<object>}
 */
async function fetchRuleset({ repo, rulesetId, token, fetchImpl = globalThis.fetch }) {
  if (typeof fetchImpl !== "function") {
    throw new Error("Global fetch() is unavailable in this Node.js runtime.");
  }
  const url = `https://api.github.com/repos/${repo}/rulesets/${rulesetId}`;
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "yallternative-living-ruleset-drift-check"
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetchImpl(url, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });

  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    throw new Error(
      `GitHub Rulesets API request failed (${res.status} ${res.statusText}) for ${url}: ${bodyText.slice(0, 300)}`
    );
  }

  return res.json();
}

/**
 * Parses CLI flags for `scripts/check-ruleset-drift.js`.
 *
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 */
function parseArgs(argv, env = process.env) {
  const opts = {
    inputPath: null,
    repo: env.GITHUB_REPOSITORY || DEFAULT_REPO,
    rulesetId: Number(env.RULESET_ID || DEFAULT_RULESET_ID),
    expectedAppId:
      env.EXPECTED_BYPASS_APP_ID !== undefined && env.EXPECTED_BYPASS_APP_ID !== ""
        ? Number(env.EXPECTED_BYPASS_APP_ID)
        : DEFAULT_EXPECTED_APP_ID,
    allowRedactedBypassActors: env.ALLOW_REDACTED_BYPASS_ACTORS === "true"
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--input" && argv[i + 1]) {
      opts.inputPath = argv[++i];
    } else if (arg.startsWith("--input=")) {
      opts.inputPath = arg.slice("--input=".length);
    } else if (arg === "--repo" && argv[i + 1]) {
      opts.repo = argv[++i];
    } else if (arg.startsWith("--repo=")) {
      opts.repo = arg.slice("--repo=".length);
    } else if (arg === "--ruleset-id" && argv[i + 1]) {
      opts.rulesetId = Number(argv[++i]);
    } else if (arg.startsWith("--ruleset-id=")) {
      opts.rulesetId = Number(arg.slice("--ruleset-id=".length));
    } else if (arg === "--expected-app-id" && argv[i + 1]) {
      opts.expectedAppId = Number(argv[++i]);
    } else if (arg.startsWith("--expected-app-id=")) {
      opts.expectedAppId = Number(arg.slice("--expected-app-id=".length));
    } else if (arg === "--allow-redacted-bypass-actors") {
      opts.allowRedactedBypassActors = true;
    } else if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!Number.isInteger(opts.rulesetId) || opts.rulesetId <= 0) {
    throw new Error(`Invalid ruleset ID: ${opts.rulesetId}`);
  }
  if (
    opts.expectedAppId !== null &&
    (!Number.isInteger(opts.expectedAppId) || opts.expectedAppId <= 0)
  ) {
    throw new Error(`Invalid expected app ID: ${opts.expectedAppId}`);
  }

  return opts;
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const opts = parseArgs(argv, env);
  if (opts.help) {
    console.log(
      "Usage: node scripts/check-ruleset-drift.js [--input <path>] [--repo <owner/repo>] [--ruleset-id <id>] [--expected-app-id <id>] [--allow-redacted-bypass-actors]"
    );
    return 0;
  }

  let payload;
  if (opts.inputPath) {
    const resolved = path.resolve(opts.inputPath);
    payload = JSON.parse(fs.readFileSync(resolved, "utf8"));
  } else {
    payload = await fetchRuleset({
      repo: opts.repo,
      rulesetId: opts.rulesetId,
      token: env.GITHUB_TOKEN || ""
    });
  }

  const result = validateRuleset(payload, {
    expectedId: opts.rulesetId,
    expectedName: EXPECTED_RULESET_NAME,
    expectedAppId: opts.expectedAppId,
    allowRedactedBypassActors: opts.allowRedactedBypassActors
  });

  if (result.ok) {
    const bypassNote = result.summary.bypassActorsRedacted
      ? 'redacted (GitHub omits bypass_actors for read-only tokens; run locally with GITHUB_TOKEN="$(gh auth token)" to audit bypass_actors)'
      : JSON.stringify(result.summary.bypassActors);
    console.log(
      `Ruleset drift check passed for "${result.summary.name}" (ID ${result.summary.id}): ` +
        `enforcement=${result.summary.enforcement}, rules=[${result.summary.ruleTypes.join(", ")}], ` +
        `checks=[${result.summary.statusChecks.join(", ")}], ` +
        `bypass_actors=${bypassNote}.`
    );
    if (result.summary.bypassActorsRedacted && env.GITHUB_ACTIONS === "true") {
      console.log(
        "::notice title=bypass_actors redacted for read-only token::GitHub omits bypass_actors unless the token has ruleset write access. Run locally with an admin token (GITHUB_TOKEN=$(gh auth token) node scripts/check-ruleset-drift.js) to audit bypass_actors."
      );
    }
    return 0;
  }

  const header = `Ruleset drift detected on "${EXPECTED_RULESET_NAME}" (ID ${opts.rulesetId}):`;
  console.error(header);
  for (const failure of result.failures) {
    console.error(`  - ${failure}`);
    if (env.GITHUB_ACTIONS === "true") {
      console.error(`::error title=protect-main ruleset drift::${failure}`);
    }
  }
  return 1;
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      const message = err && err.message ? err.message : String(err);
      console.error(`Ruleset drift check error: ${message}`);
      if (process.env.GITHUB_ACTIONS === "true") {
        console.error(`::error title=protect-main ruleset drift check error::${message}`);
      }
      process.exit(1);
    }
  );
}

module.exports = {
  DEFAULT_REPO,
  DEFAULT_RULESET_ID,
  DEFAULT_EXPECTED_APP_ID,
  EXPECTED_RULESET_NAME,
  EXPECTED_TARGET,
  EXPECTED_INCLUDE_REF,
  REQUIRED_RULE_TYPES,
  REQUIRED_STATUS_CHECKS,
  validateRuleset,
  fetchRuleset,
  parseArgs,
  main
};
