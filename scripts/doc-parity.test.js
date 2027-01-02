#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Zero-dependency unit tests for code-to-documentation contract
 * parity (`scripts/lib/doc-parity.js` and `scripts/qa-check.js --hygiene-only`).
 *
 * Auto-discovered by `scripts/run-unit-tests.js` during `npm test`.
 * Uses ONLY built-in Node modules (`assert`, `child_process`, `fs`, `os`, `path`).
 *
 * Run: node scripts/doc-parity.test.js
 */

const assert = require("assert");
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const docParity = require("./lib/doc-parity.js");

const ROOT = path.resolve(__dirname, "..");
const QA_CHECK = path.join(ROOT, "scripts", "qa-check.js");

let passed = 0;
let failed = 0;

function test(label, fn) {
  try {
    fn();
    passed++;
    console.log("  ✓ " + label);
  } catch (err) {
    failed++;
    console.error("  ✗ " + label + " -- " + ((err && err.message) || err));
  }
}

function makeCollector() {
  const oks = [];
  const fails = [];
  return {
    oks,
    fails,
    ok(label) {
      oks.push(label);
    },
    fail(label, detail) {
      fails.push(label + (detail ? " -- " + detail : ""));
    }
  };
}

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yl-doc-parity-test-"));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const sourceBytesCache = new Map();

function copyRel(destDir, relPath) {
  const dst = path.join(destDir, relPath);
  let buf = sourceBytesCache.get(relPath);
  if (buf === undefined) {
    buf = fs.readFileSync(path.join(ROOT, relPath));
    sourceBytesCache.set(relPath, buf);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, buf);
  return dst;
}

function writeRel(destDir, relPath, content) {
  const dst = path.join(destDir, relPath);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, content, "utf8");
  return dst;
}

/* ---------- 1) Live repository parity across all contract surfaces ---------- */

const liveChecks = [
  ["Worker HTTP route parity", docParity.checkWorkerRouteParity],
  ["State module parity", docParity.checkStateModuleParity],
  ["D1 schema parity", docParity.checkD1SchemaParity],
  ["Stripe webhook event parity", docParity.checkStripeWebhookEventParity],
  ["Cron job parity", docParity.checkCronJobParity],
  ["npm script parity", docParity.checkNpmScriptParity],
  ["CI workflow parity", docParity.checkCiWorkflowParity],
  ["Browser analytics event parity", docParity.checkBrowserAnalyticsParity],
  ["Owner alert parity", docParity.checkOwnerAlertParity],
  ["Development guide parity", docParity.checkDevelopmentGuideParity],
  ["Project i18n parity", docParity.checkProjectI18nParity],
  ["Test infra parity", docParity.checkTestInfraParity],
  ["Accessibility gate doc parity", docParity.checkA11yGateDocParity],
  ["Gift card ledger RPC parity", docParity.checkGiftCardLedgerRpcParity],
  ["Gift card deliveries export parity", docParity.checkGiftCardDeliveriesExportParity],
  ["State layer contract parity", docParity.checkStateLayerContractParity],
  ["Setup guide Stripe webhook parity", docParity.checkSetupGuideWebhookParity],
  ["Setup guide hidden fields parity", docParity.checkSetupGuideHiddenFieldsParity],
  ["Owner guide login label parity", docParity.checkOwnerGuideLoginLabelParity],
  ["Fulfillment unfulfilled status parity", docParity.checkFulfillmentUnfulfilledStatusParity],
  ["Promo redemptions parity", docParity.checkPromoRedemptionsParity],
  ["Stripe orders lookup parity", docParity.checkStripeOrdersLookupParity],
  ["Retired Netlify & loyalty parity", docParity.checkRetiredNetlifyAndLoyaltyDocParity],
  ["Editing guide parity", docParity.checkEditingGuideParity],
  ["Journal redirect doc parity", docParity.checkJournalRedirectDocParity],
  ["Editor docs hidden-key & drift guard", docParity.checkEditorDocsHiddenKeysAndDriftParity],
  ["Cloudflare build & minifier parity", docParity.checkCloudflareBuildAndMinifierParity],
  ["Worker runtime contract parity", docParity.checkWorkerRuntimeContractParity],
  ["Project quiz and ritual parity", docParity.checkProjectQuizAndRitualParity],
  [
    "Developer guides font, shipping, and CMS parity",
    docParity.checkDeveloperGuidesFontShippingCmsParity
  ],
  ["Local QA & git hooks parity", docParity.checkLocalQaAndHooksParity],
  ["CMS & README docs parity", docParity.checkCmsAndReadmeDocsParity],
  ["Worker & Stripe docs parity", docParity.checkWorkerStripeDocsParity],
  ["Frontend module and test stack parity", docParity.checkFrontendModuleAndTestStackParity],
  ["Checkout module attribution parity", docParity.checkCheckoutModuleAttributionParity],
  ["Lazy-module frontend docs parity", docParity.checkLazyModuleDocsParity],
  ["Test and CI runner docs parity", docParity.checkTestAndCiRunnerDocsParity],
  ["Guides contract parity", docParity.checkGuidesContractParity],
  ["Deploy and CI docs parity", docParity.checkDeployAndCiDocsParity],
  ["State README & Wrangler config parity", docParity.checkStateAndWranglerConfigParity],
  ["Batch 76 doc sync parity", docParity.checkBatch76DocSyncParity]
];

console.log(
  `\n1. Live repository code-to-documentation parity across all ${liveChecks.length} contract surfaces`
);

liveChecks.forEach(([name, checkFn]) => {
  test(name + " passes on live repository", () => {
    const c = makeCollector();
    checkFn(ROOT, c);
    assert.strictEqual(c.fails.length, 0, "unexpected failure(s): " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected at least one passing assertion");
  });
});

/* ---------- 2) Negative drift detection tests (isolated temp fixtures) ---------- */
console.log(`\n2. Negative drift detection across all ${liveChecks.length} contracts`);

test("detects undocumented route added to ROUTES in workers/checkout.js", () => {
  withTempDir((dir) => {
    const checkoutPath = copyRel(dir, "workers/checkout.js");
    copyRel(dir, "workers/README.md");
    const src = fs.readFileSync(checkoutPath, "utf8");
    const mutated = src.replace(
      '  "/health": handleHealth,',
      '  "/health": handleHealth,\n  "/undocumented-test-route": handleHealth,'
    );
    assert.notStrictEqual(mutated, src, "mutation must apply");
    fs.writeFileSync(checkoutPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkWorkerRouteParity(dir, c);
    assert.ok(c.fails.length > 0, "expected route parity failure");
    assert.ok(
      c.fails.some(
        (f) => f.includes("/api/undocumented-test-route") && f.includes("workers/README.md")
      ),
      "failure must name missing route and target doc: " + c.fails.join("; ")
    );
  });
});

test("detects undocumented .js module added to workers/state/", () => {
  withTempDir((dir) => {
    const stateSrcDir = path.join(ROOT, "workers/state");
    fs.readdirSync(stateSrcDir).forEach((f) => {
      if (f.endsWith(".js") || f === "README.md") {
        copyRel(dir, path.join("workers/state", f));
      }
    });
    writeRel(dir, "workers/state/undocumented-state.js", "export const x = 1;\n");

    const c = makeCollector();
    docParity.checkStateModuleParity(dir, c);
    assert.ok(c.fails.length > 0, "expected state module parity failure");
    assert.ok(
      c.fails.some(
        (f) => f.includes("undocumented-state.js") && f.includes("workers/state/README.md")
      ),
      "failure must name missing module and target doc: " + c.fails.join("; ")
    );
  });
});

test("detects missing ## detail heading in workers/state/README.md", () => {
  withTempDir((dir) => {
    const stateSrcDir = path.join(ROOT, "workers", "state");
    for (const f of fs.readdirSync(stateSrcDir)) {
      if (f.endsWith(".js")) copyRel(dir, path.join("workers", "state", f));
    }
    const readmePath = copyRel(dir, "workers/state/README.md");
    const src = fs.readFileSync(readmePath, "utf8");
    const mutated = src.replace(/^## `referrals\.js`[\s\S]*?(?=^## `workshop-attendees\.js`)/m, "");
    assert.notStrictEqual(mutated, src, "referrals.js detail heading mutator must apply");
    fs.writeFileSync(readmePath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkStateModuleParity(dir, c);
    assert.ok(c.fails.length > 0, "expected missing detail heading failure");
    assert.ok(
      c.fails.some((f) => f.includes("referrals.js") && f.includes("detail heading")),
      "failure must name missing detail heading: " + c.fails.join("; ")
    );
  });
});

test("detects undocumented table in workers/schema.sql and bumped SCHEMA_VERSION", () => {
  withTempDir((dir) => {
    const schemaPath = copyRel(dir, "workers/schema.sql");
    const migrationsPath = copyRel(dir, "workers/state/migrations.js");
    copyRel(dir, "workers/README.md");
    copyRel(dir, "workers/state/README.md");
    copyRel(dir, "docs/STATE-LAYER.md");

    fs.appendFileSync(
      schemaPath,
      "\nCREATE TABLE IF NOT EXISTS undocumented_audit_table (id TEXT PRIMARY KEY);\n",
      "utf8"
    );
    const mig = fs.readFileSync(migrationsPath, "utf8");
    fs.writeFileSync(
      migrationsPath,
      mig.replace(/SCHEMA_VERSION\s*=\s*\d+/, "SCHEMA_VERSION = 999"),
      "utf8"
    );

    const c = makeCollector();
    docParity.checkD1SchemaParity(dir, c);
    assert.ok(c.fails.length >= 2, "expected failures on workers/state/README.md");
    assert.ok(
      c.fails.some(
        (f) => f.includes("undocumented_audit_table") && f.includes("workers/state/README.md")
      ),
      "failure must name missing table and workers/state/README.md: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some((f) => f.includes("expected 999") && f.includes("workers/state/README.md")),
      "failure must name expected SCHEMA_VERSION and workers/state/README.md: " + c.fails.join("; ")
    );
  });
});

test("detects undocumented Stripe webhook event while excluding explicit no-op events", () => {
  withTempDir((dir) => {
    const whPath = copyRel(dir, "workers/routes/stripe-webhook.js");
    copyRel(dir, "workers/README.md");
    const src = fs.readFileSync(whPath, "utf8");

    // First verify an explicitly ignored no-op branch does NOT fail
    const withNoop = src.replace(
      "  } else {\n    outcome.ignored = true;",
      '  } else if (event.type === "customer.created") {\n    outcome.ignored = true;\n  } else {\n    outcome.ignored = true;'
    );
    assert.notStrictEqual(withNoop, src, "noop mutation must apply");
    fs.writeFileSync(whPath, withNoop, "utf8");
    const cNoop = makeCollector();
    docParity.checkStripeWebhookEventParity(dir, cNoop);
    assert.strictEqual(
      cNoop.fails.length,
      0,
      "explicitly ignored no-op event should not fail: " + cNoop.fails.join("; ")
    );

    // Now add an active undocumented event branch
    const withActive = src.replace(
      "  } else {\n    outcome.ignored = true;",
      '  } else if (event.type === "invoice.finalized") {\n    outcome.invoice = true;\n  } else {\n    outcome.ignored = true;'
    );
    fs.writeFileSync(whPath, withActive, "utf8");
    const cActive = makeCollector();
    docParity.checkStripeWebhookEventParity(dir, cActive);
    assert.ok(cActive.fails.length > 0, "expected active webhook event failure");
    assert.ok(
      cActive.fails.some((f) => f.includes("invoice.finalized") && f.includes("workers/README.md")),
      "failure must name invoice.finalized and workers/README.md: " + cActive.fails.join("; ")
    );
  });

  // Stated subscribable event count drift in workers/README.md must fail
  withTempDir((dir) => {
    copyRel(dir, "workers/routes/stripe-webhook.js");
    const readmePath = copyRel(dir, "workers/README.md");
    const doc = fs.readFileSync(readmePath, "utf8");
    const mutated = doc.replace(
      "Subscribe to all **16 active events**",
      "Subscribe to all **10 active events**"
    );
    assert.notStrictEqual(mutated, doc, "workers/README.md count mutation must apply");
    fs.writeFileSync(readmePath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkStripeWebhookEventParity(dir, c);
    assert.ok(
      c.fails.length > 0,
      "expected failure on stale subscribable event count in workers/README.md"
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/README.md") &&
          f.includes("10") &&
          f.includes("16 subscribable active events")
      ),
      "failure must name workers/README.md and count mismatch: " + c.fails.join("; ")
    );
  });
});

test("detects undocumented scheduled() cron job in workers/checkout.js", () => {
  withTempDir((dir) => {
    const checkoutPath = copyRel(dir, "workers/checkout.js");
    copyRel(dir, "workers/README.md");
    const src = fs.readFileSync(checkoutPath, "utf8");
    const mutated = src.replace(
      '          ["email queue drain", () => drainEmailQueue(env, ctx)]',
      '          ["undocumented nightly job", async () => {}],\n          ["email queue drain", () => drainEmailQueue(env, ctx)]'
    );
    assert.notStrictEqual(mutated, src, "cron mutation must apply");
    fs.writeFileSync(checkoutPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkCronJobParity(dir, c);
    assert.ok(c.fails.length > 0, "expected cron parity failure");
    assert.ok(
      c.fails.some(
        (f) => f.includes("undocumented nightly job") && f.includes("workers/README.md")
      ),
      "failure must name undocumented nightly job and workers/README.md: " + c.fails.join("; ")
    );
  });
});

test("detects undocumented npm script added to package.json", () => {
  withTempDir((dir) => {
    const pkgPath = copyRel(dir, "package.json");
    copyRel(dir, "AGENTS.md");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    pkg.scripts["undocumented:task"] = "node scripts/noop.js";
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n", "utf8");

    const c = makeCollector();
    docParity.checkNpmScriptParity(dir, c);
    assert.ok(c.fails.length > 0, "expected npm script parity failure");
    assert.ok(
      c.fails.some((f) => f.includes("undocumented:task") && f.includes("AGENTS.md")),
      "failure must name undocumented:task and AGENTS.md: " + c.fails.join("; ")
    );
  });
});

test("detects CI workflow job and trigger drift against AGENTS.md", () => {
  withTempDir((dir) => {
    const testYmlPath = copyRel(dir, ".github/workflows/test.yml");
    const cmsYmlPath = copyRel(dir, ".github/workflows/cms-publish.yml");
    copyRel(dir, "AGENTS.md");

    fs.appendFileSync(
      testYmlPath,
      "\n  undocumented-ci-job:\n    runs-on: ubuntu-latest\n",
      "utf8"
    );
    const cmsYml = fs.readFileSync(cmsYmlPath, "utf8");
    fs.writeFileSync(
      cmsYmlPath,
      cmsYml.replace("  workflow_dispatch:", "  workflow_run:\n  workflow_dispatch:"),
      "utf8"
    );

    const c = makeCollector();
    docParity.checkCiWorkflowParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("undocumented-ci-job") && f.includes("AGENTS.md")),
      "failure must name undocumented-ci-job and AGENTS.md: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some((f) => f.includes("workflow_run") && f.includes("AGENTS.md")),
      "failure must name workflow_run and AGENTS.md: " + c.fails.join("; ")
    );
  });
});

test("detects undocumented browser analytics events in main.js and telemetry.js", () => {
  withTempDir((dir) => {
    const mainPath = copyRel(dir, "assets/js/main.js");
    const telemetryPath = copyRel(dir, "assets/js/telemetry.js");
    [
      "assets/js/cart.js",
      "assets/js/buy-now.js",
      "assets/js/shop-tools.js",
      "assets/js/apothecary-quiz.js",
      "assets/js/thank-you.js",
      "assets/js/translator.js",
      "assets/js/translator-menu.js",
      "docs/ANALYTICS.md"
    ].forEach((rel) => copyRel(dir, rel));

    fs.appendFileSync(mainPath, '\nwindow.plausible("Undocumented Main Event");\n', "utf8");
    fs.appendFileSync(
      telemetryPath,
      '\nwin.umami.track("Undocumented Telemetry Event");\n',
      "utf8"
    );

    const c = makeCollector();
    docParity.checkBrowserAnalyticsParity(dir, c);
    assert.ok(c.fails.length > 0, "expected browser analytics parity failure");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("Undocumented Main Event") &&
          f.includes("Undocumented Telemetry Event") &&
          f.includes("docs/ANALYTICS.md")
      ),
      "failure must name both undocumented events and docs/ANALYTICS.md: " + c.fails.join("; ")
    );
  });
});

test("retires workers/wrangler.toml.example in favor of single-source workers/wrangler.toml", () => {
  assert.strictEqual(
    fs.existsSync(path.join(ROOT, "workers/wrangler.toml.example")),
    false,
    "workers/wrangler.toml.example stays retired"
  );
  assert.strictEqual(
    fs.existsSync(path.join(ROOT, "workers/wrangler.toml")),
    true,
    "workers/wrangler.toml exists as the single config reference"
  );
  assert.strictEqual(
    docParity.checkWranglerConfigParity,
    undefined,
    "retired checkWranglerConfigParity export is removed"
  );
});

let cachedWorkerJsRelPaths = null;

function copyWorkerJsTree(destDir) {
  if (!cachedWorkerJsRelPaths) {
    const collected = [];
    function walk(absDir, relDir) {
      for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        const absPath = path.join(absDir, entry.name);
        const relPath = path.join(relDir, entry.name);
        if (entry.isDirectory()) {
          walk(absPath, relPath);
        } else if (
          entry.isFile() &&
          entry.name.endsWith(".js") &&
          !entry.name.endsWith(".test.js")
        ) {
          collected.push(relPath);
        }
      }
    }
    walk(path.join(ROOT, "workers"), "workers");
    cachedWorkerJsRelPaths = collected;
  }
  for (const relPath of cachedWorkerJsRelPaths) {
    copyRel(destDir, relPath);
  }
  copyRel(destDir, "workers/README.md");
}

test("detects undocumented alertOwner() key added to a Worker route", () => {
  withTempDir((dir) => {
    copyWorkerJsTree(dir);
    writeRel(
      dir,
      "workers/routes/undocumented-alert.js",
      'import { alertOwner } from "./alerts.js";\n' +
        "export function trigger(env, ctx, id) {\n" +
        '  alertOwner(env, ctx, { key: `undocumented-test-alert:${id}`, subject: "boom" });\n' +
        "}\n"
    );

    const c = makeCollector();
    docParity.checkOwnerAlertParity(dir, c);
    assert.ok(c.fails.length > 0, "expected owner alert parity failure");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("undocumented-test-alert:<*>") &&
          f.includes("workers/routes/undocumented-alert.js") &&
          f.includes("workers/README.md")
      ),
      "failure must name missing key, source file, and workers/README.md: " + c.fails.join("; ")
    );
  });
});

test("detects stale owner alert key in workers/README.md Section 2f", () => {
  withTempDir((dir) => {
    copyWorkerJsTree(dir);
    const readmePath = path.join(dir, "workers/README.md");
    const doc = fs.readFileSync(readmePath, "utf8");
    const mutated = doc.replace(
      "| `routes/square-webhook.js` push      | `square-push`",
      "| `routes/square-webhook.js` push      | `stale-removed-alert:<id>` | Old alert. |\n| `routes/square-webhook.js` push      | `square-push`"
    );
    assert.notStrictEqual(mutated, doc, "stale key mutation must apply");
    fs.writeFileSync(readmePath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkOwnerAlertParity(dir, c);
    assert.ok(c.fails.length > 0, "expected stale owner alert failure");
    assert.ok(
      c.fails.some(
        (f) => f.includes("stale-removed-alert:<id>") && f.includes("workers/README.md")
      ),
      "failure must name stale key and workers/README.md: " + c.fails.join("; ")
    );
  });
});

test("fails vacuously-empty owner alert extraction when Section 2f has no rows", () => {
  withTempDir((dir) => {
    copyWorkerJsTree(dir);
    writeRel(
      dir,
      "workers/README.md",
      "# Workers\n\n### 2f. Owner alerts, when the Worker itself breaks\n\nNo table here.\n\n### 2g. Next\n"
    );

    const c = makeCollector();
    docParity.checkOwnerAlertParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure when 0 documented keys are extracted");
    assert.ok(
      c.fails.some((f) => f.includes("0 owner alert keys") && f.includes("workers/README.md")),
      "failure must report 0 extracted keys and workers/README.md: " + c.fails.join("; ")
    );
  });
});

test("Development guide parity passes on clean fixture and rejects each retired claim", () => {
  function seedDevGuideFixture(dir) {
    [
      "docs/DEVELOPMENT.md",
      "scripts/build-site-data.js",
      "workers/routes/contact.js",
      "workers/routes/retention.js",
      "assets/js/welcome.js",
      "reviews.html",
      "workers/migrations-runner.js",
      "admin/config.yml",
      "admin/index.html",
      "shop.html",
      "scripts/optimize-images.js",
      ".github/workflows/cms-publish.yml",
      "admin/cms-labels.js",
      "cms-auth/wrangler.toml",
      "scripts/minify-assets.js",
      "_redirects",
      "workers/checkout.js",
      "workers/routes/checkout-discounts.js",
      "scripts/lib/site-metadata.js"
    ].forEach((rel) => copyRel(dir, rel));
  }

  // Positive fixture: clean copy passes with zero failures
  withTempDir((dir) => {
    seedDevGuideFixture(dir);
    const c = makeCollector();
    docParity.checkDevelopmentGuideParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion on clean fixture");
  });

  // Negative fixtures: each retired claim must fail naming source contract, stale/missing token, and docs/DEVELOPMENT.md
  const regressions = [
    {
      name: "hand-edit products.json instruction",
      snippet: "\nYou can hand-edit assets/data/products.json directly to update prices.\n",
      expectedSource: "scripts/build-site-data.js",
      expectedToken: "products.json"
    },
    {
      name: "retired Gmail address",
      snippet: "\n- Email: y.allternative.living@gmail.com\n",
      expectedSource: "workers/routes/contact.js",
      expectedToken: "y.allternative.living@gmail.com"
    },
    {
      name: "blocked paid-Kit welcome email claim",
      snippet: "\n**Approach A, automated email from Kit. Blocked: needs a paid Kit plan.**\n",
      expectedSource: "workers/routes/retention.js",
      expectedToken: "Blocked: needs a paid Kit plan"
    },
    {
      name: "shop.html hosting #reviewForm",
      snippet: "\n`shop.html` hosts `#reviewForm` below the product grid.\n",
      expectedSource: "reviews.html",
      expectedToken: "#reviewForm"
    },
    {
      name: "orders attributed to schema v8",
      snippet:
        "\n**Where the data lives.** `orders` in D1 (schema v8; `workers/state/orders.js`).\n",
      expectedSource: "workers/migrations-runner.js",
      expectedToken: "schema v8"
    },
    {
      name: "retired Page Wording / Global Site Assets & Configurations CMS menu",
      snippet:
        "\nEnter the ID in `/admin` -> Page Wording -> Global Site Assets & Configurations.\n",
      expectedSource: "admin/config.yml",
      expectedToken: "Page Wording"
    },
    {
      name: "retired pre-1.0 Sveltia CMS warning",
      snippet: "\n**Honest disclosure, this is pre-1.0 software.**\n",
      expectedSource: "admin/index.html",
      expectedToken: "pre-1.0"
    },
    {
      name: "gift card $10 listed as a preset button in Section 18",
      mutate: (doc) =>
        doc.replace(
          "preset amounts (`$25`, `$50`, `$100`, `$200`)",
          "preset amounts ($10, $25, $50, $100, $200)"
        ),
      expectedSource: "shop.html",
      expectedToken: "$10"
    },
    {
      name: "missing Send on / #giftDeliverOn coverage in Section 18",
      mutate: (doc) =>
        doc.replace(/#giftDeliverOn|Send on|deliverOn/gi, "scheduled delivery omitted"),
      expectedSource: "shop.html",
      expectedToken: "#giftDeliverOn"
    },
    {
      name: "JPEG and PNG only image optimizer claim in Section 15",
      mutate: (doc) =>
        doc.replace(
          /Accepts `\.jpg`, `\.jpeg`, `\.png`, and `\.webp` source files[^\n]*/,
          "Supports JPEGs and PNGs."
        ),
      expectedSource: "scripts/optimize-images.js",
      expectedToken: "Supports JPEGs and PNGs"
    },
    {
      name: "missing .webp source format mention in Section 15",
      mutate: (doc) =>
        doc.replace(/^## 15\.[\s\S]*?(?=^## 16\.)/m, (sec) => sec.replace(/\.webp/gi, ".png")),
      expectedSource: "scripts/optimize-images.js",
      expectedToken: ".webp"
    },
    {
      name: "stale Sign in with Token label",
      snippet: '\nUse **Option B — "Sign in with Token"** as a fallback.\n',
      expectedSource: "admin/cms-labels.js",
      expectedToken: "Sign in with Token"
    },
    {
      name: "stale Social Media Feed collection label",
      snippet: "\nYou will see **Social Media Feed** in the sidebar.\n",
      expectedSource: "admin/config.yml",
      expectedToken: "Social Media Feed"
    },
    {
      name: "conflicting un-deployed Option B cms-auth/ wording in Section 20",
      mutate: (doc) =>
        doc.replace(
          "The OAuth login popup (Option A) needs no CSP change",
          "The OAuth login popup (Option B) needs no CSP change"
        ),
      expectedSource: "admin/config.yml",
      expectedToken: "Option B"
    },
    {
      name: "missing debounce and batch-and-publish jobs in Section 20",
      mutate: (doc) =>
        doc.replace(/^## 20\.[\s\S]*?(?=^## 21\.)/m, (sec) =>
          sec.replace(/\bdebounce\b/g, "wait").replace(/\bbatch-and-publish\b/g, "merge")
        ),
      expectedSource: ".github/workflows/cms-publish.yml",
      expectedToken: "debounce"
    },
    {
      name: "stale Tawk.to script not emitted claim in Section 19",
      mutate: (doc) =>
        doc.replace(
          /^## 19\.[\s\S]*?(?=^## 20\.)/m,
          (sec) =>
            sec +
            "\nWhen `enableLiveChat` is `false`, the Tawk.to script is not emitted on site pages.\n"
        ),
      expectedSource: "scripts/build-site-data.js",
      expectedToken: "Tawk.to script is not emitted"
    },
    {
      name: "missing renderTawkChatHtml explanation in Section 19",
      mutate: (doc) =>
        doc.replace(/^## 19\.[\s\S]*?(?=^## 20\.)/m, (sec) =>
          sec.replace(/\brenderTawkChatHtml\b/g, "chatRenderer")
        ),
      expectedSource: "scripts/build-site-data.js",
      expectedToken: "renderTawkChatHtml"
    },
    {
      name: "stale localhost in ALLOWED_DOMAINS in Section 20",
      mutate: (doc) =>
        doc.replace(
          "yallternativeliving.com,www.yallternativeliving.com",
          "yallternativeliving.com,localhost"
        ),
      expectedSource: "cms-auth/wrangler.toml",
      expectedToken: "localhost"
    },
    {
      name: "missing live ALLOWED_DOMAINS host www.yallternativeliving.com in Section 20",
      mutate: (doc) =>
        doc.replace(
          "yallternativeliving.com,www.yallternativeliving.com",
          "yallternativeliving.com"
        ),
      expectedSource: "cms-auth/wrangler.toml",
      expectedToken: "www.yallternativeliving.com"
    },
    {
      name: "stale minute or two publish timing in Quick-Start Guide",
      mutate: (doc) =>
        doc.replace(
          /waits through a 1-minute quiet debounce window[^\n]*/,
          "automatically sends the updates to the website. The live site will rebuild and update itself in about a minute or two."
        ),
      expectedSource: ".github/workflows/cms-publish.yml",
      expectedToken: "minute or two"
    },
    {
      name: "stale href=index.html in Section 5 header boilerplate",
      mutate: (doc) =>
        doc.replace('<a class="brand" href="/"', '<a class="brand" href="index.html"'),
      expectedSource: "_redirects",
      expectedToken: 'href="index.html"'
    },
    {
      name: "stale /index.html in Section 6 footer root-absolute link example",
      mutate: (doc) =>
        doc.replace(
          "path (`/`, `/shop.html`, `/faq.html`, etc.)",
          "path (`/index.html`, `/shop.html`, `/faq.html`, etc.)"
        ),
      expectedSource: "_redirects",
      expectedToken: "/index.html"
    },
    {
      name: "missing admin/*.js and admin/*.css from Section 12 minifier scope",
      mutate: (doc) =>
        doc.replace(
          "`admin/*.js`, `assets/css/*.css`, and `admin/*.css`",
          "and `assets/css/*.css`"
        ),
      expectedSource: "scripts/minify-assets.js",
      expectedToken: "admin/*.js"
    },
    {
      name: "stale Stripe Promotion Code gift card redemption claim in Section 18",
      mutate: (doc) =>
        doc.replace(
          /Gift card balances live in the `GiftCardLedger` Durable Object[\s\S]*?altogether\)\./,
          "This site redeems a gift card as a Stripe Promotion Code (an `amount_off` coupon)."
        ),
      expectedSource: "workers/checkout.js",
      expectedToken: "Stripe Promotion Code"
    },
    {
      name: "stale unbuilt balance-tracking backend claim in Section 18",
      mutate: (doc) =>
        doc.replace(
          /3\. \*\*Apply stored-value balances[\s\S]*?custom payment flow\./,
          "3. **Replace coupons with real stored-value balances**, so a redemption is applied after tax rather than before. Correct, and much more work, it means a balance-tracking backend."
        ),
      expectedSource: "workers/checkout.js",
      expectedToken: "balance-tracking backend"
    }
  ];

  regressions.forEach(({ name, snippet, mutate, expectedSource, expectedToken }) => {
    withTempDir((dir) => {
      seedDevGuideFixture(dir);
      const docFile = path.join(dir, "docs/DEVELOPMENT.md");
      if (mutate) {
        const before = fs.readFileSync(docFile, "utf8");
        const after = mutate(before);
        assert.notStrictEqual(after, before, `fixture mutator for ${name} must modify doc`);
        fs.writeFileSync(docFile, after, "utf8");
      } else {
        fs.appendFileSync(docFile, snippet, "utf8");
      }

      const c = makeCollector();
      docParity.checkDevelopmentGuideParity(dir, c);
      assert.ok(c.fails.length > 0, `expected failure for ${name}`);
      assert.ok(
        c.fails.some(
          (f) =>
            f.includes(expectedSource) &&
            f.includes(expectedToken) &&
            f.includes("docs/DEVELOPMENT.md")
        ),
        `failure for ${name} must name ${expectedSource}, ${expectedToken}, and docs/DEVELOPMENT.md: ${c.fails.join("; ")}`
      );
    });
  });

  // Vacuous-extraction guard: missing ALLOWED_DOMAINS in cms-auth/wrangler.toml must fail
  withTempDir((dir) => {
    seedDevGuideFixture(dir);
    const wranglerFile = path.join(dir, "cms-auth/wrangler.toml");
    const before = fs.readFileSync(wranglerFile, "utf8");
    const after = before.replace(/^\s*ALLOWED_DOMAINS\s*=.*$/m, "# ALLOWED_DOMAINS removed");
    assert.notStrictEqual(after, before, "wrangler mutator must modify file");
    fs.writeFileSync(wranglerFile, after, "utf8");

    const c = makeCollector();
    docParity.checkDevelopmentGuideParity(dir, c);
    assert.ok(
      c.fails.length > 0,
      "expected vacuous-extraction failure when ALLOWED_DOMAINS missing"
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("cms-auth/wrangler.toml") &&
          f.includes("ALLOWED_DOMAINS") &&
          f.includes("docs/DEVELOPMENT.md")
      ),
      "failure must name cms-auth/wrangler.toml, ALLOWED_DOMAINS, and docs/DEVELOPMENT.md: " +
        c.fails.join("; ")
    );
  });

  // Vacuous-extraction guard: refactored renderTawkChatHtml in scripts/build-site-data.js must fail
  withTempDir((dir) => {
    seedDevGuideFixture(dir);
    const buildFile = path.join(dir, "scripts/build-site-data.js");
    const before = fs.readFileSync(buildFile, "utf8");
    const after = before.replace(
      "function renderTawkChatHtml(site)",
      "function renderRemovedChat(site)"
    );
    assert.notStrictEqual(after, before, "build-site-data mutator must modify file");
    fs.writeFileSync(buildFile, after, "utf8");

    const c = makeCollector();
    docParity.checkDevelopmentGuideParity(dir, c);
    assert.ok(
      c.fails.length > 0,
      "expected vacuous-extraction failure when renderTawkChatHtml missing"
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("scripts/build-site-data.js") &&
          f.includes("renderTawkChatHtml") &&
          f.includes("docs/DEVELOPMENT.md")
      ),
      "failure must name scripts/build-site-data.js, renderTawkChatHtml, and docs/DEVELOPMENT.md: " +
        c.fails.join("; ")
    );
  });

  // Vacuous-extraction guards for newly added dev-guide source contracts
  const newDevVacuousCases = [
    {
      name: "removed admin from JS_DIRS in scripts/minify-assets.js",
      file: "scripts/minify-assets.js",
      mutate: (src) =>
        src.replace(
          'const JS_DIRS = ["assets/js", "assets/js/modules", "assets/js/locales", "admin"];',
          'const JS_DIRS = ["assets/js", "assets/js/modules", "assets/js/locales"];'
        ),
      expectedSource: "scripts/minify-assets.js",
      expectedToken: "JS_DIRS"
    },
    {
      name: "removed /index.html -> / redirect in _redirects",
      file: "_redirects",
      mutate: (src) => src.replace("/index.html / 301", "/removed.html / 301"),
      expectedSource: "_redirects",
      expectedToken: "/index.html"
    },
    {
      name: "removed ephemeral /coupons creation in workers/routes/checkout-discounts.js",
      file: "workers/routes/checkout-discounts.js",
      mutate: (src) => src.replace('stripePost(env, "/coupons"', 'stripePost(env, "/removed"'),
      expectedSource: "workers/checkout.js",
      expectedToken: "/coupons"
    },
    {
      name: "removed sleep 60 debounce in .github/workflows/cms-publish.yml",
      file: ".github/workflows/cms-publish.yml",
      mutate: (src) => src.replace("sleep 60", "sleep 0"),
      expectedSource: ".github/workflows/cms-publish.yml",
      expectedToken: "sleep <seconds>"
    }
  ];

  newDevVacuousCases.forEach(({ name, file, mutate, expectedSource, expectedToken }) => {
    withTempDir((dir) => {
      seedDevGuideFixture(dir);
      const target = path.join(dir, file);
      const before = fs.readFileSync(target, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `vacuous mutator for ${name} must modify ${file}`);
      fs.writeFileSync(target, after, "utf8");

      const c = makeCollector();
      docParity.checkDevelopmentGuideParity(dir, c);
      assert.ok(c.fails.length > 0, `expected vacuous-extraction failure for ${name}`);
      assert.ok(
        c.fails.some(
          (f) =>
            f.includes(expectedSource) &&
            f.includes(expectedToken) &&
            f.includes("docs/DEVELOPMENT.md")
        ),
        `vacuous failure for ${name} must name ${expectedSource}, ${expectedToken}, and docs/DEVELOPMENT.md: ${c.fails.join("; ")}`
      );
    });
  });

  // Negative fixture: omitting wholesale.html from Section 2 fails
  withTempDir((dir) => {
    seedDevGuideFixture(dir);
    const devFile = path.join(dir, "docs/DEVELOPMENT.md");
    const before = fs.readFileSync(devFile, "utf8");
    const mutated = before.replace(/^\s*wholesale\.html[^\n]*\n/m, "");
    assert.notStrictEqual(mutated, before, "wholesale.html removal mutation must apply");
    fs.writeFileSync(devFile, mutated, "utf8");

    const c = makeCollector();
    docParity.checkDevelopmentGuideParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure when wholesale.html is omitted from Section 2");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("scripts/lib/site-metadata.js") &&
          f.includes("wholesale.html") &&
          f.includes("docs/DEVELOPMENT.md")
      ),
      "failure must name site-metadata.js, wholesale.html, and docs/DEVELOPMENT.md: " +
        c.fails.join("; ")
    );
  });

  // Vacuous extraction: TOP_PAGES removed from scripts/lib/site-metadata.js fails
  withTempDir((dir) => {
    seedDevGuideFixture(dir);
    writeRel(dir, "scripts/lib/site-metadata.js", "const TOP_PAGES = Object.freeze([]);\n");
    const c = makeCollector();
    docParity.checkDevelopmentGuideParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("scripts/lib/site-metadata.js") && f.includes("TOP_PAGES")),
      "expected vacuous TOP_PAGES failure: " + c.fails.join("; ")
    );
  });
});

