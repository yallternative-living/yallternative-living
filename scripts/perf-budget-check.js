#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Performance, bundle-size, and Worker-bundling budget gate.
 *
 * Enforces explicit ceilings on minified + gzipped storefront and admin JS/CSS
 * payloads (matching scripts/minify-assets.js's transform), verifies that all
 * three Cloudflare Worker entrypoints (`workers/checkout.js`,
 * `site-worker/index.js`, and `cms-auth/sveltia-auth.js`) bundle cleanly with
 * esbuild within budget, and enforces `minify = true` across all three
 * `wrangler.toml` configs so syntax, bloat, or broken-import regressions fail
 * CI before merging.
 */

const fs = require("fs");
const path = require("path");
const util = require("util");
const zlib = require("zlib");
const esbuild = require("esbuild");
const { JS_OPTIONS } = require("./minify-assets.js");

const gzipAsync = util.promisify(zlib.gzip);

const ROOT = path.resolve(__dirname, "..");

// Strict budgets (gzipped bytes after esbuild minification).
// Set intentionally tight around current baselines so bloat triggers CI immediately.
const BUDGETS_GZ_KB = {
  "assets/css/styles.css": 13.0,
  "assets/js/storefront-utils.js": 4.1,
  "assets/js/modules/a11y-focus-live.js": 2.6,
  "assets/js/dispatch.js": 2.1,
  "assets/js/main.js": 18.5,
  "assets/js/cart.js": 16.5,
  "assets/js/telemetry.js": 4.2,
  "assets/js/content-data.js": 2.5,
  "assets/js/porch-light.js": 0.8,
  "assets/js/locales/en.js": 17.5,
  "assets/js/translator.js": 3.15
};

const CORE_INITIAL_JS_CSS_GZ_BUDGET_KB = 100;
const WORKER_BUNDLE_GZ_BUDGET_KB = 212;
const WORKER_BUDGETS_GZ_KB = {
  "workers/checkout.js": WORKER_BUNDLE_GZ_BUDGET_KB,
  "site-worker/index.js": 3,
  "cms-auth/sveltia-auth.js": 8
};

/* Loaded by one page, or only on demand: held to a ceiling of their own and
   left out of the core total, which is what EVERY page downloads. */
const PAGE_BUDGETS_GZ_KB = {
  "assets/css/card-gallery.css": 3.5,
  "assets/css/cart.css": 8.3,
  "assets/css/cart-subscribe.css": 1.5,
  "assets/css/compare.css": 2.4,
  "assets/css/compare-modal.css": 1.2,
  "assets/css/events.css": 3.3,
  "assets/css/gift-card.css": 2.6,
  "assets/css/global-search.css": 3.7,
  "assets/css/hero.css": 0.7,
  "assets/css/home.css": 0.9,
  "assets/css/home-discovery.css": 1.5,
  "assets/css/ingredients.css": 2.4,
  "assets/css/journal.css": 3,
  "assets/css/lightbox.css": 1.6,
  "assets/css/longform.css": 1.1,
  "assets/css/medical-note.css": 0.5,
  "assets/css/orders.css": 6.5,
  "assets/css/orders-panels.css": 3.2,
  "assets/css/orders-review-drawer.css": 2.0,
  "assets/css/orders-print.css": 0.8,
  "assets/css/pdp.css": 6.5,
  "assets/css/pdp-allergen.css": 1.0,
  "assets/css/pdp-alternatives.css": 1.2,
  "assets/css/pdp-bundles.css": 1.6,
  "assets/css/pdp-fit-help.css": 0.8,
  "assets/css/pdp-qa.css": 1.2,
  "assets/css/pdp-ritual.css": 1.6,
  "assets/css/pdp-size-chart.css": 0.8,
  "assets/css/pdp-sticky-bar.css": 1.5,
  "assets/css/pdp-subscribe.css": 1.0,
  "assets/css/policy.css": 0.5,
  "assets/css/print.css": 0.7,
  "assets/css/product-cards.css": 2.0,
  "assets/css/quiz.css": 3.0,
  "assets/css/recently-viewed.css": 1.2,
  "assets/css/restock-modal.css": 0.5,
  "assets/css/reviews.css": 3.0,
  "assets/css/safety.css": 3,
  "assets/css/shop.css": 6.9,
  "assets/css/sw-toast.css": 0.8,
  "assets/css/thank-you.css": 3.0,
  "assets/css/ugc.css": 1.3,
  "assets/css/welcome-modal.css": 1.2,
  "assets/css/welcome-pill.css": 0.9,
  "assets/css/wholesale.css": 2.5,
  "assets/css/wishlist-drawer.css": 2.0,
  "assets/js/buy-now.js": 3.5,
  "assets/js/cart-checkout.js": 4.8,
  "assets/js/cart-checkout-flow.js": 3.0,
  "assets/js/cart-promo.js": 3.0,
  "assets/js/cart-pickup.js": 2.0,
  "assets/js/cart-rewards.js": 3.2,
  "assets/js/checkout-utils.js": 1,
  "assets/js/cart-drawer.js": 17.0,
  "assets/js/cart-options.js": 3.5,
  "assets/js/cart-upsells.js": 2.6,
  "assets/js/cart-engine.js": 6.8,
  "assets/js/cart-ops.js": 2.9,
  "assets/js/cart-subscribe.js": 3.5,
  "assets/js/modules/a11y-drawer.js": 2.3,
  "assets/js/modules/a11y-forms.js": 1.3,
  "assets/js/modules/a11y-modal.js": 2.3,
  "assets/js/cart-milestones.js": 2.2,
  "assets/js/cart-saved.js": 2.3,
  "assets/js/cart-composite.js": 2.8,
  "assets/js/cart-attendees.js": 3,
  "assets/js/products-data.js": 20,
  "assets/js/products-details-data.js": 2.5,
  "assets/js/events-data.js": 3.5,
  "assets/js/event-time-utils.js": 2.1,
  "assets/js/events-past-data.js": 3.5,
  "assets/js/search-data.js": 22,
  "assets/js/webmcp-tools.js": 6,
  "assets/js/shop-tools.js": 5.1,
  "assets/js/shop-tools-bootstrap.js": 1.0,
  "assets/js/shop-quiz-bootstrap.js": 1.6,
  "assets/js/apothecary-quiz.js": 6.1,
  "assets/js/quiz-email.js": 2.0,
  "assets/js/quiz-helpers.js": 3.8,
  "assets/js/shared-cart.js": 2.8,
  "assets/js/order-status.js": 5.3,
  "assets/js/order-totals.js": 2.4,
  "assets/js/order-fulfillment.js": 5,
  "assets/js/orders.js": 16.8,
  "assets/js/orders-otp.js": 3.0,
  "assets/js/orders-loyalty.js": 4.2,
  "assets/js/orders-reorder.js": 3.7,
  "assets/js/orders-email-prefs.js": 2.5,
  "assets/js/orders-filters.js": 4.5,
  "assets/js/orders-subscriptions.js": 2.9,
  "assets/js/orders-subscriptions-actions.js": 2.6,
  "assets/js/orders-subscriptions-items.js": 3.2,
  "assets/js/orders-subscriptions-swap.js": 2.8,
  "assets/js/orders-subscription-addons.js": 4.1,
  "assets/js/orders-subscription-rewards.js": 3.2,
  "assets/js/orders-waitlists.js": 2.5,
  "assets/js/orders-gift-cards.js": 4.9,
  "assets/js/orders-gift-receipt.js": 4.5,
  "assets/js/orders-claim-drawer.js": 6.0,
  "assets/js/orders-review-drawer.js": 5.8,
  "assets/js/orders-change-request.js": 6.3,
  "assets/js/embedded-checkout.js": 2,
  "assets/js/express-checkout.js": 6.1,
  "assets/js/faq-filter.js": 2,
  "assets/js/ingredients-filter.js": 1.6,
  "assets/js/reviews-engine.js": 5.6,
  "assets/js/pdp-reviews-bootstrap.js": 0.8,
  "assets/js/review-form.js": 3.7,
  "assets/js/journal-engine.js": 4.3,
  "assets/js/product-compare.js": 4.6,
  "assets/js/product-compare-modal.js": 2.2,
  "assets/js/workshop-utils.js": 1,
  "assets/js/product-card-utils.js": 1.7,
  "assets/js/product-card-helpers.js": 4.3,
  "assets/js/allergen-profile.js": 3.0,
  "assets/js/product-card-grid.js": 8.5,
  "assets/js/bundle-card-utils.js": 2.2,
  "assets/js/loyalty-drawer.js": 3.7,
  "assets/js/event-helpers.js": 2.5,
  "assets/js/events-carousel.js": 2.4,
  "assets/js/events-market-alerts.js": 1.8,
  "assets/js/events-engine.js": 11.2,
  "assets/js/shop-filters.js": 10.4,
  "assets/js/shop-search-engine.js": 3.5,
  "assets/js/shop-search-ui.js": 2.0,
  "assets/js/pdp-engine.js": 7.5,
  "assets/js/pdp-sticky-bar.js": 2.2,
  "assets/js/pdp-ritual.js": 2.4,
  "assets/js/scent-alternatives.js": 3.2,
  "assets/js/pdp-qa.js": 2.6,
  "assets/js/pdp-subscribe.js": 2.2,
  "assets/js/global-search.js": 11.8,
  "assets/js/global-search-bootstrap.js": 2.5,
  "assets/js/medical-query-router.js": 2.0,
  "assets/js/restock-modal.js": 2.3,
  "assets/js/wishlist-core.js": 2.6,
  "assets/js/wishlist-drawer.js": 6.5,
  "assets/js/shop-bundles.js": 4.2,
  "assets/js/countdown-ticker.js": 2.8,
  "assets/js/ugc-feed.js": 2.6,
  "assets/js/lightbox.js": 2.7,
  "assets/js/contact-form.js": 2.4,
  "assets/js/mobile-nav.js": 3.0,
  "assets/js/newsletter-signup.js": 1.5,
  "assets/js/welcome-modal.js": 2.5,
  "assets/js/welcome-pill.js": 1.5,
  "assets/js/turnstile-loader.js": 2.4,
  "assets/js/translator-menu.js": 1.7,
  "assets/js/translator-engine.js": 4.5,
  "assets/js/locales-data.js": 1.9,
  "assets/js/locales/es.js": 60.0,
  "assets/js/locales/en-index.js": 64.0,
  "assets/js/thank-you.js": 12.0,
  "assets/js/gift-card.js": 7.0,
  "assets/js/promo-banner.js": 7.2,
  "assets/js/welcome.js": 3.0,
  "assets/js/browsing-extras.js": 3.8,
  "assets/js/safety.js": 3.0,
  "assets/js/markdown.js": 1.8,
  "assets/js/site-reviews-data.js": 4.0,
  "assets/js/quiz-data.js": 2.5,
  "assets/js/image-manifest.js": 1.5,
  "assets/js/social-feed-data.js": 1.0,
  "assets/js/journal-data.js": 2.0
};

/* Shipped in dist/admin/ and minified by scripts/minify-assets.js: held to
   tight per-file ceilings and left out of the storefront core total. */
const ADMIN_BUDGETS_GZ_KB = {
  "admin/admin.css": 10.5,
  "admin/help.css": 1.3,
  "admin/preview.css": 8.0,
  "admin/admin-session.js": 1.1,
  "admin/cms-labels.js": 29.5,
  "admin/cms-validation-rules.js": 28.0,
  "admin/copy-claims-rules.js": 4.8,
  "admin/fulfillment.js": 20.8,
  "admin/preview-templates.js": 32.0,
  "admin/search-query-policy.js": 2.2
};

const STOREFRONT_ASSET_ROOTS = [
  { dir: "assets/js", ext: ".js" },
  { dir: "assets/css", ext: ".css" },
  { dir: "admin", ext: ".js" },
  { dir: "admin", ext: ".css" }
];

function discoverStorefrontAssets(root = ROOT) {
  const discovered = [];

  function walk(absDir, ext) {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const full = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walk(full, ext);
      } else if (entry.isFile() && entry.name.endsWith(ext)) {
        discovered.push(path.relative(root, full).split(path.sep).join("/"));
      }
    }
  }

  for (const { dir, ext } of STOREFRONT_ASSET_ROOTS) {
    const absDir = path.join(root, dir);
    if (fs.existsSync(absDir)) {
      walk(absDir, ext);
    }
  }

  return discovered.sort();
}

