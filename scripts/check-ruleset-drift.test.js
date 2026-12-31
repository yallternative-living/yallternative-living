#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Unit tests for `scripts/check-ruleset-drift.js`.
 *
 * Verifies valid `protect-main` (ID 23845255) payloads pass and that drifted
 * payloads (inactive enforcement, missing rules, non-strict or missing status
 * checks, missing or non-Integration bypass actors, wrong bypass mode, or
 * extra bypass actors) fail cleanly both in-process and via CLI `--input`.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const { DEFAULT_EXPECTED_APP_ID, validateRuleset, parseArgs } = require("./check-ruleset-drift.js");

const SCRIPT_PATH = path.join(__dirname, "check-ruleset-drift.js");

let passed = 0;
let failed = 0;

function ok(label) {
  passed++;
  console.log("  ✓ " + label);
}

function fail(label, detail) {
  failed++;
  console.error("  ✗ " + label + (detail ? " -- " + detail : ""));
}

function assert(cond, label, detail) {
  if (cond) ok(label);
  else fail(label, detail);
}

function makeValidRuleset() {
  return {
    id: 23845255,
    name: "protect-main",
    target: "branch",
    enforcement: "active",
    conditions: {
      ref_name: {
        include: ["~DEFAULT_BRANCH"],
        exclude: []
      }
    },
    rules: [
      { type: "deletion" },
      { type: "non_fast_forward" },
      {
        type: "pull_request",
        parameters: {
          required_approving_review_count: 0,
          dismiss_stale_reviews_on_push: false,
          require_code_owner_review: false,
          require_last_push_approval: false,
          required_review_thread_resolution: false
        }
      },
      {
        type: "required_status_checks",
        parameters: {
          strict_required_status_checks_policy: true,
          do_not_enforce_on_create: false,
          required_status_checks: [
            { context: "doc-hygiene", integration_id: 15368 },
            { context: "browser", integration_id: 15368 }
          ]
        }
      }
    ],
    bypass_actors: [
      {
        actor_id: DEFAULT_EXPECTED_APP_ID,
        actor_type: "Integration",
        bypass_mode: "always"
      }
    ]
  };
}

console.log("\n1. validateRuleset() unit tests");

{
  const res = validateRuleset(makeValidRuleset());
  assert(
    res.ok && res.failures.length === 0,
    "passes on valid protect-main ruleset payload",
    res.failures.join("; ")
  );
}

{
  // Reproduces the pre-enforcement live drifted state (only deletion & non_fast_forward, no bypass_actors)
  const drifted = {
    id: 23845255,
    name: "protect-main",
    target: "branch",
    enforcement: "active",
    conditions: {
      ref_name: {
        include: ["~DEFAULT_BRANCH"],
        exclude: []
      }
    },
    rules: [{ type: "deletion" }, { type: "non_fast_forward" }],
    bypass_actors: []
  };
  const res = validateRuleset(drifted);
  assert(!res.ok, "fails on drifted ruleset with only deletion and non_fast_forward");
  assert(
    res.failures.some((msg) => msg.includes('"pull_request"')),
    "reports missing pull_request rule",
    res.failures.join("; ")
  );
  assert(
    res.failures.some((msg) => msg.includes('"required_status_checks"')),
    "reports missing required_status_checks rule",
    res.failures.join("; ")
  );
  assert(
    res.failures.some((msg) => msg.includes("bypass_actors is empty")),
    "reports empty bypass_actors",
    res.failures.join("; ")
  );
}

{
  const disabled = makeValidRuleset();
  disabled.enforcement = "evaluate";
  const res = validateRuleset(disabled);
  assert(
    !res.ok && res.failures.some((msg) => msg.includes('Expected enforcement "active"')),
    'fails when enforcement is not "active"',
    res.failures.join("; ")
  );
}

{
  const wrongTarget = makeValidRuleset();
  wrongTarget.conditions.ref_name.include = ["refs/heads/develop"];
  const res = validateRuleset(wrongTarget);
  assert(
    !res.ok && res.failures.some((msg) => msg.includes("~DEFAULT_BRANCH")),
    "fails when conditions.ref_name.include does not target ~DEFAULT_BRANCH",
    res.failures.join("; ")
  );
}

{
  const nonStrict = makeValidRuleset();
  const statusRule = nonStrict.rules.find((r) => r.type === "required_status_checks");
  statusRule.parameters.strict_required_status_checks_policy = false;
  const res = validateRuleset(nonStrict);
  assert(
    !res.ok && res.failures.some((msg) => msg.includes("strict_required_status_checks_policy")),
    "fails when strict_required_status_checks_policy is false",
    res.failures.join("; ")
  );
}