test("Project i18n parity passes on clean fixture and rejects retired claims and vacuous sources", () => {
  function seedProjectFixture(dir) {
    [
      "PROJECT.md",
      "assets/js/main.js",
      "assets/js/cart.js",
      "assets/js/cart-checkout.js",
      "assets/js/translator.js",
      "assets/js/translator-menu.js",
      "assets/js/translator-engine.js",
      "workers/checkout.js",
      "faq.html",
      "reviews.html",
      "thank-you.html"
    ].forEach((rel) => copyRel(dir, rel));
  }

  // Positive fixture: clean copy passes
  withTempDir((dir) => {
    seedProjectFixture(dir);
    const c = makeCollector();
    docParity.checkProjectI18nParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion on clean fixture");
  });

  // Negative fixtures: retired claims must fail naming source file, stale token, and PROJECT.md
  const regressions = [
    {
      name: "on-demand English dictionary claim",
      snippet:
        "\nKeeping dictionaries separate from the core avoids parsing translation tables on every English page view.\n",
      expectedSource: "assets/js/main.js",
      expectedToken: "avoids parsing translation tables on every English page view"
    },
    {
      name: "two-script injection claim",
      snippet: "\n- `assets/js/main.js` injects both scripts with `.async = false`.\n",
      expectedSource: "assets/js/main.js",
      expectedToken: "injects both scripts"
    },
    {
      name: "unused data-i18n claim",
      snippet: "\n- **`data-i18n` is not used in the shipped markup.**\n",
      expectedSource: "faq.html",
      expectedToken: "data-i18n"
    },
    {
      name: "retired Stripe Checkout no-locale claim",
      snippet:
        "\n- **Checkout strings are out of reach.** `workers/checkout.js` returns English JSON error strings, with no `locale` passed.\n",
      expectedSource: "workers/checkout.js",
      expectedToken: "Checkout strings are out of reach"
    },
    {
      name: "retired <html lang> stays en claim",
      snippet: '\n- **`<html lang>` stays `"en"` on purpose.**\n',
      expectedSource: "assets/js/translator.js",
      expectedToken: 'stays `"en"`'
    }
  ];

  regressions.forEach(({ name, snippet, expectedSource, expectedToken }) => {
    withTempDir((dir) => {
      seedProjectFixture(dir);
      fs.appendFileSync(path.join(dir, "PROJECT.md"), snippet, "utf8");

      const c = makeCollector();
      docParity.checkProjectI18nParity(dir, c);
      assert.ok(c.fails.length > 0, `expected failure for ${name}`);
      assert.ok(
        c.fails.some(
          (f) => f.includes(expectedSource) && f.includes(expectedToken) && f.includes("PROJECT.md")
        ),
        `failure for ${name} must name ${expectedSource}, ${expectedToken}, and PROJECT.md: ${c.fails.join("; ")}`
      );
    });
  });

  // Negative fixture: omitting Stripe locale mapping tokens from PROJECT.md must fail
  withTempDir((dir) => {
    seedProjectFixture(dir);
    const docPath = path.join(dir, "PROJECT.md");
    const mutated = fs.readFileSync(docPath, "utf8").replace(/es-419/g, "REDACTED_LOCALE");
    fs.writeFileSync(docPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkProjectI18nParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure when es-419 is omitted from PROJECT.md");
    assert.ok(
      c.fails.some(
        (f) => f.includes("workers/checkout.js") && f.includes("es-419") && f.includes("PROJECT.md")
      ),
      "failure must name workers/checkout.js, es-419, and PROJECT.md: " + c.fails.join("; ")
    );
  });

  // Non-vacuous source check: stripping data-i18n from shipped HTML must fail
  withTempDir((dir) => {
    seedProjectFixture(dir);
    ["faq.html", "reviews.html", "thank-you.html"].forEach((rel) => {
      const p = path.join(dir, rel);
      fs.writeFileSync(
        p,
        fs.readFileSync(p, "utf8").replace(/\bdata-i18n=/g, "data-other="),
        "utf8"
      );
    });

    const c = makeCollector();
    docParity.checkProjectI18nParity(dir, c);
    assert.ok(c.fails.length > 0, "expected non-vacuous failure when 0 data-i18n attributes exist");
    assert.ok(
      c.fails.some((f) => f.includes("0 data-i18n") && f.includes("PROJECT.md")),
      "failure must report 0 data-i18n attributes and PROJECT.md: " + c.fails.join("; ")
    );
  });

  // Non-vacuous source check: removing locale: checkoutLocale() from assets/js/cart-checkout.js must fail
  withTempDir((dir) => {
    seedProjectFixture(dir);
    const cartPath = path.join(dir, "assets/js/cart-checkout.js");
    const mutated = fs
      .readFileSync(cartPath, "utf8")
      .replace(/\blocale\s*:\s*checkoutLocale\s*\(\s*\)/, "removedLocale: null");
    fs.writeFileSync(cartPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkProjectI18nParity(dir, c);
    assert.ok(
      c.fails.length > 0,
      "expected non-vacuous failure when cart-checkout.js omits checkoutLocale"
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("assets/js/cart-checkout.js") &&
          f.includes("locale: checkoutLocale()") &&
          f.includes("PROJECT.md")
      ),
      "failure must name assets/js/cart-checkout.js, locale: checkoutLocale(), and PROJECT.md: " +
        c.fails.join("; ")
    );
  });

  // Non-vacuous source check: removing Stripe locale append from workers/checkout.js must fail
  withTempDir((dir) => {
    seedProjectFixture(dir);
    const checkoutPath = path.join(dir, "workers/checkout.js");
    const mutated = fs
      .readFileSync(checkoutPath, "utf8")
      .replace(/params\.append\(\s*["']locale["']\s*,\s*checkoutLocale\s*\)/, "/* removed */");
    fs.writeFileSync(checkoutPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkProjectI18nParity(dir, c);
    assert.ok(
      c.fails.length > 0,
      "expected non-vacuous failure when workers/checkout.js omits params.append('locale', checkoutLocale)"
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/checkout.js") &&
          f.includes('params.append("locale", checkoutLocale)') &&
          f.includes("PROJECT.md")
      ),
      "failure must name workers/checkout.js, params.append, and PROJECT.md: " + c.fails.join("; ")
    );
  });

  // Non-vacuous source check: removing html[lang] synchronization from assets/js/translator-menu.js must fail
  withTempDir((dir) => {
    seedProjectFixture(dir);
    const translatorMenuPath = path.join(dir, "assets/js/translator-menu.js");
    const before = fs.readFileSync(translatorMenuPath, "utf8");
    const mutated = before.replace(
      /document\.documentElement\.setAttribute\(\s*["']lang["']\s*,\s*target\s*\)/,
      "/* removed lang sync */"
    );
    assert.notStrictEqual(mutated, before, "translator-menu.js mutation must apply");
    fs.writeFileSync(translatorMenuPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkProjectI18nParity(dir, c);
    assert.ok(
      c.fails.length > 0,
      "expected non-vacuous failure when translator-menu.js omits setAttribute('lang', target)"
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("assets/js/translator-menu.js") &&
          f.includes('document.documentElement.setAttribute("lang", target)') &&
          f.includes("PROJECT.md")
      ),
      "failure must name assets/js/translator-menu.js, setAttribute, and PROJECT.md: " +
        c.fails.join("; ")
    );
  });
});

test("Test infra parity passes on clean fixture and rejects retired claims and vacuous sources", () => {
  function seedTestInfraFixture(dir) {
    [
      "TEST_INFRA.md",
      "scripts/translator-lazy-locales.browser.test.js",
      "scripts/i18n-new-strings.js",
      "assets/js/main.js",
      "assets/js/medical-query-router.js",
      "assets/js/locales/en.js",
      "assets/js/locales/en-index.js",
      "assets/js/locales/es.js",
      "assets/js/translator.js",
      "assets/js/translator-menu.js",
      "scripts/translator.test.js",
      "scripts/search-enrich.test.js",
      "scripts/claims-review.test.js"
    ].forEach((rel) => copyRel(dir, rel));
  }

  // Positive fixture: clean copy passes
  withTempDir((dir) => {
    seedTestInfraFixture(dir);
    const c = makeCollector();
    docParity.checkTestInfraParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion on clean fixture");
  });

  // Negative fixtures: retired claims must fail naming source file, stale token, and TEST_INFRA.md
  const regressions = [
    {
      name: "Scenario 1 empty registry claim",
      snippet:
        "\nAn English visit requests NO `/assets/js/locales/*.js` at all and leaves the registry empty.\n",
      expectedSource: "scripts/translator-lazy-locales.browser.test.js",
      expectedToken: "requests NO `/assets/js/locales/*.js`"
    },
    {
      name: "i18n:new never-deletes orphan claim",
      snippet: "\n- **ORPHANED** dictionary keys. Reported only. Nothing is ever deleted.\n",
      expectedSource: "scripts/i18n-new-strings.js",
      expectedToken: "Nothing is ever deleted"
    },
    {
      name: "English-only medical-query note claim",
      snippet:
        "\n- **The note is English in both shipped locales.** It has **no dictionary key**.\n",
      expectedSource: "assets/js/locales/es.js",
      expectedToken: "The note is English in both shipped locales"
    },
    {
      name: "resolved TODO(legal-brief) claim",
      snippet:
        "\n### TODO(legal-brief): where the build and the policy currently disagree\n\n`scripts/search-enrich.test.js` pins it at exactly those three words.\n",
      expectedSource: "scripts/search-enrich.test.js",
      expectedToken: "TODO(legal-brief)"
    },
    {
      name: "retired 1-hit live-catalogue canary claim",
      snippet:
        "\nA pin asserts that **exactly one** string in `assets/data/products.json` trips a new category today.\n",
      expectedSource: "scripts/claims-review.test.js",
      expectedToken: "exactly one"
    },
    {
      name: "retired <html lang> stays en claim",
      snippet: '\nIt pins the language marking: `<html lang>` stays `"en"`.\n',
      expectedSource: "scripts/translator.test.js",
      expectedToken: 'stays `"en"`'
    }
  ];

  regressions.forEach(({ name, snippet, expectedSource, expectedToken }) => {
    withTempDir((dir) => {
      seedTestInfraFixture(dir);
      fs.appendFileSync(path.join(dir, "TEST_INFRA.md"), snippet, "utf8");

      const c = makeCollector();
      docParity.checkTestInfraParity(dir, c);
      assert.ok(c.fails.length > 0, `expected failure for ${name}`);
      assert.ok(
        c.fails.some(
          (f) =>
            f.includes(expectedSource) && f.includes(expectedToken) && f.includes("TEST_INFRA.md")
        ),
        `failure for ${name} must name ${expectedSource}, ${expectedToken}, and TEST_INFRA.md: ${c.fails.join("; ")}`
      );
    });
  });

  // Non-vacuous source check: removing search.medicalNoteLede from es.js must fail
  withTempDir((dir) => {
    seedTestInfraFixture(dir);
    const esPath = path.join(dir, "assets/js/locales/es.js");
    const esDoc = require(esPath);
    const origVal = esDoc.phrases["search.medicalNoteLede"];
    assert.ok(origVal, "fixture es.js must contain search.medicalNoteLede");
    const mutated = fs
      .readFileSync(esPath, "utf8")
      .replace(JSON.stringify(origVal), JSON.stringify(""));
    fs.writeFileSync(esPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkTestInfraParity(dir, c);
    assert.ok(c.fails.length > 0, "expected non-vacuous failure when es.js lacks medicalNoteLede");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("assets/js/locales/es.js") &&
          f.includes("search.medicalNoteLede") &&
          f.includes("TEST_INFRA.md")
      ),
      "failure must name assets/js/locales/es.js, search.medicalNoteLede, and TEST_INFRA.md: " +
        c.fails.join("; ")
    );
  });

  // Non-vacuous source check: mutating QUERY_SIDE_BLOCKED_BY_BUILD_ONLY [] assertion must fail
  withTempDir((dir) => {
    seedTestInfraFixture(dir);
    const searchTestPath = path.join(dir, "scripts/search-enrich.test.js");
    const mutated = fs
      .readFileSync(searchTestPath, "utf8")
      .replace(
        /assertDeep\(\s*rules\.QUERY_SIDE_BLOCKED_BY_BUILD_ONLY\s*,\s*\[\s*\]/,
        'assertDeep(rules.QUERY_SIDE_BLOCKED_BY_BUILD_ONLY, ["wound"]'
      );
    fs.writeFileSync(searchTestPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkTestInfraParity(dir, c);
    assert.ok(
      c.fails.length > 0,
      "expected non-vacuous failure when search-enrich.test.js no longer asserts []"
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("scripts/search-enrich.test.js") &&
          f.includes("QUERY_SIDE_BLOCKED_BY_BUILD_ONLY") &&
          f.includes("TEST_INFRA.md")
      ),
      "failure must name scripts/search-enrich.test.js, QUERY_SIDE_BLOCKED_BY_BUILD_ONLY, and TEST_INFRA.md: " +
        c.fails.join("; ")
    );
  });

  // Non-vacuous source check: mutating liveHits.length === 0 canary assertion must fail
  withTempDir((dir) => {
    seedTestInfraFixture(dir);
    const claimsTestPath = path.join(dir, "scripts/claims-review.test.js");
    const mutated = fs
      .readFileSync(claimsTestPath, "utf8")
      .replace(/assertEqual\(\s*liveHits\.length\s*,\s*0\b/, "assertEqual(liveHits.length, 1");
    fs.writeFileSync(claimsTestPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkTestInfraParity(dir, c);
    assert.ok(
      c.fails.length > 0,
      "expected non-vacuous failure when claims-review.test.js no longer asserts 0 live hits"
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("scripts/claims-review.test.js") &&
          f.includes("liveHits.length === 0") &&
          f.includes("TEST_INFRA.md")
      ),
      "failure must name scripts/claims-review.test.js, liveHits.length === 0, and TEST_INFRA.md: " +
        c.fails.join("; ")
    );
  });

  // Non-vacuous source check: removing html[lang] sync from assets/js/translator-menu.js must fail
  withTempDir((dir) => {
    seedTestInfraFixture(dir);
    const translatorMenuPath = path.join(dir, "assets/js/translator-menu.js");
    const before = fs.readFileSync(translatorMenuPath, "utf8");
    const mutated = before.replace(
      /document\.documentElement\.setAttribute\(\s*["']lang["']\s*,\s*target\s*\)/,
      "/* removed */"
    );
    assert.notStrictEqual(mutated, before, "translator-menu.js mutation must apply");
    fs.writeFileSync(translatorMenuPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkTestInfraParity(dir, c);
    assert.ok(
      c.fails.length > 0,
      "expected non-vacuous failure when translator-menu.js omits setAttribute('lang', target)"
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("assets/js/translator-menu.js") &&
          f.includes('document.documentElement.setAttribute("lang", target)') &&
          f.includes("TEST_INFRA.md")
      ),
      "failure must name assets/js/translator-menu.js, setAttribute, and TEST_INFRA.md: " +
        c.fails.join("; ")
    );
  });

  // Non-vacuous source check: mutating lang="es" assertions in scripts/translator.test.js must fail
  withTempDir((dir) => {
    seedTestInfraFixture(dir);
    const translatorTestPath = path.join(dir, "scripts/translator.test.js");
    const before = fs.readFileSync(translatorTestPath, "utf8");
    const mutated = before.replace(
      /mockDocument\.documentElement\.getAttribute\(\s*["']lang["']\s*\)\s*,\s*["']es["']/g,
      'mockDocument.documentElement.getAttribute("lang"), "en"'
    );
    assert.notStrictEqual(mutated, before, "translator.test.js mutation must apply");
    fs.writeFileSync(translatorTestPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkTestInfraParity(dir, c);
    assert.ok(
      c.fails.length > 0,
      'expected non-vacuous failure when translator.test.js no longer asserts lang="es"'
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("scripts/translator.test.js") &&
          f.includes('lang="es"') &&
          f.includes("TEST_INFRA.md")
      ),
      'failure must name scripts/translator.test.js, lang="es", and TEST_INFRA.md: ' +
        c.fails.join("; ")
    );
  });
});

test("Accessibility gate doc parity passes on clean fixture and rejects missing tokens and vacuous sources", () => {
  function seedA11yFixture(dir) {
    ["AGENTS.md", "scripts/a11y-check.js"].forEach((rel) => copyRel(dir, rel));
  }

  // Positive fixture: clean copy passes
  withTempDir((dir) => {
    seedA11yFixture(dir);
    const c = makeCollector();
    docParity.checkA11yGateDocParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion on clean fixture");
  });

  // Negative fixtures: omitting each required token from AGENTS.md ### Accessibility Gate must fail
  ["admin/index.html", "PAGE_SKIP_RULES", "domcontentloaded", "assertZoomableViewport()"].forEach(
    (token) => {
      withTempDir((dir) => {
        seedA11yFixture(dir);
        const agentsPath = path.join(dir, "AGENTS.md");
        const src = fs.readFileSync(agentsPath, "utf8");
        const mutated = src.split(token).join("REDACTED_TOKEN");
        assert.notStrictEqual(mutated, src, "mutation must remove " + token);
        fs.writeFileSync(agentsPath, mutated, "utf8");

        const c = makeCollector();
        docParity.checkA11yGateDocParity(dir, c);
        assert.ok(c.fails.length > 0, `expected failure when ${token} is omitted from AGENTS.md`);
        assert.ok(
          c.fails.some(
            (f) =>
              f.includes("scripts/a11y-check.js") && f.includes(token) && f.includes("AGENTS.md")
          ),
          `failure must name scripts/a11y-check.js, ${token}, and AGENTS.md: ${c.fails.join("; ")}`
        );
      });
    }
  );

  // Non-vacuous source check: removing assertZoomableViewport from scripts/a11y-check.js must fail
  withTempDir((dir) => {
    seedA11yFixture(dir);
    const a11yPath = path.join(dir, "scripts/a11y-check.js");
    const mutated = fs
      .readFileSync(a11yPath, "utf8")
      .replace(/function\s+assertZoomableViewport\s*\(/, "function removedCheck(");
    fs.writeFileSync(a11yPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkA11yGateDocParity(dir, c);
    assert.ok(
      c.fails.length > 0,
      "expected non-vacuous failure when assertZoomableViewport is missing"
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("scripts/a11y-check.js") &&
          f.includes("assertZoomableViewport()") &&
          f.includes("AGENTS.md")
      ),
      "failure must name scripts/a11y-check.js, assertZoomableViewport(), and AGENTS.md: " +
        c.fails.join("; ")
    );
  });
});

test("detects undocumented and stale RPC_METHODS in gift-card-ledger.js vs workers/state/README.md", () => {
  // Undocumented RPC added to source
  withTempDir((dir) => {
    const ledgerPath = copyRel(dir, "workers/state/gift-card-ledger.js");
    copyRel(dir, "workers/state/README.md");
    const src = fs.readFileSync(ledgerPath, "utf8");
    const mutated = src.replace('  "audit"\n]);', '  "audit",\n  "undocumentedRpc"\n]);');
    assert.notStrictEqual(mutated, src, "RPC_METHODS mutation must apply");
    fs.writeFileSync(ledgerPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkGiftCardLedgerRpcParity(dir, c);
    assert.ok(c.fails.length > 0, "expected RPC parity failure for undocumented method");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/state/gift-card-ledger.js") &&
          f.includes("undocumentedRpc") &&
          f.includes("workers/state/README.md")
      ),
      "failure must name source file, missing RPC, and target doc: " + c.fails.join("; ")
    );
  });

  // Stale RPC documented in README
  withTempDir((dir) => {
    copyRel(dir, "workers/state/gift-card-ledger.js");
    const docPath = copyRel(dir, "workers/state/README.md");
    const doc = fs.readFileSync(docPath, "utf8");
    const mutated = doc.replace(
      "await card.audit();",
      "await card.audit();\nawait card.staleRemovedRpc();"
    );
    assert.notStrictEqual(mutated, doc, "README RPC mutation must apply");
    fs.writeFileSync(docPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkGiftCardLedgerRpcParity(dir, c);
    assert.ok(c.fails.length > 0, "expected RPC parity failure for stale method");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/state/gift-card-ledger.js") &&
          f.includes("staleRemovedRpc") &&
          f.includes("workers/state/README.md")
      ),
      "failure must name source file, stale RPC, and target doc: " + c.fails.join("; ")
    );
  });
});

test("detects undocumented and stale exports in gift-card-deliveries.js vs workers/state/README.md", () => {
  // Undocumented export added to source
  withTempDir((dir) => {
    const srcPath = copyRel(dir, "workers/state/gift-card-deliveries.js");
    copyRel(dir, "workers/state/README.md");
    fs.appendFileSync(srcPath, "\nexport function undocumentedDeliveryHelper() { return true; }\n");

    const c = makeCollector();
    docParity.checkGiftCardDeliveriesExportParity(dir, c);
    assert.ok(c.fails.length > 0, "expected export parity failure for undocumented symbol");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/state/gift-card-deliveries.js") &&
          f.includes("undocumentedDeliveryHelper") &&
          f.includes("workers/state/README.md")
      ),
      "failure must name source file, missing export, and target doc: " + c.fails.join("; ")
    );
  });

  // Stale export in README
  withTempDir((dir) => {
    copyRel(dir, "workers/state/gift-card-deliveries.js");
    const docPath = copyRel(dir, "workers/state/README.md");
    const doc = fs.readFileSync(docPath, "utf8");
    const mutated = doc.replace(
      "`hasPendingCancelRequest`.",
      "`hasPendingCancelRequest`, `staleRemovedExport`."
    );
    assert.notStrictEqual(mutated, doc, "README export mutation must apply");
    fs.writeFileSync(docPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkGiftCardDeliveriesExportParity(dir, c);
    assert.ok(c.fails.length > 0, "expected export parity failure for stale symbol");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/state/gift-card-deliveries.js") &&
          f.includes("staleRemovedExport") &&
          f.includes("workers/state/README.md")
      ),
      "failure must name source file, stale export, and target doc: " + c.fails.join("; ")
    );
  });
});

test("detects refund, async-hold, cart-recovery, and hosted-recovery drift in docs/STATE-LAYER.md", () => {
  const seedStateLayerFixture = (dir) => {
    copyRel(dir, "docs/STATE-LAYER.md");
    copyRel(dir, "workers/routes/stripe-webhook.js");
    copyRel(dir, "workers/routes/retention-emails.js");
    copyRel(dir, "workers/checkout.js");
  };

  // Positive control: clean fixture passes
  withTempDir((dir) => {
    seedStateLayerFixture(dir);
    const c = makeCollector();
    docParity.checkStateLayerContractParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.strictEqual(c.oks.length, 1);
  });

  // 1) Reintroduced retired min(applied, refunded) claim
  withTempDir((dir) => {
    seedStateLayerFixture(dir);
    const docPath = path.join(dir, "docs/STATE-LAYER.md");
    fs.appendFileSync(docPath, "\nPartial refunds restore min(applied, refunded).\n", "utf8");

    const c = makeCollector();
    docParity.checkStateLayerContractParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure for stale min(applied, refunded) claim");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/routes/stripe-webhook.js") &&
          f.includes("min(applied, refunded)") &&
          f.includes("docs/STATE-LAYER.md")
      ),
      "failure must name stripe-webhook.js, stale token, and docs/STATE-LAYER.md: " +
        c.fails.join("; ")
    );
  });

  // 2) Missing revokePurchasedGiftCards
  withTempDir((dir) => {
    seedStateLayerFixture(dir);
    const docPath = path.join(dir, "docs/STATE-LAYER.md");
    const mutated = fs
      .readFileSync(docPath, "utf8")
      .replace(/revokePurchasedGiftCards/g, "removedFn");
    fs.writeFileSync(docPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkStateLayerContractParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure when revokePurchasedGiftCards is omitted");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/routes/stripe-webhook.js") &&
          f.includes("revokePurchasedGiftCards") &&
          f.includes("docs/STATE-LAYER.md")
      ),
      "failure must name stripe-webhook.js, revokePurchasedGiftCards, and docs/STATE-LAYER.md: " +
        c.fails.join("; ")
    );
  });

  // 3) Missing 14-day async-payment extend() contract
  withTempDir((dir) => {
    seedStateLayerFixture(dir);
    const docPath = path.join(dir, "docs/STATE-LAYER.md");
    const mutated = fs.readFileSync(docPath, "utf8").replace(/extend\(\)/g, "removedMethod()");
    fs.writeFileSync(docPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkStateLayerContractParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure when extend() is omitted");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/routes/stripe-webhook.js") &&
          f.includes("extend()") &&
          f.includes("docs/STATE-LAYER.md")
      ),
      "failure must name stripe-webhook.js, extend(), and docs/STATE-LAYER.md: " +
        c.fails.join("; ")
    );
  });

  // 4) Missing metadata.recovery_cart and storefront fallback
  withTempDir((dir) => {
    seedStateLayerFixture(dir);
    const docPath = path.join(dir, "docs/STATE-LAYER.md");
    const mutated = fs
      .readFileSync(docPath, "utf8")
      .replace(/metadata\.recovery_cart/g, "metadata.removed_key")
      .replace(/\/shop\.html\?cart=[^`\s)]*&recovery=1/g, "/removed-fallback");
    fs.writeFileSync(docPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkStateLayerContractParity(dir, c);
    assert.ok(c.fails.length >= 2, "expected failures for missing recovery_cart and fallback URL");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/routes/retention-emails.js") &&
          f.includes("metadata.recovery_cart") &&
          f.includes("docs/STATE-LAYER.md")
      ),
      "failure must name retention-emails.js, metadata.recovery_cart, and docs/STATE-LAYER.md: " +
        c.fails.join("; ")
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/routes/retention-emails.js") &&
          f.includes("/shop.html?cart=...&recovery=1") &&
          f.includes("docs/STATE-LAYER.md")
      ),
      "failure must name retention-emails.js, fallback URL, and docs/STATE-LAYER.md: " +
        c.fails.join("; ")
    );
  });

  // 5) Reintroduced false allow_promotion_codes claim in docs/STATE-LAYER.md
  withTempDir((dir) => {
    seedStateLayerFixture(dir);
    const docPath = path.join(dir, "docs/STATE-LAYER.md");
    const before = fs.readFileSync(docPath, "utf8");
    const mutated = before.replace(
      "`workers/checkout.js` never sends `allow_promotion_codes`",
      "`allow_promotion_codes` stays on the hosted page"
    );
    assert.notStrictEqual(mutated, before, "allow_promotion_codes mutator must modify doc");
    fs.writeFileSync(docPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkStateLayerContractParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure for stale allow_promotion_codes claim");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/checkout.js") &&
          f.includes("allow_promotion_codes") &&
          f.includes("docs/STATE-LAYER.md")
      ),
      "failure must name workers/checkout.js, allow_promotion_codes, and docs/STATE-LAYER.md: " +
        c.fails.join("; ")
    );
  });

  // 6) Stale 6-condition hosted recovery count and omitted allowHostedRecovery conditions
  withTempDir((dir) => {
    seedStateLayerFixture(dir);
    const docPath = path.join(dir, "docs/STATE-LAYER.md");
    const before = fs.readFileSync(docPath, "utf8");
    const mutated = before
      .replace("all 9 `allowHostedRecovery` conditions", "all six conditions")
      .replace("allPromoMetas.length === 0", "removedPromoCheck")
      .replace("!appliedGiftCardCouponId", "removedGiftCardCouponCheck")
      .replace("activeGiftCardRedemptions.length === 0", "removedGiftCardRedemptionCheck");
    assert.notStrictEqual(mutated, before, "allowHostedRecovery mutator must modify doc");
    fs.writeFileSync(docPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkStateLayerContractParity(dir, c);
    assert.ok(c.fails.length >= 4, "expected failures for stale count and 3 omitted conditions");
    for (const token of [
      "all six conditions",
      "allPromoMetas.length === 0",
      "!appliedGiftCardCouponId",
      "activeGiftCardRedemptions.length === 0"
    ]) {
      assert.ok(
        c.fails.some(
          (f) =>
            f.includes("workers/checkout.js") &&
            f.includes(token) &&
            f.includes("docs/STATE-LAYER.md")
        ),
        `failure must name workers/checkout.js, ${token}, and docs/STATE-LAYER.md: ${c.fails.join("; ")}`
      );
    }
  });

  // 7) Non-vacuous source extraction guards for workers/checkout.js
  withTempDir((dir) => {
    seedStateLayerFixture(dir);
    const checkoutFile = path.join(dir, "workers/checkout.js");
    const before = fs.readFileSync(checkoutFile, "utf8");
    const mutated = before.replace("const allowHostedRecovery =", "const removedRecoveryGuard =");
    assert.notStrictEqual(mutated, before, "vacuous allowHostedRecovery mutator must modify file");
    fs.writeFileSync(checkoutFile, mutated, "utf8");

    const c = makeCollector();
    docParity.checkStateLayerContractParity(dir, c);
    assert.ok(
      c.fails.length > 0,
      "expected non-vacuous failure when allowHostedRecovery is missing"
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/checkout.js") &&
          f.includes("allowHostedRecovery") &&
          f.includes("docs/STATE-LAYER.md")
      ),
      "vacuous failure must name workers/checkout.js, allowHostedRecovery, and docs/STATE-LAYER.md: " +
        c.fails.join("; ")
    );
  });

  withTempDir((dir) => {
    seedStateLayerFixture(dir);
    const checkoutFile = path.join(dir, "workers/checkout.js");
    const before = fs.readFileSync(checkoutFile, "utf8");
    const mutated = before.replace(
      'params.append("after_expiration[recovery][enabled]", "true");',
      'params.append("after_expiration[recovery][enabled]", "true");\n        params.append("allow_promotion_codes", "true");'
    );
    assert.notStrictEqual(mutated, before, "vacuous promo-code mutator must modify file");
    fs.writeFileSync(checkoutFile, mutated, "utf8");

    const c = makeCollector();
    docParity.checkStateLayerContractParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure when allow_promotion_codes is added to source");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/checkout.js") &&
          f.includes("allow_promotion_codes") &&
          f.includes("docs/STATE-LAYER.md")
      ),
      "failure must name workers/checkout.js, allow_promotion_codes, and docs/STATE-LAYER.md: " +
        c.fails.join("; ")
    );
  });

  // Negative fixture: omitting customer.subscription.* and invoice.* from docs/STATE-LAYER.md fails
  withTempDir((dir) => {
    seedStateLayerFixture(dir);
    const stateDocFile = path.join(dir, "docs/STATE-LAYER.md");
    const before = fs.readFileSync(stateDocFile, "utf8");
    const mutated = before.replace(
      "`charge.dispute.*`, `customer.subscription.*`, and `invoice.*`",
      "and `charge.dispute.*`"
    );
    assert.notStrictEqual(mutated, before, "STATE-LAYER webhook family mutator must apply");
    fs.writeFileSync(stateDocFile, mutated, "utf8");

    const c = makeCollector();
    docParity.checkStateLayerContractParity(dir, c);
    assert.ok(
      c.fails.length > 0,
      "expected failure when subscription/invoice families are omitted"
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/routes/stripe-webhook.js") &&
          f.includes("customer.subscription.*") &&
          f.includes("invoice.*") &&
          f.includes("docs/STATE-LAYER.md")
      ),
      "failure must name stripe-webhook.js, missing families, and docs/STATE-LAYER.md: " +
        c.fails.join("; ")
    );
  });
});

test("Setup guide Stripe webhook parity passes on clean fixture and detects removed events", () => {
  // Positive fixture: clean copy passes
  withTempDir((dir) => {
    copyRel(dir, "workers/routes/stripe-webhook.js");
    copyRel(dir, "docs/SETUP-GUIDE.md");
    const c = makeCollector();
    docParity.checkSetupGuideWebhookParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion on clean fixture");
  });

  // Negative fixture: removing an active event from docs/SETUP-GUIDE.md fails
  withTempDir((dir) => {
    copyRel(dir, "workers/routes/stripe-webhook.js");
    const setupPath = copyRel(dir, "docs/SETUP-GUIDE.md");
    const doc = fs.readFileSync(setupPath, "utf8");
    const mutated = doc.replace("`payment_intent.succeeded`", "`removed_event`");
    assert.notStrictEqual(mutated, doc, "webhook removal mutation must apply");
    fs.writeFileSync(setupPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkSetupGuideWebhookParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure when Stripe webhook event is removed");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/routes/stripe-webhook.js") &&
          f.includes("payment_intent.succeeded") &&
          f.includes("docs/SETUP-GUIDE.md")
      ),
      "failure must name source, missing event, and docs/SETUP-GUIDE.md: " + c.fails.join("; ")
    );
  });

  // Negative fixture: stale subscribable event count ("ten") in docs/SETUP-GUIDE.md fails
  withTempDir((dir) => {
    copyRel(dir, "workers/routes/stripe-webhook.js");
    const setupPath = copyRel(dir, "docs/SETUP-GUIDE.md");
    const doc = fs.readFileSync(setupPath, "utf8");
    const mutated = doc.replace("choose **sixteen** events", "choose **ten** events");
    assert.notStrictEqual(mutated, doc, "SETUP-GUIDE count mutation must apply");
    fs.writeFileSync(setupPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkSetupGuideWebhookParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure when SETUP-GUIDE.md states ten events");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("docs/SETUP-GUIDE.md") &&
          f.includes('"ten"') &&
          f.includes("16 subscribable active events")
      ),
      "failure must name docs/SETUP-GUIDE.md and count mismatch: " + c.fails.join("; ")
    );
  });
});

test("Setup guide hidden fields parity passes on clean fixture and rejects owner-editable hidden fields", () => {
  // Positive fixture: clean copy passes
  withTempDir((dir) => {
    copyRel(dir, "admin/config.yml");
    copyRel(dir, "docs/SETUP-GUIDE.md");
    const c = makeCollector();
    docParity.checkSetupGuideHiddenFieldsParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion on clean fixture");
  });

  // Negative fixture 1: hidden integration field documented as owner-editable in /admin
  withTempDir((dir) => {
    copyRel(dir, "admin/config.yml");
    const setupPath = copyRel(dir, "docs/SETUP-GUIDE.md");
    fs.appendFileSync(
      setupPath,
      "\nEdit `kitFormAction` directly in `/admin` under Switches & branding.\n",
      "utf8"
    );

    const c = makeCollector();
    docParity.checkSetupGuideHiddenFieldsParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure when hidden field is documented as editable");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("admin/config.yml") &&
          f.includes("kitFormAction") &&
          f.includes("docs/SETUP-GUIDE.md")
      ),
      "failure must name admin/config.yml, kitFormAction, and docs/SETUP-GUIDE.md: " +
        c.fails.join("; ")
    );
  });

  // Negative fixture 2: reverting Step 9 to the stale Integration codes bullet fails
  withTempDir((dir) => {
    copyRel(dir, "admin/config.yml");
    const setupPath = copyRel(dir, "docs/SETUP-GUIDE.md");
    const doc = fs.readFileSync(setupPath, "utf8");
    const mutated = doc.replace(
      /-\s+\*\*Integration codes[\s\S]*?(?=\n\s*-\s+\*\*Feature switches)/,
      "- **Integration codes**, Kit link, live chat IDs, analytics ID."
    );
    assert.notStrictEqual(mutated, doc, "stale bullet mutation must apply");
    fs.writeFileSync(setupPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkSetupGuideHiddenFieldsParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure on stale Integration codes bullet");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("admin/config.yml") &&
          f.includes("umamiWebsiteId") &&
          f.includes("docs/SETUP-GUIDE.md")
      ),
      "failure must name admin/config.yml, hidden field, and docs/SETUP-GUIDE.md: " +
        c.fails.join("; ")
    );
  });

  // Negative fixture 3: vacuous extraction guard (0 widget: hidden fields in Connection codes)
  withTempDir((dir) => {
    const cfgPath = copyRel(dir, "admin/config.yml");
    copyRel(dir, "docs/SETUP-GUIDE.md");
    const cfg = fs.readFileSync(cfgPath, "utf8");
    const mutated = cfg.replace(/widget:\s*hidden/g, "widget: string");
    assert.notStrictEqual(mutated, cfg, "widget mutation must apply");
    fs.writeFileSync(cfgPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkSetupGuideHiddenFieldsParity(dir, c);
    assert.ok(c.fails.length > 0, "expected non-vacuous failure when 0 hidden fields extracted");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("0 widget: hidden") &&
          f.includes("admin/config.yml") &&
          f.includes("docs/SETUP-GUIDE.md")
      ),
      "failure must report 0 extracted hidden fields, source, and target doc: " + c.fails.join("; ")
    );
  });

  // Negative fixture 4: omitting stripePublishableKey or turnstileSiteKey fails
  for (const field of ["stripePublishableKey", "turnstileSiteKey"]) {
    withTempDir((dir) => {
      copyRel(dir, "admin/config.yml");
      const setupPath = copyRel(dir, "docs/SETUP-GUIDE.md");
      const doc = fs.readFileSync(setupPath, "utf8");
      const mutated = doc.replace(new RegExp("`" + field + "`", "g"), "`removedKey`");
      assert.notStrictEqual(mutated, doc, `missing ${field} mutation must apply`);
      fs.writeFileSync(setupPath, mutated, "utf8");

      const c = makeCollector();
      docParity.checkSetupGuideHiddenFieldsParity(dir, c);
      assert.ok(c.fails.length > 0, `expected failure when ${field} is missing from Step 9`);
      assert.ok(
        c.fails.some(
          (f) =>
            f.includes("admin/config.yml") && f.includes(field) && f.includes("docs/SETUP-GUIDE.md")
        ),
        `failure must name admin/config.yml, ${field}, and docs/SETUP-GUIDE.md: ${c.fails.join("; ")}`
      );
    });
  }

  // Negative fixture 5: stale "All seven integration fields" count fails
  withTempDir((dir) => {
    copyRel(dir, "admin/config.yml");
    const setupPath = copyRel(dir, "docs/SETUP-GUIDE.md");
    const doc = fs.readFileSync(setupPath, "utf8");
    const mutated = doc.replace("All nine", "All seven");
    assert.notStrictEqual(mutated, doc, "stale seven count mutation must apply");
    fs.writeFileSync(setupPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkSetupGuideHiddenFieldsParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure on stale All seven integration fields count");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("admin/config.yml") &&
          f.includes("All seven integration fields") &&
          f.includes("docs/SETUP-GUIDE.md")
      ),
      "failure must name admin/config.yml, All seven integration fields, and docs/SETUP-GUIDE.md: " +
        c.fails.join("; ")
    );
  });

  // Negative fixture 6: vacuous extraction guard (missing Checkout & spam protection anchor)
  withTempDir((dir) => {
    const cfgPath = copyRel(dir, "admin/config.yml");
    copyRel(dir, "docs/SETUP-GUIDE.md");
    const cfg = fs.readFileSync(cfgPath, "utf8");
    const mutated = cfg.replace("# --- Checkout & spam protection", "# --- Removed anchor");
    assert.notStrictEqual(mutated, cfg, "anchor removal mutation must apply");
    fs.writeFileSync(cfgPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkSetupGuideHiddenFieldsParity(dir, c);
    assert.ok(c.fails.length > 0, "expected non-vacuous failure when section anchor is missing");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("Checkout & spam protection") &&
          f.includes("admin/config.yml") &&
          f.includes("docs/SETUP-GUIDE.md")
      ),
      "failure must report missing Checkout & spam protection anchor: " + c.fails.join("; ")
    );
  });
});

test("Owner guide login label parity passes on clean fixture and rejects Sign in with Token or swapped Option A/B", () => {
  const guideFiles = [
    "docs/SETUP-GUIDE.md",
    "docs/EDITING-GUIDE.md",
    "README.md",
    "workers/README.md"
  ];

  // Positive fixture: clean copy passes
  withTempDir((dir) => {
    copyRel(dir, "admin/cms-labels.js");
    copyRel(dir, "docs/DEVELOPMENT.md");
    guideFiles.forEach((rel) => copyRel(dir, rel));
    const c = makeCollector();
    docParity.checkOwnerGuideLoginLabelParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion on clean fixture");
  });

  // Negative fixtures: reintroducing "Sign in with Token" in any of the 4 guides fails
  guideFiles.forEach((targetDoc) => {
    withTempDir((dir) => {
      copyRel(dir, "admin/cms-labels.js");
      copyRel(dir, "docs/DEVELOPMENT.md");
      guideFiles.forEach((rel) => copyRel(dir, rel));
      fs.appendFileSync(
        path.join(dir, targetDoc),
        "\nOr click **Sign in with Token** on the login page.\n",
        "utf8"
      );

      const c = makeCollector();
      docParity.checkOwnerGuideLoginLabelParity(dir, c);
      assert.ok(c.fails.length > 0, `expected failure when stale label added to ${targetDoc}`);
      assert.ok(
        c.fails.some(
          (f) =>
            f.includes("admin/cms-labels.js") &&
            f.includes("Sign in with Token") &&
            f.includes(targetDoc)
        ),
        `failure must name admin/cms-labels.js, Sign in with Token, and ${targetDoc}: ${c.fails.join("; ")}`
      );
    });
  });

  // Negative fixture: swapping Option A and Option B in workers/README.md fails
  withTempDir((dir) => {
    copyRel(dir, "admin/cms-labels.js");
    copyRel(dir, "docs/DEVELOPMENT.md");
    guideFiles.forEach((rel) => copyRel(dir, rel));
    const workersFile = path.join(dir, "workers/README.md");
    const before = fs.readFileSync(workersFile, "utf8");
    const mutated = before
      .replace("(DEVELOPMENT.md section 20, Option A)", "(DEVELOPMENT.md section 20, Option B)")
      .replace("DEVELOPMENT.md section 20\n> Option B)", "DEVELOPMENT.md section 20\n> Option A)");
    assert.notStrictEqual(mutated, before, "workers/README.md Option A/B mutator must apply");
    fs.writeFileSync(workersFile, mutated, "utf8");

    const c = makeCollector();
    docParity.checkOwnerGuideLoginLabelParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure when Option A and Option B are swapped");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("docs/DEVELOPMENT.md") &&
          f.includes("workers/README.md") &&
          f.includes("Option A")
      ),
      "failure must name docs/DEVELOPMENT.md, workers/README.md, and Option A: " +
        c.fails.join("; ")
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("docs/DEVELOPMENT.md") &&
          f.includes("workers/README.md") &&
          f.includes("Option B")
      ),
      "failure must name docs/DEVELOPMENT.md, workers/README.md, and Option B: " +
        c.fails.join("; ")
    );
  });
});

test("Fulfillment unfulfilled status parity passes on clean fixture and rejects omitted status or vacuous source", () => {
  // Positive fixture: clean copy passes
  withTempDir((dir) => {
    copyRel(dir, "workers/routes/fulfillment.js");
    copyRel(dir, "workers/README.md");
    const c = makeCollector();
    docParity.checkFulfillmentUnfulfilledStatusParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion on clean fixture");
  });

  // Negative fixture 1: omit `paid` from GET /api/unfulfilled-orders row in workers/README.md
  withTempDir((dir) => {
    copyRel(dir, "workers/routes/fulfillment.js");
    const docPath = copyRel(dir, "workers/README.md");
    const doc = fs.readFileSync(docPath, "utf8");
    const mutated = doc.replace(
      "lists `processing`, `paid`, and `ready_for_pickup` orders",
      "lists `processing` and `ready_for_pickup` orders"
    );
    assert.notStrictEqual(mutated, doc, "doc mutation must apply");
    fs.writeFileSync(docPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkFulfillmentUnfulfilledStatusParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure when `paid` status is omitted");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/routes/fulfillment.js") &&
          f.includes("paid") &&
          f.includes("workers/README.md")
      ),
      "failure must name source, missing status, and target doc: " + c.fails.join("; ")
    );
  });

  // Negative fixture 2: vacuous source guard when unfulfilled WHERE clause is missing
  withTempDir((dir) => {
    const srcPath = copyRel(dir, "workers/routes/fulfillment.js");
    copyRel(dir, "workers/README.md");
    fs.writeFileSync(srcPath, "export async function handleUnfulfilledOrders() {}\n", "utf8");

    const c = makeCollector();
    docParity.checkFulfillmentUnfulfilledStatusParity(dir, c);
    assert.ok(c.fails.length > 0, "expected non-vacuous failure when 0 statuses extracted");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("0 statuses") &&
          f.includes("workers/routes/fulfillment.js") &&
          f.includes("workers/README.md")
      ),
      "failure must report 0 extracted statuses, source, and target doc: " + c.fails.join("; ")
    );
  });
});

test("Promo redemptions parity passes on clean fixture and detects export, scope, and vacuous-source drift", () => {
  // Positive fixture: clean copy passes
  withTempDir((dir) => {
    copyRel(dir, "workers/state/promo-redemptions.js");
    copyRel(dir, "workers/checkout.js");
    copyRel(dir, "workers/routes/checkout-discounts.js");
    copyRel(dir, "workers/state/README.md");
    const c = makeCollector();
    docParity.checkPromoRedemptionsParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion on clean fixture");
  });

  // Negative fixture 1: undocumented export in promo-redemptions.js
  withTempDir((dir) => {
    const srcPath = copyRel(dir, "workers/state/promo-redemptions.js");
    copyRel(dir, "workers/checkout.js");
    copyRel(dir, "workers/routes/checkout-discounts.js");
    copyRel(dir, "workers/state/README.md");
    fs.appendFileSync(srcPath, "\nexport function undocumentedPromoHelper() {}\n", "utf8");

    const c = makeCollector();
    docParity.checkPromoRedemptionsParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure for undocumented export");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/state/promo-redemptions.js") &&
          f.includes("undocumentedPromoHelper") &&
          f.includes("workers/state/README.md")
      ),
      "failure must name source, missing export, and target doc: " + c.fails.join("; ")
    );
  });

  // Negative fixture 2: narrowing scope in workers/state/README.md back to gift-card stacking only
  withTempDir((dir) => {
    copyRel(dir, "workers/state/promo-redemptions.js");
    copyRel(dir, "workers/checkout.js");
    copyRel(dir, "workers/routes/checkout-discounts.js");
    const docPath = copyRel(dir, "workers/state/README.md");
    const doc = fs.readFileSync(docPath, "utf8");
    const mutated = doc
      .replace(/Express Checkout `pi_\*` PaymentIntents/g, "ephemeral coupons")
      .replace(/capped promo codes/gi, "stacked promo codes");
    assert.notStrictEqual(mutated, doc, "scope mutation must apply");
    fs.writeFileSync(docPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkPromoRedemptionsParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure when capped/Express scope is narrowed");
    assert.ok(
      c.fails.some(
        (f) => f.includes("workers/checkout.js") && f.includes("workers/state/README.md")
      ),
      "failure must name workers/checkout.js and workers/state/README.md: " + c.fails.join("; ")
    );
  });

  // Negative fixture 3: vacuous source guard when 0 exports extracted
  withTempDir((dir) => {
    const srcPath = copyRel(dir, "workers/state/promo-redemptions.js");
    copyRel(dir, "workers/checkout.js");
    copyRel(dir, "workers/state/README.md");
    fs.writeFileSync(srcPath, "// no exports\n", "utf8");

    const c = makeCollector();
    docParity.checkPromoRedemptionsParity(dir, c);
    assert.ok(c.fails.length > 0, "expected non-vacuous failure when 0 exports extracted");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("0 exported symbols") &&
          f.includes("workers/state/promo-redemptions.js") &&
          f.includes("workers/state/README.md")
      ),
      "failure must report 0 extracted symbols, source, and target doc: " + c.fails.join("; ")
    );
  });
});

test("Stripe orders lookup parity passes on clean fixture and detects stale expand, missing tokens, and vacuous source", () => {
  // Positive fixture: clean copy passes
  withTempDir((dir) => {
    copyRel(dir, "workers/state/stripe-orders.js");
    copyRel(dir, "workers/state/README.md");
    const c = makeCollector();
    docParity.checkStripeOrdersLookupParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion on clean fixture");
  });

  // Negative fixture 1: stale expand[]=line_items&expand[]=payment_intent without .latest_charge
  withTempDir((dir) => {
    copyRel(dir, "workers/state/stripe-orders.js");
    const docPath = copyRel(dir, "workers/state/README.md");
    const doc = fs.readFileSync(docPath, "utf8");
    const mutated = doc.replace(
      "expand[]=line_items&expand[]=payment_intent.latest_charge",
      "expand[]=line_items&expand[]=payment_intent"
    );
    assert.notStrictEqual(mutated, doc, "expand mutation must apply");
    fs.writeFileSync(docPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkStripeOrdersLookupParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure for stale expand query");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/state/stripe-orders.js") &&
          f.includes("expand[]=line_items&expand[]=payment_intent") &&
          f.includes("workers/state/README.md")
      ),
      "failure must name source, stale token, and target doc: " + c.fails.join("; ")
    );
  });

  // Negative fixture 2: missing findSessionIdByShortRef or receipt_email in section
  withTempDir((dir) => {
    copyRel(dir, "workers/state/stripe-orders.js");
    const docPath = copyRel(dir, "workers/state/README.md");
    const doc = fs.readFileSync(docPath, "utf8");
    const mutated = doc.replace("findSessionIdByShortRef", "removedHelper");
    assert.notStrictEqual(mutated, doc, "helper mutation must apply");
    fs.writeFileSync(docPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkStripeOrdersLookupParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure when findSessionIdByShortRef is missing");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/state/stripe-orders.js") &&
          f.includes("findSessionIdByShortRef") &&
          f.includes("workers/state/README.md")
      ),
      "failure must name source, missing token, and target doc: " + c.fails.join("; ")
    );
  });

  // Negative fixture 3: vacuous source guard when lookup tokens are absent from stripe-orders.js
  withTempDir((dir) => {
    const srcPath = copyRel(dir, "workers/state/stripe-orders.js");
    copyRel(dir, "workers/state/README.md");
    fs.writeFileSync(srcPath, "export async function lookupOrder() { return null; }\n", "utf8");

    const c = makeCollector();
    docParity.checkStripeOrdersLookupParity(dir, c);
    assert.ok(c.fails.length > 0, "expected non-vacuous failure when source contract is missing");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/state/stripe-orders.js") &&
          f.includes("findSessionIdByShortRef") &&
          f.includes("workers/state/README.md")
      ),
      "failure must name source, missing contract token, and target doc: " + c.fails.join("; ")
    );
  });
});

test("Retired Netlify & loyalty parity passes on clean fixture and rejects 410 Gone, no-ledger claim, and vacuous sources", () => {
  // Positive fixture: clean copy passes
  withTempDir((dir) => {
    copyRel(dir, "scripts/build-security-headers.js");
    copyRel(dir, "workers/state/loyalty.js");
    copyRel(dir, "workers/README.md");
    copyRel(dir, "docs/STATE-LAYER.md");
    const c = makeCollector();
    docParity.checkRetiredNetlifyAndLoyaltyDocParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion on clean fixture");
  });

  // Negative fixture 1: reintroducing 410 Gone in either target doc fails
  ["workers/README.md", "docs/STATE-LAYER.md"].forEach((targetDoc) => {
    withTempDir((dir) => {
      copyRel(dir, "scripts/build-security-headers.js");
      copyRel(dir, "workers/state/loyalty.js");
      copyRel(dir, "workers/README.md");
      copyRel(dir, "docs/STATE-LAYER.md");
      fs.appendFileSync(
        path.join(dir, targetDoc),
        "\nThe old Netlify URLs answer 410 Gone at the edge.\n",
        "utf8"
      );

      const c = makeCollector();
      docParity.checkRetiredNetlifyAndLoyaltyDocParity(dir, c);
      assert.ok(c.fails.length > 0, `expected failure when 410 Gone added to ${targetDoc}`);
      assert.ok(
        c.fails.some(
          (f) =>
            f.includes("scripts/build-security-headers.js") &&
            f.includes("410 Gone") &&
            f.includes(targetDoc)
        ),
        `failure must name source, 410 Gone, and ${targetDoc}: ${c.fails.join("; ")}`
      );
    });
  });

  // Negative fixture 2: reintroducing "no server-side points ledger" fails
  ["workers/README.md", "docs/STATE-LAYER.md"].forEach((targetDoc) => {
    withTempDir((dir) => {
      copyRel(dir, "scripts/build-security-headers.js");
      copyRel(dir, "workers/state/loyalty.js");
      copyRel(dir, "workers/README.md");
      copyRel(dir, "docs/STATE-LAYER.md");
      fs.appendFileSync(
        path.join(dir, targetDoc),
        "\nThere is no server-side points ledger yet.\n",
        "utf8"
      );

      const c = makeCollector();
      docParity.checkRetiredNetlifyAndLoyaltyDocParity(dir, c);
      assert.ok(
        c.fails.length > 0,
        `expected failure when stale no-ledger claim added to ${targetDoc}`
      );
      assert.ok(
        c.fails.some(
          (f) =>
            f.includes("workers/state/loyalty.js") &&
            f.includes("no server-side points ledger") &&
            f.includes(targetDoc)
        ),
        `failure must name loyalty.js, stale claim, and ${targetDoc}: ${c.fails.join("; ")}`
      );
    });
  });

  // Negative fixture 3: vacuous source guard when loyalty.js has no exports
  withTempDir((dir) => {
    copyRel(dir, "scripts/build-security-headers.js");
    const loyaltyPath = copyRel(dir, "workers/state/loyalty.js");
    copyRel(dir, "workers/README.md");
    copyRel(dir, "docs/STATE-LAYER.md");
    fs.writeFileSync(loyaltyPath, "// empty\n", "utf8");

    const c = makeCollector();
    docParity.checkRetiredNetlifyAndLoyaltyDocParity(dir, c);
    assert.ok(c.fails.length > 0, "expected non-vacuous failure when loyalty.js has no exports");
    assert.ok(
      c.fails.some((f) => f.includes("workers/state/loyalty.js") && f.includes("loyalty_ledger")),
      "failure must name loyalty.js and loyalty_ledger: " + c.fails.join("; ")
    );
  });
});

test("Editing guide parity passes on clean fixture and rejects stale claims and vacuous sources", () => {
  function seedEditingGuideFixture(dir) {
    [
      "docs/EDITING-GUIDE.md",
      "admin/help.html",
      "admin/index.html",
      "admin/admin.css",
      "admin/config.yml",
      "admin/preview-templates.js",
      "admin/cms-validation-rules.js",
      "admin/copy-claims-rules.js"
    ].forEach((rel) => copyRel(dir, rel));
  }

  // Positive fixture: clean copy passes
  withTempDir((dir) => {
    seedEditingGuideFixture(dir);
    const c = makeCollector();
    docParity.checkEditingGuideParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion on clean fixture");
  });

  // Negative fixtures: stale claims or missing live contracts must fail
  const docRegressions = [
    {
      name: "stale top-of-screen claims warning banner placement",
      mutate: (doc) =>
        doc.replace(
          "appears in the bottom-right overlay dock above the publish bar",
          "appears at the top of the screen"
        ),
      expectedSource: "admin/index.html",
      expectedToken: "top of the screen"
    },
    {
      name: "missing bottom-right placement in claims section",
      mutate: (doc) => doc.replace(/bottom-right/gi, "floating"),
      expectedSource: "admin/admin.css",
      expectedToken: "bottom-right"
    },
    {
      name: "stale automatic hidden scoring weights claim",
      mutate: (doc) =>
        doc.replace(
          "Internal technical identifiers stay hidden and managed automatically behind the scenes.",
          "All technical plumbing (DOM IDs, input names, scoring weights) is managed automatically behind the scenes!"
        ),
      expectedSource: "admin/config.yml",
      expectedToken: "scoring weights"
    },
    {
      name: "missing editable Weight documentation in Quiz section",
      mutate: (doc) =>
        doc.replace(/\*\*Weight\*\*/g, "**RemovedField**").replace(/`Weight`/g, "`Removed`"),
      expectedSource: "admin/config.yml",
      expectedToken: "Weight"
    },
    {
      name: "missing Weight preview chip documentation in Quiz section",
      mutate: (doc) =>
        doc.replace(/the live Quiz preview shows a `Weight` chip/i, "the editor saves it"),
      expectedSource: "admin/preview-templates.js",
      expectedToken: "Weight"
    },
    {
      name: "reintroduced stale Vibe group heading in phone filter bar table",
      mutate: (doc) => doc.replace("**Vibe filter label**", "**Vibe group heading**"),
      expectedSource: "admin/config.yml",
      expectedToken: "Vibe group heading"
    },
    {
      name: "missing Price filter label in phone filter bar table",
      mutate: (doc) => doc.replace("**Price filter label**", "**Removed price label**"),
      expectedSource: "admin/config.yml",
      expectedToken: "Price filter label"
    },
    {
      name: "reintroduced stale The two customer-email settings heading",
      mutate: (doc) =>
        doc.replace(
          "#### Customer email settings, automated email wording, and shipping cutoff controls",
          "#### The two customer-email settings"
        ),
      expectedSource: "admin/config.yml",
      expectedToken: "Customer email settings"
    },
    {
      name: "missing customer email setting (workshop reminders)",
      mutate: (doc) =>
        doc.replace(
          "**Emails to customers · Remind attendees before a workshop**",
          "**Removed workshop reminder**"
        ),
      expectedSource: "admin/config.yml",
      expectedToken: "enableWorkshopReminders"
    },
    {
      name: "missing customer email setting (win-back emails)",
      mutate: (doc) =>
        doc.replace(
          "**Emails to customers · Send a welcome-back code to lapsed customers**",
          "**Removed win-back email**"
        ),
      expectedSource: "admin/config.yml",
      expectedToken: "enableWinbackEmails"
    },
    {
      name: "missing customer email setting (reward expiry reminders)",
      mutate: (doc) =>
        doc.replace(
          "**Emails to customers · Remind shoppers before reward codes expire**",
          "**Removed reward expiry reminders**"
        ),
      expectedSource: "admin/config.yml",
      expectedToken: "enableRewardExpiryReminders"
    },
    {
      name: "missing Automated Email Messages field (Order confirmation email)",
      mutate: (doc) =>
        doc.replace("**Order confirmation email**", "**Removed confirmation email**"),
      expectedSource: "admin/config.yml",
      expectedToken: "orderConfirmationIntro"
    },
    {
      name: "exposed hidden operational key lowStockThreshold under site.automations",
      mutate: (doc) =>
        doc.replace(
          "The tracking email itself has no switch:",
          "The lowStockThreshold key and tracking email itself have no switch:"
        ),
      expectedSource: "admin/config.yml",
      expectedToken: "lowStockThreshold"
    },
    {
      name: "missing shipping cutoff control (Cutoff hour)",
      mutate: (doc) =>
        doc.replace("**Cutoff hour (0–23, Eastern Time)**", "**Removed cutoff hour**"),
      expectedSource: "admin/config.yml",
      expectedToken: "cutoffHour"
    },
    {
      name: "reintroduced drifted walkthrough label Price (USD)",
      mutate: (doc) => doc.replace("Find the **Price** field", "Find the **Price (USD)** field"),
      expectedSource: "admin/config.yml",
      expectedToken: "Price (USD)"
    },
    {
      name: "reintroduced drifted walkthrough label Discounted unit price ($)",
      mutate: (doc) => doc.replace("**Discounted unit price**:", "**Discounted unit price ($)**:"),
      expectedSource: "admin/config.yml",
      expectedToken: "Discounted unit price ($)"
    },
    {
      name: "reintroduced drifted walkthrough label Sale price ($)",
      mutate: (doc) => doc.replace("Enter the **Sale price**", "Enter the **Sale price ($)**"),
      expectedSource: "admin/config.yml",
      expectedToken: "Sale price ($)"
    },
    {
      name: "stale Social Feed Backup placed under Store Operations",
      mutate: (doc) =>
        doc
          .replace(/\d+\.\s+\*\*Social Feed Backup\*\*[^\n]*\n/, "")
          .replace(
            "3. **Customer Reviews** — Publish customer reviews and choose which glowing testimonials feature on the homepage carousel.",
            "3. **Customer Reviews** — Publish customer reviews and choose which glowing testimonials feature on the homepage carousel.\n4. **Social Feed Backup** — Backup Instagram posts."
          ),
      expectedSource: "admin/config.yml",
      expectedToken: "Social Feed Backup"
    },
    {
      name: "stale Extra search words instruction telling editors to add symptoms and conditions",
      mutate: (doc) =>
        doc.replace(
          /Symptoms, named conditions, medical\/treatment words[\s\S]*?or `"porch nights"`\)\./,
          "Symptoms and conditions still stay out of Search keywords: those go under **Site Settings → Search settings → Extra search words**."
        ),
      expectedSource: "admin/cms-validation-rules.js",
      expectedToken: "search-synonyms-banned-term"
    },
    {
      name: "raw internal search-synonyms-banned-term rule ID leaked into docs/EDITING-GUIDE.md",
      mutate: (doc) =>
        doc.replace(
          "blocks saving in `/admin` until",
          "hard-blocks saving in `/admin` (rule `search-synonyms-banned-term`) until"
        ),
      expectedSource: "admin/cms-validation-rules.js",
      expectedToken: "search-synonyms-banned-term"
    },
    {
      name: "missing prescription hard-block note in docs/EDITING-GUIDE.md",
      mutate: (doc) =>
        doc.replace(
          /For most flagged phrases, it never changes your words[\s\S]*?or\s+"routine"\)\./,
          "It never changes your words and still lets you save."
        ),
      expectedSource: "admin/copy-claims-rules.js",
      expectedToken: "prescription"
    }
  ];

  docRegressions.forEach(({ name, mutate, expectedSource, expectedToken }) => {
    withTempDir((dir) => {
      seedEditingGuideFixture(dir);
      const docFile = path.join(dir, "docs/EDITING-GUIDE.md");
      const before = fs.readFileSync(docFile, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `fixture mutator for ${name} must modify doc`);
      fs.writeFileSync(docFile, after, "utf8");

      const c = makeCollector();
      docParity.checkEditingGuideParity(dir, c);
      assert.ok(c.fails.length > 0, `expected failure for ${name}`);
      assert.ok(
        c.fails.some(
          (f) =>
            f.includes(expectedSource) &&
            f.includes(expectedToken) &&
            f.includes("docs/EDITING-GUIDE.md")
        ),
        `failure for ${name} must name ${expectedSource}, ${expectedToken}, and docs/EDITING-GUIDE.md: ${c.fails.join("; ")}`
      );
    });
  });

  // Negative fixture: missing prescription hard-block note in admin/help.html
  withTempDir((dir) => {
    seedEditingGuideFixture(dir);
    const helpFile = path.join(dir, "admin/help.html");
    const before = fs.readFileSync(helpFile, "utf8");
    const after = before.replace(
      /— except\s+save-blocking terms like "prescription" and "prescriptions"[\s\S]*?until you remove\s+or rephrase them\./i,
      "."
    );
    assert.notStrictEqual(after, before, "admin/help.html prescription mutator must modify file");
    fs.writeFileSync(helpFile, after, "utf8");

    const c = makeCollector();
    docParity.checkEditingGuideParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure when admin/help.html omits prescription block");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("admin/copy-claims-rules.js") &&
          f.includes("prescription") &&
          f.includes("admin/help.html")
      ),
      "failure must name admin/copy-claims-rules.js, prescription, and admin/help.html: " +
        c.fails.join("; ")
    );
  });

  // Vacuous-extraction guards: removing any source contract must fail
  const vacuousCases = [
    {
      name: "removed #cms-claims-banner from admin/index.html",
      file: "admin/index.html",
      mutate: (src) => src.replace('id="cms-claims-banner"', 'id="cms-other-banner"'),
      expectedSource: "admin/index.html",
      expectedToken: "#cms-claims-banner"
    },
    {
      name: "removed bottom/right positioning from .cms-overlay-dock in admin/admin.css",
      file: "admin/admin.css",
      mutate: (src) => src.replace(/\.cms-overlay-dock\s*\{/, ".cms-other-dock {"),
      expectedSource: "admin/admin.css",
      expectedToken: ".cms-overlay-dock"
    },
    {
      name: "removed scoreWeight from admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) => src.replace("name: scoreWeight", "name: removedWeight"),
      expectedSource: "admin/config.yml",
      expectedToken: "scoreWeight"
    },
    {
      name: "removed Weight preview chip from admin/preview-templates.js",
      file: "admin/preview-templates.js",
      mutate: (src) => src.replace(/opt\.scoreWeight/g, "opt.removedWeight"),
      expectedSource: "admin/preview-templates.js",
      expectedToken: "opt.scoreWeight"
    },
    {
      name: "removed filterUi object from admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) => src.replace("- name: filterUi", "- name: removedFilterUi"),
      expectedSource: "admin/config.yml",
      expectedToken: "filterUi"
    },
    {
      name: "removed enableReplenishmentEmails from admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) =>
        src.replace("name: enableReplenishmentEmails", "name: removedReplenishmentEmails"),
      expectedSource: "admin/config.yml",
      expectedToken: "enableReplenishmentEmails"
    },
    {
      name: "removed enableWinbackEmails from admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) => src.replace("name: enableWinbackEmails", "name: removedWinbackEmails"),
      expectedSource: "admin/config.yml",
      expectedToken: "enableWinbackEmails"
    },
    {
      name: "removed enableRewardExpiryReminders from admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) =>
        src.replace("name: enableRewardExpiryReminders", "name: removedRewardExpiryReminders"),
      expectedSource: "admin/config.yml",
      expectedToken: "enableRewardExpiryReminders"
    },
    {
      name: "removed automations object from admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) => src.replace("- name: automations", "- name: removedAutomations"),
      expectedSource: "admin/config.yml",
      expectedToken: "automations"
    },
    {
      name: "removed dispatch object from admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) => src.replace("- name: dispatch", "- name: removedDispatch"),
      expectedSource: "admin/config.yml",
      expectedToken: "dispatch"
    },
    {
      name: "removed squareSkus field from admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) => src.replace("- name: squareSkus", "- name: removedSquareSkus"),
      expectedSource: "admin/config.yml",
      expectedToken: "squareSkus"
    },
    {
      name: "removed Social Feed Backup from Global Configuration singletons in admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) => src.replace('label: "Social Feed Backup"', 'label: "Removed Backup"'),
      expectedSource: "admin/config.yml",
      expectedToken: "Social Feed Backup"
    },
    {
      name: "removed search-synonyms-banned-term from admin/cms-validation-rules.js",
      file: "admin/cms-validation-rules.js",
      mutate: (src) => src.replace(/"search-synonyms-banned-term"/g, '"removed-synonym-rule"'),
      expectedSource: "admin/cms-validation-rules.js",
      expectedToken: "search-synonyms-banned-term"
    },
    {
      name: "removed prescription term from admin/copy-claims-rules.js",
      file: "admin/copy-claims-rules.js",
      mutate: (src) => src.replace('term: "prescription"', 'term: "removed_term"'),
      expectedSource: "admin/copy-claims-rules.js",
      expectedToken: "prescription"
    },
    {
      name: "removed copy-prescription-word from admin/cms-validation-rules.js",
      file: "admin/cms-validation-rules.js",
      mutate: (src) => src.replace(/"copy-prescription-word"/g, '"removed-prescription-rule"'),
      expectedSource: "admin/cms-validation-rules.js",
      expectedToken: "copy-prescription-word"
    }
  ];

  vacuousCases.forEach(({ name, file, mutate, expectedSource, expectedToken }) => {
    withTempDir((dir) => {
      seedEditingGuideFixture(dir);
      const targetFile = path.join(dir, file);
      const before = fs.readFileSync(targetFile, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `vacuous mutator for ${name} must modify ${file}`);
      fs.writeFileSync(targetFile, after, "utf8");

      const c = makeCollector();
      docParity.checkEditingGuideParity(dir, c);
      assert.ok(c.fails.length > 0, `expected vacuous-extraction failure for ${name}`);
      assert.ok(
        c.fails.some(
          (f) =>
            f.includes(expectedSource) &&
            f.includes(expectedToken) &&
            f.includes("docs/EDITING-GUIDE.md")
        ),
        `vacuous failure for ${name} must name ${expectedSource}, ${expectedToken}, and docs/EDITING-GUIDE.md: ${c.fails.join("; ")}`
      );
    });
  });
});

test("Journal redirect doc parity passes on clean fixture and rejects stale main.js claims and vacuous sources", () => {
  function seedJournalFixture(dir) {
    ["AGENTS.md", "assets/js/journal-engine.js", "assets/js/main.js"].forEach((rel) =>
      copyRel(dir, rel)
    );
  }

  // Positive fixture: clean copy passes
  withTempDir((dir) => {
    seedJournalFixture(dir);
    const c = makeCollector();
    docParity.checkJournalRedirectDocParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion on clean fixture");
  });

  // Negative fixture 1: reintroducing main.js as #post- redirect handler in AGENTS.md must fail
  withTempDir((dir) => {
    seedJournalFixture(dir);
    const agentsPath = path.join(dir, "AGENTS.md");
    const mutated = fs
      .readFileSync(agentsPath, "utf8")
      .replace(
        "`routeJournal()` in `assets/js/journal-engine.js` redirects",
        "`main.js` redirects"
      );
    fs.writeFileSync(agentsPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkJournalRedirectDocParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure when AGENTS.md attributes #post- to main.js");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("assets/js/journal-engine.js") &&
          f.includes("main.js") &&
          f.includes("AGENTS.md")
      ),
      "failure must name assets/js/journal-engine.js, main.js, and AGENTS.md: " + c.fails.join("; ")
    );
  });

  // Negative fixture 2: omitting routeJournal() attribution from AGENTS.md must fail
  withTempDir((dir) => {
    seedJournalFixture(dir);
    const agentsPath = path.join(dir, "AGENTS.md");
    const mutated = fs.readFileSync(agentsPath, "utf8").replace(/routeJournal\(\)/g, "REDACTED()");
    fs.writeFileSync(agentsPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkJournalRedirectDocParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure when routeJournal() is omitted from AGENTS.md");
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("assets/js/journal-engine.js") &&
          f.includes("routeJournal()") &&
          f.includes("AGENTS.md")
      ),
      "failure must name assets/js/journal-engine.js, routeJournal(), and AGENTS.md: " +
        c.fails.join("; ")
    );
  });

  // Non-vacuous source check 1: removing routeJournal() from assets/js/journal-engine.js must fail
  withTempDir((dir) => {
    seedJournalFixture(dir);
    const journalPath = path.join(dir, "assets/js/journal-engine.js");
    const mutated = fs
      .readFileSync(journalPath, "utf8")
      .replace(/function\s+routeJournal\s*\(/, "function removedRouter(");
    fs.writeFileSync(journalPath, mutated, "utf8");

    const c = makeCollector();
    docParity.checkJournalRedirectDocParity(dir, c);
    assert.ok(
      c.fails.length > 0,
      "expected non-vacuous failure when routeJournal() is missing from journal-engine.js"
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("assets/js/journal-engine.js") &&
          f.includes("routeJournal()") &&
          f.includes("AGENTS.md")
      ),
      "failure must name assets/js/journal-engine.js, routeJournal(), and AGENTS.md: " +
        c.fails.join("; ")
    );
  });

  // Non-vacuous source check 2: adding #post- routing into assets/js/main.js must fail
  withTempDir((dir) => {
    seedJournalFixture(dir);
    const mainPath = path.join(dir, "assets/js/main.js");
    fs.appendFileSync(mainPath, '\nvar legacyHash = "#post-";\n', "utf8");

    const c = makeCollector();
    docParity.checkJournalRedirectDocParity(dir, c);
    assert.ok(
      c.fails.length > 0,
      "expected non-vacuous failure when assets/js/main.js handles #post-"
    );
    assert.ok(
      c.fails.some(
        (f) => f.includes("assets/js/main.js") && f.includes("#post-") && f.includes("AGENTS.md")
      ),
      "failure must name assets/js/main.js, #post-, and AGENTS.md: " + c.fails.join("; ")
    );
  });
});

test("Editor docs hidden-key & drift guard passes on clean fixture and rejects leaks, stale claims, and vacuous sources", () => {
  function seedEditorDocsFixture(dir) {
    [
      "admin/config.yml",
      "docs/EDITING-GUIDE.md",
      "admin/help.html",
      "workers/checkout.js",
      "workers/routes/checkout-discounts.js",
      "assets/js/apothecary-quiz.js",
      "admin/index.html",
      "admin/fulfillment.js",
      "workers/checkout-internals.js",
      "workers/routes/fulfillment.js",
      "workers/routes/ship-notice.js",
      "workers/routes/pickup-reminders.js",
      "workers/routes/claims.js",
      "assets/js/allergen-profile.js",
      "assets/js/orders-subscriptions-actions.js"
    ].forEach((rel) => copyRel(dir, rel));
  }

  // Positive fixture: clean copy passes (including ordinary English words like "name", "value", "ID")
  withTempDir((dir) => {
    seedEditorDocsFixture(dir);
    const guideFile = path.join(dir, "docs/EDITING-GUIDE.md");
    fs.appendFileSync(
      guideFile,
      "\nOrdinary prose mentioning name, value, and id stays completely allowed.\n",
      "utf8"
    );
    const c = makeCollector();
    docParity.checkEditorDocsHiddenKeysAndDriftParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion on clean fixture");
  });

  // Negative fixtures: hidden key leaks and editorial drift must fail
  const regressions = [
    {
      name: "reintroduced backticked hidden quiz key `value` in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) =>
        src.replace(
          "Internal technical identifiers stay hidden and managed automatically behind the scenes.",
          "Only the internal technical keys (`value`, `id`, and `name`) stay hidden."
        ),
      expectedToken: "`value`"
    },
    {
      name: "reintroduced hidden key `mpn` in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) => src.replace("Find the **Price** field", "Find the **Price** and mpn fields"),
      expectedToken: "mpn"
    },
    {
      name: "reintroduced hidden key `<code>value</code>` in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace(
          "<h2>Promo codes</h2>",
          "<h2>Promo codes</h2><p>Internal <code>value</code> key</p>"
        ),
      expectedToken: "value"
    },
    {
      name: "reintroduced hidden integration identifier umamiWebsiteId in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace(
          "<h2>Words and photos</h2>",
          "<h2>Words and photos</h2><p>Set umamiWebsiteId in settings.</p>"
        ),
      expectedToken: "umamiWebsiteId"
    },
    {
      name: "contradictory promo-stacking hint in admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) =>
        src.replace(
          "Promo codes stack with up to 5 gift cards at checkout, and never discount gift-card purchases or shipping.",
          "Codes can't combine with gift cards or discount gift-card purchases."
        ),
      expectedToken: "can't combine with gift cards"
    },
    {
      name: "stale 3-step quiz wording in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) => src.replace(/4-step quiz/g, "3-step quiz"),
      expectedToken: "3-step quiz"
    },
    {
      name: "stale three-answers scoreWeight hint in admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) =>
        src.replace(
          "In the 4-step quiz, weights from the first three preference questions are added up for each product and the highest total wins (Step 4 is an optional allergen exclusions step that filters out sensitivities without adding weight).",
          "The three answers a customer picks are added up for each product and the highest total wins."
        ),
      expectedToken: "scoreWeight hint"
    },
    {
      name: "stale direct Stripe Coupons path omitting More menu in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace(
          /Open <b>Orders &amp; Fulfillment<\/b> and select\s+<b>Stripe Coupons<\/b> in the header bar \(on narrow or short screens, open <b>More<\/b>\s+first to find <b>Stripe Coupons<\/b>\)\./,
          "Open <b>Orders &amp; Fulfillment</b> and press <b>Stripe Coupons</b>."
        ),
      expectedToken: "More"
    },
    {
      name: "missing Print Packing Slip in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace(/Print Packing Slip/g, "Print Order"),
      expectedToken: "Print Packing Slip"
    },
    {
      name: "reintroduced toggle-gated gift wrap phrasing in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace(
          /You can edit <b>Gift wrap label<\/b>,[\s\S]*?cart and checkout\./,
          "Switch <b>Enable gift wrapping</b> on to edit the <b>Gift wrap label</b>, <b>Gift wrap description</b>, and <b>Gift wrap price</b>."
        ),
      expectedToken: "Switch Enable gift wrapping on to edit"
    },
    {
      name: "reintroduced toggle-gated gift wrap phrasing in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) =>
        src.replace(
          /\*\*Gift wrap label\*\* \(blank falls back to `"Add gift wrapping"` with a non-blocking warning\), \*\*Gift wrap description\*\*, and \*\*Gift wrap price\*\* \(`\$0\.01`–`\$100\.00`\) stay editable at any time, even when \*\*Enable gift wrapping\*\* is off\./,
          'When enabled, edit **Gift wrap label** (blank falls back to `"Add gift wrapping"` with a non-blocking warning), **Gift wrap description**, and **Gift wrap price** (`$0.01`–`$100.00`).'
        ),
      expectedToken: "When enabled, edit"
    },
    {
      name: "omitted paused-edit wording for gift wrap in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace(
          /You can edit <b>Gift wrap label<\/b>,[\s\S]*?cart and checkout\./,
          "Edit <b>Gift wrap label</b>, <b>Gift wrap description</b>, and <b>Gift wrap price</b> here."
        ),
      expectedToken: "giftWrap"
    },
    {
      name: "added condition: rule to shop.giftWrap.label in admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) =>
        src.replace(
          '              - name: label\n                label: "Gift wrap label"',
          '              - name: label\n                label: "Gift wrap label"\n                condition: { field: "shop.giftWrap.enabled", value: true }'
        ),
      expectedToken: "condition:"
    },
    {
      name: "reintroduced stale 'New Product' label in admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) =>
        src.replace("or click 'New' to add one.", "or click 'New Product' to add one."),
      expectedToken: "New Product"
    },
    {
      name: "reintroduced stale 'New Post' label in admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) => src.replace("or 'New' to start one", "or 'New Post' to start one"),
      expectedToken: "New Post"
    },
    {
      name: "reintroduced stale 'New Post' label in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) => src.replace("with a **New** button.", "with a **New Post** button."),
      expectedToken: "New Post"
    },
    {
      name: "reintroduced stale 1-click filter chips wording in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) => src.replace("Features a **Filter** menu", "Features 1-click filter chips"),
      expectedToken: "1-click filter chips"
    },
    {
      name: "omitted Copy Market Post in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace(/Copy Market Post/g, "Share Schedule"),
      expectedToken: "Copy Market Post"
    },
    {
      name: "omitted Live Inventory filter chips in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace("<b>Low Stock (&le;5)</b>", "<b>Low Items</b>"),
      expectedToken: "Live Inventory filter chips"
    },
    {
      name: "omitted Low Stock First in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace(/Low Stock First/g, "Sort Inventory"),
      expectedToken: "Low Stock First"
    },
    {
      name: "omitted Print Market Prep in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace(/Print Market Prep/g, "Print Checklist"),
      expectedToken: "Print Market Prep"
    },
    {
      name: "omitted Export CSV under All Orders in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace(/Export CSV/g, "Download Orders"),
      expectedToken: "Export CSV"
    },
    {
      name: "omitted Copy Market Post in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) => src.replace(/Copy Market Post/g, "Share Schedule"),
      expectedToken: "Copy Market Post"
    },
    {
      name: "omitted Low Stock First in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) => src.replace(/Low Stock First/g, "Sort Inventory"),
      expectedToken: "Low Stock First"
    },
    {
      name: "omitted Print Market Prep in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) => src.replace(/Print Market Prep/g, "Print Checklist"),
      expectedToken: "Print Market Prep"
    },
    {
      name: "omitted Export CSV in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) => src.replace(/Export CSV/g, "Download Orders"),
      expectedToken: "Export CSV"
    },
    {
      name: "omitted Product Q&A tab in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace(/<b>Product Q&amp;A<\/b>/g, "<b>Shopper Messages</b>"),
      expectedToken: "Product Q&A"
    },
    {
      name: "omitted Product Q&A tab in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) => src.replace(/Product Q&A/g, "Shopper Messages"),
      expectedToken: "Product Q&A"
    },
    {
      name: "omitted Order Claims action button in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace("<b>Under Review</b>", "<b>In Progress</b>"),
      expectedToken: "Under Review"
    },
    {
      name: "omitted Order Claims action button in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) => src.replace(/Under Review/g, "In Progress"),
      expectedToken: "Under Review"
    },
    {
      name: "omitted Pickup cutoff (hours before start) in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace("<b>Pickup cutoff (hours before start)</b>", "<b>Pre-order closing time</b>"),
      expectedToken: "Pickup cutoff (hours before start)"
    },
    {
      name: "omitted Pickup cutoff (hours before start) in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) =>
        src.replace(/Pickup cutoff \(hours before start\)/g, "Pre-order closing time"),
      expectedToken: "Pickup cutoff (hours before start)"
    },
    {
      name: "leaked raw YAML key pickupCutoffHours in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace(
          "<h2>Markets and workshops</h2>",
          "<h2>Markets and workshops</h2><p>Set pickupCutoffHours on the event.</p>"
        ),
      expectedToken: "pickupCutoffHours"
    },
    {
      name: "leaked raw YAML key pickupCutoffHours in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) =>
        src.replace(
          "#### A. Pop-Up Markets & Pride Events (Markets & Pop-Ups)",
          "#### A. Pop-Up Markets & Pride Events (Markets & Pop-Ups)\nSet pickupCutoffHours here."
        ),
      expectedToken: "pickupCutoffHours"
    },
    {
      name: "omitted Skin type in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace("<b>Skin type</b>", "<b>Skin profile</b>"),
      expectedToken: "Skin type"
    },
    {
      name: "omitted Scent strength in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace("<b>Scent strength</b>", "<b>Aroma level</b>"),
      expectedToken: "Scent strength"
    },
    {
      name: "omitted Skin type in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) => src.replace(/Skin type/g, "Skin profile"),
      expectedToken: "Skin type"
    },
    {
      name: "omitted Scent strength in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) => src.replace(/Scent strength/g, "Aroma level"),
      expectedToken: "Scent strength"
    },
    {
      name: "leaked raw YAML key skinType in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace(
          "<h2>Reviews and the Journal</h2>",
          "<h2>Reviews and the Journal</h2><p>Set skinType on the review.</p>"
        ),
      expectedToken: "skinType"
    },
    {
      name: "leaked raw YAML key scentFeel in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) =>
        src.replace(
          "#### B. Publishing Customer Reviews (Customer Reviews)",
          "#### B. Publishing Customer Reviews (Customer Reviews)\nSet scentFeel here."
        ),
      expectedToken: "scentFeel"
    },
    {
      name: "omitted Welcome 10% Off Offer (Pill & Banner Trigger) in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace(
          "<b>Welcome 10% Off Offer (Pill &amp; Banner Trigger)</b>",
          "<b>Welcome Discount Controls</b>"
        ),
      expectedToken: "Welcome 10% Off Offer (Pill & Banner Trigger)"
    },
    {
      name: "omitted Show welcome offer triggers in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace("<b>Show welcome offer triggers</b>", "<b>Enable promo pill</b>"),
      expectedToken: "Show welcome offer triggers"
    },
    {
      name: "omitted Floating pill label in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace("<b>Floating pill label</b>", "<b>Corner pill text</b>"),
      expectedToken: "Floating pill label"
    },
    {
      name: "omitted Announcement bar trigger label in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace("<b>Announcement bar trigger label</b>", "<b>Top bar button text</b>"),
      expectedToken: "Announcement bar trigger label"
    },
    {
      name: "omitted Welcome 10% Off Offer (Pill & Banner Trigger) in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) =>
        src.replace(
          /Welcome 10% Off Offer \(Pill & Banner Trigger\)/g,
          "Welcome Discount Controls"
        ),
      expectedToken: "Welcome 10% Off Offer (Pill & Banner Trigger)"
    },
    {
      name: "omitted Announcement bar trigger label in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) => src.replace(/Announcement bar trigger label/g, "Top bar button text"),
      expectedToken: "Announcement bar trigger label"
    },
    {
      name: "leaked raw YAML key welcomeOffer in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace(
          "<h2>Words and photos</h2>",
          "<h2>Words and photos</h2><p>Edit welcomeOffer in Site Settings.</p>"
        ),
      expectedToken: "welcomeOffer"
    },
    {
      name: "leaked raw YAML key welcomeOffer in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) =>
        src.replace(
          "#### E. Site Settings (Site Settings)",
          "#### E. Site Settings (Site Settings)\nEdit welcomeOffer here."
        ),
      expectedToken: "welcomeOffer"
    },
    {
      name: "omitted HOLD SHIPMENT label in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace("<b>HOLD SHIPMENT</b>", "<b>PAUSE ORDER</b>"),
      expectedToken: "HOLD SHIPMENT"
    },
    {
      name: "omitted WORKSHOP SEAT TRANSFER label in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) => src.replace(/WORKSHOP SEAT TRANSFER/g, "CLASS MOVE"),
      expectedToken: "WORKSHOP SEAT TRANSFER"
    },
    {
      name: "omitted buyer status email for order holds in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace(/buyer status email/g, "notification"),
      expectedToken: "buyer status email"
    },
    {
      name: "omitted exchange claim replacement-variant guidance in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace(/replacement-variant/g, "swap"),
      expectedToken: "replacement-variant"
    },
    {
      name: "omitted exchange claim replacement-variant guidance in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) => src.replace(/replacement-variant/g, "swap"),
      expectedToken: "replacement-variant"
    },
    {
      name: "omitted Subscribe & Save 10% in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace(/Subscribe &amp; Save 10%/g, "Auto-Delivery"),
      expectedToken: "Subscribe & Save 10%"
    },
    {
      name: "omitted Subscribe & Save 10% in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) => src.replace(/Subscribe & Save 10%/g, "Auto-Delivery"),
      expectedToken: "Subscribe & Save 10%"
    },
    {
      name: "omitted Allergens & exclusions label in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace(/<b>Allergens &amp; exclusions<\/b>/g, "<b>Sensitivity tags</b>"),
      expectedToken: "Allergens & exclusions"
    },
    {
      name: "omitted persistent allergen exclusions in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) =>
        src.replace(/allergen exclusions persist/g, "sensitivity filters apply once"),
      expectedToken: "persistent shopper allergen exclusions"
    },
    {
      name: "leaked internal identifier requestedVariant in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace(
          "<h2>Ship an order</h2>",
          "<h2>Ship an order</h2><p>Stores requestedVariant on claims.</p>"
        ),
      expectedToken: "requestedVariant"
    },
    {
      name: "leaked internal identifier yl_allergen_profile_v1 in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) =>
        src.replace(
          "#### G. Interactive Apothecary Product Quiz",
          "#### G. Interactive Apothecary Product Quiz\nSaved in yl_allergen_profile_v1."
        ),
      expectedToken: "yl_allergen_profile_v1"
    },
    {
      name: "reintroduced hourly-only shipping email claim in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace(
          /Saving sends the customer's milestone email immediately[\s\S]*?Stripe\./,
          "The customer gets an email with the link within the hour."
        ),
      expectedToken: "stale hourly-only shipping email claim"
    },
    {
      name: "reintroduced hourly-only shipping email claim in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) =>
        src.replace(
          /Marking an order shipped \(or delivered, or ready for market pickup\)[\s\S]*?\(manual Stripe edits send within the hour\)\./,
          "Marking an order shipped does three things. Then, within the hour — the site checks Stripe for newly shipped orders once an hour."
        ),
      expectedToken: "stale hourly-only shipping email claim"
    },
    {
      name: "omitted pickup-ready notices in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace(/pickup-ready\s+notice/gi, "booth update"),
      expectedToken: "pickup-ready notices"
    },
    {
      name: "omitted pickup reschedule hold in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace(/pickup reschedule/gi, "date change"),
      expectedToken: "pickup reschedule and switch-to-shipping"
    },
    {
      name: "omitted switch-to-shipping hold in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) => src.replace(/switch-to-shipping/gi, "delivery change"),
      expectedToken: "pickup reschedule and switch-to-shipping"
    },
    {
      name: "omitted 24-hour pickup reminders in admin/help.html",
      file: "admin/help.html",
      mutate: (src) => src.replace(/24-hour pre-market transactional pickup reminder/gi, "email"),
      expectedToken: "24-hour pre-market pickup reminders"
    },
    {
      name: "omitted 24-hour pickup reminders in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) =>
        src
          .replace(/24-hour pickup reminders/gi, "market notices")
          .replace(/24-hour pre-market pickup reminder/gi, "market notice"),
      expectedToken: "24-hour pre-market pickup reminders"
    },
    {
      name: "omitted subscription pause/resume/quantity/send-now in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace(
          /adjust quantity, skip the next shipment, pause or resume billing, send now to ship right\s+away/,
          "skip the next shipment"
        ),
      expectedToken: "pause, resume, quantity, and send-now"
    },
    {
      name: "omitted subscription pause/resume/quantity/send-now in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) =>
        src
          .replace(
            /adjust quantity, skip the next shipment,\s+pause or resume billing, use send-now to ship right away/,
            "skip the next shipment"
          )
          .replace(
            /adjust quantity, skip shipments, pause or resume billing, send now/,
            "skip shipments"
          ),
      expectedToken: "pause, resume, quantity, and send-now"
    },
    {
      name: "leaked internal identifier pickupReminderIntro in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) =>
        src.replace(
          "#### A. Pop-Up Markets & Pride Events (Markets & Pop-Ups)",
          "#### A. Pop-Up Markets & Pride Events (Markets & Pop-Ups)\nUses pickupReminderIntro."
        ),
      expectedToken: "pickupReminderIntro"
    },
    {
      name: "leaked internal identifier reschedule_pickup in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace(
          "<h2>Ship an order</h2>",
          "<h2>Ship an order</h2><p>Handles reschedule_pickup holds.</p>"
        ),
      expectedToken: "reschedule_pickup"
    },
    {
      name: "leaked internal identifier convert_to_shipping in docs/EDITING-GUIDE.md",
      file: "docs/EDITING-GUIDE.md",
      mutate: (src) =>
        src.replace(
          "#### Handling Order Holds and Change Requests",
          "#### Handling Order Holds and Change Requests\nHandles convert_to_shipping holds."
        ),
      expectedToken: "convert_to_shipping"
    },
    {
      name: "leaked internal identifier ready_for_pickup in admin/help.html",
      file: "admin/help.html",
      mutate: (src) =>
        src.replace(
          "<h2>Markets and workshops</h2>",
          "<h2>Markets and workshops</h2><p>Set status to ready_for_pickup.</p>"
        ),
      expectedToken: "ready_for_pickup"
    }
  ];

  regressions.forEach(({ name, file, mutate, expectedToken }) => {
    withTempDir((dir) => {
      seedEditorDocsFixture(dir);
      const target = path.join(dir, file);
      const before = fs.readFileSync(target, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `fixture mutator for ${name} must modify ${file}`);
      fs.writeFileSync(target, after, "utf8");

      const c = makeCollector();
      docParity.checkEditorDocsHiddenKeysAndDriftParity(dir, c);
      assert.ok(c.fails.length > 0, `expected failure for ${name}`);
      assert.ok(
        c.fails.some((f) => f.includes(expectedToken)),
        `failure for ${name} must mention ${expectedToken}: ${c.fails.join("; ")}`
      );
    });
  });

  // Non-vacuous source-contract guards: removing source contracts must fail
  const vacuousCases = [
    {
      name: "removed MAX_GIFT_CARDS_PER_ORDER from workers/routes/checkout-discounts.js",
      file: "workers/routes/checkout-discounts.js",
      mutate: (src) => src.replace("MAX_GIFT_CARDS_PER_ORDER = 5", "OTHER_LIMIT = 5"),
      expectedToken: "MAX_GIFT_CARDS_PER_ORDER"
    },
    {
      name: "removed excludedAllergens from assets/js/apothecary-quiz.js",
      file: "assets/js/apothecary-quiz.js",
      mutate: (src) => src.replace(/\bexcludedAllergens\b/g, "removedParam"),
      expectedToken: "excludedAllergens"
    },
    {
      name: "removed #fulfillment-more-btn from admin/index.html",
      file: "admin/index.html",
      mutate: (src) => src.replace('id="fulfillment-more-btn"', 'id="fulfillment-other-btn"'),
      expectedToken: "#fulfillment-more-btn"
    },
    {
      name: "removed Print Packing Slip from admin/fulfillment.js",
      file: "admin/fulfillment.js",
      mutate: (src) => src.replace(/Print Packing Slip/g, "Removed Control"),
      expectedToken: "Print Packing Slip"
    },
    {
      name: "removed widget: hidden fields from admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) => src.replace(/widget:\s*hidden/g, "widget: string"),
      expectedToken: "widget: hidden"
    },
    {
      name: "removed shop.giftWrap from admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) => src.replace("- name: giftWrap", "- name: removedGiftWrap"),
      expectedToken: "shop.giftWrap"
    },
    {
      name: "removed #fulfillment-copy-markets from admin/index.html",
      file: "admin/index.html",
      mutate: (src) =>
        src.replace('id="fulfillment-copy-markets"', 'id="fulfillment-other-markets"'),
      expectedToken: "#fulfillment-copy-markets"
    },
    {
      name: "removed #inventory-filter-chips from admin/index.html",
      file: "admin/index.html",
      mutate: (src) => src.replace('id="inventory-filter-chips"', 'id="inventory-other-chips"'),
      expectedToken: "#inventory-filter-chips"
    },
    {
      name: "removed #inventory-sort-low from admin/index.html",
      file: "admin/index.html",
      mutate: (src) => src.replace('id="inventory-sort-low"', 'id="inventory-other-sort"'),
      expectedToken: "#inventory-sort-low"
    },
    {
      name: "removed #inventory-print-prep from admin/index.html",
      file: "admin/index.html",
      mutate: (src) => src.replace('id="inventory-print-prep"', 'id="inventory-other-prep"'),
      expectedToken: "#inventory-print-prep"
    },
    {
      name: "removed #fulfillment-export-csv from admin/index.html",
      file: "admin/index.html",
      mutate: (src) => src.replace('id="fulfillment-export-csv"', 'id="fulfillment-other-csv"'),
      expectedToken: "#fulfillment-export-csv"
    },
    {
      name: "removed SUBSCRIBE_ELIGIBLE_CATEGORIES from workers/checkout-internals.js",
      file: "workers/checkout-internals.js",
      mutate: (src) => src.replace("SUBSCRIBE_ELIGIBLE_CATEGORIES", "OTHER_SUBSCRIBE_CATEGORIES"),
      expectedToken: "SUBSCRIBE_ELIGIBLE_CATEGORIES"
    },
    {
      name: "removed syncPdpConflicts from assets/js/allergen-profile.js",
      file: "assets/js/allergen-profile.js",
      mutate: (src) => src.replace(/syncPdpConflicts/g, "syncRemovedConflicts"),
      expectedToken: "syncPdpConflicts"
    },
    {
      name: "removed .fulfillment-tabs from admin/index.html",
      file: "admin/index.html",
      mutate: (src) => src.replace('class="fulfillment-tabs"', 'class="fulfillment-other-tabs"'),
      expectedToken: ".fulfillment-tabs"
    },
    {
      name: "removed CLAIM_ACTION_BUTTONS from admin/fulfillment.js",
      file: "admin/fulfillment.js",
      mutate: (src) => src.replace("CLAIM_ACTION_BUTTONS", "REMOVED_CLAIM_ACTIONS"),
      expectedToken: "CLAIM_ACTION_BUTTONS"
    },
    {
      name: "removed pickupCutoffHours from admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) => src.replace(/name: pickupCutoffHours/g, "name: removedCutoff"),
      expectedToken: "pickupCutoffHours"
    },
    {
      name: "removed skinType from admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) => src.replace(/name: skinType/g, "name: removedSkinType"),
      expectedToken: "skinType"
    },
    {
      name: "removed scentFeel from admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) => src.replace(/name: scentFeel/g, "name: removedScentFeel"),
      expectedToken: "scentFeel"
    },
    {
      name: "removed welcomeOffer from admin/config.yml",
      file: "admin/config.yml",
      mutate: (src) => src.replace("- name: welcomeOffer", "- name: removedWelcomeOffer"),
      expectedToken: "welcomeOffer"
    },
    {
      name: "removed PICKUP_READY_STATUS from workers/routes/ship-notice.js",
      file: "workers/routes/ship-notice.js",
      mutate: (src) => src.replace(/PICKUP_READY_STATUS/g, "REMOVED_PICKUP_STATUS"),
      expectedToken: "PICKUP_READY_STATUS"
    },
    {
      name: "removed reschedule_pickup from workers/routes/fulfillment.js",
      file: "workers/routes/fulfillment.js",
      mutate: (src) => src.replace(/"reschedule_pickup"/g, '"removed_pickup_hold"'),
      expectedToken: "reschedule_pickup"
    },
    {
      name: "removed PICKUP_REMINDER_JOB from workers/routes/pickup-reminders.js",
      file: "workers/routes/pickup-reminders.js",
      mutate: (src) => src.replace(/PICKUP_REMINDER_JOB/g, "REMOVED_REMINDER_JOB"),
      expectedToken: "PICKUP_REMINDER_JOB"
    },
    {
      name: "removed order-now from assets/js/orders-subscriptions-actions.js",
      file: "assets/js/orders-subscriptions-actions.js",
      mutate: (src) => src.replace(/"order-now"/g, '"removed-action"'),
      expectedToken: "order-now"
    }
  ];

  vacuousCases.forEach(({ name, file, mutate, expectedToken }) => {
    withTempDir((dir) => {
      seedEditorDocsFixture(dir);
      const target = path.join(dir, file);
      const before = fs.readFileSync(target, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `vacuous mutator for ${name} must modify ${file}`);
      fs.writeFileSync(target, after, "utf8");

      const c = makeCollector();
      docParity.checkEditorDocsHiddenKeysAndDriftParity(dir, c);
      assert.ok(c.fails.length > 0, `expected non-vacuous failure for ${name}`);
      assert.ok(
        c.fails.some((f) => f.includes(expectedToken)),
        `vacuous failure for ${name} must mention ${expectedToken}: ${c.fails.join("; ")}`
      );
    });
  });
});

test("Cloudflare build & minifier parity passes on clean fixture and rejects drift and vacuous sources", () => {
  function seedCloudflareMinifyFixture(dir) {
    ["AGENTS.md", "scripts/minify-assets.js", "wrangler.toml", "scripts/deploy-site.js"].forEach(
      (rel) => copyRel(dir, rel)
    );
  }

  // Positive fixture: clean copy passes
  withTempDir((dir) => {
    seedCloudflareMinifyFixture(dir);
    const c = makeCollector();
    docParity.checkCloudflareBuildAndMinifierParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion on clean fixture");
  });

  // Negative drift fixtures on AGENTS.md
  const regressions = [
    {
      name: "omitting admin/*.js from AGENTS.md",
      mutate: (src) => src.replace(/admin\/\*\.js/g, "other/*.js"),
      expectedSource: "scripts/minify-assets.js",
      expectedToken: "admin/*.js"
    },
    {
      name: "omitting admin/*.css from AGENTS.md",
      mutate: (src) => src.replace(/admin\/\*\.css/g, "other/*.css"),
      expectedSource: "scripts/minify-assets.js",
      expectedToken: "admin/*.css"
    },
    {
      name: "omitting dist/ / after prepare-publish.js claim in AGENTS.md",
      mutate: (src) =>
        src
          .replace(/after\s+`?scripts\/prepare-publish\.js`?/gi, "before something else")
          .replace(/on\s+`?dist\/?`?/gi, "in place"),
      expectedSource: "scripts/deploy-site.js",
      expectedToken: "after scripts/prepare-publish.js"
    }
  ];

  regressions.forEach(({ name, mutate, expectedSource, expectedToken }) => {
    withTempDir((dir) => {
      seedCloudflareMinifyFixture(dir);
      const target = path.join(dir, "AGENTS.md");
      const before = fs.readFileSync(target, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `fixture mutator for ${name} must modify AGENTS.md`);
      fs.writeFileSync(target, after, "utf8");

      const c = makeCollector();
      docParity.checkCloudflareBuildAndMinifierParity(dir, c);
      assert.ok(c.fails.length > 0, `expected failure for ${name}`);
      assert.ok(
        c.fails.some(
          (f) => f.includes(expectedSource) && f.includes(expectedToken) && f.includes("AGENTS.md")
        ),
        `failure for ${name} must name ${expectedSource}, ${expectedToken}, and AGENTS.md: ${c.fails.join("; ")}`
      );
    });
  });

  // Non-vacuous source-contract guards
  const vacuousCases = [
    {
      name: "emptied JS_DIRS in scripts/minify-assets.js",
      file: "scripts/minify-assets.js",
      mutate: (src) => src.replace(/const JS_DIRS = \[[^\]]*\];/, "const JS_DIRS = [];"),
      expectedSource: "scripts/minify-assets.js",
      expectedToken: "JS_DIRS"
    },
    {
      name: "emptied CSS_DIRS in scripts/minify-assets.js",
      file: "scripts/minify-assets.js",
      mutate: (src) => src.replace(/const CSS_DIRS = \[[^\]]*\];/, "const CSS_DIRS = [];"),
      expectedSource: "scripts/minify-assets.js",
      expectedToken: "CSS_DIRS"
    },
    {
      name: "missing ./dist directory in wrangler.toml",
      file: "wrangler.toml",
      mutate: (src) => src.replace(/directory = "\.\/dist"/g, 'directory = "./public"'),
      expectedSource: "wrangler.toml",
      expectedToken: "./dist"
    },
    {
      name: "missing --root flag on minify-assets.js in scripts/deploy-site.js",
      file: "scripts/deploy-site.js",
      mutate: (src) =>
        src.replace('"scripts/minify-assets.js", "--root"', '"scripts/minify-assets.js"'),
      expectedSource: "scripts/deploy-site.js",
      expectedToken: "scripts/minify-assets.js --root"
    }
  ];

  vacuousCases.forEach(({ name, file, mutate, expectedSource, expectedToken }) => {
    withTempDir((dir) => {
      seedCloudflareMinifyFixture(dir);
      const target = path.join(dir, file);
      const before = fs.readFileSync(target, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `vacuous mutator for ${name} must modify ${file}`);
      fs.writeFileSync(target, after, "utf8");

      const c = makeCollector();
      docParity.checkCloudflareBuildAndMinifierParity(dir, c);
      assert.ok(c.fails.length > 0, `expected non-vacuous failure for ${name}`);
      assert.ok(
        c.fails.some(
          (f) => f.includes(expectedSource) && f.includes(expectedToken) && f.includes("AGENTS.md")
        ),
        `vacuous failure for ${name} must name ${expectedSource}, ${expectedToken}, and AGENTS.md: ${c.fails.join("; ")}`
      );
    });
  });
});

test("Worker runtime contract parity passes on clean fixture and rejects doc drift and vacuous sources", () => {
  const fixtureFiles = [
    "workers/checkout.js",
    "workers/routes/retention.js",
    "workers/routes/retention-emails.js",
    "workers/routes/orders.js",
    "workers/schema.sql",
    "workers/state/orders.js",
    "workers/routes/http.js",
    "workers/routes/restock.js",
    "workers/routes/analytics.js",
    "workers/routes/stripe-webhook.js",
    "workers/routes/health.js",
    "workers/routes/review-helpfulness.js",
    "workers/README.md",
    "workers/state/README.md",
    "docs/STATE-LAYER.md",
    "docs/ANALYTICS.md",
    "docs/DEVELOPMENT.md"
  ];
  function seedWorkerRuntimeFixture(dir) {
    fixtureFiles.forEach((rel) => copyRel(dir, rel));
  }

  // Positive control: clean fixture passes
  withTempDir((dir) => {
    seedWorkerRuntimeFixture(dir);
    const c = makeCollector();
    docParity.checkWorkerRuntimeContractParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.strictEqual(c.oks.length, 1);
  });

  // Negative doc drift cases across all audited contract areas
  const docDriftCases = [
    {
      name: "stale 39 active backend endpoints in workers/README.md",
      file: "workers/README.md",
      mutate: (s) =>
        s.replace(
          "**64 active backend endpoints** (`/checkout`, the 53 entries in `ROUTES`,",
          "**39 active backend endpoints** (`/checkout`, the 38 entries in `ROUTES`,"
        ),
      expectedTokens: ["workers/checkout.js", "workers/README.md", "64 active backend endpoints"]
    },
    {
      name: "stale 35 /api/* paths in workers/README.md",
      file: "workers/README.md",
      mutate: (s) => s.replace("all 64 `/api/*` paths", "all 35 `/api/*` paths"),
      expectedTokens: ["workers/checkout.js", "workers/README.md", "/api/*"]
    },
    {
      name: "stale 35-route inventory in docs/STATE-LAYER.md",
      file: "docs/STATE-LAYER.md",
      mutate: (s) => s.replace("64-route inventory", "35-route inventory"),
      expectedTokens: ["workers/checkout.js", "docs/STATE-LAYER.md", "64-route inventory"]
    },
    {
      name: "swapped workshop reminders before pickup reminders in docs/STATE-LAYER.md",
      file: "docs/STATE-LAYER.md",
      mutate: (s) =>
        s.replace(
          "pickup reminders\n(`runPickupReminders`), workshop reminders (`runWorkshopReminders`)",
          "workshop reminders\n(`runWorkshopReminders`), pickup reminders (`runPickupReminders`)"
        ),
      expectedTokens: ["workers/checkout.js", "docs/STATE-LAYER.md", "runPickupReminders"]
    },
    {
      name: "stale loyalty/redeem {email, token} claim in workers/README.md",
      file: "workers/README.md",
      mutate: (s) =>
        s.replace(
          "`Authorization: Bearer <orders-session>` (+ optional `idempotencyKey`; rejects `points` tokens and raw email with `403`)",
          "`Authorization: Bearer <orders-session>` or `{email, token}` (+ optional `idempotencyKey`)"
        ),
      expectedTokens: ["workers/routes/retention.js", "workers/README.md", "{email, token}"]
    },
    {
      name: "omitted payOutLoyalty webhook debit in workers/state/README.md",
      file: "workers/state/README.md",
      mutate: (s) => s.replace("payOutLoyalty", "manualDebitOnly"),
      expectedTokens: [
        "workers/routes/retention-emails.js",
        "workers/state/README.md",
        "payOutLoyalty"
      ]
    },
    {
      name: "omitted orders-session on /api/loyalty-balance in docs/STATE-LAYER.md",
      file: "docs/STATE-LAYER.md",
      mutate: (s) =>
        s.replace(
          "Either a signed\n  `orders-session` Bearer token or a signed `points` token",
          "The signed `points` token"
        ),
      expectedTokens: ["workers/routes/retention.js", "docs/STATE-LAYER.md", "orders-session"]
    },
    {
      name: "stale 2-route / 1-table order history in workers/README.md",
      file: "workers/README.md",
      mutate: (s) => s.replace("All 7 routes answer `503`", "Both routes answer 503"),
      expectedTokens: ["workers/routes/orders.js", "workers/README.md"]
    },
    {
      name: "stale All 5 routes and omitted receipt-totals/restock-cancel 404 gate in workers/README.md",
      file: "workers/README.md",
      mutate: (s) =>
        s.replace(
          "All 7 routes answer `503` when `STATE_DB` or\n`MAGIC_LINK_SECRET` is missing. Five routes (`request-link`, `GET /api/orders`,\n`email-preferences`, `receipt-totals`, and `restock-cancel`) answer `404`",
          "All 5 routes answer `503` when `STATE_DB` or\n`MAGIC_LINK_SECRET` is missing. `request-link`, `GET /api/orders`, and\n`email-preferences` answer `404`"
        ),
      expectedTokens: [
        "workers/routes/orders.js",
        "workers/README.md",
        "receipt-totals",
        "restock-cancel"
      ]
    },
    {
      name: "omitted schema v28 orders columns in workers/README.md",
      file: "workers/README.md",
      mutate: (s) =>
        s.replace(/amount_subtotal/g, "removed_subtotal").replace(/order_note/g, "removed_note"),
      expectedTokens: ["workers/schema.sql", "workers/README.md", "amount_subtotal", "order_note"]
    },
    {
      name: "stale six routes and omitted restock-cancel in docs/STATE-LAYER.md section 4.10",
      file: "docs/STATE-LAYER.md",
      mutate: (s) =>
        s.replace(
          "— and seven routes (`POST /api/orders/request-link`,\n`POST /api/orders/request-code`, `POST /api/orders/verify-code`,\n`GET /api/orders`, `POST /api/orders/receipt-totals`,\n`POST /api/orders/email-preferences`, and `POST /api/orders/restock-cancel` in",
          "— and six routes (`POST /api/orders/request-link`,\n`POST /api/orders/request-code`, `POST /api/orders/verify-code`,\n`GET /api/orders`, `POST /api/orders/receipt-totals`, and\n`POST /api/orders/email-preferences` in"
        ),
      expectedTokens: [
        "workers/routes/orders.js",
        "docs/STATE-LAYER.md",
        "six routes",
        "/api/orders/restock-cancel"
      ]
    },
    {
      name: "omitted order_auth_codes in docs/STATE-LAYER.md section 4.10",
      file: "docs/STATE-LAYER.md",
      mutate: (s) =>
        s.replace(
          "and `order_auth_codes` (schema v24, swept daily by `sweepExpiredOrderAuthCodes`)",
          "and no auth code table"
        ),
      expectedTokens: ["workers/schema.sql", "docs/STATE-LAYER.md", "order_auth_codes"]
    },
    {
      name: "omitted bundleVariants and referral_codes in workers/state/README.md",
      file: "workers/state/README.md",
      mutate: (s) =>
        s.replace("bundleVariants", "legacyVariants").replace("referral_codes", "legacy_codes"),
      expectedTokens: ["workers/state/orders.js", "workers/state/README.md", "bundleVariants"]
    },
    {
      name: "stale 13 hourly/cadence jobs count in workers/README.md",
      file: "workers/README.md",
      mutate: (s) =>
        s.replace(
          "9 daily-gated maintenance sweeps plus 14 hourly/cadence jobs",
          "9 daily-gated maintenance sweeps plus 13 hourly/cadence jobs"
        ),
      expectedTokens: ["workers/checkout.js", "workers/README.md", "14 hourly/cadence jobs"]
    },
    {
      name: "stale section 2e cron order in workers/README.md",
      file: "workers/README.md",
      mutate: (s) =>
        s.replace(
          "Six more jobs the hourly cron runs (`scheduled` in `checkout.js`): `restock alerts`\nand `low-stock check` run before `order digest`, while `market reminders`,\n`pickup reminders`, `workshop reminders`, and `reaction export` run after it.",
          "Four more jobs the hourly cron runs (`scheduled` in `checkout.js`, after the\norder digest)."
        ),
      expectedTokens: ["workers/checkout.js", "workers/README.md", "order digest"]
    },
    {
      name: "omitted runWorkshopReminders in docs/STATE-LAYER.md",
      file: "docs/STATE-LAYER.md",
      mutate: (s) => s.replace(/runWorkshopReminders/g, "removedWorkshopJob"),
      expectedTokens: ["workers/checkout.js", "docs/STATE-LAYER.md", "runWorkshopReminders"]
    },
    {
      name: "inverted clientIp() first X-Forwarded-For entry in docs/STATE-LAYER.md",
      file: "docs/STATE-LAYER.md",
      mutate: (s) => s.replace(/CF-Connecting-IP/g, "first X-Forwarded-For entry"),
      expectedTokens: [
        "workers/routes/http.js",
        "docs/STATE-LAYER.md",
        "first X-Forwarded-For entry"
      ]
    },
    {
      name: "inverted clientIp() first X-Forwarded-For entry in workers/README.md",
      file: "workers/README.md",
      mutate: (s) => s.replace(/CF-Connecting-IP/g, "first X-Forwarded-For entry"),
      expectedTokens: ["workers/routes/http.js", "workers/README.md", "first X-Forwarded-For entry"]
    },
    {
      name: "stale AbortController timeout in docs/STATE-LAYER.md",
      file: "docs/STATE-LAYER.md",
      mutate: (s) => s.replace("`AbortSignal.timeout(3000)` deadline", "`AbortController` timeout"),
      expectedTokens: [
        "workers/routes/analytics.js",
        "docs/STATE-LAYER.md",
        "AbortController",
        "AbortSignal.timeout(3000)"
      ]
    },
    {
      name: "stale not-configured under analytics: log guidance in docs/ANALYTICS.md",
      file: "docs/ANALYTICS.md",
      mutate: (s) =>
        s.replace(
          "a missing\nconfiguration logs a warning beginning\n`stripe-webhook: UMAMI_WEBSITE_ID is not set -- revenue is not being reported`,\nwhile delivery failures log an error beginning `analytics:` where\n`bot-filtered`, `timeout`, and `http-…` outcomes are all reported explicitly.",
          "and look for a line\nbeginning `analytics:`, `bot-filtered`, `not-configured`, `timeout` and\n`http-…` are all reported explicitly."
        ),
      expectedTokens: [
        "workers/routes/stripe-webhook.js",
        "docs/ANALYTICS.md",
        "not-configured",
        "stripe-webhook: UMAMI_WEBSITE_ID is not set"
      ]
    },
    {
      name: "stale restock-<product id>-<hash> key in workers/README.md",
      file: "workers/README.md",
      mutate: (s) =>
        s.replace("restock-${product.id}${variantSlug}-${hash}", "restock-<product id>-<hash>"),
      expectedTokens: [
        "workers/routes/restock.js",
        "workers/README.md",
        "restock-<product id>-<hash>"
      ]
    },
    {
      name: "stale SELECT 1 on GET/HEAD /api/health in workers/README.md",
      file: "workers/README.md",
      mutate: (s) =>
        s.replace(
          '| `GET/HEAD /api/health`                | lightweight readiness probe (`SELECT version FROM schema_version WHERE id = 1` on `STATE_DB`, returning `d1: "schema_behind"` with `d1Version` and `requiredVersion` and HTTP `503` when behind `SCHEMA_VERSION`; DO binding check, Turnstile flag; `no-store`) |',
          "| `GET/HEAD /api/health`                | lightweight readiness probe (`SELECT 1` on `STATE_DB`, DO binding check, Turnstile flag; `no-store`) |"
        ),
      expectedTokens: ["workers/routes/health.js", "workers/README.md", "SELECT 1", "schema_behind"]
    },
    {
      name: "stale 8 daily maintenance sweeps in Owner Alerts table of workers/README.md",
      file: "workers/README.md",
      mutate: (s) =>
        s.replace(
          "the 9 daily maintenance sweeps gated by `retention-sweeps`",
          "the 8 daily maintenance sweeps gated by `retention-sweeps`"
        ),
      expectedTokens: ["workers/checkout.js", "workers/README.md", "9 daily maintenance sweeps"]
    },
    {
      name: "omitted purgePastWorkshopAttendeePii in docs/STATE-LAYER.md",
      file: "docs/STATE-LAYER.md",
      mutate: (s) => s.replace("purgePastWorkshopAttendeePii", "removedWorkshopSweep"),
      expectedTokens: ["workers/checkout.js", "docs/STATE-LAYER.md", "purgePastWorkshopAttendeePii"]
    },
    {
      name: "omitted REVIEW_VOTE_SALT in Optional secrets of workers/README.md",
      file: "workers/README.md",
      mutate: (s) =>
        s.replace(
          "npx wrangler secret put REVIEW_VOTE_SALT              # optional -- salts anonymized voter hashes in /api/reviews/helpfulness (falls back to MAGIC_LINK_SECRET when unset)\n",
          ""
        ),
      expectedTokens: [
        "workers/routes/review-helpfulness.js",
        "workers/README.md",
        "REVIEW_VOTE_SALT"
      ]
    }
  ];

  docDriftCases.forEach(({ name, file, mutate, expectedTokens }) => {
    withTempDir((dir) => {
      seedWorkerRuntimeFixture(dir);
      const target = path.join(dir, file);
      const before = fs.readFileSync(target, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `mutator for ${name} must modify ${file}`);
      fs.writeFileSync(target, after, "utf8");

      const c = makeCollector();
      docParity.checkWorkerRuntimeContractParity(dir, c);
      assert.ok(c.fails.length > 0, `expected failure for ${name}`);
      expectedTokens.forEach((tok) => {
        assert.ok(
          c.fails.some((f) => f.includes(tok)),
          `failure for ${name} must mention ${tok}: ${c.fails.join("; ")}`
        );
      });
    });
  });

  // Non-vacuous source-extraction guards
  const vacuousSourceCases = [
    {
      name: "missing ROUTES object in workers/checkout.js",
      file: "workers/checkout.js",
      mutate: (s) => s.replace("const ROUTES = {", "const REMOVED_ROUTES = {"),
      expectedToken: "workers/checkout.js"
    },
    {
      name: "missing handleLoyaltyRedeem 403 guard in workers/routes/retention.js",
      file: "workers/routes/retention.js",
      mutate: (s) =>
        s.replace(
          "return json({ error: BAD_REDEEM_AUTH_MESSAGE }, 403, origin, env);",
          "return json({ ok: true }, 200, origin, env);"
        ),
      expectedToken: "workers/routes/retention.js"
    },
    {
      name: "missing payOutLoyalty debit() in workers/routes/retention-emails.js",
      file: "workers/routes/retention-emails.js",
      mutate: (s) => s.replace("const spent = await debit(", "const spent = await noop("),
      expectedToken: "workers/routes/retention-emails.js"
    },
    {
      name: "missing dual feature gate in workers/routes/orders.js",
      file: "workers/routes/orders.js",
      mutate: (s) =>
        s.replace(
          "site.enableOrderHistory === false && site.enableLoyaltyPoints === false",
          "site.enableOrderHistory === false"
        ),
      expectedToken: "workers/routes/orders.js"
    },
    {
      name: "missing order_auth_codes table in workers/schema.sql",
      file: "workers/schema.sql",
      mutate: (s) =>
        s.replace(
          "CREATE TABLE IF NOT EXISTS order_auth_codes",
          "CREATE TABLE IF NOT EXISTS removed_codes"
        ),
      expectedToken: "workers/schema.sql"
    },
    {
      name: "missing referral_codes fallback in workers/state/orders.js",
      file: "workers/state/orders.js",
      mutate: (s) => s.replace("FROM referral_codes", "FROM removed_table"),
      expectedToken: "workers/state/orders.js"
    },
    {
      name: "missing return hops[hops.length - 1] in workers/routes/http.js",
      file: "workers/routes/http.js",
      mutate: (s) => s.replace("return hops[hops.length - 1]", "return hops[0]"),
      expectedToken: "workers/routes/http.js"
    },
    {
      name: "missing availableCounts overlay in workers/routes/restock.js",
      file: "workers/routes/restock.js",
      mutate: (s) => s.replace("availableCounts(db, trackedIds)", "nullCounts(db, trackedIds)"),
      expectedToken: "workers/routes/restock.js"
    },
    {
      name: "missing AbortSignal.timeout() in workers/routes/analytics.js",
      file: "workers/routes/analytics.js",
      mutate: (s) => s.replace("AbortSignal.timeout(timeoutMs)", "controller.signal"),
      expectedToken: "workers/routes/analytics.js"
    },
    {
      name: "missing stripe-webhook missing-config warning in workers/routes/stripe-webhook.js",
      file: "workers/routes/stripe-webhook.js",
      mutate: (s) =>
        s.replace(
          "stripe-webhook: UMAMI_WEBSITE_ID is not set -- revenue is not being reported",
          "analytics: UMAMI_WEBSITE_ID is not set"
        ),
      expectedToken: "workers/routes/stripe-webhook.js"
    },
    {
      name: "missing schema_behind check in workers/routes/health.js",
      file: "workers/routes/health.js",
      mutate: (s) => s.replace(/"schema_behind"/g, '"legacy_ok"'),
      expectedToken: "workers/routes/health.js"
    },
    {
      name: "missing handleOrdersRestockCancel handler in workers/routes/orders.js",
      file: "workers/routes/orders.js",
      mutate: (s) =>
        s.replace(
          "export async function handleOrdersRestockCancel",
          "export async function removedRestockCancel"
        ),
      expectedToken: "workers/routes/orders.js"
    },
    {
      name: "missing v28 amount_subtotal column in workers/schema.sql",
      file: "workers/schema.sql",
      mutate: (s) => s.replace("amount_subtotal   INTEGER,", ""),
      expectedToken: "workers/schema.sql"
    },
    {
      name: "missing purgePastWorkshopAttendeePii in workers/checkout.js",
      file: "workers/checkout.js",
      mutate: (s) => s.replace(/purgePastWorkshopAttendeePii/g, "removedWorkshopPurge"),
      expectedToken: "workers/checkout.js"
    },
    {
      name: "missing REVIEW_VOTE_SALT fallback in workers/routes/review-helpfulness.js",
      file: "workers/routes/review-helpfulness.js",
      mutate: (s) =>
        s.replace("env.REVIEW_VOTE_SALT || env.MAGIC_LINK_SECRET", "env.MAGIC_LINK_SECRET"),
      expectedToken: "workers/routes/review-helpfulness.js"
    }
  ];

  vacuousSourceCases.forEach(({ name, file, mutate, expectedToken }) => {
    withTempDir((dir) => {
      seedWorkerRuntimeFixture(dir);
      const target = path.join(dir, file);
      const before = fs.readFileSync(target, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `vacuous mutator for ${name} must modify ${file}`);
      fs.writeFileSync(target, after, "utf8");

      const c = makeCollector();
      docParity.checkWorkerRuntimeContractParity(dir, c);
      assert.ok(c.fails.length > 0, `expected non-vacuous failure for ${name}`);
      assert.ok(
        c.fails.some((f) => f.includes(expectedToken)),
        `vacuous failure for ${name} must mention ${expectedToken}: ${c.fails.join("; ")}`
      );
    });
  });
});

test("Project quiz and ritual parity passes on clean fixture and rejects stale claims, missing tokens, and vacuous sources", () => {
  function seedQuizRitualFixture(dir) {
    [
      "PROJECT.md",
      "scripts/build-site-data.js",
      "assets/js/main.js",
      "assets/js/shop-quiz-bootstrap.js",
      "assets/css/quiz.css",
      "assets/css/styles.css",
      "shop.html"
    ].forEach((rel) => copyRel(dir, rel));
  }

  // Positive fixture: clean copy passes
  withTempDir((dir) => {
    seedQuizRitualFixture(dir);
    const c = makeCollector();
    docParity.checkProjectQuizAndRitualParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion on clean fixture");
  });

  // Negative fixtures: all three retired claims must fail naming source file, stale token, and PROJECT.md
  const regressions = [
    {
      name: "quiz styles placed under assets/css/styles.css",
      snippet: "\n- `assets/css/styles.css`: Sitewide styles, announcement accents, quiz styles.\n",
      expectedSource: "assets/css/quiz.css",
      expectedToken: "quiz styles"
    },
    {
      name: "stale seven-key merge into shared YL_CONTENT.quiz",
      snippet: "\n6. **`assets/data/quiz.json`** (merged into `YL_CONTENT.quiz` by the build):\n",
      expectedSource: "scripts/build-site-data.js",
      expectedToken: "merged into `YL_CONTENT.quiz` by the build"
    },
    {
      name: "stale ritualDefaults consumed by main.js",
      snippet:
        "\n| 4 | Global Ritual Defaults | Fallback title and subtitle in `content.json.site.ritualDefaults`, consumed by `build-site-data.js` and `main.js`. |\n",
      expectedSource: "assets/js/main.js",
      expectedToken: "ritualDefaults"
    },
    {
      name: "stale main.js reads ritualDefaults phrasing",
      snippet: "\n- `assets/js/main.js` reads `ritualDefaults` at runtime.\n",
      expectedSource: "assets/js/main.js",
      expectedToken: "ritualDefaults"
    }
  ];

  regressions.forEach(({ name, snippet, expectedSource, expectedToken }) => {
    withTempDir((dir) => {
      seedQuizRitualFixture(dir);
      fs.appendFileSync(path.join(dir, "PROJECT.md"), snippet, "utf8");

      const c = makeCollector();
      docParity.checkProjectQuizAndRitualParity(dir, c);
      assert.ok(c.fails.length > 0, `expected failure for ${name}`);
      assert.ok(
        c.fails.some(
          (f) => f.includes(expectedSource) && f.includes(expectedToken) && f.includes("PROJECT.md")
        ),
        `failure for ${name} must name ${expectedSource}, ${expectedToken}, and PROJECT.md: ${c.fails.join("; ")}`
      );
    });
  });

  // Negative fixtures: omitting required current tokens from PROJECT.md must fail
  const missingTokenCases = [
    {
      name: "omitting assets/css/quiz.css",
      replaceRe: /assets\/css\/quiz\.css/g,
      replacement: "assets/css/redacted.css",
      expectedSource: "assets/css/quiz.css",
      expectedToken: "assets/css/quiz.css"
    },
    {
      name: "omitting assets/js/quiz-data.js",
      replaceRe: /assets\/js\/quiz-data\.js/g,
      replacement: "assets/js/redacted-data.js",
      expectedSource: "scripts/build-site-data.js",
      expectedToken: "assets/js/quiz-data.js"
    },
    {
      name: "omitting RUNTIME_QUIZ_KEYS",
      replaceRe: /RUNTIME_QUIZ_KEYS/g,
      replacement: "REDACTED_KEYS",
      expectedSource: "scripts/build-site-data.js",
      expectedToken: "RUNTIME_QUIZ_KEYS"
    },
    {
      name: "omitting a RUNTIME_QUIZ_KEYS member (eyebrow)",
      replaceRe: /`eyebrow`/g,
      replacement: "`redactedKey`",
      expectedSource: "scripts/build-site-data.js",
      expectedToken: "eyebrow"
    }
  ];

  missingTokenCases.forEach(({ name, replaceRe, replacement, expectedSource, expectedToken }) => {
    withTempDir((dir) => {
      seedQuizRitualFixture(dir);
      const docPath = path.join(dir, "PROJECT.md");
      const before = fs.readFileSync(docPath, "utf8");
      const after = before.replace(replaceRe, replacement);
      assert.notStrictEqual(after, before, `mutation for ${name} must modify PROJECT.md`);
      fs.writeFileSync(docPath, after, "utf8");

      const c = makeCollector();
      docParity.checkProjectQuizAndRitualParity(dir, c);
      assert.ok(c.fails.length > 0, `expected failure for ${name}`);
      assert.ok(
        c.fails.some(
          (f) => f.includes(expectedSource) && f.includes(expectedToken) && f.includes("PROJECT.md")
        ),
        `failure for ${name} must name ${expectedSource}, ${expectedToken}, and PROJECT.md: ${c.fails.join("; ")}`
      );
    });
  });

  // Non-vacuous source-extraction & source-drift guards
  const vacuousSourceCases = [
    {
      name: "missing RUNTIME_QUIZ_KEYS in scripts/build-site-data.js",
      file: "scripts/build-site-data.js",
      mutate: (s) => s.replace(/const RUNTIME_QUIZ_KEYS\s*=\s*\[[^\]]*\];/, "const OTHER = [];"),
      expectedSource: "scripts/build-site-data.js",
      expectedToken: "RUNTIME_QUIZ_KEYS"
    },
    {
      name: "missing quiz-data.js writeFile in scripts/build-site-data.js",
      file: "scripts/build-site-data.js",
      mutate: (s) =>
        s.replace(/writeFile\(\s*["']assets\/js\/quiz-data\.js["']/, 'writeFile("other.js"'),
      expectedSource: "scripts/build-site-data.js",
      expectedToken: "assets/js/quiz-data.js"
    },
    {
      name: "ritualDefaults added to RUNTIME_CONTENT_SITE_KEYS in scripts/build-site-data.js",
      file: "scripts/build-site-data.js",
      mutate: (s) => s.replace('"announcement",', '"announcement",\n  "ritualDefaults",'),
      expectedSource: "scripts/build-site-data.js",
      expectedToken: "ritualDefaults"
    },
    {
      name: "runtime ritualDefaults reference added to assets/js/main.js",
      file: "assets/js/main.js",
      mutate: (s) =>
        s + "\nconst leaked = window.YL_CONTENT && window.YL_CONTENT.site.ritualDefaults;\n",
      expectedSource: "assets/js/main.js",
      expectedToken: "ritualDefaults"
    },
    {
      name: "0 .quiz rules in assets/css/quiz.css",
      file: "assets/css/quiz.css",
      mutate: () => "/* empty quiz css */\n.other-rule { display: block; }\n",
      expectedSource: "assets/css/quiz.css",
      expectedToken: ".quiz"
    },
    {
      name: ".quiz rule leaked back into assets/css/styles.css",
      file: "assets/css/styles.css",
      mutate: (s) => s + "\n.quiz-leaked { display: block; }\n",
      expectedSource: "assets/css/styles.css",
      expectedToken: ".quiz-leaked"
    },
    {
      name: "assets/css/quiz.css lazy loader removed from assets/js/shop-quiz-bootstrap.js",
      file: "assets/js/shop-quiz-bootstrap.js",
      mutate: (s) =>
        s.replace(/["']\/?assets\/css\/quiz\.css(?:\?[^"']*)?["']/g, '"/assets/css/other.css"'),
      expectedSource: "assets/js/shop-quiz-bootstrap.js",
      expectedToken: "assets/css/quiz.css"
    },
    {
      name: "eager assets/css/quiz.css link reintroduced into shop.html",
      file: "shop.html",
      mutate: (s) =>
        s.replace(
          /<link\b[^>]*href=["']assets\/css\/shop\.css(?:\?[^"']*)?["'][^>]*>/i,
          '$&\n<link rel="stylesheet" href="assets/css/quiz.css">'
        ),
      expectedSource: "shop.html",
      expectedToken: "assets/css/quiz.css"
    },
    {
      name: "assets/js/quiz-data.js script removed from shop.html",
      file: "shop.html",
      mutate: (s) =>
        s.replace(
          /<script\b[^>]*src=["']assets\/js\/quiz-data\.js(?:\?[^"']*)?["'][^>]*><\/script>/i,
          ""
        ),
      expectedSource: "shop.html",
      expectedToken: "assets/js/quiz-data.js"
    }
  ];

  vacuousSourceCases.forEach(({ name, file, mutate, expectedSource, expectedToken }) => {
    withTempDir((dir) => {
      seedQuizRitualFixture(dir);
      const target = path.join(dir, file);
      const before = fs.readFileSync(target, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `vacuous mutator for ${name} must modify ${file}`);
      fs.writeFileSync(target, after, "utf8");

      const c = makeCollector();
      docParity.checkProjectQuizAndRitualParity(dir, c);
      assert.ok(c.fails.length > 0, `expected non-vacuous failure for ${name}`);
      assert.ok(
        c.fails.some(
          (f) => f.includes(expectedSource) && f.includes(expectedToken) && f.includes("PROJECT.md")
        ),
        `vacuous failure for ${name} must mention ${expectedSource}, ${expectedToken}, and PROJECT.md: ${c.fails.join("; ")}`
      );
    });
  });
});

test("Developer guides font, shipping, and CMS parity passes on clean fixture and rejects doc drift and vacuous sources", () => {
  const fontFiles = [
    "assets/fonts/gloock-400.woff2",
    "assets/fonts/dm-sans-400.woff2",
    "assets/fonts/dm-sans-500.woff2",
    "assets/fonts/dm-sans-600.woff2",
    "assets/fonts/dm-sans-700.woff2"
  ];
  const fixtureFiles = [
    ...fontFiles,
    "assets/css/styles.css",
    "sw.js",
    "workers/checkout.js",
    "workers/checkout-internals.js",
    "admin/config.yml",
    "docs/DEVELOPMENT.md",
    "docs/SELF-HOSTING-FONTS.md",
    "docs/SETUP-GUIDE.md"
  ];
  function seedDevGuidesFixture(dir) {
    fixtureFiles.forEach((rel) => copyRel(dir, rel));
  }

  // Positive case: clean fixture passes
  withTempDir((dir) => {
    seedDevGuidesFixture(dir);
    const c = makeCollector();
    docParity.checkDeveloperGuidesFontShippingCmsParity(dir, c);
    assert.strictEqual(c.fails.length, 0, `unexpected failure: ${c.fails.join("; ")}`);
    assert.strictEqual(c.oks.length, 1);
  });

  // Negative doc drift cases covering all six repaired contradictions
  const docDriftCases = [
    {
      name: "omitting dm-sans-600 in docs/DEVELOPMENT.md repo tree line",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s.replace("dm-sans-400/500/600/700; section 15", "dm-sans-400/500/700; section 15"),
      expectedTokens: ["assets/fonts/", "dm-sans-600.woff2", "docs/DEVELOPMENT.md"]
    },
    {
      name: "omitting dm-sans-600.woff2 in docs/DEVELOPMENT.md section 3",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s.replace(
          "`gloock-400.woff2`, `dm-sans-400.woff2`, `dm-sans-500.woff2`, `dm-sans-600.woff2`, `dm-sans-700.woff2`",
          "`gloock-400.woff2`, `dm-sans-400.woff2`, `dm-sans-500.woff2`, `dm-sans-700.woff2`"
        ),
      expectedTokens: ["assets/fonts/", "dm-sans-600.woff2", "docs/DEVELOPMENT.md"]
    },
    {
      name: "omitting dm-sans-600 in docs/DEVELOPMENT.md section 4 head comment",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) => s.replace("dm-sans-400/500/600/700.woff2", "dm-sans-400/500/700.woff2"),
      expectedTokens: ["assets/fonts/", "dm-sans-600.woff2", "docs/DEVELOPMENT.md"]
    },
    {
      name: "stale four static .woff2 files and missing dm-sans-600.woff2 in docs/DEVELOPMENT.md section 15",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s.replace(
          "as five static `.woff2` files:\n`gloock-400.woff2`, `dm-sans-400.woff2`, `dm-sans-500.woff2`,\n`dm-sans-600.woff2`, and `dm-sans-700.woff2`.",
          "as four static `.woff2` files:\n`gloock-400.woff2`, `dm-sans-400.woff2`, `dm-sans-500.woff2`, and\n`dm-sans-700.woff2`."
        ),
      expectedTokens: ["assets/fonts/", "dm-sans-600.woff2", "docs/DEVELOPMENT.md"]
    },
    {
      name: "Georgia instead of Gloock Fallback in docs/DEVELOPMENT.md section 15",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s.replace("(`DM Sans Fallback`, `Gloock Fallback`)", "(`DM Sans Fallback`, `Georgia`)"),
      expectedTokens: ["assets/css/styles.css", "Gloock Fallback", "docs/DEVELOPMENT.md"]
    },
    {
      name: "stale four /assets/fonts/*.woff2 in docs/SELF-HOSTING-FONTS.md section 5",
      file: "docs/SELF-HOSTING-FONTS.md",
      mutate: (s) =>
        s.replace(
          "Add all five `/assets/fonts/*.woff2` paths (`gloock-400.woff2`,\n`dm-sans-400.woff2`, `dm-sans-500.woff2`, `dm-sans-600.woff2`, and\n`dm-sans-700.woff2`)",
          "Add the four `/assets/fonts/*.woff2` paths"
        ),
      expectedTokens: ["sw.js", "dm-sans-600.woff2", "docs/SELF-HOSTING-FONTS.md"]
    },
    {
      name: "nonexistent flatShippingRateCents in docs/DEVELOPMENT.md",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s.replace(
          "(`FLAT_SHIPPING_CENTS = 1000` assigned to `shippingCents`\n  in `workers/checkout.js`, exported from `workers/checkout-internals.js`)",
          "(`flatShippingRateCents = 1000` in\n  `workers/checkout.js`)"
        ),
      expectedTokens: ["workers/checkout.js", "flatShippingRateCents", "docs/DEVELOPMENT.md"]
    },
    {
      name: "retired Markets, Fairs & Pride Dates in docs/DEVELOPMENT.md",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) => s.replace("_Markets & Pop-Ups_", "_Markets, Fairs & Pride Dates_"),
      expectedTokens: ["admin/config.yml", "Markets, Fairs & Pride Dates", "docs/DEVELOPMENT.md"]
    },
    {
      name: "retired Markets, Fairs & Pride Dates in docs/SETUP-GUIDE.md",
      file: "docs/SETUP-GUIDE.md",
      mutate: (s) => s.replace("**Markets & Pop-Ups**", "**Markets, Fairs & Pride Dates**"),
      expectedTokens: ["admin/config.yml", "Markets, Fairs & Pride Dates", "docs/SETUP-GUIDE.md"]
    }
  ];

  docDriftCases.forEach(({ name, file, mutate, expectedTokens }) => {
    withTempDir((dir) => {
      seedDevGuidesFixture(dir);
      const target = path.join(dir, file);
      const before = fs.readFileSync(target, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `mutator for ${name} must modify ${file}`);
      fs.writeFileSync(target, after, "utf8");

      const c = makeCollector();
      docParity.checkDeveloperGuidesFontShippingCmsParity(dir, c);
      assert.ok(c.fails.length > 0, `expected failure for ${name}`);
      const joined = c.fails.join("; ");
      expectedTokens.forEach((tok) => {
        assert.ok(joined.includes(tok), `failure for ${name} must mention "${tok}": ${joined}`);
      });
    });
  });

  // Negative source drift: adding a new font file in code without updating docs
  withTempDir((dir) => {
    seedDevGuidesFixture(dir);
    writeRel(dir, "assets/fonts/dm-sans-800.woff2", "stub");
    const stylesTarget = path.join(dir, "assets/css/styles.css");
    fs.writeFileSync(
      stylesTarget,
      fs
        .readFileSync(stylesTarget, "utf8")
        .replace(
          'src: url("../fonts/dm-sans-700.woff2") format("woff2");',
          'src: url("../fonts/dm-sans-700.woff2") format("woff2");\n}\n@font-face {\n  font-family: "DM Sans";\n  src: url("../fonts/dm-sans-800.woff2") format("woff2");'
        ),
      "utf8"
    );
    const swTarget = path.join(dir, "sw.js");
    fs.writeFileSync(
      swTarget,
      fs
        .readFileSync(swTarget, "utf8")
        .replace(
          "'/assets/fonts/dm-sans-700.woff2',",
          "'/assets/fonts/dm-sans-700.woff2',\n  '/assets/fonts/dm-sans-800.woff2',"
        ),
      "utf8"
    );

    const c = makeCollector();
    docParity.checkDeveloperGuidesFontShippingCmsParity(dir, c);
    assert.ok(c.fails.length > 0, "expected failure when new font file is undocumented");
    assert.ok(
      c.fails.some((f) => f.includes("dm-sans-800.woff2") && f.includes("docs/DEVELOPMENT.md")),
      `expected dm-sans-800.woff2 drift against docs/DEVELOPMENT.md: ${c.fails.join("; ")}`
    );
  });

  // Non-vacuous source extraction cases
  withTempDir((dir) => {
    seedDevGuidesFixture(dir);
    fontFiles.forEach((rel) => fs.unlinkSync(path.join(dir, rel)));
    const c = makeCollector();
    docParity.checkDeveloperGuidesFontShippingCmsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("assets/fonts/")),
      `expected non-vacuous failure for empty assets/fonts/: ${c.fails.join("; ")}`
    );
  });

  const vacuousSourceCases = [
    {
      name: "missing @font-face woff2 rules in assets/css/styles.css",
      file: "assets/css/styles.css",
      mutate: (s) => s.replace(/\.\.\/fonts\/[^"')]+\.woff2/g, "../fonts/removed.ttf"),
      expectedToken: "assets/css/styles.css"
    },
    {
      name: "missing size-adjust metric fallbacks in assets/css/styles.css",
      file: "assets/css/styles.css",
      mutate: (s) => s.replace(/size-adjust:/g, "x-removed-adjust:"),
      expectedToken: "assets/css/styles.css"
    },
    {
      name: "missing /assets/fonts/*.woff2 in sw.js ASSETS_TO_CACHE",
      file: "sw.js",
      mutate: (s) => s.replace(/\/assets\/fonts\/[^'"]+\.woff2/g, "/assets/removed.ttf"),
      expectedToken: "sw.js"
    },
    {
      name: "missing shippingCents flat-rate expression in workers/checkout.js",
      file: "workers/checkout.js",
      mutate: (s) =>
        s.replace(
          /const shippingCents =\s+hasPhysicalItems && !isPickup && !qualifiesForFreeShipping \? FLAT_SHIPPING_CENTS : 0;/,
          "const shippingCents = computeShipping();"
        ),
      expectedToken: "workers/checkout.js"
    },
    {
      name: "missing events collection label in admin/config.yml",
      file: "admin/config.yml",
      mutate: (s) =>
        s.replace(
          '  - name: events\n    label: "Markets & Pop-Ups"',
          '  - name: removed_events\n    label: "Removed"'
        ),
      expectedToken: "admin/config.yml"
    }
  ];

  vacuousSourceCases.forEach(({ name, file, mutate, expectedToken }) => {
    withTempDir((dir) => {
      seedDevGuidesFixture(dir);
      const target = path.join(dir, file);
      const before = fs.readFileSync(target, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `vacuous mutator for ${name} must modify ${file}`);
      fs.writeFileSync(target, after, "utf8");

      const c = makeCollector();
      docParity.checkDeveloperGuidesFontShippingCmsParity(dir, c);
      assert.ok(c.fails.length > 0, `expected non-vacuous failure for ${name}`);
      assert.ok(
        c.fails.some((f) => f.includes(expectedToken)),
        `vacuous failure for ${name} must mention ${expectedToken}: ${c.fails.join("; ")}`
      );
    });
  });
});

/* ---------- 3) Owner-safety & CI --hygiene-only integration ---------- */
console.log("\n3. Owner-safety & qa-check.js --hygiene-only integration");

test("doc-parity.js uses only built-in Node modules and never reads assets/data/", () => {
  const src = fs.readFileSync(path.join(ROOT, "scripts/lib/doc-parity.js"), "utf8");
  const requires = [...src.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]);
  const allowedBuiltins = new Set(["fs", "path", "assert"]);
  requires.forEach((mod) => {
    assert.ok(allowedBuiltins.has(mod), `unexpected non-builtin require("${mod}")`);
  });
  const codeOnly = docParity.stripJsComments(src);
  assert.ok(
    !codeOnly.includes("assets/data"),
    "doc-parity.js must never read live CMS JSON under assets/data/"
  );
});

test("stripJsComments handles regex literals, division, and template expressions", () => {
  const regexSample = [
    "const re = /can(?:'t|not)/i;",
    "/* secret assets/data/ */",
    "const a = /[\"']\\/checkout[\"']/;",
    "// trailing comment"
  ].join("\n");
  const strippedRegex = docParity.stripJsComments(regexSample);
  assert.ok(strippedRegex.includes("/can(?:'t|not)/i"), "preserves apostrophe regex literal");
  assert.ok(
    strippedRegex.includes("/[\"']\\/checkout[\"']/"),
    "preserves quote/slash regex literal"
  );
  assert.ok(
    !strippedRegex.includes("assets/data/"),
    "strips block comment after regex with unmatched apostrophe"
  );
  assert.ok(!strippedRegex.includes("trailing comment"), "strips line comment after regex");

  const divSample = [
    "const ratio = total / 2; /* strip me */",
    "const second = obj.return / 3; // strip div comment",
    "const lit = returnValue && return /foo'bar/;"
  ].join("\n");
  const strippedDiv = docParity.stripJsComments(divSample);
  assert.ok(strippedDiv.includes("total / 2;"), "preserves division operator");
  assert.ok(strippedDiv.includes("obj.return / 3;"), "treats property named return as division");
  assert.ok(!strippedDiv.includes("strip me"), "strips block comment after division");
  assert.ok(!strippedDiv.includes("strip div comment"), "strips line comment after division");

  const tplSample = [
    "const msg = `hello ${/['\"]/.test(x) /* tpl comment */ ? 'y' : \"n\"}!`;",
    "/* after template */",
    "const done = true;"
  ].join("\n");
  const strippedTpl = docParity.stripJsComments(tplSample);
  assert.ok(!strippedTpl.includes("tpl comment"), "strips comment inside template expression");
  assert.ok(!strippedTpl.includes("after template"), "stays synced after template expression");
  assert.ok(strippedTpl.includes("const done = true;"), "preserves code after template");
});

test("detects drift between package.json qa:local, test.yml, run-launch-checks.command, AGENTS.md, and .githooks/", () => {
  function seedLocalQaFixture(dir) {
    [
      "package.json",
      ".github/workflows/test.yml",
      "run-launch-checks.command",
      "AGENTS.md",
      ".githooks/pre-commit",
      ".githooks/pre-push"
    ].forEach((rel) => copyRel(dir, rel));
  }

  // Positive fixture passes
  withTempDir((dir) => {
    seedLocalQaFixture(dir);
    const c = makeCollector();
    docParity.checkLocalQaAndHooksParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion");
  });

  // Drift 1: qa:local omits test:cms-schema
  withTempDir((dir) => {
    seedLocalQaFixture(dir);
    const pkgFile = path.join(dir, "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
    pkg.scripts["qa:local"] = pkg.scripts["qa:local"].replace(" && npm run test:cms-schema", "");
    fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + "\n", "utf8");
    const c = makeCollector();
    docParity.checkLocalQaAndHooksParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("package.json") && f.includes(".github/workflows/test.yml")),
      "expected qa:local vs test.yml drift failure: " + c.fails.join("; ")
    );
  });

  // Drift 2: run-launch-checks.command removes TTY guard around read
  withTempDir((dir) => {
    seedLocalQaFixture(dir);
    const launchFile = path.join(dir, "run-launch-checks.command");
    const src = fs.readFileSync(launchFile, "utf8");
    const mutated = src.replace("if [ -t 0 ] && [ -t 1 ]; then", "if true; then");
    assert.notStrictEqual(mutated, src, "launch mutator must apply");
    fs.writeFileSync(launchFile, mutated, "utf8");
    const c = makeCollector();
    docParity.checkLocalQaAndHooksParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("run-launch-checks.command") && f.includes("[ -t 0 ]")),
      "expected TTY guard failure: " + c.fails.join("; ")
    );
  });

  // Drift 3: AGENTS.md mandatory table drops test:cms-schema
  withTempDir((dir) => {
    seedLocalQaFixture(dir);
    const agentsFile = path.join(dir, "AGENTS.md");
    const src = fs.readFileSync(agentsFile, "utf8");
    const mutated = src.replace(/^\|[^\n]*`npm run test:cms-schema`[^\n]*\n/m, "");
    assert.notStrictEqual(mutated, src, "AGENTS.md mutator must apply");
    fs.writeFileSync(agentsFile, mutated, "utf8");
    const c = makeCollector();
    docParity.checkLocalQaAndHooksParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("AGENTS.md") && f.includes("test:cms-schema")),
      "expected AGENTS.md mandatory gate failure: " + c.fails.join("; ")
    );
  });

  // Drift 4: .githooks/pre-commit drops test:cms-schema
  withTempDir((dir) => {
    seedLocalQaFixture(dir);
    const hookFile = path.join(dir, ".githooks/pre-commit");
    const src = fs.readFileSync(hookFile, "utf8");
    const mutated = src.replace("run_gate npm run test:cms-schema", "# removed");
    assert.notStrictEqual(mutated, src, "pre-commit mutator must apply");
    fs.writeFileSync(hookFile, mutated, "utf8");
    const c = makeCollector();
    docParity.checkLocalQaAndHooksParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes(".githooks/pre-commit") && f.includes("test:cms-schema")),
      "expected pre-commit hook failure: " + c.fails.join("; ")
    );
  });
});