function verifyAssetCoverage(
  root = ROOT,
  coreBudgets = BUDGETS_GZ_KB,
  pageBudgets = PAGE_BUDGETS_GZ_KB,
  adminBudgets = coreBudgets === BUDGETS_GZ_KB && pageBudgets === PAGE_BUDGETS_GZ_KB
    ? ADMIN_BUDGETS_GZ_KB
    : {}
) {
  const discovered = discoverStorefrontAssets(root);
  const discoveredSet = new Set(discovered);
  const coreKeys = Object.keys(coreBudgets);
  const pageKeys = Object.keys(pageBudgets);
  const adminKeys = Object.keys(adminBudgets);
  const allBudgeted = new Set();
  const duplicateSet = new Set();

  for (const rel of [...coreKeys, ...pageKeys, ...adminKeys]) {
    if (allBudgeted.has(rel)) {
      duplicateSet.add(rel);
    } else {
      allBudgeted.add(rel);
    }
  }

  const unbudgeted = discovered.filter((rel) => !allBudgeted.has(rel));
  const duplicates = [...duplicateSet].sort();
  const stale = [...allBudgeted].filter((rel) => !discoveredSet.has(rel)).sort();

  return {
    ok: unbudgeted.length === 0 && duplicates.length === 0 && stale.length === 0,
    discovered,
    unbudgeted,
    duplicates,
    stale
  };
}

