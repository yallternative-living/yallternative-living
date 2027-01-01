#!/usr/bin/env node
"use strict";

/**
 * @fileoverview High-Speed CI Smoke Test Suite (<3s) for Y'allternative Living.
 *
 * Executes 4 critical sanity stages:
 *   Stage 1: Site Data Compilation (scripts/build-site-data.js)
 *   Stage 2: Pure Cart Math Engine (assets/js/cart.js)
 *   Stage 3: Cloudflare Worker Checkout Logic (workers/checkout.js)
 *   Stage 4: High-Speed In-Process Static QA Assertions (JSON-LD, CSP, links, images, VM syntax)
 *
 * Performance SLA: 3000ms budget (target ~500ms), REPORTED here and gated on
 * the fastest of ten runs in test-challenger2-m3-m4-adversarial.browser.test.js
 * -- a single wall-clock reading measures the machine (scripts/lib/perf-budget.js).
 * Exits with code 0 on success, code 1 on failure with clear stage diagnostic logs.
 *
 * Usage:
 *   node scripts/smoke-test.js   (or: npm run test:smoke)
 */

const fs = require("fs");
const Module = require("module");
const path = require("path");
const url = require("url");
const vm = require("vm");
const { execSync, spawn } = require("child_process");
const { TOP_PAGES } = require("./lib/site-metadata.js");
const { emitWorkflowError, extractMentionedPages } = require("./lib/gh-annotations.js");

const ROOT = path.join(__dirname, "..");
const TOTAL_START_TIME = Date.now();
const PERFORMANCE_BUDGET_MS = 3000;

let totalPassed = 0;
let totalFailed = 0;
const failures = [];

function pass(label) {
  totalPassed++;
  console.log(`  ✓ ${label}`);
}

function fail(label, error) {
  totalFailed++;
  const msg = error ? `${label} -- ${error}` : label;
  failures.push(msg);
  console.error(`  ✗ ${msg}`);
}

function section(title) {
  console.log(`\n=== ${title} ===`);
}