test("CMS & README docs parity passes on clean fixture and rejects stale docs and vacuous sources", () => {
  function seedCmsReadmeFixture(dir) {
    [
      "README.md",
      "docs/DEVELOPMENT.md",
      "docs/EDITING-GUIDE.md",
      ".github/workflows/cms-publish.yml",
      "admin/config.yml",
      "scripts/prepare-publish.js",
      "_redirects",
      "index.html",
      "package.json",
      "scripts/sync-sveltia.js",
      "admin/cms-validation-rules.js",
      "admin/cms-labels.js",
      "admin/help.html"
    ].forEach((rel) => copyRel(dir, rel));
  }

  // Positive fixture passes
  withTempDir((dir) => {
    seedCmsReadmeFixture(dir);
    const c = makeCollector();
    docParity.checkCmsAndReadmeDocsParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion");
  });

  // Negative stale-doc rejection across all four contracts
  const staleDocCases = [
    {
      name: "README.md reintroduces stale 1-2 minutes claim",
      file: "README.md",
      mutate: (s) =>
        s.replace(
          "waits **1 minute** to batch consecutive saves into a single update, then runs automated checks and publishes the live site in about **3–5 minutes** (or click **Publish Now** in the bottom-right corner to bypass the 1-minute wait and publish right away).",
          "rebuilds and reflects your changes in about 1-2 minutes."
        ),
      expectedTokens: ["README.md", ".github/workflows/cms-publish.yml", "1-2 minutes"]
    },
    {
      name: "README.md omits Publish Now bypass",
      file: "README.md",
      mutate: (s) => s.replace("Publish Now", "immediate button"),
      expectedTokens: ["README.md", "Publish Now"]
    },
    {
      name: "README.md presents Journal as active without disabled/404 status",
      file: "README.md",
      mutate: (s) =>
        s.replace(
          /^\s*-\s+\*\*Journal[^\n]*/m,
          "  - **Journal:** Publish blog posts, announcements, and story updates (one entry per post) with live preview links."
        ),
      expectedTokens: ["README.md", "scripts/prepare-publish.js", "disabled"]
    },
    {
      name: "docs/DEVELOPMENT.md Section 2 presents journal/*.html as active",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s.replace(
          "plus generated products/*.html; optional journal/*.html when Journal is enabled)",
          "plus generated products/*.html and journal/*.html)"
        ),
      expectedTokens: ["docs/DEVELOPMENT.md", "scripts/prepare-publish.js"]
    },
    {
      name: "docs/DEVELOPMENT.md nav snippet restores active Journal link",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s.replace(
          "<!--YL:nav.journal--><!--/YL:nav.journal-->",
          '<!--YL:nav.journal--><li><a href="journal.html">Journal</a></li><!--/YL:nav.journal-->'
        ),
      expectedTokens: ["docs/DEVELOPMENT.md", "index.html", "journal.html"]
    },
    {
      name: "docs/DEVELOPMENT.md Section 20 reverts to scalar publish_mode",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s.replace(
          "configured in object form in `admin/config.yml` as\n`publish_mode:` with `type: editorial_workflow` and\n`allow_incomplete_drafts: false`",
          "`publish_mode: editorial_workflow` in `admin/config.yml`"
        ),
      expectedTokens: ["docs/DEVELOPMENT.md", "admin/config.yml", "publish_mode"]
    },
    {
      name: "docs/DEVELOPMENT.md Section 20 reintroduces manual openssl dgst -sha384",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s.replace(
          "run `npm run sync-sveltia` (`scripts/sync-sveltia.js`)",
          "recompute the hash with `openssl dgst -sha384`"
        ),
      expectedTokens: ["docs/DEVELOPMENT.md", "scripts/sync-sveltia.js", "openssl dgst -sha384"]
    },
    {
      name: "docs/DEVELOPMENT.md Section 20 claims package.json is solely for test:cms-schema",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s.replace(
          "while\n  `package.json` also supplies `@sveltia/cms` in `devDependencies` for the CI\n  `npm run test:cms-schema` gate",
          "while `package.json` pins `@sveltia/cms` solely for the CI `npm run test:cms-schema` gate"
        ),
      expectedTokens: ["docs/DEVELOPMENT.md", "package.json", "test:cms-schema"]
    },
    {
      name: "docs/EDITING-GUIDE.md reverts to warning-only variant stock wording",
      file: "docs/EDITING-GUIDE.md",
      mutate: (s) =>
        s.replace(
          "If only some options are filled in, the editor blocks **Save** inline and highlights the options field until every option has a count or all of them are blank.",
          "The editor warns you, and the publish checks refuse, if only some are filled in."
        ),
      expectedTokens: ["docs/EDITING-GUIDE.md", "admin/cms-validation-rules.js", "editor warns you"]
    },
    {
      name: "admin/help.html reintroduces stale 4–6 minutes copy",
      file: "admin/help.html",
      mutate: (s) => s.replace("about 3–5 minutes total", "about 4–6 minutes"),
      expectedTokens: ["admin/help.html", ".github/workflows/cms-publish.yml", "4–6 minutes"]
    },
    {
      name: "admin/help.html reintroduces stale 4-6 minutes copy (ASCII hyphen)",
      file: "admin/help.html",
      mutate: (s) => s.replace("about 3–5 minutes total", "about 4-6 minutes"),
      expectedTokens: ["admin/help.html", "admin/cms-labels.js", "4-6 minutes"]
    },
    {
      name: "docs/EDITING-GUIDE.md reintroduces Instant price update claim",
      file: "docs/EDITING-GUIDE.md",
      mutate: (s) =>
        s.replace(
          "Price updates on card, modal & checkout in ~3–5 min after Save (~2–4 min with Publish Now)",
          "Instant price update on card, modal & checkout"
        ),
      expectedTokens: [
        "docs/EDITING-GUIDE.md",
        ".github/workflows/cms-publish.yml",
        "Instant price update"
      ]
    },
    {
      name: "docs/EDITING-GUIDE.md claims Publish Now publishes immediately",
      file: "docs/EDITING-GUIDE.md",
      mutate: (s) =>
        s.replace(
          "to skip the 1-minute wait and go live in about 2–4 minutes",
          "to skip the wait and publish immediately"
        ),
      expectedTokens: ["docs/EDITING-GUIDE.md", "admin/cms-labels.js", "publish immediately"]
    },
    {
      name: "admin/config.yml reintroduces push live right away wording",
      file: "admin/config.yml",
      mutate: (s) =>
        s.replace(
          "tap 'Publish Now' in the bottom-right corner to skip the wait (~2–4 min).",
          "tap 'Publish Now' in the bottom-right corner to push live right away."
        ),
      expectedTokens: ["admin/config.yml", "admin/cms-labels.js", "push live right away"]
    },
    {
      name: "admin/cms-labels.js reintroduces publish right away wording",
      file: "admin/cms-labels.js",
      mutate: (s) =>
        s.replace(
          "tap Publish Now to skip the wait (~2–4 min).",
          "tap Publish Now to publish right away."
        ),
      expectedTokens: [
        "admin/cms-labels.js",
        ".github/workflows/cms-publish.yml",
        "publish right away"
      ]
    }
  ];

  staleDocCases.forEach(({ name, file, mutate, expectedTokens }) => {
    withTempDir((dir) => {
      seedCmsReadmeFixture(dir);
      const target = path.join(dir, file);
      const before = fs.readFileSync(target, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `mutator for ${name} must modify ${file}`);
      fs.writeFileSync(target, after, "utf8");

      const c = makeCollector();
      docParity.checkCmsAndReadmeDocsParity(dir, c);
      assert.ok(c.fails.length > 0, `expected failure for ${name}`);
      expectedTokens.forEach((tok) => {
        assert.ok(
          c.fails.some((f) => f.includes(tok)),
          `failure for ${name} must mention ${tok}: ${c.fails.join("; ")}`
        );
      });
    });
  });

  // Non-vacuous source mutation checks across all four contracts
  const vacuousSourceCases = [
    {
      name: "missing sleep debounce in .github/workflows/cms-publish.yml",
      file: ".github/workflows/cms-publish.yml",
      mutate: (s) => s.replace("sleep 60", "# debounce removed"),
      expectedToken: ".github/workflows/cms-publish.yml"
    },
    {
      name: "missing journal from JOURNAL_GATED_ENTRIES in scripts/prepare-publish.js",
      file: "scripts/prepare-publish.js",
      mutate: (s) =>
        s.replace(
          'const JOURNAL_GATED_ENTRIES = ["journal", "journal.html", "feed.xml"];',
          'const JOURNAL_GATED_ENTRIES = ["journal.html", "feed.xml"];'
        ),
      expectedToken: "scripts/prepare-publish.js"
    },
    {
      name: "non-empty Journal nav slot in index.html",
      file: "index.html",
      mutate: (s) =>
        s.replace(
          "<!--YL:nav.journal--><!--/YL:nav.journal-->",
          '<!--YL:nav.journal--><li><a href="journal.html">Journal</a></li><!--/YL:nav.journal-->'
        ),
      expectedToken: "index.html"
    },
    {
      name: "missing allow_incomplete_drafts: false in admin/config.yml",
      file: "admin/config.yml",
      mutate: (s) =>
        s.replace(/allow_incomplete_drafts:\s*false/g, "allow_incomplete_drafts: true"),
      expectedToken: "admin/config.yml"
    },
    {
      name: "missing sync-sveltia script in package.json",
      file: "package.json",
      mutate: (s) => s.replace('"sync-sveltia": "node scripts/sync-sveltia.js",', ""),
      expectedToken: "package.json"
    },
    {
      name: "missing target update in scripts/sync-sveltia.js",
      file: "scripts/sync-sveltia.js",
      mutate: (s) => s.replace(/_headers/g, "removed-headers"),
      expectedToken: "scripts/sync-sveltia.js"
    },
    {
      name: "variant-stock-all-or-none downgraded to warning in admin/cms-validation-rules.js",
      file: "admin/cms-validation-rules.js",
      mutate: (s) =>
        s.replace(
          '"variant-stock-all-or-none",\n          "error",',
          '"variant-stock-all-or-none",\n          "warning",'
        ),
      expectedToken: "admin/cms-validation-rules.js"
    },
    {
      name: "registerValidator removed in admin/cms-labels.js",
      file: "admin/cms-labels.js",
      mutate: (s) => s.replace(/registerValidator\s*\(/g, "removedValidator("),
      expectedToken: "admin/cms-labels.js"
    },
    {
      name: "partial option stock blocker removed from admin/help.html",
      file: "admin/help.html",
      mutate: (s) => s.replace("<li>Some sizes have a stock number and others don't.</li>", ""),
      expectedToken: "admin/help.html"
    },
    {
      name: "2–4 min publish window removed from admin/cms-labels.js",
      file: "admin/cms-labels.js",
      mutate: (s) => s.replace(/2[–-]4\s*min/gi, "soon"),
      expectedToken: "admin/cms-labels.js"
    }
  ];

  vacuousSourceCases.forEach(({ name, file, mutate, expectedToken }) => {
    withTempDir((dir) => {
      seedCmsReadmeFixture(dir);
      const target = path.join(dir, file);
      const before = fs.readFileSync(target, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `vacuous mutator for ${name} must modify ${file}`);
      fs.writeFileSync(target, after, "utf8");

      const c = makeCollector();
      docParity.checkCmsAndReadmeDocsParity(dir, c);
      assert.ok(c.fails.length > 0, `expected non-vacuous failure for ${name}`);
      assert.ok(
        c.fails.some((f) => f.includes(expectedToken)),
        `vacuous failure for ${name} must mention ${expectedToken}: ${c.fails.join("; ")}`
      );
    });
  });
});

test("Worker & Stripe docs parity passes on clean fixture and rejects doc drift and vacuous sources", () => {
  function seedWorkerStripeFixture(dir) {
    [
      "workers/routes/stripe-webhook.js",
      "workers/README.md",
      "admin/config.yml",
      "docs/STRIPE-MIGRATION.md"
    ].forEach((rel) => copyRel(dir, rel));
  }

  // Positive fixture passes
  withTempDir((dir) => {
    seedWorkerStripeFixture(dir);
    const c = makeCollector();
    docParity.checkWorkerStripeDocsParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(c.oks.length >= 1, "expected passing assertion");
  });

  // Drift 1a: workers/README.md Step 4 drops no_payment_required from checkout.session.completed
  withTempDir((dir) => {
    seedWorkerStripeFixture(dir);
    const readmeFile = path.join(dir, "workers/README.md");
    const src = fs.readFileSync(readmeFile, "utf8");
    const mutated = src.replace(
      "when `payment_status` is `paid` or `no_payment_required` (100%\n  gift-card orders). Umami `Order Paid` revenue is booked **only** when\n  `payment_status` is `paid` (skipping `no_payment_required` so gift-card\n  revenue is not double-counted).",
      "and books Umami revenue — only once `payment_status` is `paid`."
    );
    assert.notStrictEqual(mutated, src, "Step 4 drift mutator must apply");
    fs.writeFileSync(readmeFile, mutated, "utf8");
    const c = makeCollector();
    docParity.checkWorkerStripeDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/routes/stripe-webhook.js") &&
          f.includes("no_payment_required") &&
          f.includes("workers/README.md")
      ),
      "expected no_payment_required drift failure: " + c.fails.join("; ")
    );
  });

  // Drift 1b: workers/README.md Step 4 drops paid-only Umami Order Paid revenue distinction
  withTempDir((dir) => {
    seedWorkerStripeFixture(dir);
    const readmeFile = path.join(dir, "workers/README.md");
    const src = fs.readFileSync(readmeFile, "utf8");
    const mutated = src.replace(
      "Umami `Order Paid` revenue is booked **only** when\n  `payment_status` is `paid`",
      "Umami analytics revenue is booked on all fulfilled orders"
    );
    assert.notStrictEqual(mutated, src, "Umami revenue mutator must apply");
    fs.writeFileSync(readmeFile, mutated, "utf8");
    const c = makeCollector();
    docParity.checkWorkerStripeDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/routes/stripe-webhook.js") &&
          f.includes("Order Paid") &&
          f.includes("workers/README.md")
      ),
      "expected Order Paid revenue drift failure: " + c.fails.join("; ")
    );
  });

  // Drift 1c: docs/STRIPE-MIGRATION.md drops no_payment_required from Section 6
  withTempDir((dir) => {
    seedWorkerStripeFixture(dir);
    const migrationFile = path.join(dir, "docs/STRIPE-MIGRATION.md");
    const src = fs.readFileSync(migrationFile, "utf8");
    const mutated = src.replace(/`no_payment_required`/g, "gift-card");
    assert.notStrictEqual(mutated, src, "STRIPE-MIGRATION.md fulfillment mutator must apply");
    fs.writeFileSync(migrationFile, mutated, "utf8");
    const c = makeCollector();
    docParity.checkWorkerStripeDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("workers/routes/stripe-webhook.js") &&
          f.includes("no_payment_required") &&
          f.includes("docs/STRIPE-MIGRATION.md")
      ),
      "expected STRIPE-MIGRATION.md no_payment_required failure: " + c.fails.join("; ")
    );
  });

  // Drift 2: workers/README.md CMS Step 4 reintroduces YOUR-SUBDOMAIN placeholder
  withTempDir((dir) => {
    seedWorkerStripeFixture(dir);
    const readmeFile = path.join(dir, "workers/README.md");
    const src = fs.readFileSync(readmeFile, "utf8");
    const mutated = src.replace(
      "`admin/config.yml` already commits the live",
      "put the Worker URL into `admin/config.yml` (replace the `YOUR-SUBDOMAIN` placeholder), live"
    );
    assert.notStrictEqual(mutated, src, "YOUR-SUBDOMAIN mutator must apply");
    fs.writeFileSync(readmeFile, mutated, "utf8");
    const c = makeCollector();
    docParity.checkWorkerStripeDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("admin/config.yml") &&
          f.includes("YOUR-SUBDOMAIN") &&
          f.includes("workers/README.md")
      ),
      "expected YOUR-SUBDOMAIN drift failure: " + c.fails.join("; ")
    );
  });

  // Drift 3a: docs/STRIPE-MIGRATION.md routes env vars back through docs/DEVELOPMENT.md section 8a
  withTempDir((dir) => {
    seedWorkerStripeFixture(dir);
    const migrationFile = path.join(dir, "docs/STRIPE-MIGRATION.md");
    const src = fs.readFileSync(migrationFile, "utf8");
    const mutated = src.replace(
      '[`workers/README.md` Step 3 ("Set the secrets")](../workers/README.md#3-set-the-secrets)\n  alongside `[vars]` in [`workers/wrangler.toml`](../workers/wrangler.toml)',
      "[`docs/DEVELOPMENT.md` section 8a](./DEVELOPMENT.md)"
    );
    assert.notStrictEqual(mutated, src, "circular env var link mutator must apply");
    fs.writeFileSync(migrationFile, mutated, "utf8");
    const c = makeCollector();
    docParity.checkWorkerStripeDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("docs/STRIPE-MIGRATION.md") &&
          f.includes("DEVELOPMENT.md") &&
          f.includes("workers/README.md")
      ),
      "expected circular DEVELOPMENT.md link failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some(
        (f) => f.includes("docs/STRIPE-MIGRATION.md") && f.includes("workers/wrangler.toml")
      ),
      "expected missing workers/wrangler.toml failure: " + c.fails.join("; ")
    );
  });

  // Vacuous extraction 1: removing isFulfillable from stripe-webhook.js fails loudly
  withTempDir((dir) => {
    seedWorkerStripeFixture(dir);
    const webhookFile = path.join(dir, "workers/routes/stripe-webhook.js");
    const src = fs.readFileSync(webhookFile, "utf8");
    const mutated = src.replace(
      "function isFulfillable(session)",
      "function removedHelper(session)"
    );
    assert.notStrictEqual(mutated, src, "isFulfillable vacuous mutator must apply");
    fs.writeFileSync(webhookFile, mutated, "utf8");
    const c = makeCollector();
    docParity.checkWorkerStripeDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes("workers/routes/stripe-webhook.js") && f.includes("isFulfillable")
      ),
      "expected vacuous isFulfillable failure: " + c.fails.join("; ")
    );
  });

  // Vacuous extraction 2: removing reportRevenue from stripe-webhook.js fails loudly
  withTempDir((dir) => {
    seedWorkerStripeFixture(dir);
    const webhookFile = path.join(dir, "workers/routes/stripe-webhook.js");
    const src = fs.readFileSync(webhookFile, "utf8");
    const mutated = src.replace(
      "async function reportRevenue(session, env, ctx)",
      "async function removedAnalytics(session, env, ctx)"
    );
    assert.notStrictEqual(mutated, src, "reportRevenue vacuous mutator must apply");
    fs.writeFileSync(webhookFile, mutated, "utf8");
    const c = makeCollector();
    docParity.checkWorkerStripeDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes("workers/routes/stripe-webhook.js") && f.includes("reportRevenue")
      ),
      "expected vacuous reportRevenue failure: " + c.fails.join("; ")
    );
  });

  // Vacuous extraction 3: removing backend.base_url from admin/config.yml fails loudly
  withTempDir((dir) => {
    seedWorkerStripeFixture(dir);
    const configFile = path.join(dir, "admin/config.yml");
    const src = fs.readFileSync(configFile, "utf8");
    const mutated = src.replace(/^\s+base_url:.*\n/m, "");
    assert.notStrictEqual(mutated, src, "backend.base_url vacuous mutator must apply");
    fs.writeFileSync(configFile, mutated, "utf8");
    const c = makeCollector();
    docParity.checkWorkerStripeDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("admin/config.yml") && f.includes("backend.base_url")),
      "expected vacuous backend.base_url failure: " + c.fails.join("; ")
    );
  });
});