async function measureAsset(rel, root = ROOT) {
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs)) {
    throw new Error(`Missing budgeted asset: ${rel}`);
  }
  const src = fs.readFileSync(abs, "utf8");
  const loader = rel.endsWith(".css") ? "css" : "js";
  const res = await esbuild.transform(
    src,
    loader === "js" ? JS_OPTIONS : { loader, minify: true, charset: "utf8" }
  );
  const minBytes = Buffer.byteLength(res.code, "utf8");
  const gzBytes = (await gzipAsync(res.code, { level: 9 })).length;
  return {
    rel,
    rawKb: Buffer.byteLength(src, "utf8") / 1024,
    minKb: minBytes / 1024,
    gzKb: gzBytes / 1024,
    warnings: res.warnings || []
  };
}

async function bundleWorkerEntry(rel, maxGzKb, root = ROOT) {
  const entry = path.join(root, rel);
  if (!fs.existsSync(entry)) {
    throw new Error(`Missing Worker entrypoint: ${rel}`);
  }
  const res = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    minify: true,
    write: false,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    mainFields: ["browser", "module", "main"],
    logLevel: "silent"
  });
  const out = res.outputFiles && res.outputFiles[0];
  if (!out || !out.contents || out.contents.length === 0) {
    throw new Error(`${rel} produced empty bundle`);
  }
  const gzKb = (await gzipAsync(out.contents, { level: 9 })).length / 1024;
  return { rel, rawKb: out.contents.length / 1024, gzKb, maxGzKb };
}