(async () => {
  console.log("Starting Y'allternative Living High-Speed Smoke Test Suite...");

  // =========================================================================
  // STAGE 1: Site Data Build & Compiler
  // =========================================================================
  section("STAGE 1: Site Data Build & Compiler");
  const stage1Start = Date.now();
  try {
    execSync(`"${process.execPath}" "${path.join(__dirname, "build-site-data.js")}"`, {
      cwd: ROOT,
      stdio: "pipe"
    });
    pass("build-site-data.js compiled data objects and generated static pages");

    // Verify critical derived files exist and are non-empty
    const derivedFiles = [
      "assets/js/products-data.js",
      "assets/js/products-details-data.js",
      "assets/js/events-data.js",
      "assets/js/events-past-data.js",
      "assets/js/content-data.js",
      "assets/js/quiz-data.js",
      "assets/js/site-reviews-data.js",
      "assets/js/journal-data.js",
      "assets/js/social-feed-data.js",
      "assets/js/locales-data.js",
      "assets/js/search-data.js"
    ];
    let allDerivedExist = true;
    for (const df of derivedFiles) {
      const p = path.join(ROOT, df);
      if (!fs.existsSync(p) || fs.statSync(p).size === 0) {
        fail(`Derived file missing or empty: ${df}`);
        allDerivedExist = false;
      }
    }
    if (allDerivedExist) {
      pass(`Verified all ${derivedFiles.length} derived JavaScript data files on disk`);
    }
  } catch (err) {
    fail(
      "Stage 1 build-site-data execution failed",
      err.stderr ? err.stderr.toString() : err.message
    );
  }
  const stage1Duration = Date.now() - stage1Start;
  console.log(`Stage 1 finished in ${stage1Duration}ms`);

  // =========================================================================
  // STAGE 2: Pure Cart Math Engine
  // =========================================================================
  section("STAGE 2: Pure Cart Math Engine");
  const stage2Start = Date.now();
  try {
    global.window = global.window || {};
    const cart = require(path.join(ROOT, "assets/js/cart.js"));

    // 1. Variant price deltas
    if (
      cart.deltaForLabel("S[+0.00]|M[+0.00]|L[+2.00]", "L") === 2 &&
      cart.deltaForLabel("Small[-1.50]|Large[+0.00]", "Small") === -1.5 &&
      cart.deltaForLabel("S[+0.00]|M[+0.00]", "XL") === 0 &&
      cart.deltaForLabel("", "M") === 0
    ) {
      pass("deltaForLabel parses positive, negative, and missing variant deltas correctly");
    } else {
      fail("deltaForLabel failed variant parsing");
    }

    // 2. Quantity clamping
    if (
      cart.clampQty(0) === 1 &&
      cart.clampQty(5) === 5 &&
      cart.clampQty(999) === 99 &&
      cart.clampQty("abc") === 1 &&
      cart.clampQty(8, 3) === 3 &&
      cart.clampQty(999, 500) === 99
    ) {
      pass(
        "clampQty enforces floor (1), ceiling (99), non-numeric fallback, and per-product stock caps"
      );
    } else {
      fail("clampQty quantity bounds check failed");
    }

    // 3. Unit pricing
    if (
      cart.unitPrice({ price: 25, variantDelta: 2 }) === 27 &&
      cart.unitPrice({ price: 10, variantDelta: -50 }) === 0
    ) {
      pass("unitPrice computes base + delta and clamps negative totals at $0 floor");
    } else {
      fail("unitPrice calculation failed");
    }

    // 4. Line keys
    if (
      cart.lineKey({ id: "tank-top", variantLabel: "M" }) === "tank-top|M" &&
      cart.lineKey({ id: "salve" }) === "salve|" &&
      cart.lineKey({
        id: "yallternative-gift-card",
        lineId: "card_123",
        variantLabel: "Preset $25"
      }) === "yallternative-gift-card|card_123" &&
      cart.lineKey({ id: "custom-box", boxProductIds: ["salve-1", "salve-2"] }) ===
        "custom-box|salve-1,salve-2"
    ) {
      pass(
        "lineKey correctly differentiates standard products, variants, gift cards, and custom boxes"
      );
    } else {
      fail("lineKey differentiation failed");
    }

    // 5. Item list merging & stock cap enforcement
    let list = [];
    list = cart.addToList(list, { id: "tank", variantLabel: "M", qty: 1 });
    list = cart.addToList(list, { id: "tank", variantLabel: "M", qty: 2 });
    list = cart.addToList(list, { id: "tank", variantLabel: "L", qty: 1 });
    list = cart.addToList(list, { id: "capped-item", qty: 2, maxQty: 3 });
    list = cart.addToList(list, { id: "capped-item", qty: 5, maxQty: 3 });

    if (
      list.length === 3 &&
      list.find((i) => i.id === "tank" && i.variantLabel === "M").qty === 3 &&
      list.find((i) => i.id === "tank" && i.variantLabel === "L").qty === 1 &&
      list.find((i) => i.id === "capped-item").qty === 3
    ) {
      pass(
        "addToList merges identical lines, keeps variants distinct, and respects maxQty stock limits"
      );
    } else {
      fail("addToList merging logic failed");
    }

    // 6. Subtotal and total count
    const sampleItems = [
      { id: "a", price: 25, variantDelta: 0, qty: 2 },
      { id: "b", price: 10, variantDelta: 2, qty: 1 }
    ];
    if (cart.subtotal(sampleItems) === 62 && cart.totalCount(sampleItems) === 3) {
      pass("subtotal and totalCount calculate accurate cart totals");
    } else {
      fail("subtotal / totalCount calculation failed");
    }

    // 7. Checkout payload generation (no client price leakage)
    const payload = cart.toCheckoutPayload([
      { id: "tank", variantLabel: "M", price: 25, variantDelta: 0, qty: 2 },
      { id: "salve", variantLabel: "", price: 16, qty: 1 }
    ]);
    if (
      payload &&
      Array.isArray(payload.items) &&
      payload.items.length === 2 &&
      payload.items[0].id === "tank" &&
      payload.items[0].qty === 2 &&
      payload.items[0].variant === "M" &&
      payload.items[0].price === undefined &&
      payload.items[1].id === "salve" &&
      payload.items[1].price === undefined
    ) {
      pass("toCheckoutPayload emits clean identifiers and never leaks client-side prices");
    } else {
      fail("toCheckoutPayload format or price leakage check failed");
    }

    // 8. Share cart serialization & round-trip decoding
    const testCatalog = {
      products: [
        {
          id: "lavender-soak",
          price: 18.0,
          stock: 10
        },
        {
          id: "frankincense-salve",
          price: 19.99,
          stock: 10,
          variants: {
            name: "Size",
            options: [{ name: "2oz", priceDelta: 0 }]
          }
        }
      ]
    };

    if (
      typeof cart.generateShareCartUrl === "function" &&
      typeof cart.parseSharedCartParam === "function"
    ) {
      const shareUrl = cart.generateShareCartUrl([
        { id: "lavender-soak", qty: 2 },
        { id: "frankincense-salve", qty: 1, variantLabel: "2oz" }
      ]);
      const paramMatch = shareUrl.match(/[?&]cart=([^&]+)/);
      const cartQuery = paramMatch ? decodeURIComponent(paramMatch[1]) : "";
      const parsed = cart.parseSharedCartParam(cartQuery, testCatalog);

      if (
        parsed.length === 2 &&
        parsed[0].id === "lavender-soak" &&
        parsed[0].qty === 2 &&
        parsed[1].id === "frankincense-salve" &&
        parsed[1].variantLabel === "2oz"
      ) {
        pass(
          "generateShareCartUrl and parseSharedCartParam execute lossless round-trip serialization"
        );
      } else {
        fail("Share cart round-trip serialization failed");
      }
    }

    // 9. Alt-Points redemption requires a signed session/points token (audit C-1):
    // the legacy cart.redeemPoints helper must stay gone, and calling
    // redeemLoyaltyPoints without auth must reject without touching the network.
    if (typeof cart.redeemPoints === "function") {
      fail("cart.redeemPoints still exists -- legacy client-side minting must stay removed");
    } else if (typeof cart.redeemLoyaltyPoints !== "function") {
      fail("cart.redeemLoyaltyPoints is missing");
    } else {
      let rejectedUnauth = false;
      const fetchBefore = global.fetch;
      let fetched = false;
      global.fetch = async () => {
        fetched = true;
        return { ok: true, json: async () => ({}) };
      };
      try {
        await cart.redeemLoyaltyPoints();
      } catch (e) {
        rejectedUnauth = /orders link|redeem/i.test(String(e && e.message));
      } finally {
        global.fetch = fetchBefore;
      }
      if (rejectedUnauth && !fetched) {
        pass("Alt-Points redemption rejects unauthenticated callers without touching the network");
      } else {
        fail(
          "Alt-Points redemption did not guard unauthenticated callers",
          `rejectedUnauth=${rejectedUnauth} networkCalled=${fetched}`
        );
      }
    }
  } catch (err) {
    fail("Stage 2 Cart math execution threw exception", err.stack || err.message);
  }
  const stage2Duration = Date.now() - stage2Start;
  console.log(`Stage 2 finished in ${stage2Duration}ms`);

  // =========================================================================
  // STAGE 3: Cloudflare Worker Checkout Logic
  // =========================================================================
  section("STAGE 3: Cloudflare Worker Checkout Logic");
  const stage3Start = Date.now();
  const loadedEsmInStage3 = new Set();
  try {
    const checkoutPath = path.resolve(ROOT, "workers/checkout.js");
    const checkoutInternalsPath = path.resolve(ROOT, "workers/checkout-internals.js");
    const pendingStage3Esm = new Set();
    const esmHook =
      typeof Module.registerHooks === "function"
        ? Module.registerHooks({
            load(specifierUrl, context, nextLoad) {
              const result = nextLoad(specifierUrl, context);
              if (typeof specifierUrl === "string" && specifierUrl.startsWith("file://")) {
                pendingStage3Esm.add(path.resolve(url.fileURLToPath(specifierUrl)));
              }
              return result;
            }
          })
        : null;
    let workerModule;
    let checkoutInternals;
    try {
      workerModule = require(checkoutPath);
      loadedEsmInStage3.add(checkoutPath);
      checkoutInternals = require(checkoutInternalsPath);
      loadedEsmInStage3.add(checkoutInternalsPath);
      for (const filePath of pendingStage3Esm) {
        loadedEsmInStage3.add(filePath);
      }
    } finally {
      if (esmHook && typeof esmHook.deregister === "function") {
        esmHook.deregister();
      }
    }
    const worker = workerModule.default || workerModule;

    // 1. Exported helpers verification
    if (
      typeof checkoutInternals.resolveUnitAmountCents === "function" &&
      typeof checkoutInternals.resolveGiftCardAmountCents === "function" &&
      typeof checkoutInternals.resolveFreeShippingThresholdCents === "function" &&
      typeof checkoutInternals.resolveCustomBoxCents === "function"
    ) {
      pass("workers/checkout-internals.js exports pure price and threshold resolver functions");
    } else {
      fail("workers/checkout-internals.js missing required resolver export functions");
    }

    // 2. Gift card bounds enforcement ($10 - $500): outside the range, or
    //    not a preset at all, is NOT purchasable (null) -- never clamped to a
    //    price nobody chose (2026-09-09 audit).
    const gc10 = checkoutInternals.resolveGiftCardAmountCents("Preset $10");
    const gc25 = checkoutInternals.resolveGiftCardAmountCents("Preset $25");
    const gc500 = checkoutInternals.resolveGiftCardAmountCents("Preset $500");
    const gcTooLow = checkoutInternals.resolveGiftCardAmountCents("Preset $5");
    const gcTooHigh = checkoutInternals.resolveGiftCardAmountCents("Preset $9999");
    const gcGarbage = checkoutInternals.resolveGiftCardAmountCents("twenty dollars");
    if (
      gc10 === 1000 &&
      gc25 === 2500 &&
      gc500 === 50000 &&
      gcTooLow === null &&
      gcTooHigh === null &&
      gcGarbage === null
    ) {
      pass(
        "resolveGiftCardAmountCents parses dollar amounts and refuses anything outside $10–$500"
      );
    } else {
      fail("resolveGiftCardAmountCents bounds enforcement failed");
    }

    // 3. Simulated Checkout Session Execution
    // A market on the (mocked) calendar, in the shape workers/checkout.js's
    // resolvePickupAddress() reads: name, dateLabel, location ending ", XX",
    // and a 5-digit zip.
    const mockPickupEvent = {
      id: "smoke-test-market",
      name: "Smoke Test Market",
      date: "2099-01-01",
      dateLabel: "January 1, 2099",
      location: "Landrum, SC",
      zip: "29356"
    };

    const mockCatalog = {
      products: [
        { id: "lavender-soak", name: "Lavender Soak", price: 18.0, category: "soaks" },
        {
          id: "frankincense-salve",
          name: "Frankincense Salve",
          price: 19.99,
          category: "salves",
          variants: { name: "Size", options: [{ name: "2oz", priceDelta: 0 }] }
        },
        {
          id: "yallternative-gift-card",
          name: "Digital Gift Card",
          price: 25.0,
          variants: { name: "Amount", options: [{ name: "Preset $25", priceDelta: 0 }] }
        }
      ],
      shop: { freeShippingThreshold: 40 }
    };

    const mockEnv = {
      STRIPE_SECRET_KEY: "sk_test_mock_smoke_12345",
      SITE_ORIGIN: "https://yallternativeliving.com"
    };

    const mockCtx = { waitUntil: () => {} };

    async function executeCheckout(body, mockStripeResponses = {}) {
      let capturedSessionParams = null;
      let capturedCouponParams = null;
      const originalFetch = global.fetch;

      global.fetch = async (url, opts) => {
        const u = String(url);
        if (u.includes("products.json")) {
          return {
            ok: true,
            clone: () => ({ body: null }),
            json: async () => mockCatalog
          };
        }
        if (u.includes("events.json")) {
          // The Worker validates a pick-up label against the live market
          // calendar (audit H-2): an invented label must not zero shipping.
          return {
            ok: true,
            clone: () => ({ body: null }),
            json: async () => ({ upcoming: [mockPickupEvent], past: [] })
          };
        }
        if (u.includes("api.stripe.com/v1/promotion_codes")) {
          if (mockStripeResponses.promoCode) {
            return { ok: true, json: async () => mockStripeResponses.promoCode };
          }
          return { ok: false, status: 404, json: async () => ({ error: "Not found" }) };
        }
        if (u.includes("api.stripe.com/v1/coupons")) {
          capturedCouponParams = new URLSearchParams(opts.body);
          return { ok: true, json: async () => ({ id: "coupon_smoke_test" }) };
        }
        if (u.includes("api.stripe.com/v1/checkout/sessions")) {
          capturedSessionParams = new URLSearchParams(opts.body);
          return {
            ok: true,
            json: async () => ({
              id: "cs_test_smoke_session",
              url: "https://checkout.stripe.com/pay/cs_test_smoke_session"
            })
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      };

      try {
        const req = new Request("https://yallternativeliving.com/api/checkout", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://yallternativeliving.com"
          },
          body: JSON.stringify(body)
        });
        const res = await worker.fetch(req, mockEnv, mockCtx);
        const data = await res.json();
        return {
          status: res.status,
          data: data,
          sessionParams: capturedSessionParams,
          couponParams: capturedCouponParams
        };
      } finally {
        global.fetch = originalFetch;
      }
    }

    // Standard session test
    const standardRes = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }]
    });

    if (standardRes.status === 200 && standardRes.data && standardRes.data.url) {
      pass("worker.fetch creates valid Stripe Checkout session url");
    } else {
      fail("worker.fetch standard checkout failed");
    }

    if (standardRes.sessionParams && standardRes.sessionParams.get("mode") === "payment") {
      pass("Stripe session configures payment mode and currency");
    } else {
      fail("Stripe session mode is not 'payment'");
    }

    // Gift order metadata test
    const giftRes = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      is_gift_order: true,
      gift_message: "Enjoy your herbal gift!"
    });
    if (
      giftRes.sessionParams &&
      giftRes.sessionParams.get("metadata[is_gift_order]") === "true" &&
      giftRes.sessionParams.get("metadata[gift_message]") === "Enjoy your herbal gift!"
    ) {
      pass("Stripe session metadata captures is_gift_order and sanitized gift_message");
    } else {
      fail("Gift order metadata missing in Stripe session");
    }

    // Pickup market order test: a label that is on the market calendar is
    // honoured (metadata set, no shipping line at all); an invented label is
    // rejected (no metadata, shipping charged). Both halves must hold -- the
    // second is what stops "pickup_market: x" from buying free shipping.
    const pickupLabel = checkoutInternals.pickupLabelFor(mockPickupEvent);
    const pickupRes = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      pickup_market: pickupLabel
    });
    const pickupHonoured =
      pickupRes.sessionParams &&
      pickupRes.sessionParams.get("metadata[pickup_market]") === pickupLabel &&
      !Array.from(pickupRes.sessionParams.keys()).some((k) => k.startsWith("shipping_options["));
    const forgedRes = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      pickup_market: "Landrum SC Farmers Market"
    });
    const forgedRejected =
      forgedRes.status === 409 &&
      forgedRes.data &&
      forgedRes.data.errorCode === "pickup_market_unavailable" &&
      forgedRes.data.reason === "unknown_market" &&
      !forgedRes.sessionParams;
    if (pickupHonoured && forgedRejected) {
      pass("Calendar pick-up label suppresses shipping; a forged label returns HTTP 409");
    } else {
      fail(
        "Pickup market validation mismatch",
        `honoured=${Boolean(pickupHonoured)} forgedRejected=${Boolean(forgedRejected)} status=${forgedRes.status}`
      );
    }
  } catch (err) {
    fail("Stage 3 Worker checkout execution threw exception", err.stack || err.message);
  }
  const stage3Duration = Date.now() - stage3Start;
  console.log(`Stage 3 finished in ${stage3Duration}ms`);

  // =========================================================================
  // STAGE 4: High-Speed In-Process Static QA Assertions
  // =========================================================================
  section("STAGE 4: High-Speed In-Process Static QA Assertions");
  const stage4Start = Date.now();
  try {
    // 1. Fast In-Process JS Syntax Verification (V8 VM Script for CJS, fallback to node --check for ESM)
    const jsDirs = ["assets/js", "workers", "scripts", "cms-auth", "site-worker", "admin"];
    const collectJsFiles = (dirPath, out = []) => {
      if (!fs.existsSync(dirPath)) return out;
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
        const fullPath = path.join(dirPath, entry.name);
        if (entry.isDirectory()) {
          collectJsFiles(fullPath, out);
        } else if (entry.isFile() && entry.name.endsWith(".js")) {
          out.push(fullPath);
        }
      }
      return out;
    };
    const jsFiles = [];
    for (const dir of jsDirs) {
      collectJsFiles(path.join(ROOT, dir), jsFiles);
    }
    const swFilePath = path.join(ROOT, "sw.js");
    if (fs.existsSync(swFilePath)) {
      jsFiles.push(swFilePath);
    }
    let syntaxCheckedCount = 0;
    const unimportedEsmFiles = [];
    jsFiles.forEach((filePath) => {
      if (loadedEsmInStage3.has(path.resolve(filePath))) {
        syntaxCheckedCount++;
        return;
      }
      const relPath = path.relative(ROOT, filePath).split(path.sep).join("/");
      const code = fs.readFileSync(filePath, "utf8");
      try {
        new vm.Script(code, { filename: relPath });
        syntaxCheckedCount++;
      } catch (e) {
        if (
          e.message.includes("Unexpected token 'export'") ||
          e.message.includes("Unexpected token 'import'") ||
          e.message.includes("Cannot use import statement outside a module")
        ) {
          unimportedEsmFiles.push({ relPath, code });
        } else {
          fail(`JavaScript syntax error in ${relPath}`, e.message);
        }
      }
    });
    if (unimportedEsmFiles.length > 0) {
      await Promise.all(
        unimportedEsmFiles.map(
          ({ relPath, code }) =>
            new Promise((resolve) => {
              const child = spawn(process.execPath, ["--check", "--input-type=module"], {
                stdio: ["pipe", "pipe", "pipe"]
              });
              let stderr = "";
              child.stderr.setEncoding("utf8");
              child.stderr.on("data", (chunk) => {
                stderr += chunk;
              });
              child.on("error", (nodeErr) => {
                fail(`JavaScript syntax error in ${relPath}`, nodeErr.message);
                resolve();
              });
              child.on("close", (exitCode) => {
                if (exitCode === 0) {
                  syntaxCheckedCount++;
                } else {
                  fail(
                    `JavaScript syntax error in ${relPath}`,
                    stderr.trim() || `node --check exited with code ${exitCode}`
                  );
                }
                resolve();
              });
              child.stdin.end(code);
            })
        )
      );
    }
    pass(`In-process V8 syntax verification passed for ${syntaxCheckedCount} JavaScript files`);

    // 2. Canonical Source Data JSON parsing & schema keys
    const canonicalFiles = [
      { file: "assets/data/products.json", keys: ["products"] },
      { file: "assets/data/events.json", keys: ["upcoming", "past"] },
      { file: "assets/data/site-reviews.json", keys: ["reviews"] },
      { file: "assets/data/content.json", keys: ["site", "home", "about", "contact", "shop"] },
      { file: "assets/data/quiz.json", keys: ["questions"] },
      { file: "assets/data/social-feed.json", keys: ["posts"] },
      {
        file: "assets/data/wholesale.json",
        keys: ["marginTiers", "featuredProducts", "shippingTerms", "wholesaleEmail"]
      }
    ];
    let jsonParsedCount = 0;
    canonicalFiles.forEach((spec) => {
      const full = path.join(ROOT, spec.file);
      if (!fs.existsSync(full)) {
        fail(`Canonical JSON missing: ${spec.file}`);
        return;
      }
      try {
        const parsed = JSON.parse(fs.readFileSync(full, "utf8"));
        const missing = spec.keys.filter((k) => !(k in parsed));
        if (missing.length > 0) {
          fail(`${spec.file} missing expected root key(s)`, missing.join(", "));
        } else {
          jsonParsedCount++;
        }
      } catch (e) {
        fail(`${spec.file} is invalid JSON`, e.message);
      }
    });
    pass(`Validated ${jsonParsedCount}/${canonicalFiles.length} canonical source JSON data files`);

    // 3. JSON-LD structured data validation across all routes
    let jsonLdBlockCount = 0;
    const allHtmlPages = [...TOP_PAGES];

    // Generated pages: products/<id>.html and journal/<slug>.html.
    ["products", "journal"].forEach((sub) => {
      const dir = path.join(ROOT, sub);
      if (!fs.existsSync(dir)) return;
      fs.readdirSync(dir)
        .filter((f) => f.endsWith(".html"))
        .forEach((f) => allHtmlPages.push(path.join(sub, f)));
    });

    allHtmlPages.forEach((relPage) => {
      const fullPath = path.join(ROOT, relPage);
      if (!fs.existsSync(fullPath)) return;
      const html = fs.readFileSync(fullPath, "utf8");
      const blocks = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g) || [];
      blocks.forEach((block) => {
        jsonLdBlockCount++;
        const rawJson = block.replace(/^<script[^>]*>/, "").replace(/<\/script>$/, "");
        try {
          JSON.parse(rawJson);
        } catch (e) {
          fail(`JSON-LD parse error in ${relPage}`, e.message);
        }
      });
    });
    if (jsonLdBlockCount > 0) {
      pass(
        `Validated ${jsonLdBlockCount} JSON-LD structured data blocks across ${allHtmlPages.length} routes`
      );
    } else {
      fail("No JSON-LD structured data blocks found in HTML files");
    }

    // 4. Security headers, redirects, and Cloudflare Workers Static Assets config
    const headersContent = fs.readFileSync(path.join(ROOT, "_headers"), "utf8");
    const redirectsContent = fs.readFileSync(path.join(ROOT, "_redirects"), "utf8");
    const wranglerContent = fs.readFileSync(path.join(ROOT, "wrangler.toml"), "utf8");

    const mainCspMatch = headersContent.match(
      /\/\*\s*\n(?:[ \t]+[^\n]*\n)*?[ \t]+Content-Security-Policy:\s*([^\r\n]+)/
    );
    const adminCspMatch = headersContent.match(
      /\/admin\/\*\s*\n(?:[ \t]+[^\n]*\n)*?[ \t]+Content-Security-Policy:\s*([^\r\n]+)/
    );

    if (mainCspMatch && mainCspMatch[1].trim() && adminCspMatch && adminCspMatch[1].trim()) {
      pass("_headers declares both main-site and /admin/* Content-Security-Policy");
    } else {
      fail("_headers is missing main-site or /admin/* Content-Security-Policy");
    }

    if (
      /^\/safety\s+\/safety\.html\s+200$/m.test(redirectsContent) &&
      /^\/index\.html\s+\/\s+301$/m.test(redirectsContent)
    ) {
      pass("_redirects contains /safety rewrite and /index.html -> / 301");
    } else {
      fail("_redirects is missing /safety rewrite or /index.html -> / 301");
    }

    if (
      /^\s*html_handling\s*=\s*"none"/m.test(wranglerContent) &&
      /^\s*directory\s*=\s*"\.\/dist"/m.test(wranglerContent)
    ) {
      pass('wrangler.toml configures html_handling = "none" and directory = "./dist"');
    } else {
      fail('wrangler.toml is missing html_handling = "none" or directory = "./dist"');
    }

    // 5. Service Worker (sw.js) cache asset validation
    const swPath = path.join(ROOT, "sw.js");
    if (fs.existsSync(swPath)) {
      const swText = fs.readFileSync(swPath, "utf8");
      const matchAssets = swText.match(/const\s+ASSETS_TO_CACHE\s*=\s*\[([\s\S]*?)\];/);
      if (matchAssets) {
        /* Strip comments first, the way scripts/qa-check.js does: the array is
           annotated, and an apostrophe in a comment would otherwise parse as
           the start of a quoted entry and turn the block into nonsense paths --
           a red gate for a correct precache list. */
        const assetsBody = matchAssets[1]
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/\/\/[^\n]*/g, "");
        const rawAssets = assetsBody.match(/'([^']+)'/g) || [];
        let missingSwAssets = 0;
        rawAssets.forEach((quoted) => {
          let assetPath = quoted.slice(1, -1);
          if (assetPath === "/") assetPath = "/index.html";
          const clean = assetPath.replace(/^\/+/, "").split("?")[0];
          const full = path.join(ROOT, clean);
          if (!fs.existsSync(full)) {
            missingSwAssets++;
            fail(`sw.js cached asset missing on disk: ${assetPath}`);
          }
        });
        if (missingSwAssets === 0 && rawAssets.length > 0) {
          pass(
            `Verified all ${rawAssets.length} sw.js offline cache asset paths resolve to files on disk`
          );
        }
      } else {
        fail("sw.js ASSETS_TO_CACHE array not found");
      }
    } else {
      fail("sw.js service worker file missing");
    }

    // 6. Responsive Image Manifest AVIF + WebP coverage
    const manifestPath = path.join(ROOT, "assets/js/image-manifest.js");
    if (fs.existsSync(manifestPath)) {
      global.window = {};
      try {
        delete require.cache[require.resolve(manifestPath)];
      } catch {
        /* ignore */
      }
      require(manifestPath);
      const manifest = global.window.YL_IMAGES || {};
      const manifestKeys = Object.keys(manifest);
      if (!manifestKeys.length) {
        fail("image-manifest.js", "no entries found");
      } else {
        const incomplete = manifestKeys.filter((k) => {
          const v = manifest[k].variants;
          return !v || !v.avif || !v.avif.length || !v.webp || !v.webp.length;
        });
        if (incomplete.length === 0) {
          pass(
            `Verified responsive AVIF and WebP coverage for all ${manifestKeys.length} images in image-manifest.js`
          );
        } else {
          incomplete.forEach((k) => fail("image-manifest.js incomplete variants", k));
        }
      }
    } else {
      fail("assets/js/image-manifest.js missing");
    }

    // 7. HTML Container Tag Balance check
    const containerTags = [
      "div",
      "section",
      "main",
      "header",
      "footer",
      "nav",
      "article",
      "aside",
      "dialog"
    ];
    let pagesBalanced = true;
    TOP_PAGES.forEach((page) => {
      const p = path.join(ROOT, page);
      if (!fs.existsSync(p)) return;
      const content = fs.readFileSync(p, "utf8");
      containerTags.forEach((tag) => {
        const opens = (content.match(new RegExp(`<${tag}(\\s+[^>]*)?>`, "gi")) || []).length;
        const closes = (content.match(new RegExp(`</${tag}>`, "gi")) || []).length;
        if (opens !== closes) {
          pagesBalanced = false;
          fail(`${page} has unbalanced <${tag}> tags (opened ${opens}, closed ${closes})`);
        }
      });
    });
    if (pagesBalanced) {
      pass(`HTML container tag balance verified across all ${TOP_PAGES.length} top-level pages`);
    }

    // 8. Zero System Emojis in UI controls & Search Modal (100% Monoline SVGs)
    const emojiRegex =
      /[\u{1F300}-\u{1F64F}\u{1F680}-\u{1F6FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F900}-\u{1F9FF}\u{1FA70}-\u{1FAFF}]/u;
    let emojiFailures = 0;
    TOP_PAGES.forEach((page) => {
      const p = path.join(ROOT, page);
      if (!fs.existsSync(p)) return;
      const content = fs.readFileSync(p, "utf8");
      const modalMatch = content.match(/<dialog id="global-search-modal"[\s\S]*?<\/dialog>/i);
      if (modalMatch) {
        const modalHtml = modalMatch[0];
        const strippedComments = modalHtml.replace(/<!--[\s\S]*?-->/g, "");
        if (emojiRegex.test(strippedComments)) {
          emojiFailures++;
          fail(
            `${page} contains raw system emoji in #global-search-modal (must use monoline SVGs)`
          );
        }
      }
    });
    if (emojiFailures === 0) {
      pass(
        "Zero system emojis in Global Search UI controls across all pages (100% monoline SVG standard)"
      );
    }

    // 9. Lockfile hygiene
    if (fs.existsSync(path.join(ROOT, "package-lock.json"))) {
      if (
        !fs.existsSync(path.join(ROOT, "pnpm-lock.yaml")) &&
        !fs.existsSync(path.join(ROOT, "yarn.lock")) &&
        !fs.existsSync(path.join(ROOT, "bun.lockb")) &&
        !fs.existsSync(path.join(ROOT, "bun.lock"))
      ) {
        pass("One lockfile invariant maintained (package-lock.json is only lockfile)");
      } else {
        fail("Extraneous lockfile detected (pnpm-lock.yaml, yarn.lock, bun.lockb, or bun.lock)");
      }
    } else {
      fail("Missing package-lock.json");
    }
  } catch (err) {
    fail("Stage 4 Static QA assertions threw exception", err.stack || err.message);
  }
  const stage4Duration = Date.now() - stage4Start;
  console.log(`Stage 4 finished in ${stage4Duration}ms`);

  // =========================================================================
  // CONSOLIDATED SUMMARY & PERFORMANCE SLA GATE
  // =========================================================================
  const TOTAL_DURATION_MS = Date.now() - TOTAL_START_TIME;
  console.log("\n==================================================");
  console.log(
    `Smoke Test Summary: ${totalPassed} passed, ${totalFailed} failed in ${(TOTAL_DURATION_MS / 1000).toFixed(3)}s`
  );

  /* REPORTED HERE, GATED IN THE CHALLENGER SUITE. The budget is unchanged and
     still enforced -- what changed is which statistic carries it, exactly as
     scripts/lib/perf-budget.js argues: "a wall-clock budget asserted on a
     SINGLE run measures the machine, not the code". This file runs once, so it
     has no fastest-of-N to hold to 3000ms; the ten-iteration benchmark in
     test-challenger2-m3-m4-adversarial.browser.test.js does, and that is where
     the SLA fails a build.

     Measured on GitHub's shared runners 2026-09-04, on a commit with no
     performance change at all: mean 2208ms, max 3198ms. Failing this process
     on its own single reading therefore turned an ordinary busy runner into a
     red `qa` job and a non-zero exit that the challenger's "all ten runs
     exited 0" assertion then reported as a second, separate failure.

     A genuine slowdown is not lost: it raises the fastest of ten runs too, and
     that assertion is a hard failure. */
  if (TOTAL_DURATION_MS > PERFORMANCE_BUDGET_MS) {
    console.warn(
      `  ⚠ Over the ${PERFORMANCE_BUDGET_MS}ms target (${TOTAL_DURATION_MS}ms). One reading on ` +
        `one machine is not evidence of a regression -- the ten-iteration benchmark in ` +
        `test-challenger2-m3-m4-adversarial.browser.test.js is what holds this budget.`
    );
  } else {
    pass(`Performance SLA met (${TOTAL_DURATION_MS}ms < ${PERFORMANCE_BUDGET_MS}ms)`);
  }
  console.log("==================================================");

  if (totalFailed > 0) {
    console.error(`\nSmoke test suite failed with ${totalFailed} error(s):`);
    failures.forEach((f) => console.error(`  ✗ ${f}`));
    const pages = extractMentionedPages(failures);
    const pageLabel = pages.length ? pages.join(", ") : "site-wide";
    const summary = failures.slice(0, 3).join("; ");
    emitWorkflowError(
      "Smoke test gate failed",
      `Page: ${pageLabel} - ${summary}${failures.length > 3 ? ` (+${failures.length - 3} more)` : ""}`
    );
    process.exit(1);
  }

  console.log("\nAll smoke test stages passed cleanly!");
  process.exit(0);
})().catch((err) => {
  console.error("Fatal error during smoke test execution:", err);
  emitWorkflowError(
    "Smoke test gate failed",
    `Page: site-wide - Fatal error: ${err && err.message ? err.message : String(err)}`
  );
  process.exit(1);
});