test("checkFrontendModuleAndTestStackParity passes on clean fixture and catches doc drift and vacuous extraction", () => {
  function seedFrontendStackFixture(dir) {
    [
      "assets/js/cart-drawer.js",
      "assets/js/cart.js",
      "assets/js/apothecary-quiz.js",
      "assets/js/shop-tools.js",
      "assets/js/shop-filters.js",
      "assets/js/shop-search-engine.js",
      "assets/js/events-market-alerts.js",
      "assets/js/events-engine.js",
      "assets/js/global-search.js",
      "scripts/global-search.test.js",
      "package.json",
      "PROJECT.md",
      "AGENTS.md",
      "docs/DEVELOPMENT.md",
      "TEST_INFRA.md",
      "workers/README.md"
    ].forEach((rel) => copyRel(dir, rel));

    const scriptsDir = path.join(ROOT, "scripts");
    fs.readdirSync(scriptsDir)
      .filter((name) => name.endsWith(".browser.test.js"))
      .forEach((name) => copyRel(dir, path.join("scripts", name)));
  }

  // Positive fixture passes
  withTempDir((dir) => {
    seedFrontendStackFixture(dir);
    const c = makeCollector();
    docParity.checkFrontendModuleAndTestStackParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(
      c.oks.some((o) => o.includes("Frontend module and test stack parity")),
      "expected passing assertion"
    );
  });

  // Drift 1 (PROJECT.md): stale cart.js cart-drawer claim
  withTempDir((dir) => {
    seedFrontendStackFixture(dir);
    const file = path.join(dir, "PROJECT.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(
      "rendered in the lazy-loaded cart drawer (`assets/js/cart-drawer.js`)",
      "rendered in cart drawer (`assets/js/cart.js`)"
    );
    assert.notStrictEqual(mutated, src, "PROJECT.md cart drawer mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkFrontendModuleAndTestStackParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("PROJECT.md") && f.includes("assets/js/cart-drawer.js")),
      "expected PROJECT.md stale cart.js drawer failure: " + c.fails.join("; ")
    );
  });

  // Drift 2 (PROJECT.md): stale English-only search claim & missing SPANISH_SEARCH_ALIASES
  withTempDir((dir) => {
    seedFrontendStackFixture(dir);
    const file = path.join(dir, "PROJECT.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(
      /SPANISH_SEARCH_ALIASES/g,
      'The index is English-only: under es, "dormir" and "pomada" both return 0 rows.'
    );
    assert.notStrictEqual(mutated, src, "PROJECT.md search mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkFrontendModuleAndTestStackParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("PROJECT.md") && f.includes("SPANISH_SEARCH_ALIASES")),
      "expected PROJECT.md Spanish search drift failure: " + c.fails.join("; ")
    );
  });

  // Drift 3 (AGENTS.md): stale shop-tools.js quiz claim & Puppeteer-only claim
  withTempDir((dir) => {
    seedFrontendStackFixture(dir);
    const file = path.join(dir, "AGENTS.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src
      .replace(
        "`assets/js/shop-tools.js` (the custom box builder",
        "`assets/js/shop-tools.js` (the quiz and the box builder"
      )
      .replace(
        "Across `scripts/*.browser.test.js`, 16 `*.browser.test.js` suites",
        "Every other browser suite here drives Puppeteer. 16 `*.browser.test.js` suites"
      );
    assert.notStrictEqual(mutated, src, "AGENTS.md mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkFrontendModuleAndTestStackParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("AGENTS.md") && f.includes("assets/js/apothecary-quiz.js")),
      "expected AGENTS.md shop-tools drift failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some((f) => f.includes("AGENTS.md") && f.includes("scripts/*.browser.test.js")),
      "expected AGENTS.md Puppeteer-only drift failure: " + c.fails.join("; ")
    );
  });

  // Drift 4 (docs/DEVELOPMENT.md): stale buildFilters() in main.js & bare puppeteer in devDependencies
  withTempDir((dir) => {
    seedFrontendStackFixture(dir);
    const file = path.join(dir, "docs/DEVELOPMENT.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src
      .replace("`buildFilters()` in `assets/js/shop-filters.js`", "`buildFilters()` in `main.js`")
      .replace(
        "`prettier`, `puppeteer-core`, `playwright`",
        "`prettier`, `puppeteer`, `playwright`"
      );
    assert.notStrictEqual(mutated, src, "docs/DEVELOPMENT.md mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkFrontendModuleAndTestStackParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes("docs/DEVELOPMENT.md") && f.includes("assets/js/shop-filters.js")
      ),
      "expected docs/DEVELOPMENT.md buildFilters() drift failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some((f) => f.includes("docs/DEVELOPMENT.md") && f.includes("package.json")),
      "expected docs/DEVELOPMENT.md bare puppeteer drift failure: " + c.fails.join("; ")
    );
  });

  // Drift 5 (TEST_INFRA.md): stale main.js SYNONYM_GROUPS/CATEGORY_TERMS claim
  withTempDir((dir) => {
    seedFrontendStackFixture(dir);
    const file = path.join(dir, "TEST_INFRA.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(
      "`assets/js/shop-search-engine.js`'s own `SYNONYM_GROUPS`/`CATEGORY_TERMS`",
      "`main.js`'s own `SYNONYM_GROUPS`/`CATEGORY_TERMS`"
    );
    assert.notStrictEqual(mutated, src, "TEST_INFRA.md mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkFrontendModuleAndTestStackParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes("TEST_INFRA.md") && f.includes("assets/js/shop-search-engine.js")
      ),
      "expected TEST_INFRA.md stale main.js synonym failure: " + c.fails.join("; ")
    );
  });

  // Vacuous extraction 1: SPANISH_SEARCH_ALIASES removed from global-search.js
  withTempDir((dir) => {
    seedFrontendStackFixture(dir);
    writeRel(dir, "assets/js/global-search.js", "/* refactored without aliases */\n");
    const c = makeCollector();
    docParity.checkFrontendModuleAndTestStackParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes("assets/js/global-search.js") && f.includes("SPANISH_SEARCH_ALIASES")
      ),
      "expected vacuous-extraction failure for global-search.js: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });

  // Vacuous extraction 2: buildFilters removed from shop-filters.js
  withTempDir((dir) => {
    seedFrontendStackFixture(dir);
    writeRel(dir, "assets/js/shop-filters.js", "/* refactored without buildFilters */\n");
    const c = makeCollector();
    docParity.checkFrontendModuleAndTestStackParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes("assets/js/shop-filters.js") && f.includes("function buildFilters(")
      ),
      "expected vacuous-extraction failure for shop-filters.js: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });

  // Vacuous extraction 3: no Playwright browser suites under scripts/
  withTempDir((dir) => {
    seedFrontendStackFixture(dir);
    const scriptsDir = path.join(dir, "scripts");
    fs.readdirSync(scriptsDir)
      .filter((name) => name.endsWith(".browser.test.js"))
      .forEach((name) => fs.unlinkSync(path.join(scriptsDir, name)));
    const c = makeCollector();
    docParity.checkFrontendModuleAndTestStackParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("scripts/*.browser.test.js")),
      "expected vacuous-extraction failure when no Playwright browser suites exist: " +
        c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });
});

test("checkCheckoutModuleAttributionParity passes on clean fixture and catches doc drift, stale size, and vacuous extraction", () => {
  function seedCheckoutAttributionFixture(dir) {
    copyRel(dir, "workers/checkout-internals.js");
    copyRel(dir, "workers/routes/stripe-webhook.js");
    copyRel(dir, "workers/README.md");
    copyRel(dir, "docs/STATE-LAYER.md");
    copyRel(dir, "docs/DEVELOPMENT.md");
  }

  // Clean fixture passes
  withTempDir((dir) => {
    seedCheckoutAttributionFixture(dir);
    const c = makeCollector();
    docParity.checkCheckoutModuleAttributionParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "unexpected failures: " + c.fails.join("; "));
    assert.strictEqual(c.oks.length, 1, "expected 1 ok");
  });

  // Negative drift cases
  const docDriftCases = [
    {
      name: "stale ~211 KiB size claim in workers/README.md",
      file: "workers/README.md",
      mutate: (s) =>
        s.replace(
          "`npx wrangler deploy --dry-run` builds it clean (`workers/checkout.js`",
          "`npx wrangler deploy --dry-run` builds it clean (~211 KiB `workers/checkout.js`"
        ),
      expectedTokens: ["~211 KiB", "workers/checkout.js", "workers/README.md"]
    },
    {
      name: "STRIPE_TAX_ENABLED misattributed to workers/checkout.js in workers/README.md",
      file: "workers/README.md",
      mutate: (s) =>
        s.replace(
          "kill switch; `workers/checkout-internals.js`).",
          "kill switch; `workers/checkout.js`)."
        ),
      expectedTokens: ["STRIPE_TAX_ENABLED", "workers/checkout-internals.js", "workers/README.md"]
    },
    {
      name: "STRIPE_TAX_ENABLED omits owning module in workers/README.md",
      file: "workers/README.md",
      mutate: (s) => s.replace("; `workers/checkout-internals.js`).", ")."),
      expectedTokens: ["STRIPE_TAX_ENABLED", "workers/checkout-internals.js", "workers/README.md"]
    },
    {
      name: "tax-probe / isTaxEnabled misattributed to checkout.js in workers/README.md",
      file: "workers/README.md",
      mutate: (s) =>
        s.replace("| `checkout-internals.js` `isTaxEnabled` |", "| `checkout.js` `isTaxEnabled` |"),
      expectedTokens: ["tax-probe", "workers/checkout-internals.js", "workers/README.md"]
    },
    {
      name: "routeOf() misattributed to workers/checkout.js in docs/STATE-LAYER.md",
      file: "docs/STATE-LAYER.md",
      mutate: (s) =>
        s.replace(
          "`routeOf()` in `workers/checkout-internals.js`",
          "`routeOf()` in `workers/checkout.js`"
        ),
      expectedTokens: ["routeOf()", "workers/checkout-internals.js", "docs/STATE-LAYER.md"]
    },
    {
      name: "routeOf() omits owning module in docs/STATE-LAYER.md",
      file: "docs/STATE-LAYER.md",
      mutate: (s) => s.replace("`routeOf()` in `workers/checkout-internals.js`", "`routeOf()`"),
      expectedTokens: ["routeOf()", "workers/checkout-internals.js", "docs/STATE-LAYER.md"]
    },
    {
      name: "resolveFreeShippingThresholdCents misattributed to workers/checkout.js in docs/DEVELOPMENT.md",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s.replace(
          "`resolveFreeShippingThresholdCents(catalog)` in `workers/checkout-internals.js`",
          "`resolveFreeShippingThresholdCents(catalog)` in `workers/checkout.js`"
        ),
      expectedTokens: [
        "resolveFreeShippingThresholdCents",
        "workers/checkout-internals.js",
        "docs/DEVELOPMENT.md"
      ]
    },
    {
      name: "DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS omitted from docs/DEVELOPMENT.md",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) => s.replace("`DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS`", "the default"),
      expectedTokens: [
        "DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS",
        "workers/checkout-internals.js",
        "docs/DEVELOPMENT.md"
      ]
    },
    {
      name: "pickupLabelFor() misattributed to workers/checkout.js in docs/DEVELOPMENT.md",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s.replace(
          "`pickupLabelFor()` in `workers/routes/stripe-webhook.js`",
          "`pickupLabelFor()` in `workers/checkout.js`"
        ),
      expectedTokens: ["pickupLabelFor", "workers/routes/stripe-webhook.js", "docs/DEVELOPMENT.md"]
    },
    {
      name: "applySales() misattributed to workers/checkout.js in docs/DEVELOPMENT.md",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s.replace(
          "`applySales()` in `workers/checkout-internals.js`",
          "`applySales()` in `workers/checkout.js`"
        ),
      expectedTokens: ["applySales", "workers/checkout-internals.js", "docs/DEVELOPMENT.md"]
    },
    {
      name: "resolveBundlePriceDollars() misattributed to workers/checkout.js in docs/DEVELOPMENT.md",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s.replace(
          "`resolveBundlePriceDollars()` in `workers/checkout-internals.js`",
          "`resolveBundlePriceDollars()` in `workers/checkout.js`"
        ),
      expectedTokens: [
        "resolveBundlePriceDollars",
        "workers/checkout-internals.js",
        "docs/DEVELOPMENT.md"
      ]
    }
  ];

  docDriftCases.forEach(({ name, file, mutate, expectedTokens }) => {
    withTempDir((dir) => {
      seedCheckoutAttributionFixture(dir);
      const target = path.join(dir, file);
      const before = fs.readFileSync(target, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `mutator for ${name} must modify ${file}`);
      fs.writeFileSync(target, after, "utf8");

      const c = makeCollector();
      docParity.checkCheckoutModuleAttributionParity(dir, c);
      assert.ok(c.fails.length > 0, `expected failure for ${name}`);
      assert.strictEqual(c.oks.length, 0, `drift for ${name} must not emit ok`);
      for (const token of expectedTokens) {
        assert.ok(
          c.fails.some((f) => f.includes(token)),
          `failure for ${name} must mention ${token}: ${c.fails.join("; ")}`
        );
      }
    });
  });

  // Vacuous-extraction cases: removing any tracked symbol from its source module must fail
  const vacuousCases = [
    {
      file: "workers/checkout-internals.js",
      symbol: "isTaxEnabled",
      mutate: (s) =>
        s.replace("export async function isTaxEnabled(", "export async function taxCheck(")
    },
    {
      file: "workers/checkout-internals.js",
      symbol: "STRIPE_TAX_ENABLED",
      mutate: (s) => s.replace(/env\.STRIPE_TAX_ENABLED/g, "env.REMOVED_TAX_FLAG")
    },
    {
      file: "workers/checkout-internals.js",
      symbol: "tax-probe",
      mutate: (s) => s.replace('key: "tax-probe"', 'key: "removed-probe"')
    },
    {
      file: "workers/checkout-internals.js",
      symbol: "routeOf",
      mutate: (s) => s.replace("export function routeOf(", "export function normalizedPath(")
    },
    {
      file: "workers/checkout-internals.js",
      symbol: "resolveFreeShippingThresholdCents",
      mutate: (s) =>
        s.replace(
          "export function resolveFreeShippingThresholdCents(",
          "export function getShipThreshold("
        )
    },
    {
      file: "workers/checkout-internals.js",
      symbol: "DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS",
      mutate: (s) =>
        s.replace("const DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS =", "const REMOVED_SHIP_THRESHOLD =")
    },
    {
      file: "workers/checkout-internals.js",
      symbol: "applySales",
      mutate: (s) => s.replace("function applySales(", "function applyDiscounts(")
    },
    {
      file: "workers/checkout-internals.js",
      symbol: "resolveBundlePriceDollars",
      mutate: (s) =>
        s.replace("export function resolveBundlePriceDollars(", "export function bundlePrice(")
    },
    {
      file: "workers/routes/stripe-webhook.js",
      symbol: "pickupLabelFor",
      mutate: (s) => s.replace("export function pickupLabelFor(", "export function marketLabelFor(")
    }
  ];

  vacuousCases.forEach(({ file, symbol, mutate }) => {
    withTempDir((dir) => {
      seedCheckoutAttributionFixture(dir);
      const target = path.join(dir, file);
      const before = fs.readFileSync(target, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `vacuous mutator for ${symbol} must modify ${file}`);
      fs.writeFileSync(target, after, "utf8");

      const c = makeCollector();
      docParity.checkCheckoutModuleAttributionParity(dir, c);
      assert.ok(c.fails.length > 0, `expected vacuous-extraction failure for ${symbol}`);
      assert.strictEqual(c.oks.length, 0, `vacuous extraction for ${symbol} must not emit ok`);
      assert.ok(
        c.fails.some((f) => f.includes(file) && f.includes(symbol)),
        `vacuous failure for ${symbol} must name ${file} and ${symbol}: ${c.fails.join("; ")}`
      );
    });
  });
});

test("checkLazyModuleDocsParity passes on clean fixture and catches doc drift and vacuous extraction", () => {
  function seedLazyModuleFixture(dir) {
    [
      "index.html",
      "assets/js/cart.js",
      "sw.js",
      "assets/js/cart-checkout.js",
      "assets/js/medical-query-router.js",
      "assets/js/main.js",
      "docs/DEVELOPMENT.md",
      "docs/STRIPE-MIGRATION.md",
      "PROJECT.md",
      "TEST_INFRA.md"
    ].forEach((rel) => copyRel(dir, rel));
  }

  // Positive fixture passes
  withTempDir((dir) => {
    seedLazyModuleFixture(dir);
    const c = makeCollector();
    docParity.checkLazyModuleDocsParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(
      c.oks.some((o) => o.includes("Lazy-module frontend docs parity")),
      "expected passing assertion"
    );
  });

  // Drift 1a (docs/DEVELOPMENT.md): missing deferred scripts from index.html
  withTempDir((dir) => {
    seedLazyModuleFixture(dir);
    const file = path.join(dir, "docs/DEVELOPMENT.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src
      .replace('<script src="assets/js/countdown-ticker.js?v=2.0" defer></script>\n', "")
      .replace('<script src="assets/js/ugc-feed.js?v=2.0" defer></script>\n', "");
    assert.notStrictEqual(mutated, src, "DEVELOPMENT.md script mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkLazyModuleDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("index.html") &&
          f.includes("docs/DEVELOPMENT.md") &&
          f.includes("assets/js/countdown-ticker.js?v=2.0")
      ),
      "expected DEVELOPMENT.md missing countdown-ticker.js failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("index.html") &&
          f.includes("docs/DEVELOPMENT.md") &&
          f.includes("assets/js/ugc-feed.js?v=2.0")
      ),
      "expected DEVELOPMENT.md missing ugc-feed.js failure: " + c.fails.join("; ")
    );
  });

  // Drift 1b (docs/DEVELOPMENT.md): eager cart.css <head> instruction & missing ensureCartCss()
  withTempDir((dir) => {
    seedLazyModuleFixture(dir);
    const file = path.join(dir, "docs/DEVELOPMENT.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(
      /Do \*\*not\*\* add an eager[\s\S]*?links `cart\.css` eagerly\)\./,
      'You\'ll also need `<link rel="stylesheet" href="assets/css/cart.css">` in the `<head>` alongside `styles.css`.'
    );
    assert.notStrictEqual(mutated, src, "DEVELOPMENT.md cart.css mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkLazyModuleDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("assets/js/cart.js") &&
          f.includes("docs/DEVELOPMENT.md") &&
          f.includes("cart.css")
      ),
      "expected DEVELOPMENT.md eager cart.css failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("assets/js/cart.js") &&
          f.includes("docs/DEVELOPMENT.md") &&
          f.includes("ensureCartCss()")
      ),
      "expected DEVELOPMENT.md missing ensureCartCss() failure: " + c.fails.join("; ")
    );
  });

  // Drift 2 (docs/STRIPE-MIGRATION.md): stale sw.js precaches cart.js and cart.css claim
  withTempDir((dir) => {
    seedLazyModuleFixture(dir);
    const file = path.join(dir, "docs/STRIPE-MIGRATION.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(
      /precache `\/assets\/js\/cart\.js` while excluding `\/assets\/css\/cart\.css`[\s\S]*?and `thank-you\.js`/,
      "precache `cart.js` and `cart.css` while omitting `thank-you.js`"
    );
    assert.notStrictEqual(mutated, src, "STRIPE-MIGRATION.md mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkLazyModuleDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("sw.js") && f.includes("docs/STRIPE-MIGRATION.md") && f.includes("cart.css")
      ),
      "expected STRIPE-MIGRATION.md stale sw.js precache failure: " + c.fails.join("; ")
    );
  });

  // Drift 3 (PROJECT.md): stale cart.js checkout locale attribution & missing cart-checkout.js
  withTempDir((dir) => {
    seedLazyModuleFixture(dir);
    const file = path.join(dir, "PROJECT.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src
      .replace(/- `assets\/js\/cart-checkout\.js`:.*\n/, "")
      .replace(" and `assets/js/cart-checkout.js`", "")
      .replace(
        "`assets/js/cart-checkout.js` (`checkoutLocale()` inside `toCheckoutPayload()`)\n  sends `locale` in the checkout payload",
        "`assets/js/cart.js` sends `locale` in the checkout payload"
      );
    assert.notStrictEqual(mutated, src, "PROJECT.md checkout locale mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkLazyModuleDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("assets/js/cart-checkout.js") &&
          f.includes("PROJECT.md") &&
          f.includes("locale")
      ),
      "expected PROJECT.md stale checkout locale failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("assets/js/cart-checkout.js") &&
          f.includes("PROJECT.md") &&
          f.includes("checkoutLocale()")
      ),
      "expected PROJECT.md missing checkoutLocale() failure: " + c.fails.join("; ")
    );
  });

  // Drift 4 (TEST_INFRA.md): stale main.js medicalQueryRoute & medicalNoteLede attributions
  withTempDir((dir) => {
    seedLazyModuleFixture(dir);
    const file = path.join(dir, "TEST_INFRA.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src
      .replace(
        /\*\*What the client does\.\*\* Lazy-loaded `assets\/js\/medical-query-router\.js`[\s\S]*?`assets\/js\/main\.js`\)\./,
        "**What the client does.** `assets/js/main.js`, the `MEDICAL-QUERY ROUTER` block."
      )
      .replace(
        'via `data-i18n="search.medicalNoteLede"` in\n  lazy-loaded `assets/js/medical-query-router.js`',
        'via `data-i18n="search.medicalNoteLede"` in\n  `assets/js/main.js`'
      )
      .replace(
        "proves the string still exists in `assets/js/medical-query-router.js`",
        "proves the string still exists in `main.js`"
      );
    assert.notStrictEqual(mutated, src, "TEST_INFRA.md medical-query-router mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkLazyModuleDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("assets/js/medical-query-router.js") &&
          f.includes("TEST_INFRA.md") &&
          f.includes("medicalQueryRoute()")
      ),
      "expected TEST_INFRA.md stale medicalQueryRoute() failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("assets/js/medical-query-router.js") &&
          f.includes("TEST_INFRA.md") &&
          f.includes('data-i18n="search.medicalNoteLede"')
      ),
      "expected TEST_INFRA.md stale medicalNoteLede failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("assets/js/medical-query-router.js") &&
          f.includes("TEST_INFRA.md") &&
          f.includes("main.js")
      ),
      "expected TEST_INFRA.md stale runtime manifest main.js failure: " + c.fails.join("; ")
    );
  });

  // Vacuous extraction 1: index.html has no deferred scripts
  withTempDir((dir) => {
    seedLazyModuleFixture(dir);
    writeRel(dir, "index.html", "<!doctype html><html><body></body></html>\n");
    const c = makeCollector();
    docParity.checkLazyModuleDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("index.html")),
      "expected vacuous-extraction failure for index.html: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });

  // Vacuous extraction 2: ensureCartCss removed from assets/js/cart.js
  withTempDir((dir) => {
    seedLazyModuleFixture(dir);
    writeRel(dir, "assets/js/cart.js", "/* refactored without ensureCartCss */\n");
    const c = makeCollector();
    docParity.checkLazyModuleDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("assets/js/cart.js") && f.includes("ensureCartCss()")),
      "expected vacuous-extraction failure for assets/js/cart.js: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });

  // Vacuous extraction 3: ASSETS_TO_CACHE emptied in sw.js
  withTempDir((dir) => {
    seedLazyModuleFixture(dir);
    writeRel(dir, "sw.js", "const ASSETS_TO_CACHE = [];\n");
    const c = makeCollector();
    docParity.checkLazyModuleDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("sw.js") && f.includes("ASSETS_TO_CACHE")),
      "expected vacuous-extraction failure for sw.js: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });

  // Vacuous extraction 4: checkoutLocale removed from assets/js/cart-checkout.js
  withTempDir((dir) => {
    seedLazyModuleFixture(dir);
    writeRel(dir, "assets/js/cart-checkout.js", "/* refactored without checkoutLocale */\n");
    const c = makeCollector();
    docParity.checkLazyModuleDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes("assets/js/cart-checkout.js") && f.includes("checkoutLocale()")
      ),
      "expected vacuous-extraction failure for assets/js/cart-checkout.js: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });

  // Vacuous extraction 5: medicalQueryRoute removed from assets/js/medical-query-router.js
  withTempDir((dir) => {
    seedLazyModuleFixture(dir);
    writeRel(
      dir,
      "assets/js/medical-query-router.js",
      "/* refactored without medicalQueryRoute */\n"
    );
    const c = makeCollector();
    docParity.checkLazyModuleDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes("assets/js/medical-query-router.js") && f.includes("medicalQueryRoute()")
      ),
      "expected vacuous-extraction failure for assets/js/medical-query-router.js: " +
        c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });
});

test("checkTestAndCiRunnerDocsParity passes on clean fixture and catches doc drift and vacuous extraction", () => {
  function seedRunnerDocsFixture(dir) {
    [
      "scripts/run-unit-tests.js",
      "scripts/run-integration-tests.js",
      "scripts/run-cross-browser-tests.js",
      "scripts/integration-shards.js",
      ".github/workflows/test.yml",
      ".github/workflows/cms-publish.yml",
      "scripts/text-layout-check.js",
      "scripts/text-layout-narrow.browser.test.js",
      "scripts/text-layout-wide.browser.test.js",
      "scripts/lib/site-metadata.js",
      "package.json",
      "AGENTS.md",
      "TEST_INFRA.md",
      "docs/DEVELOPMENT.md",
      "PROJECT.md"
    ].forEach((rel) => copyRel(dir, rel));

    const scriptsDir = path.join(ROOT, "scripts");
    fs.readdirSync(scriptsDir)
      .filter((name) => name.endsWith(".browser.test.js"))
      .forEach((name) => copyRel(dir, path.join("scripts", name)));
  }

  // Positive fixture passes
  withTempDir((dir) => {
    seedRunnerDocsFixture(dir);
    const c = makeCollector();
    docParity.checkTestAndCiRunnerDocsParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(
      c.oks.some((o) => o.includes("Test and CI runner docs parity")),
      "expected passing assertion"
    );
  });

  // Drift 1 (text-layout.browser.test.js reintroduced in AGENTS.md, TEST_INFRA.md, docs/DEVELOPMENT.md)
  withTempDir((dir) => {
    seedRunnerDocsFixture(dir);
    for (const rel of ["AGENTS.md", "TEST_INFRA.md", "docs/DEVELOPMENT.md"]) {
      const file = path.join(dir, rel);
      const src = fs.readFileSync(file, "utf8");
      const mutated = src.replace(/text-layout-check\.js/g, "text-layout.browser.test.js");
      assert.notStrictEqual(mutated, src, `${rel} text-layout mutator must apply`);
      fs.writeFileSync(file, mutated, "utf8");
    }
    const c = makeCollector();
    docParity.checkTestAndCiRunnerDocsParity(dir, c);
    for (const rel of ["AGENTS.md", "TEST_INFRA.md", "docs/DEVELOPMENT.md"]) {
      assert.ok(
        c.fails.some((f) => f.includes(rel) && f.includes("text-layout.browser.test.js")),
        `expected stale text-layout.browser.test.js failure for ${rel}: ` + c.fails.join("; ")
      );
    }
  });

  // Drift 2 (TEST_INFRA.md FIXED_GATES count & stale HEAVY_FIRST entries)
  withTempDir((dir) => {
    seedRunnerDocsFixture(dir);
    const file = path.join(dir, "TEST_INFRA.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src
      .replace("then four sequential", "then six sequential")
      .replace(
        "    3. `verify-pdp-metadata.js`",
        "    3. `express-checkout.test.js` (stale)\n    4. `build-site-data.test.js` (stale)\n    5. `verify-pdp-metadata.js`"
      );
    assert.notStrictEqual(mutated, src, "TEST_INFRA.md FIXED_GATES mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkTestAndCiRunnerDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("scripts/run-unit-tests.js") &&
          f.includes("TEST_INFRA.md") &&
          f.includes("FIXED_GATES")
      ),
      "expected FIXED_GATES count/entry drift failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some((f) => f.includes("express-checkout.test.js") && f.includes("TEST_INFRA.md")),
      "expected stale express-checkout.test.js in FIXED_GATES failure: " + c.fails.join("; ")
    );
  });

  // Drift 3 (TEST_INFRA.md stale 3 shards / --shard=N/3)
  withTempDir((dir) => {
    seedRunnerDocsFixture(dir);
    const file = path.join(dir, "TEST_INFRA.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src
      .replace("as 8 shards", "as three shards")
      .replace("--shard=N/8", "--shard=N/3")
      .replace("across 8 shards", "across 3 shards");
    assert.notStrictEqual(mutated, src, "TEST_INFRA.md shard mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkTestAndCiRunnerDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes(".github/workflows/test.yml") &&
          f.includes("TEST_INFRA.md") &&
          f.includes("--shard=N/3")
      ),
      "expected stale --shard=N/3 failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some((f) => f.includes("three shards") && f.includes("TEST_INFRA.md")),
      "expected stale three shards failure: " + c.fails.join("; ")
    );
  });

  // Drift 4 (AGENTS.md stale direct Playwright browser suite count)
  withTempDir((dir) => {
    seedRunnerDocsFixture(dir);
    const file = path.join(dir, "AGENTS.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(
      "Across `scripts/*.browser.test.js`, 16 `*.browser.test.js` suites require `playwright` directly",
      "Across `scripts/*.browser.test.js`, twelve `*.browser.test.js` suites require `playwright` directly"
    );
    assert.notStrictEqual(mutated, src, "AGENTS.md Playwright count mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkTestAndCiRunnerDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("scripts/*.browser.test.js") && f.includes("AGENTS.md") && f.includes("twelve")
      ),
      "expected AGENTS.md Playwright count drift failure: " + c.fails.join("; ")
    );
  });

  // Drift 5 (docs/DEVELOPMENT.md stale build-data expansion)
  withTempDir((dir) => {
    seedRunnerDocsFixture(dir);
    const file = path.join(dir, "docs/DEVELOPMENT.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(
      "node scripts/build-site-data.js && prettier --write sw.js",
      "node scripts/build-site-data.js && npm run format"
    );
    assert.notStrictEqual(mutated, src, "docs/DEVELOPMENT.md build-data mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkTestAndCiRunnerDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("package.json") &&
          f.includes("docs/DEVELOPMENT.md") &&
          f.includes("npm run format")
      ),
      "expected docs/DEVELOPMENT.md build-data drift failure: " + c.fails.join("; ")
    );
  });

  // Vacuous extraction 1: cms-publish.yml missing text-layout-check.js gate
  withTempDir((dir) => {
    seedRunnerDocsFixture(dir);
    writeRel(dir, ".github/workflows/cms-publish.yml", "name: empty\n");
    const c = makeCollector();
    docParity.checkTestAndCiRunnerDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes(".github/workflows/cms-publish.yml") && f.includes("text-layout-check.js")
      ),
      "expected vacuous cms-publish.yml failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });

  // Vacuous extraction 2: scripts/run-unit-tests.js missing FIXED_GATES
  withTempDir((dir) => {
    seedRunnerDocsFixture(dir);
    writeRel(dir, "scripts/run-unit-tests.js", "/* refactored without FIXED_GATES */\n");
    const c = makeCollector();
    docParity.checkTestAndCiRunnerDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("scripts/run-unit-tests.js") && f.includes("FIXED_GATES")),
      "expected vacuous FIXED_GATES failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });

  // Vacuous extraction 3: .github/workflows/test.yml missing shard matrix
  withTempDir((dir) => {
    seedRunnerDocsFixture(dir);
    writeRel(dir, ".github/workflows/test.yml", "name: empty\n");
    const c = makeCollector();
    docParity.checkTestAndCiRunnerDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes(".github/workflows/test.yml") && f.includes("shard")),
      "expected vacuous test.yml shard matrix failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });

  // Vacuous extraction 4: no direct Playwright *.browser.test.js suites under scripts/
  withTempDir((dir) => {
    seedRunnerDocsFixture(dir);
    const scriptsDir = path.join(dir, "scripts");
    fs.readdirSync(scriptsDir)
      .filter(
        (name) =>
          name.endsWith(".browser.test.js") &&
          name !== "text-layout-narrow.browser.test.js" &&
          name !== "text-layout-wide.browser.test.js"
      )
      .forEach((name) => fs.unlinkSync(path.join(scriptsDir, name)));
    const c = makeCollector();
    docParity.checkTestAndCiRunnerDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("scripts/*.browser.test.js")),
      "expected vacuous Playwright suite failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });

  // Vacuous extraction 5: package.json missing scripts["build-data"]
  withTempDir((dir) => {
    seedRunnerDocsFixture(dir);
    const pkgFile = path.join(dir, "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
    delete pkg.scripts["build-data"];
    fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2), "utf8");
    const c = makeCollector();
    docParity.checkTestAndCiRunnerDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("package.json") && f.includes("build-data")),
      "expected vacuous build-data failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });
});

test("checkGuidesContractParity passes on live repo and catches all 8 doc drifts and vacuous extractions", () => {
  // 1) Live repository passes cleanly
  const live = makeCollector();
  docParity.checkGuidesContractParity(ROOT, live);
  assert.strictEqual(
    live.fails.length,
    0,
    "expected live repo checkGuidesContractParity to pass: " + live.fails.join("; ")
  );
  assert.strictEqual(live.oks.length, 1, "expected 1 ok from checkGuidesContractParity");
  assert.ok(
    live.oks[0].includes("Guides contract parity"),
    "expected Guides contract parity ok label: " + live.oks[0]
  );

  const fixtureFiles = [
    "docs/ANALYTICS.md",
    "docs/DEVELOPMENT.md",
    "docs/SETUP-GUIDE.md",
    "docs/EDITING-GUIDE.md",
    "admin/config.yml",
    "site-worker/index.js",
    "scripts/lib/analytics-proxy.js",
    "workers/routes/analytics.js",
    "workers/checkout.js",
    "workers/routes/checkout-discounts.js",
    "package.json",
    "index.html",
    "assets/js/main.js",
    "assets/js/product-card-helpers.js",
    "assets/js/product-card-grid.js",
    "workers/state/orders.js",
    "assets/js/orders-reorder.js",
    "_redirects"
  ];

  function seedGuidesFixture(dir) {
    fixtureFiles.forEach((rel) => {
      writeRel(dir, rel, fs.readFileSync(path.join(ROOT, rel), "utf8"));
    });
  }

  // 2) Negative drift fixtures for all 8 contracts
  const driftCases = [
    {
      name: "Contract 1: ANALYTICS.md claims umamiWebsiteId is editable in /admin -> Site Settings",
      file: "docs/ANALYTICS.md",
      mutate: (s) =>
        s.replace(
          /the repository configuration \([\s\S]*?Site Settings UI\)/,
          "the CMS (`/admin` → Site Settings → `umamiWebsiteId`)"
        ),
      expectedTokens: ["admin/config.yml", "docs/ANALYTICS.md", "umamiWebsiteId"]
    },
    {
      name: "Contract 2: ANALYTICS.md claims 24-hour disk-cache TTL",
      file: "docs/ANALYTICS.md",
      mutate: (s) => s.replace("1-hour (`max-age=3600`)", "24-hour"),
      expectedTokens: ["site-worker/index.js", "docs/ANALYTICS.md", "24-hour disk-cache"]
    },
    {
      name: "Contract 3: ANALYTICS.md omits workers/routes/analytics.js in Umami host migration",
      file: "docs/ANALYTICS.md",
      mutate: (s) =>
        s.replace(
          /then update all \*\*three\*\* files:[\s\S]*?events\),/,
          "then update **both** `UMAMI_SEND_ORIGIN`/`UMAMI_SEND_URL` in `scripts/lib/analytics-proxy.js` and `site-worker/index.js`,"
        ),
      expectedTokens: ["workers/routes/analytics.js", "docs/ANALYTICS.md", "update **both**"]
    },
    {
      name: "Contract 4: DEVELOPMENT.md omits site-worker/ and site-worker/**/*.js from lint/format scope",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s
          .replace("admin/, site-worker/, workers/", "admin/, workers/")
          .replace(
            "`admin/**/*.js`, `site-worker/**/*.js`, `workers/**/*.js`",
            "`admin/**/*.js`, `workers/**/*.js`"
          ),
      expectedTokens: ["package.json", "docs/DEVELOPMENT.md", "site-worker"]
    },
    {
      name: "Contract 5: DEVELOPMENT.md header nav boilerplate labels about.html as Our Story",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s.replace(
          '<li><a href="about.html">About</a></li>',
          '<li><a href="about.html">Our Story</a></li>'
        ),
      expectedTokens: ["index.html", "docs/DEVELOPMENT.md", "Our Story"]
    },
    {
      name: "Contract 6: DEVELOPMENT.md claims product cards render Etsy listing links",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s.replace(
          "and does not render a secondary Etsy listing link",
          'plus a small secondary **"or view the listing on Etsy ↗"** link'
        ),
      expectedTokens: ["assets/js/main.js", "docs/DEVELOPMENT.md", "or view the listing on Etsy"]
    },
    {
      name: "Contract 7: DEVELOPMENT.md claims Reorder skips custom boxes and gift sets",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) =>
        s.replace(
          /Alongside standard products, Reorder reconstructs[\s\S]*?and the page says so\./,
          "Gift cards, build-your-own boxes and gift sets with per-member choices are listed but not re-added; sold-out options are skipped and the page says so."
        ),
      expectedTokens: [
        "workers/state/orders.js",
        "assets/js/orders-reorder.js",
        "docs/DEVELOPMENT.md"
      ]
    },
    {
      name: "Contract 8: EDITING-GUIDE.md claims Your Orders switch hides links on order-status page",
      file: "docs/EDITING-GUIDE.md",
      mutate: (s) =>
        s.replace(
          "off hides the links to it in the footer and on the thank-you page,",
          "off hides the links to it in the footer, on the thank-you page and on the order-status page,"
        ),
      expectedTokens: ["_redirects", "docs/EDITING-GUIDE.md", "order-status page"]
    }
  ];

  driftCases.forEach(({ name, file, mutate, expectedTokens }) => {
    withTempDir((dir) => {
      seedGuidesFixture(dir);
      const target = path.join(dir, file);
      const before = fs.readFileSync(target, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `drift mutator for "${name}" must modify ${file}`);
      fs.writeFileSync(target, after, "utf8");

      const c = makeCollector();
      docParity.checkGuidesContractParity(dir, c);
      assert.ok(c.fails.length > 0, `expected failure for "${name}"`);
      assert.strictEqual(c.oks.length, 0, `drifted fixture for "${name}" must not emit ok`);
      const joined = c.fails.join(" | ");
      expectedTokens.forEach((tok) => {
        assert.ok(
          joined.includes(tok),
          `failure for "${name}" must mention "${tok}", got: ${joined}`
        );
      });
    });
  });

  // 3) Vacuous-extraction guards for all 8 source contracts
  const vacuousCases = [
    {
      name: "Vacuous 1: admin/config.yml missing hidden umamiWebsiteId",
      file: "admin/config.yml",
      mutate: () => "collections: []\n",
      expectedToken: "admin/config.yml"
    },
    {
      name: "Vacuous 2: site-worker/index.js missing cacheTtl / max-age",
      file: "site-worker/index.js",
      mutate: (s) => s.replace("cacheTtl: 3600", "/* removed */"),
      expectedToken: "site-worker/index.js"
    },
    {
      name: "Vacuous 3: workers/routes/analytics.js missing UMAMI_SEND_URL",
      file: "workers/routes/analytics.js",
      mutate: () => "export const ORDER_PAID_EVENT = 'Order Paid';\n",
      expectedToken: "workers/routes/analytics.js"
    },
    {
      name: "Vacuous 4: package.json missing site-worker in lint/format scripts",
      file: "package.json",
      mutate: (s) => {
        const pkg = JSON.parse(s);
        pkg.scripts.lint = "eslint scripts";
        return JSON.stringify(pkg, null, 2);
      },
      expectedToken: "package.json"
    },
    {
      name: "Vacuous 5: index.html missing #navLinks about.html link",
      file: "index.html",
      mutate: () => "<html><body></body></html>\n",
      expectedToken: "index.html"
    },
    {
      name: "Vacuous 6: assets/js/product-card-helpers.js missing addToCartHTML / cardHTML",
      file: "assets/js/product-card-helpers.js",
      mutate: () => "/* refactored */\n",
      expectedToken: "assets/js/main.js"
    },
    {
      name: "Vacuous 7a: workers/state/orders.js missing REORDERABLE_KINDS",
      file: "workers/state/orders.js",
      mutate: () => "export const MAX_ORDERS_LISTED = 25;\n",
      expectedToken: "workers/state/orders.js"
    },
    {
      name: "Vacuous 7b: assets/js/orders-reorder.js missing cartLinesFor kit rebuilders",
      file: "assets/js/orders-reorder.js",
      mutate: () => "/* refactored */\n",
      expectedToken: "assets/js/orders-reorder.js"
    },
    {
      name: "Vacuous 8: _redirects missing /order-status 301 rules",
      file: "_redirects",
      mutate: () => "/ /index.html 200\n",
      expectedToken: "_redirects"
    }
  ];

  vacuousCases.forEach(({ name, file, mutate, expectedToken }) => {
    withTempDir((dir) => {
      seedGuidesFixture(dir);
      const target = path.join(dir, file);
      const before = fs.readFileSync(target, "utf8");
      const after = mutate(before);
      assert.notStrictEqual(after, before, `vacuous mutator for "${name}" must modify ${file}`);
      fs.writeFileSync(target, after, "utf8");

      const c = makeCollector();
      docParity.checkGuidesContractParity(dir, c);
      assert.ok(c.fails.length > 0, `expected non-vacuous failure for "${name}"`);
      assert.strictEqual(c.oks.length, 0, `vacuous extraction for "${name}" must not emit ok`);
      assert.ok(
        c.fails.some((f) => f.includes(expectedToken)),
        `vacuous failure for "${name}" must mention ${expectedToken}: ${c.fails.join("; ")}`
      );
    });
  });
});

test("checkDeployAndCiDocsParity passes on clean fixture and catches doc drift and vacuous extraction", () => {
  function seedDeployCiDocsFixture(dir) {
    [
      ".github/workflows/deploy.yml",
      ".github/workflows/claims-review.yml",
      ".github/workflows/search-enrich.yml",
      ".github/workflows/daily-build-hook.yml",
      "scripts/run-unit-tests.js",
      "workers/wrangler.toml",
      "workers/README.md",
      "docs/SETUP-GUIDE.md",
      "TEST_INFRA.md",
      "AGENTS.md",
      "docs/TODO.md"
    ].forEach((rel) => copyRel(dir, rel));
  }

  // Positive fixture passes
  withTempDir((dir) => {
    seedDeployCiDocsFixture(dir);
    const c = makeCollector();
    docParity.checkDeployAndCiDocsParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(
      c.oks.some((o) => o.includes("Deploy and CI docs parity")),
      "expected passing assertion"
    );
  });

  // Drift 1 (workers/README.md claims Workers Builds is configured, omits deploy.yml, dismisses wrangler-action)
  withTempDir((dir) => {
    seedDeployCiDocsFixture(dir);
    const file = path.join(dir, "workers/README.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src
      .replace(/\.github\/workflows\/deploy\.yml/g, "manual-only")
      .replace(
        "### Option A, Cloudflare Workers Builds (dashboard-only optional alternative)",
        "### Option A, Cloudflare Workers Builds (dashboard-only, open beta), **this is the configured path**"
      )
      .replace(
        "or use Option B (`npm run deploy:worker`)",
        "(a third option, not written up here, overkill for a single small Worker) or use Option B (`npm run deploy:worker`)"
      );
    assert.notStrictEqual(mutated, src, "workers/README.md mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkDeployAndCiDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes(".github/workflows/deploy.yml") &&
          f.includes("workers/README.md") &&
          f.includes("configured path")
      ),
      "expected workers/README.md configured path drift failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes(".github/workflows/deploy.yml") &&
          f.includes("workers/README.md") &&
          f.includes("overkill")
      ),
      "expected workers/README.md wrangler-action dismissal failure: " + c.fails.join("; ")
    );
  });

  // Drift 2 (docs/SETUP-GUIDE.md Step 2E omits .github/workflows/deploy.yml)
  withTempDir((dir) => {
    seedDeployCiDocsFixture(dir);
    const file = path.join(dir, "docs/SETUP-GUIDE.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(".github/workflows/deploy.yml", ".github/workflows/removed.yml");
    assert.notStrictEqual(mutated, src, "docs/SETUP-GUIDE.md mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkDeployAndCiDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes(".github/workflows/deploy.yml") && f.includes("docs/SETUP-GUIDE.md")
      ),
      "expected docs/SETUP-GUIDE.md deploy.yml drift failure: " + c.fails.join("; ")
    );
  });

  // Drift 3 (TEST_INFRA.md reintroduces search-enrich never-executed claim & omits deploy.yml/search-enrich.yml in step 6)
  withTempDir((dir) => {
    seedDeployCiDocsFixture(dir);
    const file = path.join(dir, "TEST_INFRA.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src
      .replace("- **Downstream deploy coordination.**", "- **The workflow has never executed.**")
      .replace(
        "run by `.github/workflows/deploy.yml` after `QA checks` passes on `main`,\n   `.github/workflows/cms-publish.yml`, `.github/workflows/search-enrich.yml`,",
        "run explicitly by `cms-publish.yml`,"
      );
    assert.notStrictEqual(mutated, src, "TEST_INFRA.md search-enrich/deploy mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkDeployAndCiDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes(".github/workflows/search-enrich.yml") &&
          f.includes("TEST_INFRA.md") &&
          f.includes("never executed")
      ),
      "expected TEST_INFRA.md never-executed drift failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes(".github/workflows/deploy.yml") &&
          f.includes("TEST_INFRA.md") &&
          f.includes("deploy.yml")
      ),
      "expected TEST_INFRA.md final deploy verification drift failure: " + c.fails.join("; ")
    );
  });

  // Drift 4 (TEST_INFRA.md claims-review omits VERTEX_API_KEY/SUMMARY_JSON and reintroduces || true)
  withTempDir((dir) => {
    seedDeployCiDocsFixture(dir);
    const file = path.join(dir, "TEST_INFRA.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src
      .replace(/VERTEX_API_KEY/g, "LEGACY_API_KEY")
      .replace(/\$SUMMARY_JSON/g, "missing-summary")
      .replace(
        "In\n  `.github/workflows/claims-review.yml`, exit codes `0` and `1` are normal",
        "and the review step is `|| true`. Exit codes `0` and `1` are normal"
      );
    assert.notStrictEqual(mutated, src, "TEST_INFRA.md claims-review mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkDeployAndCiDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes(".github/workflows/claims-review.yml") &&
          f.includes("TEST_INFRA.md") &&
          f.includes("VERTEX_API_KEY")
      ),
      "expected TEST_INFRA.md VERTEX_API_KEY drift failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes(".github/workflows/claims-review.yml") &&
          f.includes("TEST_INFRA.md") &&
          f.includes("|| true")
      ),
      "expected TEST_INFRA.md || true drift failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes(".github/workflows/claims-review.yml") &&
          f.includes("TEST_INFRA.md") &&
          f.includes("$SUMMARY_JSON")
      ),
      "expected TEST_INFRA.md $SUMMARY_JSON drift failure: " + c.fails.join("; ")
    );
  });

  // Drift 5 (AGENTS.md Step 11 reverts to isolated express-checkout.test.js and omits HEAVY_FIRST)
  withTempDir((dir) => {
    seedDeployCiDocsFixture(dir);
    const file = path.join(dir, "AGENTS.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(
      "scheduling `express-checkout.test.js` and `build-site-data.test.js` in the parallel `HEAVY_FIRST` pool",
      "plus isolated `express-checkout.test.js` and `build-site-data.test.js`"
    );
    assert.notStrictEqual(mutated, src, "AGENTS.md HEAVY_FIRST mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkDeployAndCiDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("scripts/run-unit-tests.js") &&
          f.includes("AGENTS.md") &&
          f.includes("HEAVY_FIRST")
      ),
      "expected AGENTS.md HEAVY_FIRST drift failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("scripts/run-unit-tests.js") &&
          f.includes("AGENTS.md") &&
          f.includes("isolated express-checkout.test.js")
      ),
      "expected AGENTS.md isolated express-checkout.test.js drift failure: " + c.fails.join("; ")
    );
  });

  // Drift 6 (docs/TODO.md reverts Event Rollover Deploy to Event Rollover Build Hook (Dormant))
  withTempDir((dir) => {
    seedDeployCiDocsFixture(dir);
    const file = path.join(dir, "docs/TODO.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replaceAll("Event Rollover Deploy", "Event Rollover Build Hook (Dormant)");
    assert.notStrictEqual(mutated, src, "docs/TODO.md workflow name mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkDeployAndCiDocsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes(".github/workflows/daily-build-hook.yml") &&
          f.includes("docs/TODO.md") &&
          f.includes("Event Rollover Deploy")
      ),
      "expected docs/TODO.md workflow name drift failure: " + c.fails.join("; ")
    );
  });

  // Drift 7 (docs/SETUP-GUIDE.md omits D1: Edit and Workers Routes: Edit for CLOUDFLARE_API_TOKEN)
  withTempDir((dir) => {
    seedDeployCiDocsFixture(dir);
    const file = path.join(dir, "docs/SETUP-GUIDE.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(
      "**Workers Scripts: Edit**, **D1: Edit**, and **Workers Routes: Edit**",
      "**Workers Scripts: Edit**"
    );
    assert.notStrictEqual(mutated, src, "docs/SETUP-GUIDE.md token scope mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkDeployAndCiDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("docs/SETUP-GUIDE.md") && f.includes("D1: Edit")),
      "expected D1: Edit scope drift failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some((f) => f.includes("docs/SETUP-GUIDE.md") && f.includes("Workers Routes: Edit")),
      "expected Workers Routes: Edit scope drift failure: " + c.fails.join("; ")
    );
  });

  // Drift 8 (TEST_INFRA.md omits LLM_THINKING from claims-review Environment table)
  withTempDir((dir) => {
    seedDeployCiDocsFixture(dir);
    const file = path.join(dir, "TEST_INFRA.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(/^\| `LLM_THINKING`[^\n]*\n/m, "");
    assert.notStrictEqual(mutated, src, "TEST_INFRA.md LLM_THINKING mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkDeployAndCiDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("TEST_INFRA.md") && f.includes("LLM_THINKING")),
      "expected TEST_INFRA.md LLM_THINKING drift failure: " + c.fails.join("; ")
    );
  });

  // Drift 9 (docs/TODO.md reintroduces deleted deploy-storefront.yml and Repository secrets, drops main-publish)
  withTempDir((dir) => {
    seedDeployCiDocsFixture(dir);
    const file = path.join(dir, "docs/TODO.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src
      .replace(/main-publish/g, "repository-scope")
      .replace(/environment secrets/gi, "repository secrets")
      .replace(/\.github\/workflows\/deploy\.yml/g, ".github/workflows/deploy-storefront.yml");
    assert.notStrictEqual(mutated, src, "docs/TODO.md drift mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkDeployAndCiDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("docs/TODO.md") && f.includes("deploy-storefront.yml")),
      "expected docs/TODO.md deploy-storefront.yml failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some((f) => f.includes("docs/TODO.md") && f.includes("Repository secrets")),
      "expected docs/TODO.md Repository secrets failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some((f) => f.includes("docs/TODO.md") && f.includes("main-publish")),
      "expected docs/TODO.md main-publish failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some((f) => f.includes("docs/TODO.md") && f.includes(".github/workflows/deploy.yml")),
      "expected docs/TODO.md deploy.yml failure: " + c.fails.join("; ")
    );
  });

  // Drift 10 (TEST_INFRA.md reintroduces stale search-enrich.yml wrangler-action / --build-only claims and drops gh workflow run deploy.yml)
  withTempDir((dir) => {
    seedDeployCiDocsFixture(dir);
    const file = path.join(dir, "TEST_INFRA.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(
      /holds no Cloudflare secrets[\s\S]*?so `deploy\.yml` handles the `main-publish` Cloudflare build and deploy\./,
      "checks `CLOUDFLARE_API_TOKEN`, runs `node scripts/deploy-site.js --build-only`, and deploys via `cloudflare/wrangler-action`."
    );
    assert.notStrictEqual(mutated, src, "TEST_INFRA.md search-enrich drift mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkDeployAndCiDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("TEST_INFRA.md") && f.includes("gh workflow run deploy.yml")),
      "expected TEST_INFRA.md gh workflow run deploy.yml failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some((f) => f.includes("TEST_INFRA.md") && f.includes("cloudflare/wrangler-action")),
      "expected TEST_INFRA.md wrangler-action failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some((f) => f.includes("TEST_INFRA.md") && f.includes("deploy-site.js --build-only")),
      "expected TEST_INFRA.md deploy-site.js --build-only failure: " + c.fails.join("; ")
    );
  });

  // Vacuous extraction 1: .github/workflows/deploy.yml emptied
  withTempDir((dir) => {
    seedDeployCiDocsFixture(dir);
    writeRel(dir, ".github/workflows/deploy.yml", "name: empty\n");
    const c = makeCollector();
    docParity.checkDeployAndCiDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes(".github/workflows/deploy.yml")),
      "expected vacuous deploy.yml failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });

  // Vacuous extraction 2: .github/workflows/claims-review.yml emptied
  withTempDir((dir) => {
    seedDeployCiDocsFixture(dir);
    writeRel(dir, ".github/workflows/claims-review.yml", "name: empty\n");
    const c = makeCollector();
    docParity.checkDeployAndCiDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes(".github/workflows/claims-review.yml")),
      "expected vacuous claims-review.yml failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });

  // Vacuous extraction 3: .github/workflows/search-enrich.yml emptied
  withTempDir((dir) => {
    seedDeployCiDocsFixture(dir);
    writeRel(dir, ".github/workflows/search-enrich.yml", "name: empty\n");
    const c = makeCollector();
    docParity.checkDeployAndCiDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes(".github/workflows/search-enrich.yml")),
      "expected vacuous search-enrich.yml failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });

  // Vacuous extraction 4: .github/workflows/daily-build-hook.yml missing name
  withTempDir((dir) => {
    seedDeployCiDocsFixture(dir);
    writeRel(dir, ".github/workflows/daily-build-hook.yml", "on:\n  workflow_dispatch:\n");
    const c = makeCollector();
    docParity.checkDeployAndCiDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes(".github/workflows/daily-build-hook.yml")),
      "expected vacuous daily-build-hook.yml failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });

  // Vacuous extraction 5: scripts/run-unit-tests.js missing FIXED_GATES/HEAVY_FIRST
  withTempDir((dir) => {
    seedDeployCiDocsFixture(dir);
    writeRel(dir, "scripts/run-unit-tests.js", "/* refactored without pools */\n");
    const c = makeCollector();
    docParity.checkDeployAndCiDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("scripts/run-unit-tests.js") && f.includes("HEAVY_FIRST")),
      "expected vacuous run-unit-tests.js failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });
});

test("checkWorkerRuntimeContractParity dynamically detects an 8th exported handler in orders.js", () => {
  withTempDir((dir) => {
    [
      "workers/checkout.js",
      "workers/routes/http.js",
      "workers/routes/retention.js",
      "workers/routes/retention-emails.js",
      "workers/routes/orders.js",
      "workers/routes/restock.js",
      "workers/routes/analytics.js",
      "workers/routes/stripe-webhook.js",
      "workers/routes/health.js",
      "workers/routes/review-helpfulness.js",
      "workers/state/orders.js",
      "workers/schema.sql",
      "workers/README.md",
      "workers/state/README.md",
      "docs/STATE-LAYER.md",
      "docs/ANALYTICS.md",
      "docs/DEVELOPMENT.md"
    ].forEach((rel) => copyRel(dir, rel));

    const ordersPath = path.join(dir, "workers/routes/orders.js");
    fs.appendFileSync(
      ordersPath,
      "\nexport async function handleOrdersExtraAudit() { return new Response('ok'); }\n",
      "utf8"
    );

    const c = makeCollector();
    docParity.checkWorkerRuntimeContractParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("workers/README.md") && f.includes("8 routes")),
      "expected dynamic 8-route mismatch in workers/README.md: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some((f) => f.includes("docs/STATE-LAYER.md") && f.includes("eight routes")),
      "expected dynamic eight-route mismatch in docs/STATE-LAYER.md: " + c.fails.join("; ")
    );
  });
});

test("checkStateAndWranglerConfigParity passes on clean fixture and catches doc/config drift and vacuous extraction", () => {
  function seedStateWranglerFixture(dir) {
    [
      "workers/state/analytics-sends.js",
      "workers/routes/stripe-webhook.js",
      "workers/routes/order-status.js",
      ".github/workflows/deploy.yml",
      "wrangler.toml",
      "workers/wrangler.toml",
      "cms-auth/wrangler.toml",
      "workers/state/README.md",
      "workers/README.md",
      "docs/STATE-LAYER.md"
    ].forEach((rel) => copyRel(dir, rel));
  }

  // Positive fixture passes
  withTempDir((dir) => {
    seedStateWranglerFixture(dir);
    const c = makeCollector();
    docParity.checkStateAndWranglerConfigParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.ok(
      c.oks.some((o) => o.includes("State README & Wrangler config parity")),
      "expected passing assertion"
    );
  });

  // Drift 1: workers/state/README.md reverts analytics_sends to Permanent
  withTempDir((dir) => {
    seedStateWranglerFixture(dir);
    const file = path.join(dir, "workers/state/README.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(
      "Per-session claim (90-day retention) preventing duplicate Umami revenue reporting",
      "Permanent per-session claim preventing duplicate Umami revenue reporting"
    );
    assert.notStrictEqual(mutated, src, "analytics_sends Permanent mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkStateAndWranglerConfigParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("workers/state/README.md") && f.includes("Permanent")),
      "expected Permanent analytics_sends drift failure: " + c.fails.join("; ")
    );
  });

  // Drift 2: workers/state/README.md reverts releaseAnalyticsSend claim to UMAMI_WEBSITE_ID was unset
  withTempDir((dir) => {
    seedStateWranglerFixture(dir);
    const file = path.join(dir, "workers/state/README.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(
      'only released when `outcome.reason === "no-fetch"`, i.e., when the\n  request provably never left',
      "only released if `UMAMI_WEBSITE_ID` was unset"
    );
    assert.notStrictEqual(mutated, src, "analytics_sends no-fetch mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkStateAndWranglerConfigParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("workers/state/README.md") && f.includes("no-fetch")),
      "expected no-fetch release drift failure: " + c.fails.join("; ")
    );
  });

  // Drift 3: workers/README.md reintroduces stale behind-the-proxy Square webhook wording
  withTempDir((dir) => {
    seedStateWranglerFixture(dir);
    const file = path.join(dir, "workers/README.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(
      "`SITE_ORIGIN` + `/api/square-webhook` rather than `request.url`",
      "`SITE_ORIGIN` + `/api/square-webhook`, never against its own `request.url`, which is the workers.dev hostname behind the proxy"
    );
    assert.notStrictEqual(mutated, src, "workers/README.md proxy mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkStateAndWranglerConfigParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("workers/README.md") && f.includes("behind the proxy")),
      "expected workers/README.md proxy phrasing failure: " + c.fails.join("; ")
    );
  });

  // Drift 4: docs/STATE-LAYER.md reintroduces stale Square proxy wording
  withTempDir((dir) => {
    seedStateWranglerFixture(dir);
    const file = path.join(dir, "docs/STATE-LAYER.md");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(
      "(or\n  `SQUARE_WEBHOOK_NOTIFICATION_URL` if set, rather than `request.url`)",
      "(the URL Square was given; the proxy means `request.url` is the wrong string)"
    );
    assert.notStrictEqual(mutated, src, "docs/STATE-LAYER.md proxy mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkStateAndWranglerConfigParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("docs/STATE-LAYER.md") && f.includes("the proxy means")),
      "expected docs/STATE-LAYER.md proxy phrasing failure: " + c.fails.join("; ")
    );
  });

  // Drift 5: cms-auth/wrangler.toml reintroduces retired Netlify proxy comment
  withTempDir((dir) => {
    seedStateWranglerFixture(dir);
    const file = path.join(dir, "cms-auth/wrangler.toml");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(
      "Unlike yallternative-checkout, which mounts directly on\n# yallternativeliving.com/api/* with workers_dev = false",
      "Unlike checkout, this Worker is reached directly, not via a Netlify proxy"
    );
    assert.notStrictEqual(mutated, src, "cms-auth/wrangler.toml Netlify proxy mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkStateAndWranglerConfigParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("cms-auth/wrangler.toml") && f.includes("Netlify proxy")),
      "expected cms-auth/wrangler.toml Netlify proxy failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some(
        (f) => f.includes("cms-auth/wrangler.toml") && f.includes("yallternativeliving.com/api/*")
      ),
      "expected cms-auth/wrangler.toml direct route failure: " + c.fails.join("; ")
    );
  });

  // Drift 6: wrangler.toml drops .github/workflows/deploy.yml
  withTempDir((dir) => {
    seedStateWranglerFixture(dir);
    const file = path.join(dir, "wrangler.toml");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src.replace(/\.github\/workflows\/deploy\.yml/g, "manual deploy");
    assert.notStrictEqual(mutated, src, "wrangler.toml deploy.yml mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkStateAndWranglerConfigParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("wrangler.toml") && f.includes("deploy.yml")),
      "expected wrangler.toml deploy.yml failure: " + c.fails.join("; ")
    );
  });

  // Drift 7: workers/wrangler.toml drops deploy.yml and reintroduces broken comment #4
  withTempDir((dir) => {
    seedStateWranglerFixture(dir);
    const file = path.join(dir, "workers/wrangler.toml");
    const src = fs.readFileSync(file, "utf8");
    const mutated = src
      .replace(/\.github\/workflows\/deploy\.yml/g, "Workers Builds")
      .replace("step #3 below", "comment #4 below");
    assert.notStrictEqual(mutated, src, "workers/wrangler.toml mutator must apply");
    fs.writeFileSync(file, mutated, "utf8");
    const c = makeCollector();
    docParity.checkStateAndWranglerConfigParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("workers/wrangler.toml") && f.includes("deploy.yml")),
      "expected workers/wrangler.toml deploy.yml failure: " + c.fails.join("; ")
    );
    assert.ok(
      c.fails.some((f) => f.includes("workers/wrangler.toml") && f.includes("comment #4")),
      "expected workers/wrangler.toml comment #4 failure: " + c.fails.join("; ")
    );
  });

  // Vacuous extraction 1: analytics-sends.js emptied
  withTempDir((dir) => {
    seedStateWranglerFixture(dir);
    writeRel(dir, "workers/state/analytics-sends.js", "export const ORDER_PAID = 'order-paid';\n");
    const c = makeCollector();
    docParity.checkStateAndWranglerConfigParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("workers/state/analytics-sends.js")),
      "expected vacuous analytics-sends.js failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });

  // Vacuous extraction 2: stripe-webhook.js emptied
  withTempDir((dir) => {
    seedStateWranglerFixture(dir);
    writeRel(dir, "workers/routes/stripe-webhook.js", "export function handleStripeWebhook() {}\n");
    const c = makeCollector();
    docParity.checkStateAndWranglerConfigParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("workers/routes/stripe-webhook.js")),
      "expected vacuous stripe-webhook.js failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0, "vacuous extraction must not emit ok");
  });
});