async function verifyWorkerBundlesCleanly(root = ROOT, targets = WORKER_BUDGETS_GZ_KB) {
  const entries = Object.entries(targets);
  return Promise.all(entries.map(([rel, maxGzKb]) => bundleWorkerEntry(rel, maxGzKb, root)));
}

function parseWranglerMinifySections(tomlText) {
  const sections = new Map();
  let currentSection = "";
  for (const rawLine of tomlText.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const headerMatch = line.match(/^\[\[?([^\]]+)\]\]?$/);
    if (headerMatch) {
      currentSection = headerMatch[1].trim();
      continue;
    }
    const minifyMatch = line.match(/^minify\s*=\s*(true|false)$/);
    if (minifyMatch) {
      sections.set(currentSection, minifyMatch[1] === "true");
    }
  }
  return sections;
}

function verifyWranglerMinification(root = ROOT) {
  const checks = [
    { rel: "wrangler.toml", requiredSections: ["", "env.staging"] },
    { rel: "workers/wrangler.toml", requiredSections: ["", "env.staging"] },
    { rel: "cms-auth/wrangler.toml", requiredSections: [""] }
  ];
  const results = [];
  for (const { rel, requiredSections } of checks) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) {
      results.push({ rel, ok: false, reason: `missing ${rel}` });
      continue;
    }
    const toml = fs.readFileSync(abs, "utf8");
    const sections = parseWranglerMinifySections(toml);
    const missing = requiredSections.filter((sec) => sections.get(sec) !== true);
    if (missing.length) {
      const labels = missing.map((sec) => (sec ? `[${sec}]` : "top-level")).join(", ");
      results.push({
        rel,
        ok: false,
        reason: `${rel} must set minify = true (${labels})`
      });
    } else {
      results.push({ rel, ok: true });
    }
  }
  return results;
}