{
  const missingBrowser = makeValidRuleset();
  const statusRule = missingBrowser.rules.find((r) => r.type === "required_status_checks");
  statusRule.parameters.required_status_checks = [{ context: "doc-hygiene" }];
  const res = validateRuleset(missingBrowser);
  assert(
    !res.ok && res.failures.some((msg) => msg.includes('"browser"')),
    'fails when required status check "browser" is missing',
    res.failures.join("; ")
  );
}

{
  const missingDocHygiene = makeValidRuleset();
  const statusRule = missingDocHygiene.rules.find((r) => r.type === "required_status_checks");
  statusRule.parameters.required_status_checks = [{ context: "browser" }];
  const res = validateRuleset(missingDocHygiene);
  assert(
    !res.ok && res.failures.some((msg) => msg.includes('"doc-hygiene"')),
    'fails when required status check "doc-hygiene" is missing',
    res.failures.join("; ")
  );
}

{
  const adminBypass = makeValidRuleset();
  adminBypass.bypass_actors.push({
    actor_id: 5,
    actor_type: "RepositoryRole",
    bypass_mode: "always"
  });
  const res = validateRuleset(adminBypass);
  assert(
    !res.ok &&
      res.failures.some((msg) => msg.includes("non-Integration") && msg.includes("RepositoryRole")),
    "fails when bypass_actors contains a RepositoryRole (e.g., repository admin)",
    res.failures.join("; ")
  );
}

{
  const teamBypass = makeValidRuleset();
  teamBypass.bypass_actors = [{ actor_id: 99, actor_type: "Team", bypass_mode: "always" }];
  const res = validateRuleset(teamBypass);
  assert(
    !res.ok && res.failures.some((msg) => msg.includes("non-Integration") && msg.includes("Team")),
    "fails when bypass_actors contains a Team actor",
    res.failures.join("; ")
  );
}

{
  const wrongBypassMode = makeValidRuleset();
  wrongBypassMode.bypass_actors = [
    { actor_id: DEFAULT_EXPECTED_APP_ID, actor_type: "Integration", bypass_mode: "pull_request" }
  ];
  const res = validateRuleset(wrongBypassMode);
  assert(
    !res.ok && res.failures.some((msg) => msg.includes('bypass_mode "always"')),
    'fails when Integration bypass_mode is not "always"',
    res.failures.join("; ")
  );
}

{
  const extraApp = makeValidRuleset();
  extraApp.bypass_actors.push({
    actor_id: 7654321,
    actor_type: "Integration",
    bypass_mode: "always"
  });
  const res = validateRuleset(extraApp);
  assert(
    !res.ok && res.failures.some((msg) => msg.includes("Expected exactly 1 Integration actor")),
    "fails when bypass_actors contains more than one Integration actor",
    res.failures.join("; ")
  );
}

{
  const unauthorizedApp = makeValidRuleset();
  unauthorizedApp.bypass_actors = [
    { actor_id: 4551340, actor_type: "Integration", bypass_mode: "always" }
  ];
  const res = validateRuleset(unauthorizedApp);
  assert(
    !res.ok &&
      res.failures.some((msg) =>
        msg.includes(`Expected Integration actor_id ${DEFAULT_EXPECTED_APP_ID}`)
      ),
    "fails by default when bypass_actors contains an unauthorized Integration app ID",
    res.failures.join("; ")
  );
}

{
  const res = validateRuleset(makeValidRuleset(), { expectedAppId: 999999 });
  assert(
    !res.ok && res.failures.some((msg) => msg.includes("Expected Integration actor_id 999999")),
    "fails when explicit expectedAppId does not match bypass_actors",
    res.failures.join("; ")
  );
}