test("G01-G16 extended parity guards catch negative drift and vacuous source extraction across all 7 checks", () => {
  // 1) checkProjectQuizAndRitualParity (G02 + G16)
  function seedQuizFixture(dir) {
    [
      "PROJECT.md",
      "scripts/build-site-data.js",
      "assets/js/main.js",
      "assets/js/shop-quiz-bootstrap.js",
      "assets/css/quiz.css",
      "assets/css/styles.css",
      "shop.html"
    ].forEach((rel) => copyRel(dir, rel));
  }
  withTempDir((dir) => {
    seedQuizFixture(dir);
    const p = path.join(dir, "PROJECT.md");
    const mutated = fs
      .readFileSync(p, "utf8")
      .replace("assets/js/shop-quiz-bootstrap.js", "assets/js/main.js");
    fs.writeFileSync(p, mutated, "utf8");
    const c = makeCollector();
    docParity.checkProjectQuizAndRitualParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes("PROJECT.md") && f.includes("assets/js/shop-quiz-bootstrap.js")
      ),
      "expected stale quiz.css main.js attribution failure: " + c.fails.join("; ")
    );
  });
  withTempDir((dir) => {
    seedQuizFixture(dir);
    const p = path.join(dir, "assets/js/main.js");
    fs.appendFileSync(p, '\nloadLazyStylesheet("/assets/css/quiz.css");\n', "utf8");
    const c = makeCollector();
    docParity.checkProjectQuizAndRitualParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("assets/js/main.js") && f.includes("quiz.css")),
      "expected vacuous/leaked quiz.css in main.js failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0);
  });

  // 2) checkFrontendModuleAndTestStackParity (G03, G04, G06, G16)
  function seedFrontendFixture(dir) {
    [
      "assets/js/cart-drawer.js",
      "assets/js/cart.js",
      "assets/js/apothecary-quiz.js",
      "assets/js/shop-tools.js",
      "assets/js/shop-filters.js",
      "assets/js/shop-search-engine.js",
      "assets/js/events-market-alerts.js",
      "assets/js/events-engine.js",
      "assets/js/global-search.js",
      "scripts/global-search.test.js",
      "package.json",
      "PROJECT.md",
      "AGENTS.md",
      "docs/DEVELOPMENT.md",
      "TEST_INFRA.md",
      "workers/README.md"
    ].forEach((rel) => copyRel(dir, rel));
    const scriptsDir = path.join(ROOT, "scripts");
    fs.readdirSync(scriptsDir)
      .filter((name) => name.endsWith(".browser.test.js"))
      .forEach((name) => copyRel(dir, path.join("scripts", name)));
  }
  withTempDir((dir) => {
    seedFrontendFixture(dir);
    const p = path.join(dir, "PROJECT.md");
    fs.writeFileSync(
      p,
      fs
        .readFileSync(p, "utf8")
        .replace("assets/js/shop-search-engine.js", "assets/js/shop-filters.js"),
      "utf8"
    );
    const c = makeCollector();
    docParity.checkFrontendModuleAndTestStackParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes("PROJECT.md") && f.includes("assets/js/shop-search-engine.js")
      ),
      "expected stale SPANISH_SEARCH_ALIASES shop-filters.js failure: " + c.fails.join("; ")
    );
  });
  withTempDir((dir) => {
    seedFrontendFixture(dir);
    const p = path.join(dir, "AGENTS.md");
    fs.writeFileSync(
      p,
      fs
        .readFileSync(p, "utf8")
        .replace(
          "`assets/js/shop-filters.js` (shop catalog filters, sorting, and `buildFilters()`; loaded by `shop.html`), `assets/js/shop-search-engine.js` (query-time search synonyms `SYNONYM_GROUPS` and Spanish alias expansion; loaded by `shop.html`),",
          "`assets/js/shop-filters.js` (shop catalog filters, sorting, `buildFilters()`, and query-time search synonyms; loaded by `shop.html`),"
        ),
      "utf8"
    );
    const c = makeCollector();
    docParity.checkFrontendModuleAndTestStackParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("AGENTS.md") && f.includes("assets/js/shop-search-engine.js")),
      "expected stale AGENTS.md query-time search synonyms failure: " + c.fails.join("; ")
    );
  });
  withTempDir((dir) => {
    seedFrontendFixture(dir);
    const p = path.join(dir, "workers/README.md");
    fs.writeFileSync(
      p,
      fs
        .readFileSync(p, "utf8")
        .replaceAll("assets/js/events-market-alerts.js", "assets/js/events-engine.js"),
      "utf8"
    );
    const c = makeCollector();
    docParity.checkFrontendModuleAndTestStackParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes("workers/README.md") && f.includes("assets/js/events-market-alerts.js")
      ),
      "expected stale events-engine.js market alerts failure: " + c.fails.join("; ")
    );
  });
  withTempDir((dir) => {
    seedFrontendFixture(dir);
    writeRel(dir, "assets/js/events-market-alerts.js", "/* refactored without consent */\n");
    const c = makeCollector();
    docParity.checkFrontendModuleAndTestStackParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes("assets/js/events-market-alerts.js") && f.includes("MARKET_ALERT_CONSENT")
      ),
      "expected vacuous events-market-alerts.js failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0);
  });

  // 3) checkTestAndCiRunnerDocsParity (G01, G05)
  function seedRunnerFixture(dir) {
    [
      "scripts/run-unit-tests.js",
      "scripts/run-integration-tests.js",
      "scripts/run-cross-browser-tests.js",
      "scripts/integration-shards.js",
      ".github/workflows/test.yml",
      ".github/workflows/cms-publish.yml",
      "scripts/text-layout-check.js",
      "scripts/text-layout-narrow.browser.test.js",
      "scripts/text-layout-wide.browser.test.js",
      "scripts/lib/site-metadata.js",
      "package.json",
      "AGENTS.md",
      "TEST_INFRA.md",
      "docs/DEVELOPMENT.md",
      "PROJECT.md"
    ].forEach((rel) => copyRel(dir, rel));
    const scriptsDir = path.join(ROOT, "scripts");
    fs.readdirSync(scriptsDir)
      .filter((name) => name.endsWith(".browser.test.js"))
      .forEach((name) => copyRel(dir, path.join("scripts", name)));
  }
  withTempDir((dir) => {
    seedRunnerFixture(dir);
    const p = path.join(dir, "PROJECT.md");
    fs.writeFileSync(
      p,
      fs
        .readFileSync(p, "utf8")
        .replace("18 built static HTML pages", "17 built static HTML pages"),
      "utf8"
    );
    const c = makeCollector();
    docParity.checkTestAndCiRunnerDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("PROJECT.md") && f.includes("scripts/lib/site-metadata.js")),
      "expected stale 17 static HTML pages failure: " + c.fails.join("; ")
    );
  });
  withTempDir((dir) => {
    seedRunnerFixture(dir);
    const p = path.join(dir, "TEST_INFRA.md");
    fs.writeFileSync(
      p,
      fs.readFileSync(p, "utf8").replace("22 pages x 6 viewports", "20 pages x 6 viewports"),
      "utf8"
    );
    const c = makeCollector();
    docParity.checkTestAndCiRunnerDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("TEST_INFRA.md") && f.includes("22 pages x 6 viewports")),
      "expected stale 20 pages x 6 viewports failure: " + c.fails.join("; ")
    );
  });
  withTempDir((dir) => {
    seedRunnerFixture(dir);
    writeRel(dir, "scripts/lib/site-metadata.js", "const TOP_PAGES = Object.freeze([]);\n");
    const c = makeCollector();
    docParity.checkTestAndCiRunnerDocsParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("scripts/lib/site-metadata.js") && f.includes("TOP_PAGES")),
      "expected vacuous TOP_PAGES failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0);
  });

  // 4) checkOwnerAlertParity (G07)
  withTempDir((dir) => {
    copyWorkerJsTree(dir);
    const p = path.join(dir, "workers/README.md");
    fs.writeFileSync(
      p,
      fs
        .readFileSync(p, "utf8")
        .replace(
          "| `routes/checkout-discounts.js` gift-card unwind |",
          "| `checkout.js` gift-card unwind |"
        ),
      "utf8"
    );
    const c = makeCollector();
    docParity.checkOwnerAlertParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) =>
          f.includes("gift-card-unwind:<session id>") &&
          f.includes("workers/routes/checkout-discounts.js")
      ),
      "expected stale gift-card-unwind site attribution failure: " + c.fails.join("; ")
    );
  });

  // 5) checkWorkerRuntimeContractParity (G08, G13, G14)
  function seedWorkerRuntime(dir) {
    [
      "workers/checkout.js",
      "workers/routes/retention.js",
      "workers/routes/retention-emails.js",
      "workers/routes/orders.js",
      "workers/schema.sql",
      "workers/state/orders.js",
      "workers/routes/http.js",
      "workers/routes/restock.js",
      "workers/routes/analytics.js",
      "workers/routes/stripe-webhook.js",
      "workers/routes/health.js",
      "workers/routes/review-helpfulness.js",
      "workers/README.md",
      "workers/state/README.md",
      "docs/STATE-LAYER.md",
      "docs/ANALYTICS.md",
      "docs/DEVELOPMENT.md"
    ].forEach((rel) => copyRel(dir, rel));
  }
  withTempDir((dir) => {
    seedWorkerRuntime(dir);
    const p = path.join(dir, "docs/STATE-LAYER.md");
    fs.writeFileSync(
      p,
      fs
        .readFileSync(p, "utf8")
        .replace(
          "(23 steps: 9 daily-gated maintenance sweeps plus 14 hourly/cadence jobs)",
          "(22 steps: 9 daily-gated maintenance sweeps plus 13 hourly/cadence jobs)"
        ),
      "utf8"
    );
    const c = makeCollector();
    docParity.checkWorkerRuntimeContractParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("docs/STATE-LAYER.md") && f.includes("23 steps")),
      "expected stale 22 steps failure in STATE-LAYER.md: " + c.fails.join("; ")
    );
  });
  withTempDir((dir) => {
    seedWorkerRuntime(dir);
    const p = path.join(dir, "docs/DEVELOPMENT.md");
    fs.writeFileSync(
      p,
      fs
        .readFileSync(p, "utf8")
        .replace(
          "all 7\nexported order route handlers gated by `switchedOff()` in\n`workers/routes/orders.js` answer 404.",
          "both routes answer 404."
        ),
      "utf8"
    );
    const c = makeCollector();
    docParity.checkWorkerRuntimeContractParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes("docs/DEVELOPMENT.md") && f.includes("both routes answer 404")
      ),
      "expected stale both routes answer 404 failure: " + c.fails.join("; ")
    );
  });
  withTempDir((dir) => {
    seedWorkerRuntime(dir);
    const p = path.join(dir, "workers/routes/orders.js");
    fs.writeFileSync(
      p,
      fs.readFileSync(p, "utf8").replaceAll("hasPendingRestockSignups", "removedHelper"),
      "utf8"
    );
    const c = makeCollector();
    docParity.checkWorkerRuntimeContractParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes("workers/routes/orders.js") && f.includes("hasPendingRestockSignups")
      ),
      "expected vacuous sendOrderLink extraction failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0);
  });

  // 6) checkGuidesContractParity (G09, G10)
  function seedGuides(dir) {
    [
      "docs/ANALYTICS.md",
      "docs/DEVELOPMENT.md",
      "docs/SETUP-GUIDE.md",
      "docs/EDITING-GUIDE.md",
      "admin/config.yml",
      "site-worker/index.js",
      "scripts/lib/analytics-proxy.js",
      "workers/routes/analytics.js",
      "workers/checkout.js",
      "workers/routes/checkout-discounts.js",
      "package.json",
      "index.html",
      "assets/js/main.js",
      "assets/js/product-card-helpers.js",
      "assets/js/product-card-grid.js",
      "workers/state/orders.js",
      "assets/js/orders-reorder.js",
      "_redirects"
    ].forEach((rel) => copyRel(dir, rel));
  }
  withTempDir((dir) => {
    seedGuides(dir);
    const p = path.join(dir, "docs/DEVELOPMENT.md");
    fs.writeFileSync(
      p,
      fs
        .readFileSync(p, "utf8")
        .replace(
          "(`cardHTML()` in `assets/js/product-card-grid.js`)",
          "(`cardHTML()` in `main.js`)"
        ),
      "utf8"
    );
    const c = makeCollector();
    docParity.checkGuidesContractParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes("docs/DEVELOPMENT.md") && f.includes("assets/js/product-card-grid.js")
      ),
      "expected stale cardHTML() in main.js failure: " + c.fails.join("; ")
    );
  });
  withTempDir((dir) => {
    seedGuides(dir);
    const p = path.join(dir, "docs/SETUP-GUIDE.md");
    fs.appendFileSync(p, "\nStripe's own code field on the payment page keeps working.\n", "utf8");
    const c = makeCollector();
    docParity.checkGuidesContractParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("docs/SETUP-GUIDE.md") && f.includes("workers/checkout.js")),
      "expected stale Stripe hosted promo field failure in SETUP-GUIDE.md: " + c.fails.join("; ")
    );
  });
  withTempDir((dir) => {
    seedGuides(dir);
    const p = path.join(dir, "docs/EDITING-GUIDE.md");
    fs.appendFileSync(p, "\nStripe's own code field at checkout still works.\n", "utf8");
    const c = makeCollector();
    docParity.checkGuidesContractParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("docs/EDITING-GUIDE.md") && f.includes("workers/checkout.js")),
      "expected stale Stripe hosted promo field failure in EDITING-GUIDE.md: " + c.fails.join("; ")
    );
  });
  withTempDir((dir) => {
    seedGuides(dir);
    const p = path.join(dir, "workers/checkout.js");
    fs.appendFileSync(p, '\nparams.append("allow_promotion_codes", "true");\n', "utf8");
    const c = makeCollector();
    docParity.checkGuidesContractParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("workers/checkout.js") && f.includes("allow_promotion_codes")),
      "expected vacuous/re-enabled allow_promotion_codes failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0);
  });

  // 7) checkStateAndWranglerConfigParity (G15)
  function seedStateWrangler(dir) {
    [
      "workers/state/analytics-sends.js",
      "workers/routes/stripe-webhook.js",
      "workers/routes/order-status.js",
      ".github/workflows/deploy.yml",
      "wrangler.toml",
      "workers/wrangler.toml",
      "cms-auth/wrangler.toml",
      "workers/state/README.md",
      "workers/README.md",
      "docs/STATE-LAYER.md"
    ].forEach((rel) => copyRel(dir, rel));
  }
  withTempDir((dir) => {
    seedStateWrangler(dir);
    const p = path.join(dir, "workers/wrangler.toml");
    fs.appendFileSync(p, "\n# and the order-status/balance routes do not use it at all.\n", "utf8");
    const c = makeCollector();
    docParity.checkStateAndWranglerConfigParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes("workers/wrangler.toml") && f.includes("workers/routes/order-status.js")
      ),
      "expected stale order-status STATE_DB comment failure: " + c.fails.join("; ")
    );
  });
  withTempDir((dir) => {
    seedStateWrangler(dir);
    writeRel(
      dir,
      "workers/routes/order-status.js",
      "export async function handleOrderStatus() {}\n"
    );
    const c = makeCollector();
    docParity.checkStateAndWranglerConfigParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("workers/routes/order-status.js") && f.includes("STATE_DB")),
      "expected vacuous order-status.js STATE_DB extraction failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0);
  });
});