async function main() {
  const failures = [];
  let coreGzTotal = 0;

  const coverage = verifyAssetCoverage();
  const staleSet = new Set(coverage.stale);

  const coreEntries = Object.entries(BUDGETS_GZ_KB).filter(([rel]) => !staleSet.has(rel));
  const pageEntries = Object.entries(PAGE_BUDGETS_GZ_KB).filter(([rel]) => !staleSet.has(rel));
  const adminEntries = Object.entries(ADMIN_BUDGETS_GZ_KB).filter(([rel]) => !staleSet.has(rel));

  const [coreResults, pageResults, adminResults, workerOutcome] = await Promise.all([
    Promise.all(coreEntries.map(([rel]) => measureAsset(rel))),
    Promise.all(pageEntries.map(([rel]) => measureAsset(rel))),
    Promise.all(adminEntries.map(([rel]) => measureAsset(rel))),
    verifyWorkerBundlesCleanly().then(
      (workers) => ({ ok: true, workers }),
      (err) => ({ ok: false, err })
    )
  ]);

  console.log("Performance & Bundle Budget Gate\n");
  for (let i = 0; i < coreEntries.length; i++) {
    const [rel, maxGzKb] = coreEntries[i];
    const m = coreResults[i];
    coreGzTotal += m.gzKb;
    const status = m.gzKb <= maxGzKb ? "PASS" : "FAIL";
    console.log(
      `  [${status}] ${rel.padEnd(28)} raw=${m.rawKb.toFixed(1)}KB min=${m.minKb.toFixed(1)}KB gz=${m.gzKb.toFixed(1)}KB (limit ${maxGzKb}KB)`
    );
    if (m.gzKb > maxGzKb) {
      failures.push(`${rel}: ${m.gzKb.toFixed(1)}KB gz exceeds ${maxGzKb}KB budget`);
    }
  }

  for (let i = 0; i < pageEntries.length; i++) {
    const [rel, maxGzKb] = pageEntries[i];
    const m = pageResults[i];
    const ok = m.gzKb <= maxGzKb;
    console.log(
      `  [${ok ? "PASS" : "FAIL"}] ${rel.padEnd(28)} gz=${m.gzKb.toFixed(1)}KB (limit ${maxGzKb}KB, not in the core total)`
    );
    if (!ok) failures.push(`${rel}: ${m.gzKb.toFixed(1)}KB gz exceeds ${maxGzKb}KB budget`);
  }

  for (let i = 0; i < adminEntries.length; i++) {
    const [rel, maxGzKb] = adminEntries[i];
    const m = adminResults[i];
    const ok = m.gzKb <= maxGzKb;
    console.log(
      `  [${ok ? "PASS" : "FAIL"}] ${rel.padEnd(28)} gz=${m.gzKb.toFixed(1)}KB (limit ${maxGzKb}KB, admin asset)`
    );
    if (!ok) failures.push(`${rel}: ${m.gzKb.toFixed(1)}KB gz exceeds ${maxGzKb}KB budget`);
  }

  const coverageStatus = coverage.ok ? "PASS" : "FAIL";
  console.log(
    `  [${coverageStatus}] ${"ASSET COVERAGE".padEnd(28)} ${coverage.discovered.length} shipped assets (unbudgeted=${coverage.unbudgeted.length}, duplicates=${coverage.duplicates.length}, stale=${coverage.stale.length})`
  );
  for (const rel of coverage.unbudgeted) {
    failures.push(
      `Unbudgeted asset: ${rel} (add to BUDGETS_GZ_KB, PAGE_BUDGETS_GZ_KB, or ADMIN_BUDGETS_GZ_KB)`
    );
  }
  for (const rel of coverage.duplicates) {
    failures.push(
      `Duplicate budget entry: ${rel} appears in more than one of BUDGETS_GZ_KB, PAGE_BUDGETS_GZ_KB, ADMIN_BUDGETS_GZ_KB`
    );
  }
  for (const rel of coverage.stale) {
    failures.push(`Stale budget entry: ${rel} does not exist on disk`);
  }

  const totalStatus = coreGzTotal <= CORE_INITIAL_JS_CSS_GZ_BUDGET_KB ? "PASS" : "FAIL";
  console.log(
    `  [${totalStatus}] ${"CORE TOTAL".padEnd(28)} gz=${coreGzTotal.toFixed(1)}KB (limit ${CORE_INITIAL_JS_CSS_GZ_BUDGET_KB}KB)`
  );
  if (coreGzTotal > CORE_INITIAL_JS_CSS_GZ_BUDGET_KB) {
    failures.push(
      `Core total ${coreGzTotal.toFixed(1)}KB gz exceeds ${CORE_INITIAL_JS_CSS_GZ_BUDGET_KB}KB budget`
    );
  }

  if (workerOutcome.ok) {
    // Cloudflare Workers Free tier limit is 3 MB gzipped (1 MB historically); keep minified bundles within tight per-Worker ceilings.
    for (const worker of workerOutcome.workers) {
      const wStatus = worker.gzKb <= worker.maxGzKb ? "PASS" : "FAIL";
      console.log(
        `  [${wStatus}] ${`${worker.rel} bundle`.padEnd(28)} raw=${worker.rawKb.toFixed(1)}KB gz=${worker.gzKb.toFixed(1)}KB (limit ${worker.maxGzKb}KB)`
      );
      if (worker.gzKb > worker.maxGzKb) {
        failures.push(
          `${worker.rel} bundle ${worker.gzKb.toFixed(1)}KB gz exceeds ${worker.maxGzKb}KB budget`
        );
      }
    }
  } else {
    const err = workerOutcome.err;
    failures.push(`Worker bundle check failed: ${err && err.message}`);
  }

  for (const cfg of verifyWranglerMinification()) {
    const status = cfg.ok ? "PASS" : "FAIL";
    console.log(`  [${status}] ${cfg.rel.padEnd(28)} ${cfg.ok ? "minify = true" : cfg.reason}`);
    if (!cfg.ok) {
      failures.push(cfg.reason);
    }
  }

  if (failures.length) {
    console.error("\nPerformance budget failures:");
    failures.forEach((f) => console.error("  - " + f));
    process.exit(1);
  }
  console.log("\nAll performance and Worker bundle budgets passed.");
}

module.exports = {
  BUDGETS_GZ_KB,
  PAGE_BUDGETS_GZ_KB,
  ADMIN_BUDGETS_GZ_KB,
  WORKER_BUNDLE_GZ_BUDGET_KB,
  WORKER_BUDGETS_GZ_KB,
  discoverStorefrontAssets,
  measureAsset,
  verifyAssetCoverage,
  verifyWorkerBundlesCleanly,
  verifyWranglerMinification
};

if (require.main === module) {
  main().catch((err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  });
}