{
  const redacted = makeValidRuleset();
  delete redacted.bypass_actors;
  const strictRes = validateRuleset(redacted);
  assert(
    !strictRes.ok &&
      strictRes.failures.some((msg) => msg.includes("Expected ruleset.bypass_actors")),
    "fails in default strict mode when bypass_actors is omitted",
    strictRes.failures.join("; ")
  );

  const readOnlyRes = validateRuleset(redacted, { allowRedactedBypassActors: true });
  assert(
    readOnlyRes.ok && readOnlyRes.summary.bypassActorsRedacted === true,
    "passes with allowRedactedBypassActors when GitHub omits bypass_actors and all other rules match",
    readOnlyRes.failures.join("; ")
  );

  const redactedDrifted = makeValidRuleset();
  delete redactedDrifted.bypass_actors;
  redactedDrifted.rules = [{ type: "deletion" }, { type: "non_fast_forward" }];
  const readOnlyDriftedRes = validateRuleset(redactedDrifted, {
    allowRedactedBypassActors: true
  });
  assert(
    !readOnlyDriftedRes.ok &&
      readOnlyDriftedRes.failures.some((msg) => msg.includes('"pull_request"')) &&
      readOnlyDriftedRes.failures.some((msg) => msg.includes('"required_status_checks"')),
    "still fails with allowRedactedBypassActors when required rules are missing",
    readOnlyDriftedRes.failures.join("; ")
  );

  const explicitNullBypass = makeValidRuleset();
  explicitNullBypass.bypass_actors = null;
  const nullBypassRes = validateRuleset(explicitNullBypass, {
    allowRedactedBypassActors: true
  });
  assert(
    !nullBypassRes.ok &&
      nullBypassRes.failures.some((msg) => msg.includes("Expected ruleset.bypass_actors")),
    "still fails with allowRedactedBypassActors when bypass_actors is explicitly null",
    nullBypassRes.failures.join("; ")
  );

  const explicitEmptyBypass = makeValidRuleset();
  explicitEmptyBypass.bypass_actors = [];
  const emptyBypassRes = validateRuleset(explicitEmptyBypass, {
    allowRedactedBypassActors: true
  });
  assert(
    !emptyBypassRes.ok &&
      emptyBypassRes.failures.some((msg) => msg.includes("bypass_actors is empty")),
    "still fails with allowRedactedBypassActors when bypass_actors is returned empty",
    emptyBypassRes.failures.join("; ")
  );
}

console.log("\n2. parseArgs() and CLI --input end-to-end tests");

{
  const parsed = parseArgs(
    ["--ruleset-id=23845255", "--repo", "owner/repo", "--allow-redacted-bypass-actors"],
    {}
  );
  assert(
    parsed.rulesetId === 23845255 &&
      parsed.repo === "owner/repo" &&
      parsed.expectedAppId === DEFAULT_EXPECTED_APP_ID &&
      parsed.allowRedactedBypassActors === true,
    "parseArgs handles --ruleset-id, --repo, --allow-redacted-bypass-actors, and default expectedAppId"
  );
}

{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yl-ruleset-drift-test-"));
  try {
    const validPath = path.join(tmpDir, "valid.json");
    const redactedPath = path.join(tmpDir, "redacted.json");
    const driftedPath = path.join(tmpDir, "drifted.json");
    fs.writeFileSync(validPath, JSON.stringify(makeValidRuleset(), null, 2));

    const redactedPayload = makeValidRuleset();
    delete redactedPayload.bypass_actors;
    fs.writeFileSync(redactedPath, JSON.stringify(redactedPayload, null, 2));

    const driftedPayload = makeValidRuleset();
    driftedPayload.rules = [{ type: "deletion" }, { type: "non_fast_forward" }];
    driftedPayload.bypass_actors = [];
    fs.writeFileSync(driftedPath, JSON.stringify(driftedPayload, null, 2));

    const validRun = spawnSync(process.execPath, [SCRIPT_PATH, "--input", validPath], {
      encoding: "utf8"
    });
    assert(
      validRun.status === 0 && validRun.stdout.includes("Ruleset drift check passed"),
      "CLI exits 0 on valid ruleset payload",
      validRun.stdout + validRun.stderr
    );

    const redactedStrictRun = spawnSync(process.execPath, [SCRIPT_PATH, "--input", redactedPath], {
      encoding: "utf8"
    });
    assert(
      redactedStrictRun.status === 1 &&
        redactedStrictRun.stderr.includes("Expected ruleset.bypass_actors"),
      "CLI exits 1 on redacted payload without --allow-redacted-bypass-actors",
      redactedStrictRun.stdout + redactedStrictRun.stderr
    );

    const redactedReadOnlyRun = spawnSync(
      process.execPath,
      [SCRIPT_PATH, "--input", redactedPath, "--allow-redacted-bypass-actors"],
      { encoding: "utf8" }
    );
    assert(
      redactedReadOnlyRun.status === 0 &&
        redactedReadOnlyRun.stdout.includes("bypass_actors=redacted"),
      "CLI exits 0 on redacted payload with --allow-redacted-bypass-actors",
      redactedReadOnlyRun.stdout + redactedReadOnlyRun.stderr
    );

    const driftedRun = spawnSync(process.execPath, [SCRIPT_PATH, "--input", driftedPath], {
      encoding: "utf8"
    });
    assert(
      driftedRun.status === 1 &&
        driftedRun.stderr.includes("Ruleset drift detected") &&
        driftedRun.stderr.includes("pull_request") &&
        driftedRun.stderr.includes("required_status_checks"),
      "CLI exits 1 and reports drift on mock drifted payload",
      driftedRun.stdout + driftedRun.stderr
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

console.log("\n" + "=".repeat(50));
console.log(`${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