test("checkBrowserAnalyticsParity scans assets/js/promo-banner.js for undocumented events", () => {
  withTempDir((dir) => {
    copyRel(dir, "assets/js/main.js");
    copyRel(dir, "assets/js/telemetry.js");
    copyRel(dir, "docs/ANALYTICS.md");
    const promoPath = copyRel(dir, "assets/js/promo-banner.js");
    const src = fs.readFileSync(promoPath, "utf8");
    const mutated = src.replace(
      'ctx.track("Promo Code Rejected"',
      'ctx.track("Undocumented Promo Banner Event"'
    );
    assert.notStrictEqual(mutated, src, "promo-banner.js mutation must apply");
    fs.writeFileSync(promoPath, mutated, "utf8");
    const c = makeCollector();
    docParity.checkBrowserAnalyticsParity(dir, c);
    assert.ok(
      c.fails.some(
        (f) => f.includes("Undocumented Promo Banner Event") && f.includes("promo-banner.js")
      ),
      "expected promo-banner.js analytics parity failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0);
  });
});

test("checkWorkerRouteParity detects undocumented parameterized subscription action and vacuous extraction", () => {
  withTempDir((dir) => {
    const checkoutPath = copyRel(dir, "workers/checkout.js");
    copyRel(dir, "workers/README.md");
    const src = fs.readFileSync(checkoutPath, "utf8");
    const mutated = src.replace(
      "(skip|cadence|pause|resume|quantity|order-now|swap|add-addon|remove-addon|apply-reward)",
      "(skip|cadence|pause|resume|quantity|order-now|swap|add-addon|remove-addon|apply-reward|reactivate)"
    );
    assert.notStrictEqual(mutated, src, "subActionMatch mutation must apply");
    fs.writeFileSync(checkoutPath, mutated, "utf8");
    const c = makeCollector();
    docParity.checkWorkerRouteParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("/api/orders/subscriptions/:id/reactivate")),
      "expected undocumented parameterized subscription route failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0);
  });

  withTempDir((dir) => {
    const checkoutPath = copyRel(dir, "workers/checkout.js");
    copyRel(dir, "workers/README.md");
    const src = fs.readFileSync(checkoutPath, "utf8");
    const mutated = src.replace(/^.*orders\\\/subscriptions\\\/.*$/m, "      null;");
    assert.notStrictEqual(mutated, src, "vacuous subActionMatch mutation must apply");
    fs.writeFileSync(checkoutPath, mutated, "utf8");
    const c = makeCollector();
    docParity.checkWorkerRouteParity(dir, c);
    assert.ok(
      c.fails.some((f) => f.includes("/orders/subscriptions/:id/*")),
      "expected vacuous subActionMatch extraction failure: " + c.fails.join("; ")
    );
    assert.strictEqual(c.oks.length, 0);
  });
});

test("checkBatch76DocSyncParity positive, negative, and vacuous-extraction coverage (G01-G20)", () => {
  const fixtureFiles = [
    ".github/workflows/test.yml",
    "scripts/a11y-check.js",
    "scripts/perf-budget-check.js",
    "scripts/claims-review.js",
    "workers/schema.sql",
    "workers/migrations/v34.sql",
    "workers/state/orders.js",
    "workers/state/change-requests.js",
    "workers/routes/restock.js",
    "workers/state/restock-signups.js",
    "workers/routes/market-alerts.js",
    "workers/routes/pickup-reminders.js",
    "workers/routes/workshop-reminders.js",
    "workers/routes/reaction-export.js",
    "workers/routes/fulfillment.js",
    "workers/routes/stripe-webhook.js",
    "workers/wrangler.toml",
    "AGENTS.md",
    "TEST_INFRA.md",
    "workers/README.md",
    "workers/state/README.md",
    "docs/STATE-LAYER.md",
    "docs/DEVELOPMENT.md",
    "docs/SETUP-GUIDE.md"
  ];
  function seedBatch76Fixture(dir) {
    fixtureFiles.forEach((rel) => copyRel(dir, rel));
  }

  // Positive control
  withTempDir((dir) => {
    seedBatch76Fixture(dir);
    const c = makeCollector();
    docParity.checkBatch76DocSyncParity(dir, c);
    assert.strictEqual(c.fails.length, 0, "clean fixture should pass: " + c.fails.join("; "));
    assert.strictEqual(c.oks.length, 1);
  });

  // Negative doc/config drift cases
  const driftCases = [
    {
      name: "G01: stale cached Playwright engines in AGENTS.md",
      file: "AGENTS.md",
      mutate: (s) =>
        s.replace(
          "in the `mcr.microsoft.com/playwright:v1.66.1-noble` Docker container with preinstalled Chromium, Firefox, and WebKit engines.",
          "across cached Playwright Chromium, Firefox, and WebKit engines."
        ),
      token: "mcr.microsoft.com/playwright"
    },
    {
      name: "G02: missing local node_modules/@sveltia/cms in AGENTS.md",
      file: "AGENTS.md",
      mutate: (s) => s.replace(/node_modules\/@sveltia\/cms/g, "cdn.example.com"),
      token: "node_modules/@sveltia/cms"
    },
    {
      name: "G03: missing admin/ JS and CSS budgets in AGENTS.md",
      file: "AGENTS.md",
      mutate: (s) =>
        s.replace(
          "storefront assets, `admin/` JS and CSS budgets (`admin/*.js`, `admin/*.css`),",
          "storefront assets,"
        ),
      token: "admin/ JS and CSS budgets"
    },
    {
      name: "G04: missing wholesale.json and stale five CMS files in TEST_INFRA.md",
      file: "TEST_INFRA.md",
      mutate: (s) =>
        s
          .replace("of the six\nCMS-written data files", "of the five\nCMS-written data files")
          .replace("assets/data/wholesale.json", "assets/data/removed.json"),
      token: "assets/data/wholesale.json"
    },
    {
      name: "G06: stale 21 columns in workers/README.md",
      file: "workers/README.md",
      mutate: (s) => s.replace("22 columns total", "21 columns total"),
      token: "22 columns total"
    },
    {
      name: "G06: missing pickup_market in docs/STATE-LAYER.md",
      file: "docs/STATE-LAYER.md",
      mutate: (s) => s.replace(/pickup_market/g, "legacy_col"),
      token: "pickup_market"
    },
    {
      name: "G07: missing in_ prefix in workers/state/README.md",
      file: "workers/state/README.md",
      mutate: (s) => s.replace("(`in_`)", "(removed)"),
      token: "`in_`"
    },
    {
      name: "G08: missing convert_to_shipping in workers/README.md",
      file: "workers/README.md",
      mutate: (s) => s.replace("`convert_to_shipping`", "`legacy_req`"),
      token: "`convert_to_shipping`"
    },
    {
      name: "G08: missing reschedule_pickup in workers/state/README.md",
      file: "workers/state/README.md",
      mutate: (s) => s.replace("`reschedule_pickup`", "`legacy_req`"),
      token: "`reschedule_pickup`"
    },
    {
      name: "G09: missing 4-hour cooldown in workers/README.md",
      file: "workers/README.md",
      mutate: (s) => s.replace("4-hour cooldown", "no cooldown"),
      token: "4-hour cooldown"
    },
    {
      name: "G10: stale INSERT OR IGNORE in workers/state/README.md restock-signups.js",
      file: "workers/state/README.md",
      mutate: (s) =>
        s.replace(
          "`ON CONFLICT(product_id, variant, email) DO UPDATE` reactivates",
          "`INSERT OR IGNORE` deduplicates"
        ),
      token: "ON CONFLICT DO UPDATE"
    },
    {
      name: "G11: stale all four RESEND_API_KEY in workers/README.md",
      file: "workers/README.md",
      mutate: (s) =>
        s.replace(
          "| `RESEND_API_KEY` (secret)                                                                           | all six",
          "| `RESEND_API_KEY` (secret)                                                                           | all four"
        ),
      token: "all four"
    },
    {
      name: "G12-G18: stale delayed fulfillment wording in workers/README.md",
      file: "workers/README.md",
      mutate: (s) =>
        s.replace(
          "Dashboard saves send\nimmediately on save; manual Stripe Dashboard metadata edits send within the hour.",
          "Expect the customer's email within the hour of the save, not within seconds."
        ),
      token: "stale delayed-sweep"
    },
    {
      name: "G12-G18: missing immediate on-save fulfillment in docs/DEVELOPMENT.md",
      file: "docs/DEVELOPMENT.md",
      mutate: (s) => s.replace("immediately on save", "on the hourly sweep"),
      token: "docs/DEVELOPMENT.md"
    },
    {
      name: "G12-G18: missing ready_for_pickup in docs/SETUP-GUIDE.md",
      file: "docs/SETUP-GUIDE.md",
      mutate: (s) => s.replace("`ready_for_pickup`", "`legacy_status`"),
      token: "docs/SETUP-GUIDE.md"
    },
    {
      name: "G19: missing subscription_update in invoice.paid bullet of workers/README.md",
      file: "workers/README.md",
      mutate: (s) => s.replace("`subscription_update`", "`legacy_reason`"),
      token: "subscription_update"
    },
    {
      name: "G20: stale unset coupon ids above in workers/wrangler.toml",
      file: "workers/wrangler.toml",
      mutate: (s) =>
        s.replace(
          "# Unset is a defined state: the webhook logs once and books nothing, rather",
          "# Unset is a defined state: the webhook logs once and books nothing, exactly like the unset coupon ids above."
        ),
      token: "unset coupon ids above"
    }
  ];

  for (const tc of driftCases) {
    withTempDir((dir) => {
      seedBatch76Fixture(dir);
      const target = path.join(dir, tc.file);
      const orig = fs.readFileSync(target, "utf8");
      const mutated = tc.mutate(orig);
      assert.notStrictEqual(mutated, orig, `mutation must apply for ${tc.name}`);
      fs.writeFileSync(target, mutated, "utf8");
      const c = makeCollector();
      docParity.checkBatch76DocSyncParity(dir, c);
      assert.ok(
        c.fails.some((f) => f.includes(tc.token)),
        `${tc.name}: expected failure containing "${tc.token}", got: ${c.fails.join("; ")}`
      );
      assert.strictEqual(c.oks.length, 0, `${tc.name}: expected 0 oks`);
    });
  }

  // Vacuous-extraction guards
  const vacuousCases = [
    {
      file: ".github/workflows/test.yml",
      content: "jobs:\n  qa:\n",
      token: "Playwright container image"
    },
    {
      file: "scripts/a11y-check.js",
      content: "export default {};\n",
      token: "assertZoomableViewport"
    },
    {
      file: "scripts/perf-budget-check.js",
      content: "const x = 1;\n",
      token: "ADMIN_BUDGETS_GZ_KB"
    },
    {
      file: "scripts/claims-review.js",
      content: "const FILE_SOURCES = [];\n",
      token: "FILE_SOURCES"
    },
    {
      file: "workers/schema.sql",
      content: "CREATE TABLE empty (id TEXT);\n",
      token: "pickup_market"
    },
    {
      file: "workers/state/orders.js",
      content: "export function recordOrderRow() {}\n",
      token: "sessionId prefix"
    },
    {
      file: "workers/state/change-requests.js",
      content: "export const CHANGE_REQUEST_TYPES = [];\n",
      token: "CHANGE_REQUEST_TYPES"
    },
    {
      file: "workers/routes/restock.js",
      content: "export const x = 1;\n",
      token: "RESTOCK_WAVE_MULTIPLIER"
    },
    {
      file: "workers/state/restock-signups.js",
      content: "export function addRestockSignup() {}\n",
      token: "ON CONFLICT DO UPDATE"
    },
    {
      file: "workers/routes/pickup-reminders.js",
      content: "export function runPickupReminders() {}\n",
      token: "enablePickupReminders"
    },
    {
      file: "workers/routes/fulfillment.js",
      content: "export function handleFulfillOrder() {}\n",
      token: "mergeShipment"
    },
    {
      file: "workers/routes/stripe-webhook.js",
      content: "export function handleStripeWebhook() {}\n",
      token: "invoice.paid"
    },
    { file: "workers/wrangler.toml", content: 'name = "empty"\n', token: "UMAMI_WEBSITE_ID" }
  ];

  for (const vc of vacuousCases) {
    withTempDir((dir) => {
      seedBatch76Fixture(dir);
      writeRel(dir, vc.file, vc.content);
      const c = makeCollector();
      docParity.checkBatch76DocSyncParity(dir, c);
      assert.ok(
        c.fails.some((f) => f.includes(vc.token)),
        `vacuous ${vc.file}: expected failure containing "${vc.token}", got: ${c.fails.join("; ")}`
      );
      assert.strictEqual(c.oks.length, 0, `vacuous ${vc.file}: expected 0 oks`);
    });
  }
});

test("node scripts/qa-check.js --hygiene-only runs all 41 parity checks and exits 0", () => {
  const res = spawnSync(process.execPath, [QA_CHECK, "--hygiene-only"], {
    cwd: ROOT,
    encoding: "utf8"
  });
  assert.strictEqual(
    res.status,
    0,
    "expected exit 0, got " + res.status + "\n" + res.stdout + res.stderr
  );
  assert.ok(
    res.stdout.includes("Code-to-documentation contract parity"),
    "expected doc parity section in --hygiene-only output"
  );
  assert.strictEqual(liveChecks.length, 41, "expected 41 active parity checks in liveChecks");
  const missingGateNames = liveChecks
    .map(([name]) => name)
    .filter((name) => !res.stdout.includes(name));
  assert.deepStrictEqual(
    missingGateNames,
    [],
    "missing active parity gate name(s) in --hygiene-only stdout: " + missingGateNames.join(", ")
  );
});

console.log("\n" + "=".repeat(50));
console.log(`doc-parity.test.js: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
