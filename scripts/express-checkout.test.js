#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Unit tests for Stripe Express Checkout Element across:
 *   1. Security headers (Permissions-Policy + CSP when stripePublishableKey is set)
 *   2. Worker POST /api/express-checkout (quote + create, shipping, promo, gift card, stock, tax)
 *   3. Worker stripe-webhook (payment_intent.succeeded & payment_intent.canceled)
 *   4. Worker POST /api/order-summary (express PaymentIntent verification)
 *   5. Client assets/js/express-checkout.js (deferred intent, ready fallback, shipping updates, confirm, PDP sync)
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { pathToFileURL } = require("url");
const { makeMemoryD1, makeNamespace } = require("./lib/d1-emulator.js");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  [PASS] " + name);
  } catch (err) {
    failed++;
    console.error("  [FAIL] " + name);
    console.error("         " + (err && err.stack ? err.stack : err));
  }
}

async function checkAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  [PASS] " + name);
  } catch (err) {
    failed++;
    console.error("  [FAIL] " + name);
    console.error("         " + (err && err.stack ? err.stack : err));
  }
}

async function run() {
  console.log("Stripe Express Checkout Tests\n");

  // -------------------------------------------------------------------------
  // 1. Security Headers (build-security-headers.js)
  // -------------------------------------------------------------------------
  console.log("--- 1. Security Headers ---");

  check(
    "build-security-headers emits Stripe CSP & payment Permissions-Policy when pk is set",
    () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yl-express-hdrs-"));

      try {
        // Copy content.json with Stripe publishable key enabled
        const parsed = JSON.parse(
          fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8")
        );
        parsed.site.stripePublishableKey = "pk_test_expressCheckoutKey123456";
        const tmpContentPath = path.join(tmpDir, "assets/data/content.json");
        fs.mkdirSync(path.dirname(tmpContentPath), { recursive: true });
        fs.writeFileSync(tmpContentPath, JSON.stringify(parsed, null, 2) + "\n", "utf8");

        // Copy package.json and scripts/lib/sveltia-pins.json (read by readSveltiaPinsManifest)
        fs.copyFileSync(path.join(ROOT, "package.json"), path.join(tmpDir, "package.json"));
        const tmpPinsPath = path.join(tmpDir, "scripts/lib/sveltia-pins.json");
        fs.mkdirSync(path.dirname(tmpPinsPath), { recursive: true });
        fs.copyFileSync(path.join(ROOT, "scripts/lib/sveltia-pins.json"), tmpPinsPath);

        // Copy all top-level *.html files
        fs.readdirSync(ROOT)
          .filter((f) => /\.html$/.test(f))
          .forEach((f) => {
            fs.copyFileSync(path.join(ROOT, f), path.join(tmpDir, f));
          });

        // Copy generated products/ and journal/ directories if present
        ["products", "journal"].forEach((sub) => {
          const srcDir = path.join(ROOT, sub);
          if (fs.existsSync(srcDir)) {
            fs.cpSync(srcDir, path.join(tmpDir, sub), { recursive: true });
          }
        });

        execFileSync(
          process.execPath,
          [path.join(ROOT, "scripts", "build-security-headers.js"), "--root", tmpDir],
          {
            cwd: tmpDir,
            stdio: "pipe"
          }
        );

        const newHeaders = fs.readFileSync(path.join(tmpDir, "_headers"), "utf8");
        const newRedirects = fs.readFileSync(path.join(tmpDir, "_redirects"), "utf8");
        assert(
          newHeaders.includes(
            'Permissions-Policy: geolocation=(), microphone=(), camera=(), usb=(), payment=(self "https://js.stripe.com" "https://checkout.stripe.com")'
          ),
          "_headers Permissions-Policy allows https://js.stripe.com and https://checkout.stripe.com"
        );
        assert(
          /^\/safety\s+\/safety\.html\s+200$/m.test(newRedirects),
          "_redirects generated with /safety rewrite"
        );
        assert(newHeaders.includes("https://js.stripe.com"), "_headers CSP includes js.stripe.com");
        assert(
          newHeaders.includes("https://api.stripe.com"),
          "_headers CSP includes api.stripe.com"
        );
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  );

  // -------------------------------------------------------------------------
  // 2. Worker POST /api/express-checkout
  // -------------------------------------------------------------------------
  console.log("\n--- 2. Worker POST /api/express-checkout ---");

  const workerMod = await import(pathToFileURL(path.join(ROOT, "workers/checkout.js")).href);
  const checkoutInternals = await import(
    pathToFileURL(path.join(ROOT, "workers/checkout-internals.js")).href
  );
  const worker = workerMod.default;
  const catalogJson = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8")
  );
  const contentJson = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8")
  );
  const sampleProduct = catalogJson.products.find(
    (p) => p && !p.soldOut && !p.comingSoon && p.price > 0 && p.price < 35 && !p.variants
  );
  assert(sampleProduct, "found a purchasable physical product under $35");

  const { GiftCardLedger, giftCardLedger } = await import(
    pathToFileURL(path.join(ROOT, "workers/state/gift-card-ledger.js")).href
  );
  async function makeRealLedger(code, initialCents) {
    const ns = makeNamespace(GiftCardLedger);
    const env = { GIFT_CARD_LEDGER: ns };
    await giftCardLedger(env, code).issue({
      initialCents,
      recipientEmail: "buyer@example.com",
      source: "test"
    });
    return ns;
  }

  const SITE = "https://yallternativeliving.com";

  function makeFetchMock(handlers) {
    return async (url, opts) => {
      const s = String(url);
      if (s.includes("/assets/data/products.json")) {
        return new Response(JSON.stringify(catalogJson), { status: 200 });
      }
      if (s.includes("/assets/data/content.json")) {
        return new Response(JSON.stringify(contentJson), { status: 200 });
      }
      if (s.includes("/assets/data/events.json")) {
        return new Response(JSON.stringify({ upcoming: [], workshops: [] }), { status: 200 });
      }
      if (handlers) {
        const res = await handlers(s, opts);
        if (res) return res;
      }
      throw new Error("Unexpected fetch: " + s);
    };
  }

  await checkAsync(
    "POST /api/express-checkout quote enforces $10 flat shipping < $40 and free shipping >= $40",
    async () => {
      const origFetch = global.fetch;
      try {
        global.fetch = makeFetchMock();
        const env = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          STRIPE_TAX_ENABLED: "false"
        };

        // 1 unit (< $40) -> $10 shipping
        const req1 = new Request(`${SITE}/api/express-checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: SITE },
          body: JSON.stringify({
            action: "quote",
            items: [{ id: sampleProduct.id, qty: 1 }],
            shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
          })
        });
        const res1 = await worker.fetch(req1, env, { waitUntil() {} });
        const data1 = await res1.json();
        assert.strictEqual(res1.status, 200);
        assert.strictEqual(data1.ok, true);
        assert.strictEqual(data1.shippingCents, 1000, "charges $10 flat shipping below $40");
        assert.strictEqual(
          data1.amountCents,
          Math.round(sampleProduct.price * 100) + 1000,
          "amountCents equals subtotal + $10 shipping"
        );

        // Enough units for >= $40 -> $0 free shipping
        const qtyForFree = Math.ceil(40 / sampleProduct.price);
        const req2 = new Request(`${SITE}/api/express-checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: SITE },
          body: JSON.stringify({
            action: "quote",
            items: [{ id: sampleProduct.id, qty: qtyForFree }],
            shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
          })
        });
        const res2 = await worker.fetch(req2, env, { waitUntil() {} });
        const data2 = await res2.json();
        assert.strictEqual(res2.status, 200);
        assert.strictEqual(data2.shippingCents, 0, "waives shipping at >= $40");
        assert.strictEqual(data2.shippingRates[0].id, "free-shipping");
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "POST /api/express-checkout rejects non-US shipping and unknown pickup without US shipping address",
    async () => {
      const origFetch = global.fetch;
      try {
        global.fetch = makeFetchMock();
        const env = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          STRIPE_TAX_ENABLED: "false"
        };

        const reqCa = new Request(`${SITE}/api/express-checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: SITE },
          body: JSON.stringify({
            action: "quote",
            items: [{ id: sampleProduct.id, qty: 1 }],
            shippingAddress: { country: "CA", state: "ON", postal_code: "M5V" }
          })
        });
        const resCa = await worker.fetch(reqCa, env, { waitUntil() {} });
        assert.strictEqual(resCa.status, 400, "rejects non-US shipping with 400");

        const reqPickup = new Request(`${SITE}/api/express-checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: SITE },
          body: JSON.stringify({
            action: "create",
            items: [{ id: sampleProduct.id, qty: 1 }],
            pickupMarket: "Landrum Farmers Market"
          })
        });
        const resPickup = await worker.fetch(reqPickup, env, { waitUntil() {} });
        assert.strictEqual(
          resPickup.status,
          409,
          "rejects unvalidated market pickup with HTTP 409"
        );
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "POST /api/express-checkout create calculates Stripe Tax, creates PaymentIntent, and holds gift card",
    async () => {
      const origFetch = global.fetch;
      const stripeCalls = [];
      try {
        global.fetch = makeFetchMock(async (url, opts) => {
          if (url.includes("/v1/tax/calculations")) {
            stripeCalls.push({ path: "/tax/calculations", body: opts.body });
            return new Response(
              JSON.stringify({ id: "taxcalc_test_123", tax_amount_exclusive: 175 }),
              { status: 200 }
            );
          }
          if (url.includes("/v1/payment_intents")) {
            stripeCalls.push({ path: "/payment_intents", body: opts.body });
            return new Response(
              JSON.stringify({
                id: "pi_test_express_001",
                client_secret: "pi_test_express_001_secret_abc"
              }),
              { status: 200 }
            );
          }
          return null;
        });

        const ledger = await makeRealLedger("YALL-ABCD-EFGH-2345", 500);
        const env = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          STRIPE_TAX_ENABLED: "true",
          GIFT_CARD_LEDGER: ledger
        };

        const req = new Request(`${SITE}/api/express-checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: SITE },
          body: JSON.stringify({
            action: "create",
            items: [{ id: sampleProduct.id, qty: 1 }],
            giftCardCode: "YALL-ABCD-EFGH-2345",
            email: "buyer@example.com",
            shippingName: "Alex Buyer",
            shippingAddress: {
              country: "US",
              state: "SC",
              postal_code: "29356",
              city: "Landrum",
              line1: "123 Main St"
            }
          })
        });
        const res = await worker.fetch(req, env, { waitUntil() {} });
        const data = await res.json();
        assert.strictEqual(res.status, 200, JSON.stringify(data));
        assert.strictEqual(data.clientSecret, "pi_test_express_001_secret_abc");
        assert.strictEqual(data.client_secret, "pi_test_express_001_secret_abc");
        assert.strictEqual(data.taxCents, 175, "includes Stripe Tax calculation");
        assert.strictEqual(data.giftCardDiscountCents, 500, "applies $5 gift card");
        const expectedTotal = Math.round(sampleProduct.price * 100) - 500 + 1000 + 175;
        assert.strictEqual(data.amountCents, expectedTotal);
        const balAfter = await giftCardLedger(env, "YALL-ABCD-EFGH-2345").getBalance();
        assert.strictEqual(balAfter.pendingCents, 500, "holds gift card");

        const piCall = stripeCalls.find((c) => c.path === "/payment_intents");
        assert(piCall, "called /v1/payment_intents");
        const piParams = new URLSearchParams(piCall.body);
        assert.strictEqual(piParams.get("metadata[yl_checkout_flow]"), "express");
        assert.strictEqual(piParams.get("amount"), String(expectedTotal));
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "POST /api/express-checkout unwinds PaymentIntent if gift card reserve conflicts (409)",
    async () => {
      const origFetch = global.fetch;
      let canceledPi = false;
      try {
        const ledger = await makeRealLedger("YALL-ABCD-EFGH-2345", 500);
        const env = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          STRIPE_TAX_ENABLED: "false",
          GIFT_CARD_LEDGER: ledger
        };
        global.fetch = makeFetchMock(async (url) => {
          if (url.endsWith("/v1/payment_intents")) {
            // Simulate concurrent tab spending the gift card right before reserve() runs
            await giftCardLedger(env, "YALL-ABCD-EFGH-2345").reserve({
              sessionId: "cs_concurrent_tab",
              cents: 500
            });
            return new Response(
              JSON.stringify({
                id: "pi_test_unwind_1",
                client_secret: "pi_test_unwind_1_secret_xyz"
              }),
              { status: 200 }
            );
          }
          if (url.includes("/v1/payment_intents/pi_test_unwind_1/cancel")) {
            canceledPi = true;
            return new Response(JSON.stringify({ id: "pi_test_unwind_1", status: "canceled" }), {
              status: 200
            });
          }
          return null;
        });

        const req = new Request(`${SITE}/api/express-checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: SITE },
          body: JSON.stringify({
            items: [{ id: sampleProduct.id, qty: 1 }],
            giftCardCode: "YALL-ABCD-EFGH-2345",
            shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
          })
        });
        const res = await worker.fetch(req, env, { waitUntil() {} });
        assert.strictEqual(res.status, 409, "returns 409 on gift-card ledger conflict");
        assert.strictEqual(canceledPi, true, "cancels created PaymentIntent on unwind");
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "POST /api/express-checkout create rejects omitted or incomplete US shippingAddress for physical orders without calling Stripe",
    async () => {
      const origFetch = global.fetch;
      let stripePiCalled = false;
      try {
        global.fetch = makeFetchMock(async (url) => {
          if (url.includes("/v1/payment_intents")) {
            stripePiCalled = true;
            return new Response(
              JSON.stringify({ id: "pi_should_never_create", client_secret: "secret" }),
              { status: 200 }
            );
          }
          return null;
        });

        const invalidCases = [
          {
            label: "omitted shippingAddress",
            body: { action: "create", items: [{ id: "miracle-balm", qty: 1 }] }
          },
          {
            label: "empty object {}",
            body: {
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              shippingAddress: {}
            }
          },
          {
            label: "whitespace-only fields",
            body: {
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              shippingAddress: { country: "  ", state: " ", postal_code: "   " }
            }
          },
          {
            label: "missing postal_code",
            body: {
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              shippingAddress: { country: "US", state: "SC" }
            }
          },
          {
            label: "missing state",
            body: {
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              shippingAddress: { country: "US", postal_code: "29356" }
            }
          },
          {
            label: "missing country",
            body: {
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              shippingAddress: { state: "SC", postal_code: "29356" }
            }
          },
          {
            label: "non-US country",
            body: {
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              shippingAddress: { country: "CA", state: "ON", postal_code: "M5V" }
            }
          }
        ];

        for (const taxFlag of ["true", "false"]) {
          const env = {
            SITE_ORIGIN: SITE,
            STRIPE_SECRET_KEY: "sk_test_express",
            STRIPE_TAX_ENABLED: taxFlag
          };
          for (const tc of invalidCases) {
            const req = new Request(`${SITE}/api/express-checkout`, {
              method: "POST",
              headers: { "Content-Type": "application/json", Origin: SITE },
              body: JSON.stringify(tc.body)
            });
            const res = await worker.fetch(req, env, { waitUntil() {} });
            const data = await res.json();
            assert.strictEqual(
              res.status,
              400,
              `expected 400 for ${tc.label} (tax=${taxFlag}), got ${res.status}: ${JSON.stringify(data)}`
            );
            assert(
              typeof data.error === "string" && data.error.length > 0,
              `expected shopper error message for ${tc.label}`
            );
          }
        }
        assert.strictEqual(stripePiCalled, false, "/v1/payment_intents must never be called");
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "POST /api/express-checkout quote allows omitted or partial US shippingAddress without street lines",
    async () => {
      const origFetch = global.fetch;
      try {
        global.fetch = makeFetchMock();
        const env = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          STRIPE_TAX_ENABLED: "false"
        };

        const reqNoAddr = new Request(`${SITE}/api/express-checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: SITE },
          body: JSON.stringify({
            action: "quote",
            items: [{ id: sampleProduct.id, qty: 1 }]
          })
        });
        const resNoAddr = await worker.fetch(reqNoAddr, env, { waitUntil() {} });
        const dataNoAddr = await resNoAddr.json();
        assert.strictEqual(resNoAddr.status, 200, JSON.stringify(dataNoAddr));
        assert.strictEqual(dataNoAddr.ok, true);

        const reqPartial = new Request(`${SITE}/api/express-checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: SITE },
          body: JSON.stringify({
            action: "quote",
            items: [{ id: sampleProduct.id, qty: 1 }],
            shippingAddress: { country: "US", state: "SC" }
          })
        });
        const resPartial = await worker.fetch(reqPartial, env, { waitUntil() {} });
        const dataPartial = await resPartial.json();
        assert.strictEqual(resPartial.status, 200, JSON.stringify(dataPartial));
        assert.strictEqual(dataPartial.ok, true);
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "POST /api/express-checkout digital-only create does not require shippingAddress, but fails closed on missing billingAddress when Stripe Tax is enabled",
    async () => {
      const origFetch = global.fetch;
      let taxCalls = 0;
      let lastTaxSource = null;
      let piCalls = 0;
      try {
        global.fetch = makeFetchMock(async (url, opts) => {
          if (url.includes("/v1/tax/calculations")) {
            taxCalls++;
            const p = new URLSearchParams(opts.body);
            lastTaxSource = p.get("customer_details[address_source]");
            return new Response(
              JSON.stringify({ id: "taxcalc_digital_1", tax_amount_exclusive: 0 }),
              { status: 200 }
            );
          }
          if (url.includes("/v1/payment_intents")) {
            piCalls++;
            return new Response(
              JSON.stringify({
                id: `pi_digital_${piCalls}`,
                client_secret: `pi_digital_${piCalls}_secret`
              }),
              { status: 200 }
            );
          }
          return null;
        });

        const giftCardItem = {
          id: "yallternative-gift-card",
          qty: 1,
          variant: "Preset $25",
          giftRecipientEmail: "friend@example.com"
        };

        // 1. Tax disabled: digital-only succeeds without shippingAddress or billingAddress
        const resTaxOff = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({ action: "create", items: [giftCardItem] })
          }),
          {
            SITE_ORIGIN: SITE,
            STRIPE_SECRET_KEY: "sk_test_express",
            STRIPE_TAX_ENABLED: "false"
          },
          { waitUntil() {} }
        );
        assert.strictEqual(resTaxOff.status, 200, "digital-only create succeeds with tax disabled");
        assert.strictEqual(piCalls, 1);

        // 2. Tax enabled, missing billingAddress -> 400 and no PaymentIntent
        const taxOnEnv = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          STRIPE_TAX_ENABLED: "true"
        };
        const resMissingTaxAddr = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({ action: "create", items: [giftCardItem] })
          }),
          taxOnEnv,
          { waitUntil() {} }
        );
        assert.strictEqual(
          resMissingTaxAddr.status,
          400,
          "rejects missing billingAddress when tax enabled"
        );
        assert.strictEqual(piCalls, 1, "does not create PaymentIntent when tax address is missing");

        // 3. Tax enabled, US billingAddress missing postal_code -> 400 and no PaymentIntent
        const resMissingZip = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [giftCardItem],
              billingAddress: { country: "US", state: "SC" }
            })
          }),
          taxOnEnv,
          { waitUntil() {} }
        );
        assert.strictEqual(
          resMissingZip.status,
          400,
          "rejects US billingAddress without postal_code"
        );
        assert.strictEqual(piCalls, 1);

        // 4. Tax enabled, complete US billingAddress -> 200 and calculates tax with billing source
        const resUsBilling = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [giftCardItem],
              billingAddress: { country: "US", state: "SC", postal_code: "29356" }
            })
          }),
          taxOnEnv,
          { waitUntil() {} }
        );
        assert.strictEqual(resUsBilling.status, 200, "succeeds with complete US billingAddress");
        assert.strictEqual(taxCalls, 1);
        assert.strictEqual(lastTaxSource, "billing");
        assert.strictEqual(piCalls, 2);

        // 5. Tax enabled, non-US billingAddress (country only) -> 200 for digital-only
        const resCaBilling = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [giftCardItem],
              billingAddress: { country: "CA" }
            })
          }),
          taxOnEnv,
          { waitUntil() {} }
        );
        assert.strictEqual(
          resCaBilling.status,
          200,
          "allows non-US billingAddress for digital-only"
        );
        assert.strictEqual(taxCalls, 2);
        assert.strictEqual(piCalls, 3);
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "POST /api/express-checkout fails closed on Stripe Tax errors (400 address rejection, 5xx/network/malformed -> 503) for create and quote",
    async () => {
      const origFetch = global.fetch;
      let piCalls = 0;
      let taxHandler = async () => new Response(JSON.stringify({}), { status: 500 });
      try {
        global.fetch = makeFetchMock(async (url, opts) => {
          if (url.includes("/v1/tax/calculations")) {
            return taxHandler(url, opts);
          }
          if (url.includes("/v1/payment_intents")) {
            piCalls++;
            return new Response(
              JSON.stringify({
                id: `pi_should_not_create_${piCalls}`,
                client_secret: `pi_should_not_create_${piCalls}_secret`
              }),
              { status: 200 }
            );
          }
          return null;
        });

        const taxOnEnv = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          STRIPE_TAX_ENABLED: "true"
        };
        const makeReq = (body) =>
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify(body)
          });

        // 1. Stripe Tax 400 (customer_tax_location_invalid) on create -> 400 and zero PaymentIntent calls
        taxHandler = async () =>
          new Response(
            JSON.stringify({
              error: {
                type: "invalid_request_error",
                code: "customer_tax_location_invalid",
                message: "The customer's location is invalid."
              }
            }),
            { status: 400 }
          );
        const resCreate400 = await worker.fetch(
          makeReq({
            action: "create",
            items: [{ id: sampleProduct.id, qty: 1 }],
            shippingAddress: { country: "US", state: "TX", postal_code: "78701" }
          }),
          taxOnEnv,
          { waitUntil() {} }
        );
        const dataCreate400 = await resCreate400.json();
        assert.strictEqual(resCreate400.status, 400, JSON.stringify(dataCreate400));
        assert.strictEqual(dataCreate400.taxError, true);
        assert.strictEqual(dataCreate400.errorCode, "customer_tax_location_invalid");
        assert.strictEqual(piCalls, 0, "must not create PaymentIntent on Stripe Tax 400");

        // 2. Stripe Tax 400 on quote -> 400 with taxError instead of silently quoting $0 tax
        const resQuote400 = await worker.fetch(
          makeReq({
            action: "quote",
            items: [{ id: sampleProduct.id, qty: 1 }],
            shippingAddress: { country: "US", state: "TX", postal_code: "78701" }
          }),
          taxOnEnv,
          { waitUntil() {} }
        );
        const dataQuote400 = await resQuote400.json();
        assert.strictEqual(resQuote400.status, 400, JSON.stringify(dataQuote400));
        assert.strictEqual(dataQuote400.taxError, true);
        assert.strictEqual(dataQuote400.errorCode, "customer_tax_location_invalid");

        // 3. Stripe Tax 500 on create -> 503 and zero PaymentIntent calls
        taxHandler = async () =>
          new Response(
            JSON.stringify({ error: { type: "api_error", message: "Internal error" } }),
            { status: 500 }
          );
        const resCreate500 = await worker.fetch(
          makeReq({
            action: "create",
            items: [{ id: sampleProduct.id, qty: 1 }],
            shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
          }),
          taxOnEnv,
          { waitUntil() {} }
        );
        const dataCreate500 = await resCreate500.json();
        assert.strictEqual(resCreate500.status, 503, JSON.stringify(dataCreate500));
        assert.strictEqual(dataCreate500.taxError, true);
        assert.strictEqual(piCalls, 0, "must not create PaymentIntent on Stripe Tax 500");

        // 4. Stripe Tax 500 on quote -> 503 with taxError
        const resQuote500 = await worker.fetch(
          makeReq({
            action: "quote",
            items: [{ id: sampleProduct.id, qty: 1 }],
            shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
          }),
          taxOnEnv,
          { waitUntil() {} }
        );
        const dataQuote500 = await resQuote500.json();
        assert.strictEqual(resQuote500.status, 503, JSON.stringify(dataQuote500));
        assert.strictEqual(dataQuote500.taxError, true);

        // 5. Stripe Tax network error on create -> 503 and zero PaymentIntent calls
        taxHandler = async () => {
          throw new Error("ECONNRESET");
        };
        const resCreateNet = await worker.fetch(
          makeReq({
            action: "create",
            items: [{ id: sampleProduct.id, qty: 1 }],
            shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
          }),
          taxOnEnv,
          { waitUntil() {} }
        );
        const dataCreateNet = await resCreateNet.json();
        assert.strictEqual(resCreateNet.status, 503, JSON.stringify(dataCreateNet));
        assert.strictEqual(dataCreateNet.taxError, true);
        assert.strictEqual(piCalls, 0, "must not create PaymentIntent on Stripe Tax network error");

        // 6. Stripe Tax malformed 200 payload (missing calculation id) -> 503 and zero PaymentIntent calls
        taxHandler = async () =>
          new Response(JSON.stringify({ tax_amount_exclusive: 120 }), { status: 200 });
        const resCreateBadPayload = await worker.fetch(
          makeReq({
            action: "create",
            items: [{ id: sampleProduct.id, qty: 1 }],
            shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
          }),
          taxOnEnv,
          { waitUntil() {} }
        );
        const dataCreateBadPayload = await resCreateBadPayload.json();
        assert.strictEqual(resCreateBadPayload.status, 503, JSON.stringify(dataCreateBadPayload));
        assert.strictEqual(dataCreateBadPayload.taxError, true);
        assert.strictEqual(dataCreateBadPayload.errorCode, "invalid_tax_response");
        assert.strictEqual(piCalls, 0, "must not create PaymentIntent on malformed tax response");

        // 7. Gift-card-only order with valid billingAddress and $0 Stripe Tax still succeeds
        taxHandler = async () =>
          new Response(JSON.stringify({ id: "taxcalc_gc_zero", tax_amount_exclusive: 0 }), {
            status: 200
          });
        const resGiftCardOk = await worker.fetch(
          makeReq({
            action: "create",
            items: [
              {
                id: "yallternative-gift-card",
                qty: 1,
                variant: "Preset $25",
                giftRecipientEmail: "friend@example.com"
              }
            ],
            billingAddress: { country: "US", state: "SC", postal_code: "29356" }
          }),
          taxOnEnv,
          { waitUntil() {} }
        );
        const dataGiftCardOk = await resGiftCardOk.json();
        assert.strictEqual(resGiftCardOk.status, 200, JSON.stringify(dataGiftCardOk));
        assert.strictEqual(dataGiftCardOk.taxCents, 0);
        assert.strictEqual(dataGiftCardOk.taxCalculationId, "taxcalc_gc_zero");
        assert.strictEqual(piCalls, 1, "creates PaymentIntent for valid $0-tax gift-card order");
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  // -------------------------------------------------------------------------
  // 3. Webhook payment_intent.succeeded & payment_intent.canceled
  // -------------------------------------------------------------------------
  console.log("\n--- 3. Webhook Express PaymentIntent Events ---");

  const webhookMod = await import(
    pathToFileURL(path.join(ROOT, "workers/routes/stripe-webhook.js")).href
  );
  const { applyMigrations, resetSchemaMemo } = await import(
    pathToFileURL(path.join(ROOT, "workers/migrations-runner.js")).href
  );

  await checkAsync(
    "payment_intent.succeeded fulfills express orders into D1 and settles gift card, ignoring non-express PIs",
    async () => {
      const origFetch = global.fetch;
      global.fetch = async (url) => {
        if (String(url).includes("api.resend.com")) {
          return new Response(JSON.stringify({ id: "email_test_1" }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      };
      try {
        resetSchemaMemo();
        const db = makeMemoryD1();
        await applyMigrations(db);
        const ledger = await makeRealLedger("YALL-ABCD-EFGH-2345", 500);
        const env = {
          STATE_DB: db,
          GIFT_CARD_LEDGER: ledger,
          SITE_ORIGIN: SITE,
          STRIPE_WEBHOOK_SECRET: "whsec_test_123",
          RESEND_API_KEY: "re_test_123"
        };
        await giftCardLedger(env, "YALL-ABCD-EFGH-2345").reserve({
          sessionId: "pi_test_express_ok",
          cents: 500
        });

        // Non-express PI (from a Checkout Session) must be ignored
        const ignored = await webhookMod.processStripeEvent(
          {
            type: "payment_intent.succeeded",
            data: { object: { id: "pi_test_checkout_session_pi", amount: 2500, metadata: {} } }
          },
          env,
          { waitUntil() {} }
        );
        assert.strictEqual(ignored.ignored, true, "ignores non-express PaymentIntent");

        // Express PI must settle gift card and persist order in D1
        const piObj = {
          id: "pi_test_express_ok",
          amount: 2499,
          amount_received: 2499,
          currency: "usd",
          created: Math.floor(Date.now() / 1000),
          receipt_email: "express@example.com",
          shipping: {
            name: "Express Shopper",
            address: { city: "Landrum", state: "SC", country: "US", postal_code: "29356" }
          },
          metadata: {
            yl_checkout_flow: "express",
            yl_subtotal_cents: "1999",
            yl_shipping_cents: "1000",
            yl_tax_cents: "0",
            gift_card_redeemed_code: "YALL-ABCD-EFGH-2345",
            gift_card_amount_applied_cents: "500",
            yl_items: JSON.stringify([
              { id: sampleProduct.id, n: sampleProduct.name, q: 1, a: 1999, v: "", k: "product" }
            ])
          }
        };

        const outcome = await webhookMod.processStripeEvent(
          { type: "payment_intent.succeeded", data: { object: piObj } },
          env,
          { waitUntil() {} }
        );
        assert.strictEqual(outcome.redemption.cents, 500, "commits gift card hold");
        assert.strictEqual(outcome.orderHistory.recorded, true, "persists order to D1");
        const balAfter = await giftCardLedger(env, "YALL-ABCD-EFGH-2345").getBalance();
        assert.strictEqual(balAfter.balanceCents, 0);
        assert.strictEqual(balAfter.pendingCents, 0);

        // Idempotent redelivery must not double-record or fail
        const replay = await webhookMod.processStripeEvent(
          { type: "payment_intent.succeeded", data: { object: piObj } },
          env,
          { waitUntil() {} }
        );
        assert.strictEqual(replay.orderHistory.recorded, false, "redelivery is idempotent in D1");
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "payment_intent.canceled releases express gift card hold and ignores non-express PIs",
    async () => {
      const ledger = await makeRealLedger("YALL-ABCD-EFGH-2345", 700);
      const env = { GIFT_CARD_LEDGER: ledger };
      await giftCardLedger(env, "YALL-ABCD-EFGH-2345").reserve({
        sessionId: "pi_test_canceled_exp",
        cents: 700
      });

      const ignored = await webhookMod.processStripeEvent(
        { type: "payment_intent.canceled", data: { object: { id: "pi_regular", metadata: {} } } },
        env,
        { waitUntil() {} }
      );
      assert.strictEqual(ignored.ignored, true);

      const outcome = await webhookMod.processStripeEvent(
        {
          type: "payment_intent.canceled",
          data: {
            object: {
              id: "pi_test_canceled_exp",
              metadata: {
                yl_checkout_flow: "express",
                gift_card_redeemed_code: "YALL-ABCD-EFGH-2345"
              }
            }
          }
        },
        env,
        { waitUntil() {} }
      );
      assert.strictEqual(outcome.expired.release.released, true, "releases gift card hold");
      const balAfter = await giftCardLedger(env, "YALL-ABCD-EFGH-2345").getBalance();
      assert.strictEqual(balAfter.balanceCents, 700, "restores balance to card");
    }
  );

  // -------------------------------------------------------------------------
  // 4. Order Summary (/api/order-summary) with PaymentIntent
  // -------------------------------------------------------------------------
  console.log("\n--- 4. Order Summary with PaymentIntent ---");

  const summaryMod = await import(
    pathToFileURL(path.join(ROOT, "workers/routes/order-summary.js")).href
  );

  await checkAsync("POST /api/order-summary verifies succeeded express PaymentIntent", async () => {
    const env = {
      SITE_ORIGIN: SITE,
      STRIPE_SECRET_KEY: "sk_test_summary",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            id: "pi_test_verified_999",
            status: "succeeded",
            amount: 3200,
            amount_received: 3200,
            currency: "usd",
            created: 1700000000,
            metadata: {
              yl_checkout_flow: "express",
              yl_subtotal_cents: "2200",
              yl_shipping_cents: "1000",
              yl_has_physical: "true"
            }
          }),
          { status: 200 }
        )
    };
    const req = new Request(`${SITE}/api/order-summary`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: SITE },
      body: JSON.stringify({ sessionId: "pi_test_verified_999" })
    });
    const res = await summaryMod.handleOrderSummary(req, env, SITE);
    const data = await res.json();
    assert.strictEqual(res.status, 200);
    assert.strictEqual(data.found, true);
    assert.strictEqual(data.paymentStatus, "paid");
    assert.strictEqual(data.amountTotalCents, 3200);
    assert.strictEqual(data.fulfillment, "ship");
  });

  // -------------------------------------------------------------------------
  // 5. Frontend assets/js/express-checkout.js
  // -------------------------------------------------------------------------
  console.log("\n--- 5. Client assets/js/express-checkout.js ---");

  const expressClient = require(path.join(ROOT, "assets/js/express-checkout.js"));

  await checkAsync(
    "express-checkout.js mounts deferred-intent element, handles ready/shipping/confirm, and falls back when empty",
    async () => {
      const listeners = {};
      const updatedAmounts = [];
      let confirmCalled = null;
      let redirectedTo = null;
      const origWindow = global.window;
      const origFetch = global.fetch;

      try {
        global.window = {
          location: { origin: SITE },
          Stripe: (pk) => {
            assert.strictEqual(pk, "pk_test_client_12345");
            return {
              elements: (cfg) => {
                assert.strictEqual(cfg.mode, "payment");
                assert.strictEqual(cfg.currency, "usd");
                return {
                  update: (u) => updatedAmounts.push(u.amount),
                  submit: async () => ({}),
                  create: (type) => {
                    assert.strictEqual(type, "expressCheckout");
                    return {
                      on: (ev, cb) => {
                        listeners[ev] = cb;
                      },
                      mount: () => {},
                      unmount: () => {},
                      destroy: () => {}
                    };
                  }
                };
              },
              confirmPayment: async (opts) => {
                confirmCalled = opts;
                return { paymentIntent: { status: "succeeded" } };
              }
            };
          }
        };
        Object.defineProperty(global.window, "location", {
          configurable: true,
          get: () => ({ origin: SITE }),
          set: (val) => {
            redirectedTo = val;
          }
        });

        const mountEl = { hidden: true };
        const fallbackEl = { hidden: false };

        // Blank pk -> hides mount, keeps fallback visible
        const blankRes = await expressClient.mount({
          surface: "cart",
          pk: "",
          mountEl,
          fallbackEl,
          amountCents: 2500
        });
        assert.strictEqual(blankRes.mounted, false);
        assert.strictEqual(mountEl.hidden, true);
        assert.strictEqual(fallbackEl.hidden, false);

        // Valid pk -> mounts element
        const mountRes = await expressClient.mount({
          surface: "cart",
          pk: "pk_test_client_12345",
          mountEl,
          fallbackEl,
          amountCents: 2500,
          subtotalCents: 1500,
          hasPhysicalItems: true,
          getPayload: () => ({ items: [{ id: sampleProduct.id, qty: 1 }] })
        });
        assert.strictEqual(mountRes.mounted, true);

        // ready with empty availablePaymentMethods -> stays hidden, fallback visible
        listeners.ready({ availablePaymentMethods: {} });
        assert.strictEqual(mountEl.hidden, true);
        assert.strictEqual(fallbackEl.hidden, false);

        // ready with Apple Pay -> reveals mount, hides fallback
        listeners.ready({ availablePaymentMethods: { applePay: true } });
        assert.strictEqual(mountEl.hidden, false);
        assert.strictEqual(fallbackEl.hidden, true);

        // shippingaddresschange -> calls quote and updates elements amount
        let resolvedShipping = null;
        global.fetch = async (_url, opts) => {
          const parsed = JSON.parse(opts.body);
          if (parsed.action === "quote") {
            return {
              ok: true,
              json: async () => ({
                ok: true,
                amountCents: 2675,
                shippingRates: [{ id: "standard-shipping", displayName: "Standard", amount: 1000 }],
                lineItems: [{ name: "Test", amount: 1500 }]
              })
            };
          }
          return {
            ok: true,
            json: async () => ({
              clientSecret: "pi_test_777_secret_aaa",
              paymentIntentId: "pi_test_777"
            })
          };
        };

        listeners.shippingaddresschange({
          address: { country: "US", state: "SC", postal_code: "29356" },
          resolve: (r) => {
            resolvedShipping = r;
          },
          reject: () => {
            throw new Error("should not reject valid US address");
          }
        });
        await new Promise((r) => setTimeout(r, 20));
        assert(resolvedShipping, "resolved shippingaddresschange");
        assert.strictEqual(updatedAmounts[updatedAmounts.length - 1], 2675);

        // confirm -> calls /api/express-checkout create, confirmPayment, and redirects
        listeners.confirm({
          billingDetails: { email: "buyer@example.com", name: "Alex" },
          shippingAddress: {
            name: "Alex",
            address: { country: "US", state: "SC", postal_code: "29356" }
          },
          paymentFailed: () => {
            throw new Error("should not fail confirm");
          }
        });
        await new Promise((r) => setTimeout(r, 20));
        assert(confirmCalled, "called stripe.confirmPayment");
        assert.strictEqual(confirmCalled.clientSecret, "pi_test_777_secret_aaa");
        assert.strictEqual(redirectedTo, `${SITE}/thank-you.html?payment_intent=pi_test_777`);

        expressClient.unmount("cart");
      } finally {
        global.window = origWindow;
        global.fetch = origFetch;
      }
    }
  );

  // -------------------------------------------------------------------------
  // 6. Hardened Money-Path Regressions (Fixes 1–4)
  // -------------------------------------------------------------------------
  console.log("\n--- 6. Express Checkout Money-Path Fixes (1–4) ---");

  const { DatabaseSync } = require("node:sqlite");
  const { makeD1 } = require("./lib/d1-emulator.js");
  const { countPromoRedemptions, reservePromoRedemption } = await import(
    pathToFileURL(path.join(ROOT, "workers/state/promo-redemptions.js")).href
  );

  async function makeFreshStateDb() {
    resetSchemaMemo();
    const db = makeD1(new DatabaseSync(":memory:"));
    await applyMigrations(db);
    return db;
  }

  function makePromoMock(code, { percent = 10, maxRedemptions = 1 } = {}) {
    return {
      id: `promo_${code}`,
      code,
      active: true,
      max_redemptions: maxRedemptions,
      times_redeemed: 0,
      coupon: {
        id: `cpn_${code}`,
        percent_off: percent,
        amount_off: null,
        valid: true,
        max_redemptions: maxRedemptions,
        times_redeemed: 0
      },
      restrictions: {}
    };
  }

  await checkAsync(
    "Fix 1: D1 promo_redemptions enforces single-use cap across Express quote/create/succeed/cancel",
    async () => {
      const origFetch = global.fetch;
      const db = await makeFreshStateDb();
      const promo = makePromoMock("EXPONE", { percent: 10, maxRedemptions: 1 });
      const webhookModLocal = await import(
        pathToFileURL(path.join(ROOT, "workers/routes/stripe-webhook.js")).href
      );
      try {
        let piSeq = 0;
        let lastPiParams = null;
        global.fetch = makeFetchMock(async (url, opts) => {
          if (url.includes("/v1/promotion_codes")) {
            return new Response(JSON.stringify({ data: [promo] }), { status: 200 });
          }
          if (
            url.includes("/v1/payment_intents") &&
            opts &&
            opts.method === "POST" &&
            !url.includes("/cancel")
          ) {
            piSeq++;
            lastPiParams = new URLSearchParams(opts.body);
            return new Response(
              JSON.stringify({
                id: `pi_test_promo_${piSeq}`,
                client_secret: `pi_test_promo_${piSeq}_secret_abc`
              }),
              { status: 200 }
            );
          }
          if (url.includes("/cancel")) {
            return new Response(JSON.stringify({ id: "pi_canceled", status: "canceled" }), {
              status: 200
            });
          }
          return null;
        });

        const env = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          STRIPE_TAX_ENABLED: "false",
          STATE_DB: db
        };

        // 1. First create reserves D1 promo redemption
        const validUsShipping = { country: "US", state: "SC", postal_code: "29356" };
        const r1 = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              discountCode: "EXPONE",
              shippingAddress: validUsShipping
            })
          }),
          env,
          { waitUntil() {} }
        );
        const d1 = await r1.json();
        assert.strictEqual(r1.status, 200, JSON.stringify(d1));
        assert.strictEqual(lastPiParams.get("metadata[promo_id]"), "promo_EXPONE");
        assert.strictEqual(lastPiParams.get("metadata[promo_coupon_id]"), "cpn_EXPONE");
        assert.strictEqual(
          lastPiParams.get("metadata[promo_discount_cents]"),
          String(d1.discountCents)
        );
        assert.strictEqual((await countPromoRedemptions(db, "promo_EXPONE")).promoCount, 1);

        // 2. Second quote AND create are refused by D1 cap even though Stripe reports 0 redeemed
        const rQuote = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "quote",
              items: [{ id: sampleProduct.id, qty: 1 }],
              discountCode: "EXPONE"
            })
          }),
          env,
          { waitUntil() {} }
        );
        const dQuote = await rQuote.json();
        assert.strictEqual(rQuote.status, 400);
        assert.strictEqual(dQuote.promo.reason, "expired");

        const r2 = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              discountCode: "EXPONE",
              shippingAddress: validUsShipping
            })
          }),
          env,
          { waitUntil() {} }
        );
        const d2 = await r2.json();
        assert.strictEqual(r2.status, 400);
        assert.strictEqual(d2.promo.reason, "expired");

        // 3. Canceling releases the D1 hold so a retry works again
        await webhookModLocal.processStripeEvent(
          {
            type: "payment_intent.canceled",
            data: {
              object: {
                id: "pi_test_promo_1",
                metadata: {
                  yl_checkout_flow: "express",
                  promo_id: "promo_EXPONE"
                }
              }
            }
          },
          env,
          { waitUntil() {} }
        );
        assert.strictEqual((await countPromoRedemptions(db, "promo_EXPONE")).promoCount, 0);

        // 4. Succeeding commits the D1 redemption
        const r3 = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              discountCode: "EXPONE",
              shippingAddress: validUsShipping
            })
          }),
          env,
          { waitUntil() {} }
        );
        assert.strictEqual(r3.status, 200);
        await webhookModLocal.processStripeEvent(
          {
            type: "payment_intent.succeeded",
            data: {
              object: {
                id: "pi_test_promo_2",
                amount: d1.amountCents,
                amount_received: d1.amountCents,
                currency: "usd",
                created: 1700000000,
                metadata: {
                  yl_checkout_flow: "express",
                  promo_id: "promo_EXPONE",
                  promo_coupon_id: "cpn_EXPONE",
                  promo_discount_cents: String(d1.discountCents),
                  discount_code: "EXPONE",
                  yl_subtotal_cents: String(d1.subtotalCents),
                  yl_shipping_cents: String(d1.shippingCents),
                  yl_tax_cents: "0",
                  yl_has_physical: "true"
                }
              }
            }
          },
          env,
          { waitUntil() {} }
        );
        assert.strictEqual((await countPromoRedemptions(db, "promo_EXPONE")).promoCount, 1);
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "Atomic D1 promo_redemptions prevents concurrent Express create race for max_redemptions=1",
    async () => {
      const origFetch = global.fetch;
      const rawDb = await makeFreshStateDb();
      const promo = makePromoMock("RACEONE", { percent: 10, maxRedemptions: 1 });

      // Async-hop D1 wrapper so non-atomic SELECT+INSERT interleaves across requests.
      const hop = () => new Promise((resolve) => setTimeout(resolve, 5));
      const wrapStmt = (stmt) => ({
        bind(...args) {
          return wrapStmt(stmt.bind(...args));
        },
        async run() {
          await hop();
          return stmt.run();
        },
        async first(col) {
          await hop();
          return stmt.first(col);
        },
        async all() {
          await hop();
          return stmt.all();
        }
      });
      const asyncDb = {
        prepare(sql) {
          return wrapStmt(rawDb.prepare(sql));
        },
        batch(stmts) {
          return rawDb.batch(stmts);
        }
      };

      const canceledPis = [];
      let piSeq = 0;
      try {
        global.fetch = makeFetchMock(async (url, opts) => {
          if (url.includes("/v1/promotion_codes")) {
            return new Response(JSON.stringify({ data: [promo] }), { status: 200 });
          }
          if (
            url.includes("/v1/payment_intents") &&
            opts &&
            opts.method === "POST" &&
            !url.includes("/cancel")
          ) {
            piSeq++;
            return new Response(
              JSON.stringify({
                id: `pi_test_race_${piSeq}`,
                client_secret: `pi_test_race_${piSeq}_secret`
              }),
              { status: 200 }
            );
          }
          if (url.includes("/cancel")) {
            canceledPis.push(url);
            return new Response(JSON.stringify({ id: "pi_canceled", status: "canceled" }), {
              status: 200
            });
          }
          return null;
        });

        const env = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          STRIPE_TAX_ENABLED: "false",
          STATE_DB: asyncDb
        };
        const makeReq = () =>
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              discountCode: "RACEONE",
              shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
            })
          });

        const [res1, res2] = await Promise.all([
          worker.fetch(makeReq(), env, { waitUntil() {} }),
          worker.fetch(makeReq(), env, { waitUntil() {} })
        ]);
        const [body1, body2] = await Promise.all([res1.json(), res2.json()]);
        const pairs = [
          { status: res1.status, body: body1 },
          { status: res2.status, body: body2 }
        ];
        const winners = pairs.filter((p) => p.status === 200);
        const losers = pairs.filter((p) => p.status === 400);
        assert.strictEqual(winners.length, 1, `expected 1 winner, got ${JSON.stringify(pairs)}`);
        assert.strictEqual(losers.length, 1, `expected 1 loser, got ${JSON.stringify(pairs)}`);
        assert.strictEqual(losers[0].body.promo && losers[0].body.promo.reason, "expired");
        assert.strictEqual(canceledPis.length, 1, "rejected PaymentIntent must be canceled");

        const rowsRes = await rawDb
          .prepare("SELECT session_id, state FROM promo_redemptions WHERE promo_id = ?")
          .bind("promo_RACEONE")
          .all();
        const activeRows = (rowsRes.results || []).filter((r) => r.state === "active");
        assert.strictEqual(
          activeRows.length,
          1,
          "promo_redemptions must have exactly 1 active row"
        );
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "Express checkout fails closed and cancels PaymentIntent when D1 reserve throws for capped promo",
    async () => {
      const origFetch = global.fetch;
      const rawDb = await makeFreshStateDb();
      const promo = makePromoMock("D1ERR1", { percent: 10, maxRedemptions: 1 });

      // Fail only on INSERT INTO promo_redemptions so pre-check passes and reserve throws.
      const failingDb = {
        prepare(sql) {
          if (/INSERT INTO promo_redemptions/i.test(sql)) {
            return {
              bind() {
                return {
                  async run() {
                    throw new Error("D1_ERROR: database is locked");
                  }
                };
              }
            };
          }
          return rawDb.prepare(sql);
        },
        batch(stmts) {
          return rawDb.batch(stmts);
        }
      };

      const canceledPis = [];
      try {
        global.fetch = makeFetchMock(async (url, opts) => {
          if (url.includes("/v1/promotion_codes")) {
            return new Response(JSON.stringify({ data: [promo] }), { status: 200 });
          }
          if (
            url.includes("/v1/payment_intents") &&
            opts &&
            opts.method === "POST" &&
            !url.includes("/cancel")
          ) {
            return new Response(
              JSON.stringify({
                id: "pi_test_d1_err",
                client_secret: "pi_test_d1_err_secret"
              }),
              { status: 200 }
            );
          }
          if (url.includes("/cancel")) {
            canceledPis.push(url);
            return new Response(JSON.stringify({ id: "pi_test_d1_err", status: "canceled" }), {
              status: 200
            });
          }
          return null;
        });

        const env = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          STRIPE_TAX_ENABLED: "false",
          STATE_DB: failingDb
        };
        const res = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              discountCode: "D1ERR1",
              shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
            })
          }),
          env,
          { waitUntil() {} }
        );
        const body = await res.json();
        assert.strictEqual(res.status, 503, `expected 503 on D1 error, got ${res.status}`);
        assert.strictEqual(body.promo && body.promo.reason, "unavailable");
        assert.strictEqual(canceledPis.length, 1, "PaymentIntent must be canceled on D1 error");
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "Fix 2: payment_intent.succeeded commits Stripe Tax transaction (idempotent on already-used, retryable on 5xx)",
    async () => {
      const origFetch = global.fetch;
      const webhookModLocal = await import(
        pathToFileURL(path.join(ROOT, "workers/routes/stripe-webhook.js")).href
      );
      const env = {
        SITE_ORIGIN: SITE,
        STRIPE_SECRET_KEY: "sk_test_tax"
      };
      const baseEvent = {
        type: "payment_intent.succeeded",
        data: {
          object: {
            id: "pi_test_tax_commit",
            amount: 2500,
            amount_received: 2500,
            currency: "usd",
            created: 1700000000,
            metadata: {
              yl_checkout_flow: "express",
              yl_tax_calculation_id: "taxcalc_abc_123",
              yl_subtotal_cents: "2300",
              yl_shipping_cents: "0",
              yl_tax_cents: "200",
              yl_has_physical: "true"
            }
          }
        }
      };

      try {
        // 2a. Normal creation
        let seenTaxBody = null;
        let seenIdem = null;
        global.fetch = async (url, opts) => {
          if (String(url).includes("/v1/tax/transactions/create_from_calculation")) {
            seenTaxBody = new URLSearchParams(opts.body);
            seenIdem = opts.headers["Idempotency-Key"];
            return new Response(JSON.stringify({ id: "tax_tx_999" }), { status: 200 });
          }
          throw new Error("Unexpected fetch: " + url);
        };
        const outOk = await webhookModLocal.processStripeEvent(baseEvent, env, { waitUntil() {} });
        assert.strictEqual(seenTaxBody.get("calculation"), "taxcalc_abc_123");
        assert.strictEqual(seenTaxBody.get("reference"), "pi_test_tax_commit");
        assert.strictEqual(seenIdem, "tax-tx:pi_test_tax_commit");
        assert.strictEqual(outOk.taxTransaction.ok, true);
        assert.strictEqual(outOk.taxTransaction.transactionId, "tax_tx_999");

        // 2b. Already-used 400 succeeds idempotently
        global.fetch = async (url) => {
          if (String(url).includes("/v1/tax/transactions/create_from_calculation")) {
            return new Response(
              JSON.stringify({
                error: { code: "tax_calculation_already_used", message: "Already used" }
              }),
              { status: 400 }
            );
          }
          throw new Error("Unexpected fetch: " + url);
        };
        const outDup = await webhookModLocal.processStripeEvent(baseEvent, env, { waitUntil() {} });
        assert.strictEqual(outDup.taxTransaction.ok, true);
        assert.strictEqual(outDup.taxTransaction.alreadyRecorded, true);

        // 2c. 500 pushes retryable failure so Stripe retries
        global.fetch = async (url) => {
          if (String(url).includes("/v1/tax/transactions/create_from_calculation")) {
            return new Response(JSON.stringify({ error: { message: "Internal error" } }), {
              status: 500
            });
          }
          throw new Error("Unexpected fetch: " + url);
        };
        await assert.rejects(
          () => webhookModLocal.processStripeEvent(baseEvent, env, { waitUntil() {} }),
          /tax-transaction/
        );
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "Fix 3: charge.refunded restores ALL gift cards for Express pi_ (throws on GET 500) & reclaimUnpaidHolds cancels pi_ + releases D1 promo",
    async () => {
      const origFetch = global.fetch;
      const webhookModLocal = await import(
        pathToFileURL(path.join(ROOT, "workers/routes/stripe-webhook.js")).href
      );
      const ns = makeNamespace(GiftCardLedger);
      const db = await makeFreshStateDb();
      const env = {
        SITE_ORIGIN: SITE,
        STRIPE_SECRET_KEY: "sk_test_refund",
        GIFT_CARD_LEDGER: ns,
        STATE_DB: db
      };
      const codeA = "YALL-RFD1-0001-AAAA";
      const codeB = "YALL-RFD2-0002-BBBB";
      await giftCardLedger(env, codeA).issue({
        initialCents: 1000,
        recipientEmail: "a@x.com",
        source: "t"
      });
      await giftCardLedger(env, codeB).issue({
        initialCents: 1500,
        recipientEmail: "b@x.com",
        source: "t"
      });
      await giftCardLedger(env, codeA).reserve({ sessionId: "pi_express_ref_1", cents: 1000 });
      await giftCardLedger(env, codeB).reserve({ sessionId: "pi_express_ref_1", cents: 1200 });
      await giftCardLedger(env, codeA).commit({ sessionId: "pi_express_ref_1" });
      await giftCardLedger(env, codeB).commit({ sessionId: "pi_express_ref_1" });

      const piObject = {
        id: "pi_express_ref_1",
        metadata: {
          yl_checkout_flow: "express",
          gift_card_redemptions: JSON.stringify([
            { c: codeA, a: 1000, g: 1000, s: 0 },
            { c: codeB, a: 1200, g: 800, s: 400 }
          ])
        }
      };

      try {
        // 3a. Non-404 GET failure throws so Stripe retries
        global.fetch = async (url) => {
          if (String(url).includes("/checkout/sessions?payment_intent=")) {
            return new Response(JSON.stringify({ data: [] }), { status: 200 });
          }
          if (String(url).includes("/payment_intents/pi_express_ref_1")) {
            return new Response(JSON.stringify({ error: { message: "down" } }), { status: 500 });
          }
          throw new Error("Unexpected fetch: " + url);
        };
        await assert.rejects(
          () =>
            webhookModLocal.processStripeEvent(
              {
                type: "charge.refunded",
                data: {
                  object: {
                    id: "ch_exp_1",
                    payment_intent: "pi_express_ref_1",
                    amount: 500,
                    amount_refunded: 500,
                    refunded: true
                  }
                }
              },
              env,
              { waitUntil() {} }
            ),
          /payment intent/i
        );

        // 3b. Full refund restores BOTH gift cards
        global.fetch = async (url) => {
          if (String(url).includes("/checkout/sessions?payment_intent=")) {
            return new Response(JSON.stringify({ data: [] }), { status: 200 });
          }
          if (String(url).includes("/payment_intents/pi_express_ref_1")) {
            return new Response(JSON.stringify(piObject), { status: 200 });
          }
          throw new Error("Unexpected fetch: " + url);
        };
        await webhookModLocal.processStripeEvent(
          {
            type: "charge.refunded",
            data: {
              object: {
                id: "ch_exp_1",
                payment_intent: "pi_express_ref_1",
                amount: 500,
                amount_refunded: 500,
                refunded: true
              }
            }
          },
          env,
          { waitUntil() {} }
        );
        assert.strictEqual((await giftCardLedger(env, codeA).getBalance()).balanceCents, 1000);
        assert.strictEqual((await giftCardLedger(env, codeB).getBalance()).balanceCents, 1500);

        // 3c. reclaimUnpaidHolds cancels prior pi_ hold (already-canceled OK) & releases D1 promo
        const codeC = "YALL-RCLM-0003-CCCC";
        await giftCardLedger(env, codeC).issue({
          initialCents: 1000,
          recipientEmail: "c@x.com",
          source: "t"
        });
        await giftCardLedger(env, codeC).reserve({ sessionId: "pi_prior_abandoned", cents: 1000 });
        await reservePromoRedemption(db, {
          sessionId: "pi_prior_abandoned",
          promoId: "promo_RECLAIM1",
          couponId: null,
          code: "RECLAIM1",
          maxPromoRedemptions: 1,
          maxCouponRedemptions: null,
          stripePromoTimesRedeemed: 0,
          stripeCouponTimesRedeemed: 0
        });
        let canceledPrior = false;
        global.fetch = makeFetchMock(async (url, opts) => {
          if (String(url).includes("/payment_intents/pi_prior_abandoned/cancel")) {
            canceledPrior = true;
            return new Response(
              JSON.stringify({
                error: {
                  code: "payment_intent_unexpected_state",
                  message:
                    "This PaymentIntent could not be canceled because it has a status of canceled.",
                  payment_intent: { status: "canceled" }
                }
              }),
              { status: 400 }
            );
          }
          if (String(url).includes("/v1/payment_intents") && opts && opts.method === "POST") {
            return new Response(
              JSON.stringify({ id: "pi_new_after_reclaim", client_secret: "pi_new_secret" }),
              { status: 200 }
            );
          }
          return null;
        });
        const rReclaim = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              giftCardCodes: [codeC],
              priorSessions: ["pi_prior_abandoned"],
              shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
            })
          }),
          { ...env, STRIPE_TAX_ENABLED: "false" },
          { waitUntil() {} }
        );
        const dReclaim = await rReclaim.json();
        assert.strictEqual(rReclaim.status, 200, JSON.stringify(dReclaim));
        assert.strictEqual(canceledPrior, true, "cancels prior pi_ hold before reusing card");
        assert.strictEqual((await countPromoRedemptions(db, "promo_RECLAIM1")).promoCount, 0);
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "Fix 4: Multi-card + promo stacking + shipping coverage + post-GC tax + <50c refusal + sorted 409 unwind + webhook settle",
    async () => {
      const origFetch = global.fetch;
      const db = await makeFreshStateDb();
      const ns = makeNamespace(GiftCardLedger);
      const webhookModLocal = await import(
        pathToFileURL(path.join(ROOT, "workers/routes/stripe-webhook.js")).href
      );
      const env = {
        SITE_ORIGIN: SITE,
        STRIPE_SECRET_KEY: "sk_test_stack",
        STRIPE_TAX_ENABLED: "true",
        GIFT_CARD_LEDGER: ns,
        STATE_DB: db
      };
      const promo = makePromoMock("STACK10", { percent: 10, maxRedemptions: 1 });
      const cardA = "YALL-AAAA-0001-STCK";
      const cardZ = "YALL-ZZZZ-0002-STCK";
      const unitCents = Math.round(sampleProduct.price * 100);
      // Pick promo (10% off goods) + 2 cards that cover remaining goods + partial shipping
      const promoCents = Math.round(unitCents * 0.1);
      const remGoods = unitCents - promoCents;
      const cardABal = Math.min(500, remGoods);
      const cardZBal = remGoods - cardABal + 400; // covers remaining goods + $4 of $10 shipping

      await giftCardLedger(env, cardA).issue({
        initialCents: cardABal,
        recipientEmail: "a@x.com",
        source: "t"
      });
      await giftCardLedger(env, cardZ).issue({
        initialCents: cardZBal,
        recipientEmail: "z@x.com",
        source: "t"
      });

      try {
        let taxParams = null;
        let lastPiParams = null;
        global.fetch = makeFetchMock(async (url, opts) => {
          if (String(url).includes("/v1/promotion_codes")) {
            return new Response(JSON.stringify({ data: [promo] }), { status: 200 });
          }
          if (String(url).includes("/v1/tax/calculations")) {
            taxParams = new URLSearchParams(opts.body);
            return new Response(JSON.stringify({ id: "taxcalc_stack", tax_amount_exclusive: 42 }), {
              status: 200
            });
          }
          if (String(url).includes("/v1/tax/transactions/create_from_calculation")) {
            return new Response(JSON.stringify({ id: "tax_tx_stack" }), { status: 200 });
          }
          if (String(url).includes("api.resend.com")) {
            return new Response(JSON.stringify({ id: "email_mock" }), { status: 200 });
          }
          if (
            String(url).includes("/v1/payment_intents") &&
            opts &&
            opts.method === "POST" &&
            !url.includes("/cancel")
          ) {
            lastPiParams = new URLSearchParams(opts.body);
            return new Response(
              JSON.stringify({ id: "pi_stack_ok", client_secret: "pi_stack_ok_secret" }),
              { status: 200 }
            );
          }
          if (String(url).includes("/cancel")) {
            return new Response(JSON.stringify({ id: "pi_canceled", status: "canceled" }), {
              status: 200
            });
          }
          return null;
        });

        // 4a. >5 gift cards refused
        const rTooMany = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "quote",
              items: [{ id: sampleProduct.id, qty: 1 }],
              giftCardCodes: [
                "YALL-1111-1111-1111",
                "YALL-2222-2222-2222",
                "YALL-3333-3333-3333",
                "YALL-4444-4444-4444",
                "YALL-5555-5555-5555",
                "YALL-6666-6666-6666"
              ]
            })
          }),
          env,
          { waitUntil() {} }
        );
        assert.strictEqual(rTooMany.status, 400);

        // 4b. Stacked create: promo + 2 cards covering all goods + $4 of $10 shipping
        const rCreate = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              discountCode: "STACK10",
              giftCardCodes: [cardA, cardZ],
              shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
            })
          }),
          env,
          { waitUntil() {} }
        );
        const dCreate = await rCreate.json();
        assert.strictEqual(rCreate.status, 200, JSON.stringify(dCreate));
        assert.strictEqual(dCreate.discountCents, promoCents);
        assert.strictEqual(dCreate.giftCardDiscountCents, cardABal + cardZBal);
        assert.strictEqual(dCreate.giftCardShippingAppliedCents, 400);
        assert.strictEqual(dCreate.shippingCents, 600);
        assert.strictEqual(dCreate.amountCents, 642);
        // Tax must be calculated on post-discount goods (0) + post-GC shipping (600)
        assert.strictEqual(taxParams.get("line_items[0][amount]"), "0");
        assert.strictEqual(taxParams.get("shipping_cost[amount]"), "600");
        // Display line items must sum exactly to amountCents
        const lineSum = dCreate.lineItems.reduce((sum, li) => sum + li.amount, 0);
        assert.strictEqual(lineSum, dCreate.amountCents, "displayLineItems sum equals amountCents");
        assert(
          dCreate.shippingRates[0].displayName.toLowerCase().includes("gift card"),
          "shipping rate label indicates gift card coverage"
        );

        // Webhook settles both cards with zero false trimming!
        const meta = Object.fromEntries(
          Array.from(lastPiParams.entries())
            .filter(([k]) => k.startsWith("metadata["))
            .map(([k, v]) => [k.slice(9, -1), v])
        );
        await webhookModLocal.processStripeEvent(
          {
            type: "payment_intent.succeeded",
            data: {
              object: {
                id: "pi_stack_ok",
                amount: 642,
                amount_received: 642,
                currency: "usd",
                created: 1700000000,
                metadata: meta
              }
            }
          },
          { ...env, STRIPE_SECRET_KEY: "sk_test_stack", RESEND_API_KEY: "re_test_mock" },
          { waitUntil() {} }
        );
        assert.strictEqual((await giftCardLedger(env, cardA).getBalance()).balanceCents, 0);
        assert.strictEqual((await giftCardLedger(env, cardZ).getBalance()).balanceCents, 0);
        assert.strictEqual((await countPromoRedemptions(db, "promo_STACK10")).promoCount, 1);

        // 4c. Amount due < 50c refused on create
        const cardFull = "YALL-FULL-0001-ZERO";
        await giftCardLedger(env, cardFull).issue({
          initialCents: unitCents + 1000,
          recipientEmail: "f@x.com",
          source: "t"
        });
        const rZero = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              giftCardCodes: [cardFull],
              shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
            })
          }),
          { ...env, STRIPE_TAX_ENABLED: "false" },
          { waitUntil() {} }
        );
        assert.strictEqual(rZero.status, 400);

        // 4d. Sorted 2nd-card 409 unwinds 1st card + D1 promo + PI and names the changed card
        const db2 = await makeFreshStateDb();
        const card1 = "YALL-AAAA-9991-RACE";
        const card2 = "YALL-ZZZZ-9992-RACE";
        await giftCardLedger(env, card1).issue({
          initialCents: 400,
          recipientEmail: "1@x.com",
          source: "t"
        });
        await giftCardLedger(env, card2).issue({
          initialCents: 600,
          recipientEmail: "2@x.com",
          source: "t"
        });
        let piCanceledOnRace = false;
        global.fetch = makeFetchMock(async (url, opts) => {
          if (String(url).includes("/v1/promotion_codes")) {
            return new Response(
              JSON.stringify({
                data: [makePromoMock("RACE10", { percent: 10, maxRedemptions: 1 })]
              }),
              { status: 200 }
            );
          }
          if (
            String(url).includes("/v1/payment_intents") &&
            opts &&
            opts.method === "POST" &&
            !url.includes("/cancel")
          ) {
            // Drain 2nd card (sorted order: AAAA reserves first, ZZZZ fails!)
            await giftCardLedger(env, card2).reserve({ sessionId: "cs_other", cents: 500 });
            return new Response(
              JSON.stringify({ id: "pi_race_unwind", client_secret: "pi_race_secret" }),
              { status: 200 }
            );
          }
          if (String(url).includes("/payment_intents/pi_race_unwind/cancel")) {
            piCanceledOnRace = true;
            return new Response(JSON.stringify({ id: "pi_race_unwind", status: "canceled" }), {
              status: 200
            });
          }
          return null;
        });
        const rRace = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              discountCode: "RACE10",
              giftCardCodes: [card2, card1],
              shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
            })
          }),
          { ...env, STATE_DB: db2, STRIPE_TAX_ENABLED: "false" },
          { waitUntil() {} }
        );
        const dRace = await rRace.json();
        assert.strictEqual(rRace.status, 409, JSON.stringify(dRace));
        assert.strictEqual(dRace.errorCode, "gift_card_conflict");
        assert.strictEqual(dRace.giftCardCode, card2);
        assert.strictEqual(piCanceledOnRace, true);
        assert.strictEqual((await giftCardLedger(env, card1).getBalance()).pendingCents, 0);
        assert.strictEqual((await countPromoRedemptions(db2, "promo_RACE10")).promoCount, 0);
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "Fix 3 (client): express-checkout.js persists paymentIntentId to yl-checkout-sessions and sends priorSessions",
    async () => {
      const store = new Map();
      const origWindow = global.window;
      const origFetch = global.fetch;
      const listeners = {};
      const sentBodies = [];
      try {
        global.window = {
          localStorage: {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => store.set(k, String(v))
          },
          location: { origin: SITE },
          Stripe: () => ({
            elements: () => ({
              update: () => {},
              submit: async () => ({}),
              create: () => ({
                on: (ev, cb) => {
                  listeners[ev] = cb;
                },
                mount: () => {},
                unmount: () => {},
                destroy: () => {}
              })
            }),
            confirmPayment: async () => ({ paymentIntent: { status: "succeeded" } })
          })
        };
        Object.defineProperty(global.window, "location", {
          configurable: true,
          get: () => ({ origin: SITE }),
          set: () => {}
        });
        // Seed an earlier abandoned PI
        store.set(
          "yl-checkout-sessions",
          JSON.stringify([{ id: "pi_earlier_hold_1", at: Date.now() }])
        );
        global.fetch = async (_url, opts) => {
          sentBodies.push(JSON.parse(opts.body));
          return {
            ok: true,
            json: async () => ({
              clientSecret: "pi_new_hold_2_secret",
              paymentIntentId: "pi_new_hold_2"
            })
          };
        };
        // Note: expressClient uses its IIFE `root` (global.window at require-time), so re-require fresh.
        delete require.cache[require.resolve(path.join(ROOT, "assets/js/express-checkout.js"))];
        const freshClient = require(path.join(ROOT, "assets/js/express-checkout.js"));
        await freshClient.mount({
          surface: "cart",
          pk: "pk_test_prior",
          mountEl: { hidden: true },
          fallbackEl: { hidden: false },
          amountCents: 2000,
          hasPhysicalItems: true,
          getPayload: () => ({
            items: [{ id: sampleProduct.id, qty: 1 }],
            giftCardCodes: ["YALL-ABCD-EFGH-2345"]
          })
        });
        listeners.confirm({
          billingDetails: { email: "b@x.com", name: "B" },
          shippingAddress: {
            name: "B",
            address: { country: "US", state: "SC", postal_code: "29356" }
          },
          paymentFailed: () => {}
        });
        await new Promise((r) => setTimeout(r, 20));
        assert.deepStrictEqual(sentBodies[0].priorSessions, ["pi_earlier_hold_1"]);
        const saved = JSON.parse(store.get("yl-checkout-sessions"));
        assert(
          saved.some((e) => e.id === "pi_new_hold_2"),
          "persisted created paymentIntentId"
        );
        freshClient.unmount("cart");
      } finally {
        global.window = origWindow;
        global.fetch = origFetch;
      }
    }
  );

  // -------------------------------------------------------------------------
  // 7. Mount Lifecycle, PDP Sold-Out Sync, Theme Observer & SW Precache
  // -------------------------------------------------------------------------
  console.log("\n--- 7. Mount Lifecycle, PDP Stock Sync, Theme Observer & SW Precache ---");

  await checkAsync(
    "mount() keeps mountEl visible with data-express-loading during element.mount() and clears on ready/loaderror",
    async () => {
      const origWindow = global.window;
      const origDoc = global.document;
      const listeners = {};
      let mountHiddenAtCall = null;
      let mountInertAtCall = null;
      let mountLoadingAttrAtCall = null;
      let mountAriaHiddenAtCall = null;
      let mountCount = 0;
      let destroyCount = 0;
      const updates = [];

      try {
        global.window = {
          location: { origin: SITE },
          Stripe: () => ({
            elements: () => ({
              update: (u) => updates.push(u),
              create: () => ({
                on: (ev, cb) => {
                  listeners[ev] = cb;
                },
                mount: (el) => {
                  mountCount++;
                  mountHiddenAtCall = el.hidden;
                  mountInertAtCall = el.inert;
                  mountLoadingAttrAtCall = el.getAttribute("data-express-loading");
                  mountAriaHiddenAtCall = el.getAttribute("aria-hidden");
                },
                unmount: () => {},
                destroy: () => {
                  destroyCount++;
                }
              })
            })
          })
        };

        delete require.cache[require.resolve(path.join(ROOT, "assets/js/express-checkout.js"))];
        const freshClient = require(path.join(ROOT, "assets/js/express-checkout.js"));

        const attrs = new Map();
        const mountEl = {
          hidden: true,
          inert: false,
          setAttribute: (k, v) => attrs.set(k, String(v)),
          getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
          removeAttribute: (k) => attrs.delete(k)
        };
        const fallbackEl = { hidden: false };

        await freshClient.mount({
          surface: "cart",
          pk: "pk_test_loading",
          mountEl,
          fallbackEl,
          amountCents: 3000
        });

        assert.strictEqual(mountCount, 1, "mounted once");
        assert.strictEqual(mountHiddenAtCall, false, "mountEl.hidden is false during mount()");
        assert.strictEqual(mountInertAtCall, true, "mountEl.inert is true during mount()");
        assert.strictEqual(
          mountLoadingAttrAtCall,
          "true",
          "mountEl has data-express-loading='true' during mount()"
        );
        assert.strictEqual(
          mountAriaHiddenAtCall,
          "true",
          "mountEl has aria-hidden='true' during mount()"
        );
        assert.strictEqual(fallbackEl.hidden, false, "fallback remains visible while loading");

        // Re-syncing before ready keeps loading state and updates amount in place
        await freshClient.mount({
          surface: "cart",
          pk: "pk_test_loading",
          mountEl,
          fallbackEl,
          amountCents: 4500
        });
        assert.strictEqual(mountCount, 1, "did not remount on amount update");
        assert.strictEqual(destroyCount, 0, "did not destroy on amount update");
        assert.deepStrictEqual(updates, [{ amount: 4500 }]);
        assert.strictEqual(mountEl.hidden, false, "remains unhidden while awaiting ready");
        assert.strictEqual(mountEl.inert, true, "remains inert while awaiting ready");
        assert.strictEqual(mountEl.getAttribute("data-express-loading"), "true");
        assert.strictEqual(mountEl.getAttribute("aria-hidden"), "true");

        // ready with wallet -> visible, loading/inert/aria-hidden cleared, fallback hidden
        listeners.ready({ availablePaymentMethods: { googlePay: true } });
        assert.strictEqual(mountEl.hidden, false);
        assert.strictEqual(mountEl.inert, false);
        assert.strictEqual(mountEl.getAttribute("data-express-loading"), null);
        assert.strictEqual(mountEl.getAttribute("aria-hidden"), null);
        assert.strictEqual(fallbackEl.hidden, true);

        // ready with no wallets -> hidden, loading/inert/aria-hidden cleared, fallback visible
        listeners.ready({ availablePaymentMethods: {} });
        assert.strictEqual(mountEl.hidden, true);
        assert.strictEqual(mountEl.inert, false);
        assert.strictEqual(mountEl.getAttribute("data-express-loading"), null);
        assert.strictEqual(mountEl.getAttribute("aria-hidden"), null);
        assert.strictEqual(fallbackEl.hidden, false);

        // loaderror -> hidden, loading/inert/aria-hidden cleared, fallback visible
        listeners.loaderror();
        assert.strictEqual(mountEl.hidden, true);
        assert.strictEqual(mountEl.inert, false);
        assert.strictEqual(mountEl.getAttribute("data-express-loading"), null);
        assert.strictEqual(mountEl.getAttribute("aria-hidden"), null);
        assert.strictEqual(fallbackEl.hidden, false);

        // unmount while still loading -> hidden, loading/inert/aria-hidden cleared, fallback visible
        freshClient.unmount("cart");
        await freshClient.mount({
          surface: "cart",
          pk: "pk_test_loading",
          mountEl,
          fallbackEl,
          amountCents: 4500
        });
        assert.strictEqual(mountEl.inert, true, "re-mounted slot is inert while loading");
        assert.strictEqual(mountEl.getAttribute("aria-hidden"), "true");
        assert.strictEqual(mountEl.getAttribute("data-express-loading"), "true");
        freshClient.unmount("cart");
        assert.strictEqual(mountEl.hidden, true, "unmount hides mountEl");
        assert.strictEqual(mountEl.inert, false, "unmount clears inert");
        assert.strictEqual(mountEl.getAttribute("data-express-loading"), null);
        assert.strictEqual(mountEl.getAttribute("aria-hidden"), null);
        assert.strictEqual(fallbackEl.hidden, false, "unmount restores fallback");
      } finally {
        global.window = origWindow;
        global.document = origDoc;
      }
    }
  );

  await checkAsync(
    "syncPdp hides & unmounts on hidden/disabled/aria-hidden and watchPdp observes hidden attribute",
    async () => {
      const origWindow = global.window;
      const origDoc = global.document;
      const origMO = global.MutationObserver;
      let mountCount = 0;
      let unmountCount = 0;
      const observedConfigs = [];

      try {
        global.window = {
          location: { origin: SITE },
          Stripe: () => ({
            elements: () => ({
              update: () => {},
              create: () => ({
                on: () => {},
                mount: () => {
                  mountCount++;
                },
                unmount: () => {
                  unmountCount++;
                },
                destroy: () => {}
              })
            })
          })
        };

        const mountAttrs = new Map();
        const mountEl = {
          hidden: true,
          setAttribute: (k, v) => mountAttrs.set(k, String(v)),
          getAttribute: (k) => (mountAttrs.has(k) ? mountAttrs.get(k) : null),
          removeAttribute: (k) => mountAttrs.delete(k)
        };
        const fallbackEl = { hidden: false };
        const buyAttrs = new Map([["data-item-price", "30.00"]]);
        const buyBtn = {
          disabled: false,
          hidden: false,
          dataset: { itemPrice: "30.00" },
          getAttribute: (k) => (buyAttrs.has(k) ? buyAttrs.get(k) : null),
          setAttribute: (k, v) => buyAttrs.set(k, String(v))
        };
        const actionsEl = {};

        global.MutationObserver = class MockMO {
          constructor(cb) {
            this.cb = cb;
          }
          observe(target, cfg) {
            observedConfigs.push({ target, cfg, cb: this.cb });
          }
          disconnect() {}
        };
        global.document = {
          documentElement: { getAttribute: () => "dark" },
          querySelector: (sel) => (sel === ".pdp-actions" ? actionsEl : null),
          getElementById: (id) =>
            id === "pdpExpressCheckout" ? mountEl : id === "pdpBuyNow" ? buyBtn : null
        };

        delete require.cache[require.resolve(path.join(ROOT, "assets/js/express-checkout.js"))];
        const freshClient = require(path.join(ROOT, "assets/js/express-checkout.js"));

        const pdpOpts = {
          pk: "pk_test_pdp",
          mountEl,
          buyNowBtn: buyBtn,
          fallbackEl,
          readBuyNowItem: () => ({ id: "tank-top", qty: 1 })
        };

        freshClient.watchPdp(pdpOpts);
        await new Promise((r) => setTimeout(r, 15));
        assert.strictEqual(mountCount, 1, "mounts when PDP variant is purchasable");
        const pdpObs = observedConfigs.find((o) => o.target === actionsEl);
        assert(pdpObs, "observes .pdp-actions");
        assert(
          pdpObs.cfg.attributeFilter.includes("hidden"),
          "watchPdp attributeFilter includes 'hidden'"
        );

        // Simulate syncPdpVariantActions setting buyBtn.hidden = true
        buyBtn.hidden = true;
        pdpObs.cb();
        await new Promise((r) => setTimeout(r, 15));
        assert.strictEqual(unmountCount, 1, "unmounts PDP controller when buyBtn.hidden is true");
        assert.strictEqual(mountEl.hidden, true, "hides #pdpExpressCheckout on sold-out variant");

        // Switch back to in-stock
        buyBtn.hidden = false;
        await freshClient.syncPdp(pdpOpts);
        assert.strictEqual(mountCount, 2, "remounts when switching back to in-stock variant");

        // aria-hidden="true" also unmounts
        buyBtn.setAttribute("aria-hidden", "true");
        await freshClient.syncPdp(pdpOpts);
        assert.strictEqual(unmountCount, 2, "unmounts when aria-hidden='true'");
        assert.strictEqual(mountEl.hidden, true);
      } finally {
        global.window = origWindow;
        global.document = origDoc;
        global.MutationObserver = origMO;
      }
    }
  );

  await checkAsync(
    "data-theme MutationObserver updates Stripe Elements appearance in place with zero remounts",
    async () => {
      const origWindow = global.window;
      const origDoc = global.document;
      const origMO = global.MutationObserver;
      const updates = [];
      let mountCount = 0;
      let themeCb = null;
      let currentTheme = "dark";

      try {
        global.window = {
          location: { origin: SITE },
          Stripe: () => ({
            elements: (cfg) => {
              assert.deepStrictEqual(cfg.appearance, { theme: "night" });
              return {
                update: (u) => updates.push(u),
                create: () => ({
                  on: () => {},
                  mount: () => {
                    mountCount++;
                  },
                  unmount: () => {},
                  destroy: () => {}
                })
              };
            }
          })
        };
        const docEl = {
          getAttribute: (k) => (k === "data-theme" ? currentTheme : null)
        };
        global.document = { documentElement: docEl };
        global.MutationObserver = class MockMO {
          constructor(cb) {
            themeCb = cb;
          }
          observe() {}
          disconnect() {}
        };

        delete require.cache[require.resolve(path.join(ROOT, "assets/js/express-checkout.js"))];
        const freshClient = require(path.join(ROOT, "assets/js/express-checkout.js"));

        await freshClient.mount({
          surface: "cart",
          pk: "pk_test_theme",
          mountEl: { hidden: true },
          fallbackEl: { hidden: false },
          amountCents: 2500
        });
        assert.strictEqual(mountCount, 1);
        assert(typeof themeCb === "function", "registered data-theme MutationObserver");

        currentTheme = "light";
        themeCb();
        currentTheme = "dark";
        themeCb();

        assert.strictEqual(mountCount, 1, "zero remounts on theme toggles");
        assert.deepStrictEqual(updates, [
          { appearance: { theme: "stripe" } },
          { appearance: { theme: "night" } }
        ]);
        freshClient.unmount("cart");
      } finally {
        global.window = origWindow;
        global.document = origDoc;
        global.MutationObserver = origMO;
      }
    }
  );

  check("sw.js ASSETS_TO_CACHE includes /assets/js/express-checkout.js", () => {
    const swSrc = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
    assert(
      swSrc.includes("'/assets/js/express-checkout.js'"),
      "sw.js precaches /assets/js/express-checkout.js"
    );
  });

  await checkAsync(
    "syncPdp applies positive and negative variant price deltas, free-shipping threshold, missing/malformed options, and zero-floor clamping",
    async () => {
      const origWindow = global.window;
      const origDoc = global.document;
      const origMO = global.MutationObserver;
      const createdAmounts = [];
      const updatedAmounts = [];
      const listeners = {};
      const observedConfigs = [];
      let mountCount = 0;
      let unmountCount = 0;

      try {
        global.window = {
          location: { origin: SITE },
          Stripe: () => ({
            elements: (cfg) => {
              createdAmounts.push(cfg.amount);
              return {
                update: (u) => {
                  if (typeof u.amount === "number") updatedAmounts.push(u.amount);
                },
                create: () => ({
                  on: (ev, cb) => {
                    listeners[ev] = cb;
                  },
                  mount: () => {
                    mountCount++;
                  },
                  unmount: () => {
                    unmountCount++;
                  },
                  destroy: () => {}
                })
              };
            }
          })
        };

        global.MutationObserver = class MockMO {
          constructor(cb) {
            this.cb = cb;
          }
          observe(target, cfg) {
            observedConfigs.push({ target, cfg, cb: this.cb });
          }
          disconnect() {}
        };

        const mountAttrs = new Map();
        const mountEl = {
          hidden: true,
          setAttribute: (k, v) => mountAttrs.set(k, String(v)),
          getAttribute: (k) => (mountAttrs.has(k) ? mountAttrs.get(k) : null),
          removeAttribute: (k) => mountAttrs.delete(k)
        };
        const fallbackEl = { hidden: false };
        const actionsEl = {};

        function makeBuyBtn(initialAttrs) {
          const map = new Map(Object.entries(initialAttrs));
          const dataset = {};
          const syncDataset = () => {
            dataset.itemPrice = map.get("data-item-price") || "";
            dataset.itemCustom1Options = map.get("data-item-custom1-options") || "";
            dataset.itemCustom1Value = map.get("data-item-custom1-value") || "";
          };
          syncDataset();
          return {
            disabled: false,
            hidden: false,
            dataset,
            getAttribute: (k) => (map.has(k) ? map.get(k) : null),
            setAttribute: (k, v) => {
              map.set(k, String(v));
              syncDataset();
            }
          };
        }

        // 1. Negative delta (Frankincense Salve: 2 oz = $20, 1 oz = $14 -> 3000c to 2400c)
        const salveBtn = makeBuyBtn({
          "data-item-price": "20.00",
          "data-item-custom1-options": "2 oz[+0.00]|1 oz[-6.00]",
          "data-item-custom1-value": "2 oz"
        });
        global.document = {
          documentElement: { getAttribute: () => "dark" },
          querySelector: (sel) => (sel === ".pdp-actions" ? actionsEl : null),
          getElementById: (id) =>
            id === "pdpExpressCheckout" ? mountEl : id === "pdpBuyNow" ? salveBtn : null
        };

        delete require.cache[require.resolve(path.join(ROOT, "assets/js/express-checkout.js"))];
        const freshClient = require(path.join(ROOT, "assets/js/express-checkout.js"));

        let currentQty = 1;
        let currentVariantLabel = "2 oz";
        const salveOpts = {
          pk: "pk_test_pdp_deltas",
          mountEl,
          buyNowBtn: salveBtn,
          fallbackEl,
          readBuyNowItem: () => ({
            id: "frankincense-salve",
            qty: currentQty,
            variantLabel: currentVariantLabel
          })
        };

        freshClient.watchPdp(salveOpts);
        await new Promise((r) => setTimeout(r, 15));
        assert.strictEqual(mountCount, 1, "mounted once for 2 oz salve");
        assert.strictEqual(createdAmounts[0], 3000, "2 oz ($20) + $10 shipping = 3000 cents");

        const pdpObs = observedConfigs.find((o) => o.target === actionsEl);
        assert(pdpObs, "watchPdp observes .pdp-actions");
        assert(
          pdpObs.cfg.attributeFilter.includes("data-item-custom1-options"),
          "watchPdp attributeFilter includes 'data-item-custom1-options'"
        );

        // Switch to 1 oz (-6.00 delta) -> updates in place to 2400 cents without remounting
        salveBtn.setAttribute("data-item-custom1-value", "1 oz");
        currentVariantLabel = "1 oz";
        pdpObs.cb();
        await new Promise((r) => setTimeout(r, 15));
        assert.strictEqual(mountCount, 1, "no remount on negative-delta variant switch");
        assert.strictEqual(
          updatedAmounts[updatedAmounts.length - 1],
          2400,
          "1 oz ($14) + $10 shipping = 2400 cents"
        );

        // Fallback to data-item-custom1-value when item.variantLabel is omitted
        salveBtn.setAttribute("data-item-custom1-value", "2 oz");
        currentVariantLabel = "";
        await freshClient.syncPdp(salveOpts);
        assert.strictEqual(
          updatedAmounts[updatedAmounts.length - 1],
          3000,
          "reads data-item-custom1-value when item.variantLabel is omitted"
        );

        // 2. Positive delta crossing 4000-cent free-shipping threshold (Backroad Soak: 10 oz $10, 24 oz $18)
        salveBtn.setAttribute("data-item-price", "10.00");
        salveBtn.setAttribute("data-item-custom1-options", "10 oz[+0.00]|24 oz[+8.00]");
        salveBtn.setAttribute("data-item-custom1-value", "24 oz");
        currentVariantLabel = "24 oz";
        currentQty = 1;
        await freshClient.syncPdp(salveOpts);
        assert.strictEqual(
          updatedAmounts[updatedAmounts.length - 1],
          2800,
          "1 x 24 oz ($18) + $10 shipping = 2800 cents"
        );
        let clickResolve = null;
        listeners.click({
          resolve: (r) => {
            clickResolve = r;
          }
        });
        assert.strictEqual(
          clickResolve.shippingRates[0].id,
          "standard-shipping",
          "1 x 24 oz uses standard shipping"
        );
        assert.strictEqual(clickResolve.shippingRates[0].amount, 1000);

        // Increase qty to 3 -> 3 x $18 = $54 (>= $40 threshold -> Free shipping, 5400 cents)
        currentQty = 3;
        await freshClient.syncPdp(salveOpts);
        assert.strictEqual(
          updatedAmounts[updatedAmounts.length - 1],
          5400,
          "3 x 24 oz ($54) crosses free-shipping threshold -> 5400 cents"
        );
        clickResolve = null;
        listeners.click({
          resolve: (r) => {
            clickResolve = r;
          }
        });
        assert.strictEqual(
          clickResolve.shippingRates[0].id,
          "free-shipping",
          "3 x 24 oz resolves free-shipping rate"
        );
        assert.strictEqual(clickResolve.shippingRates[0].amount, 0);

        // 3. Missing or malformed data-item-custom1-options keeps base data-item-price
        currentQty = 1;
        salveBtn.setAttribute("data-item-price", "22.00");
        salveBtn.setAttribute("data-item-custom1-options", "malformed-option|broken[abc]");
        salveBtn.setAttribute("data-item-custom1-value", "broken");
        currentVariantLabel = "broken";
        await freshClient.syncPdp(salveOpts);
        assert.strictEqual(
          updatedAmounts[updatedAmounts.length - 1],
          3200,
          "malformed options return 0 delta -> 2200 + 1000 shipping = 3200 cents"
        );

        salveBtn.setAttribute("data-item-custom1-options", "");
        await freshClient.syncPdp(salveOpts);
        assert.strictEqual(
          updatedAmounts[updatedAmounts.length - 1],
          3200,
          "missing options keep 3200 cents"
        );

        // 4. Zero-floor clamping: negative delta exceeding basePrice clamps to 0 and unmounts (< 50 cents)
        salveBtn.setAttribute("data-item-price", "10.00");
        salveBtn.setAttribute("data-item-custom1-options", "Regular[+0.00]|Promo[-15.00]");
        salveBtn.setAttribute("data-item-custom1-value", "Promo");
        currentVariantLabel = "Promo";
        const clampedRes = await freshClient.syncPdp(salveOpts);
        assert.strictEqual(clampedRes.mounted, false, "unmounts when clamped effective price is 0");
        assert.strictEqual(unmountCount, 1, "called element.unmount() on zero-floor clamp");
        assert.strictEqual(mountEl.hidden, true, "hides mountEl when clamped below 50 cents");
      } finally {
        global.window = origWindow;
        global.document = origDoc;
        global.MutationObserver = origMO;
      }
    }
  );

  await checkAsync(
    "Express Checkout payment_intent.succeeded gift order emails valid pi_... gift-note link without TypeError",
    async () => {
      const origFetch = global.fetch;
      const webhookModLocal = await import(
        pathToFileURL(path.join(ROOT, "workers/routes/stripe-webhook.js")).href
      );
      const giftNoteMod = await import(
        pathToFileURL(path.join(ROOT, "workers/routes/gift-note.js")).href
      );
      const piId = "pi_test_express_gift_e2e";
      const secret = "test-magic-link-secret-long-enough";
      const sent = [];

      const piObj = {
        id: piId,
        status: "succeeded",
        amount: 2500,
        amount_received: 2500,
        currency: "usd",
        created: 1700000000,
        receipt_email: "gifter@example.com",
        shipping: {
          name: "Taylor Gifter",
          address: { city: "Landrum", state: "SC", country: "US" }
        },
        metadata: {
          yl_checkout_flow: "express",
          yl_has_physical: "true",
          is_gift_order: "true",
          gift_message: "With love from Landrum!",
          yl_items: JSON.stringify([{ id: sampleProduct.id, n: sampleProduct.name, q: 1, a: 2500 }])
        }
      };

      try {
        global.fetch = async (url, init) => {
          const u = String(url);
          if (u.includes("api.resend.com")) {
            sent.push({
              body: JSON.parse((init && init.body) || "{}"),
              headers: (init && init.headers) || {}
            });
            return { ok: true, status: 200, json: async () => ({ id: "em_gift_1" }) };
          }
          if (u.includes(`/payment_intents/${piId}`)) {
            return { ok: true, status: 200, json: async () => piObj };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        };

        const env = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          MAGIC_LINK_SECRET: secret,
          ORDER_NOTIFY_EMAIL: "savanna@example.com",
          RESEND_API_KEY: "re_test_gift"
        };
        const out = await webhookModLocal.processStripeEvent(
          { id: "evt_pi_gift_1", type: "payment_intent.succeeded", data: { object: piObj } },
          env,
          { waitUntil() {} }
        );
        assert.strictEqual(
          out.giftNote && out.giftNote.emailed,
          "savanna@example.com",
          "webhook emailed gift-note link for Express Checkout gift order"
        );
        const giftMail = sent.find(
          (m) => m.headers["Idempotency-Key"] === `gift-note-email-${piId}`
        );
        assert.ok(giftMail, "Resend received gift-note email for pi_...");
        const linkMatch = /https:\/\/[^\s"<]+\/api\/gift-note\?session_id=[^\s"<]+/.exec(
          giftMail.body.text
        );
        assert.ok(linkMatch, "gift-note email contains signed /api/gift-note link");

        const printRes = await giftNoteMod.handleGiftNote(new Request(linkMatch[0]), {
          MAGIC_LINK_SECRET: secret,
          STRIPE_SECRET_KEY: "sk_test_express",
          fetchImpl: global.fetch
        });
        assert.strictEqual(
          printRes.status,
          200,
          "handleGiftNote renders 200 for signed pi_... link"
        );
        const html = await printRes.text();
        assert.ok(html.includes("With love from Landrum!"), "rendered gift note contains message");
        assert.ok(
          html.includes("&mdash; Taylor"),
          "rendered gift note signs with buyer first name"
        );
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  // -------------------------------------------------------------------------
  // 8. Billing Address Collection, Error & Reconciliation Parity, PDP Net Totals
  // -------------------------------------------------------------------------
  console.log("\n--- 8. Billing Address, Error Parity & PDP Net Totals ---");

  check(
    "hasTaxableExpressItems matches calculateExpressTax taxable-line and shipping rules",
    () => {
      assert.strictEqual(
        checkoutInternals.hasTaxableExpressItems([{ unitAmount: 2500, qty: 1, noTax: true }], 0),
        false,
        "noTax: true item with $0 shipping is non-taxable"
      );
      assert.strictEqual(
        checkoutInternals.hasTaxableExpressItems([{ unitAmount: 0, qty: 1, noTax: false }], 0),
        false,
        "$0 item with $0 shipping is non-taxable"
      );
      assert.strictEqual(
        checkoutInternals.hasTaxableExpressItems([{ unitAmount: 2500, qty: 1, noTax: true }], 1000),
        true,
        "positive shipping makes order taxable even if lines are noTax"
      );
      assert.strictEqual(
        checkoutInternals.hasTaxableExpressItems([{ unitAmount: 2500, qty: 1, noTax: false }], 0),
        true,
        "positive taxable line makes order taxable"
      );
    }
  );

  await checkAsync(
    "Worker emits structured errorCode values for express validation errors",
    async () => {
      const origFetch = global.fetch;
      try {
        global.fetch = makeFetchMock();
        const env = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          STRIPE_TAX_ENABLED: "true"
        };

        // Non-US shipping
        const resNonUs = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "quote",
              items: [{ id: sampleProduct.id, qty: 1 }],
              shippingAddress: { country: "CA", state: "ON", postal_code: "M5V" }
            })
          }),
          env,
          { waitUntil() {} }
        );
        const dataNonUs = await resNonUs.json();
        assert.strictEqual(resNonUs.status, 400);
        assert.strictEqual(dataNonUs.errorCode, "express_us_shipping_only");

        // Unknown market pickup returns HTTP 409 pickup_market_unavailable
        const resPickup = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              pickupMarket: "Landrum Farmers Market"
            })
          }),
          env,
          { waitUntil() {} }
        );
        const dataPickup = await resPickup.json();
        assert.strictEqual(resPickup.status, 409);
        assert.strictEqual(dataPickup.errorCode, "pickup_market_unavailable");

        // Shipped physical order without US shipping address returns 400 express_shipping_address_required
        const resNoShipAddr = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }]
            })
          }),
          env,
          { waitUntil() {} }
        );
        const dataNoShipAddr = await resNoShipAddr.json();
        assert.strictEqual(resNoShipAddr.status, 400);
        assert.strictEqual(dataNoShipAddr.errorCode, "express_shipping_address_required");

        // Missing digital billing tax address
        const resBillingTax = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [
                {
                  id: "yallternative-gift-card",
                  qty: 1,
                  variant: "Preset $25",
                  giftRecipientEmail: "friend@example.com"
                }
              ]
            })
          }),
          env,
          { waitUntil() {} }
        );
        const dataBillingTax = await resBillingTax.json();
        assert.strictEqual(resBillingTax.status, 400);
        assert.strictEqual(dataBillingTax.errorCode, "express_billing_tax_address_required");

        // Sub-minimum charge (< 50 cents)
        const ledger = await makeRealLedger("YALL-FULL-COVR-9999", 5000);
        const resBelowMin = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              giftCardCode: "YALL-FULL-COVR-9999",
              shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
            })
          }),
          { ...env, STRIPE_TAX_ENABLED: "false", GIFT_CARD_LEDGER: ledger },
          { waitUntil() {} }
        );
        const dataBelowMin = await resBelowMin.json();
        assert.strictEqual(resBelowMin.status, 400);
        assert.strictEqual(dataBelowMin.errorCode, "express_below_minimum");
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "Client click resolves billingAddressRequired: true for digital orders, submits billingAddress on confirm, and handles post-tax delta fallback",
    async () => {
      const origWindow = global.window;
      const origFetch = global.fetch;
      const listeners = {};
      const updatedAmounts = [];
      let updateShouldThrow = false;
      let confirmShouldError = false;
      let postedCreateBody = null;
      let redirectedTo = null;
      const errors = [];
      let paymentFailedCalls = 0;

      try {
        global.window = {
          location: { origin: SITE },
          Stripe: () => ({
            elements: () => ({
              submit: async () => ({}),
              update: (u) => {
                if (updateShouldThrow) throw new Error("Cannot update after submit");
                if (typeof u.amount === "number") updatedAmounts.push(u.amount);
              },
              create: () => ({
                on: (ev, cb) => {
                  listeners[ev] = cb;
                },
                mount: () => {},
                unmount: () => {},
                destroy: () => {}
              })
            }),
            confirmPayment: async () => {
              if (confirmShouldError) {
                return { error: { message: "Amount mismatch" } };
              }
              return { paymentIntent: { status: "succeeded" } };
            }
          })
        };
        Object.defineProperty(global.window, "location", {
          configurable: true,
          get: () => ({ origin: SITE }),
          set: (val) => {
            redirectedTo = val;
          }
        });

        delete require.cache[require.resolve(path.join(ROOT, "assets/js/express-checkout.js"))];
        const freshClient = require(path.join(ROOT, "assets/js/express-checkout.js"));

        // Digital order: click resolves billingAddressRequired: true, shippingAddressRequired: false
        await freshClient.mount({
          surface: "cart",
          pk: "pk_test_digital",
          mountEl: { hidden: true },
          fallbackEl: { hidden: false },
          amountCents: 2500,
          hasPhysicalItems: false,
          getPayload: () => ({
            items: [
              {
                id: "yallternative-gift-card",
                qty: 1,
                variant: "Preset $25",
                giftRecipientEmail: "friend@example.com"
              }
            ]
          }),
          onError: (msg) => errors.push(msg)
        });

        let digitalClick = null;
        listeners.click({ resolve: (r) => (digitalClick = r) });
        assert.strictEqual(
          digitalClick.billingAddressRequired,
          true,
          "digital order requires billing address"
        );
        assert.strictEqual(
          digitalClick.shippingAddressRequired,
          false,
          "digital order does not require shipping address"
        );

        // Confirm submits billingDetails.address and succeeds when amount unchanged
        global.fetch = async (_url, opts) => {
          postedCreateBody = JSON.parse(opts.body);
          return {
            ok: true,
            status: 200,
            json: async () => ({
              clientSecret: "pi_dig_1_secret",
              paymentIntentId: "pi_dig_1",
              amountCents: 2500
            })
          };
        };
        listeners.confirm({
          billingDetails: {
            email: "buyer@example.com",
            name: "Alex",
            address: { country: "US", state: "SC", postal_code: "29356" }
          },
          paymentFailed: () => {
            paymentFailedCalls++;
          }
        });
        await new Promise((r) => setTimeout(r, 20));
        assert.deepStrictEqual(postedCreateBody.billingAddress, {
          country: "US",
          state: "SC",
          postal_code: "29356"
        });
        assert.strictEqual(redirectedTo, `${SITE}/thank-you.html?payment_intent=pi_dig_1`);
        assert.strictEqual(paymentFailedCalls, 0);

        // Post-tax delta on digital create: confirmPayment error surfaces clear fallback message
        confirmShouldError = true;
        global.fetch = async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            clientSecret: "pi_dig_tax_secret",
            paymentIntentId: "pi_dig_tax",
            amountCents: 2675,
            taxCents: 175
          })
        });
        listeners.confirm({
          billingDetails: {
            email: "buyer@example.com",
            address: { country: "US", state: "SC", postal_code: "29356" }
          },
          paymentFailed: () => {
            paymentFailedCalls++;
          }
        });
        await new Promise((r) => setTimeout(r, 20));
        assert.strictEqual(updatedAmounts[updatedAmounts.length - 1], 2675);
        assert.strictEqual(paymentFailedCalls, 1);
        assert(
          /sales tax/i.test(errors[errors.length - 1]) &&
            /standard Checkout/i.test(errors[errors.length - 1]),
          `expected post-tax fallback message, got: ${errors[errors.length - 1]}`
        );

        // Post-tax delta where elements.update throws also surfaces clear fallback message
        updateShouldThrow = true;
        confirmShouldError = false;
        global.fetch = async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            clientSecret: "pi_dig_tax2_secret",
            paymentIntentId: "pi_dig_tax2",
            amountCents: 2700,
            taxCents: 200
          })
        });
        listeners.confirm({
          billingDetails: {
            email: "buyer@example.com",
            address: { country: "US", state: "SC", postal_code: "29356" }
          },
          paymentFailed: () => {
            paymentFailedCalls++;
          }
        });
        await new Promise((r) => setTimeout(r, 20));
        assert.strictEqual(paymentFailedCalls, 2);
        assert(/sales tax/i.test(errors[errors.length - 1]));

        freshClient.unmount("cart");
      } finally {
        global.window = origWindow;
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "shippingaddresschange and shippingratechange invoke onError with localized Worker error before ev.reject()",
    async () => {
      const origWindow = global.window;
      const origFetch = global.fetch;
      const listeners = {};
      const events = [];

      try {
        global.window = {
          location: { origin: SITE },
          Stripe: () => ({
            elements: () => ({
              update: () => {},
              create: () => ({
                on: (ev, cb) => {
                  listeners[ev] = cb;
                },
                mount: () => {},
                unmount: () => {},
                destroy: () => {}
              })
            })
          })
        };

        delete require.cache[require.resolve(path.join(ROOT, "assets/js/express-checkout.js"))];
        const freshClient = require(path.join(ROOT, "assets/js/express-checkout.js"));

        await freshClient.mount({
          surface: "cart",
          pk: "pk_test_quote_err",
          mountEl: { hidden: true },
          fallbackEl: { hidden: false },
          amountCents: 3000,
          hasPhysicalItems: true,
          getPayload: () => ({ items: [{ id: sampleProduct.id, qty: 1 }] }),
          formatError: (_res, data) =>
            data && data.errorCode === "express_us_shipping_only"
              ? "Solo enviamos dentro de EE. UU."
              : data && data.error,
          onError: (msg) => events.push({ type: "error", msg })
        });

        // 1. shippingaddresschange HTTP 400 with errorCode -> localized error before reject
        global.fetch = async () => ({
          ok: false,
          status: 400,
          json: async () => ({
            error: "We currently ship physical orders within the United States only.",
            errorCode: "express_us_shipping_only"
          })
        });
        listeners.shippingaddresschange({
          address: { country: "CA", state: "ON", postal_code: "M5V" },
          resolve: () => {
            throw new Error("should not resolve");
          },
          reject: () => events.push({ type: "reject" })
        });
        await new Promise((r) => setTimeout(r, 20));
        assert.deepStrictEqual(events, [
          { type: "error", msg: "Solo enviamos dentro de EE. UU." },
          { type: "reject" }
        ]);

        // 2. shippingratechange HTTP 400 -> error before reject
        events.length = 0;
        global.fetch = async () => ({
          ok: false,
          status: 400,
          json: async () => ({ error: "Shipping rate unavailable." })
        });
        listeners.shippingratechange({
          shippingRate: { id: "bad-rate" },
          resolve: () => {
            throw new Error("should not resolve");
          },
          reject: () => events.push({ type: "reject" })
        });
        await new Promise((r) => setTimeout(r, 20));
        assert.deepStrictEqual(events, [
          { type: "error", msg: "Shipping rate unavailable." },
          { type: "reject" }
        ]);

        freshClient.unmount("cart");
      } finally {
        global.window = origWindow;
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "shippingratechange forwards shippingRate, updates elements amount, omits shippingRates on resolve, and handles empty items and network errors",
    async () => {
      const origWindow = global.window;
      const origFetch = global.fetch;
      const listeners = {};
      const updatedAmounts = [];
      const events = [];
      let payloadItems = [{ id: sampleProduct.id, qty: 1 }];

      try {
        global.window = {
          location: { origin: SITE },
          Stripe: () => ({
            elements: () => ({
              update: (opts) => {
                if (opts && typeof opts.amount === "number") updatedAmounts.push(opts.amount);
              },
              create: () => ({
                on: (ev, cb) => {
                  listeners[ev] = cb;
                },
                mount: () => {},
                unmount: () => {},
                destroy: () => {}
              })
            })
          })
        };

        delete require.cache[require.resolve(path.join(ROOT, "assets/js/express-checkout.js"))];
        const freshClient = require(path.join(ROOT, "assets/js/express-checkout.js"));

        await freshClient.mount({
          surface: "cart",
          pk: "pk_test_rate_change",
          mountEl: { hidden: true },
          fallbackEl: { hidden: false },
          amountCents: 3000,
          hasPhysicalItems: true,
          getPayload: () => ({ items: payloadItems }),
          onError: (msg) => events.push({ type: "error", msg })
        });

        // Prime lastShippingAddress via shippingaddresschange
        const shipAddr = { country: "US", state: "SC", postal_code: "29356" };
        let lastQuoteBody = null;
        global.fetch = async (_url, opts) => {
          lastQuoteBody = JSON.parse(opts.body);
          return {
            ok: true,
            json: async () => ({
              ok: true,
              amountCents: 3200,
              shippingRates: [{ id: "standard-shipping", displayName: "Standard", amount: 1000 }],
              lineItems: [{ name: "Subtotal", amount: 2200 }]
            })
          };
        };
        let resolvedAddr = null;
        listeners.shippingaddresschange({
          address: shipAddr,
          resolve: (r) => {
            resolvedAddr = r;
          },
          reject: () => {
            throw new Error("should not reject valid address");
          }
        });
        await new Promise((r) => setTimeout(r, 20));
        assert(resolvedAddr && Object.hasOwn(resolvedAddr, "shippingRates"));

        // 1. shippingratechange happy path -> forwards shippingRate + lastShippingAddress, updates amount, omits shippingRates
        const chosenRate = { id: "priority-shipping", displayName: "Priority", amount: 1500 };
        let resolvedRate = null;
        global.fetch = async (_url, opts) => {
          lastQuoteBody = JSON.parse(opts.body);
          return {
            ok: true,
            json: async () => ({
              ok: true,
              amountCents: 3750,
              shippingRates: [{ id: "priority-shipping", displayName: "Priority", amount: 1500 }],
              lineItems: [
                { name: "Subtotal", amount: 2200 },
                { name: "Shipping", amount: 1500 }
              ]
            })
          };
        };
        listeners.shippingratechange({
          shippingRate: chosenRate,
          resolve: (r) => {
            resolvedRate = r;
          },
          reject: () => {
            throw new Error("should not reject valid shipping rate");
          }
        });
        await new Promise((r) => setTimeout(r, 20));
        assert.strictEqual(lastQuoteBody.action, "quote");
        assert.deepStrictEqual(lastQuoteBody.shippingAddress, shipAddr);
        assert.deepStrictEqual(lastQuoteBody.shippingRate, chosenRate);
        assert.strictEqual(updatedAmounts[updatedAmounts.length - 1], 3750);
        assert(resolvedRate, "resolved shippingratechange");
        assert.strictEqual(
          Object.hasOwn(resolvedRate, "shippingRates"),
          false,
          "shippingratechange resolve must omit shippingRates"
        );
        assert.deepStrictEqual(resolvedRate.lineItems, [
          { name: "Subtotal", amount: 2200 },
          { name: "Shipping", amount: 1500 }
        ]);

        // 2. Amount below STRIPE_MIN_CHARGE_CENTS (50) skips elements.update
        const updateCountBefore = updatedAmounts.length;
        global.fetch = async () => ({
          ok: true,
          json: async () => ({
            ok: true,
            amountCents: 49,
            lineItems: [{ name: "Subtotal", amount: 49 }]
          })
        });
        let resolvedLow = null;
        listeners.shippingratechange({
          shippingRate: chosenRate,
          resolve: (r) => {
            resolvedLow = r;
          },
          reject: () => {
            throw new Error("should not reject low amount quote");
          }
        });
        await new Promise((r) => setTimeout(r, 20));
        assert(resolvedLow, "resolved low amount quote");
        assert.strictEqual(
          updatedAmounts.length,
          updateCountBefore,
          "must skip elements.update when amountCents < STRIPE_MIN_CHARGE_CENTS"
        );

        // 3. Empty items payload rejects without calling fetch or onError
        payloadItems = [];
        events.length = 0;
        let fetchCalledOnEmpty = false;
        global.fetch = async () => {
          fetchCalledOnEmpty = true;
          throw new Error("fetch should not be called for empty items");
        };
        listeners.shippingratechange({
          shippingRate: chosenRate,
          resolve: () => {
            throw new Error("should not resolve empty items");
          },
          reject: () => events.push({ type: "reject" })
        });
        await new Promise((r) => setTimeout(r, 20));
        assert.strictEqual(fetchCalledOnEmpty, false);
        assert.deepStrictEqual(events, [{ type: "reject" }]);

        // 4. Network error (rejected fetch) invokes onError fallback before ev.reject()
        payloadItems = [{ id: sampleProduct.id, qty: 1 }];
        events.length = 0;
        global.fetch = async () => {
          throw new Error("network down");
        };
        listeners.shippingratechange({
          shippingRate: chosenRate,
          resolve: () => {
            throw new Error("should not resolve on network error");
          },
          reject: () => events.push({ type: "reject" })
        });
        await new Promise((r) => setTimeout(r, 20));
        assert.strictEqual(events.length, 2);
        assert.strictEqual(events[0].type, "error");
        assert(
          typeof events[0].msg === "string" && events[0].msg.length > 0,
          "fallback error message is non-empty"
        );
        assert.deepStrictEqual(events[1], { type: "reject" });

        freshClient.unmount("cart");
      } finally {
        global.window = origWindow;
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "confirm failures route through shared buy-now.js refusal handler to reconcile 409 gift cards, promos, unavailable items, and shortened quantities (and preserve state on 5xx)",
    async () => {
      const origWindow = global.window;
      const origFetch = global.fetch;
      const listeners = {};
      const errors = [];
      let renderCount = 0;
      let saveCount = 0;

      delete require.cache[require.resolve(path.join(ROOT, "assets/js/buy-now.js"))];
      const buyNowMod = require(path.join(ROOT, "assets/js/buy-now.js"));

      try {
        global.window = {
          location: { origin: SITE },
          Stripe: () => ({
            elements: () => ({
              submit: async () => ({}),
              update: () => {},
              create: () => ({
                on: (ev, cb) => {
                  listeners[ev] = cb;
                },
                mount: () => {},
                unmount: () => {},
                destroy: () => {}
              })
            })
          })
        };

        delete require.cache[require.resolve(path.join(ROOT, "assets/js/express-checkout.js"))];
        const freshClient = require(path.join(ROOT, "assets/js/express-checkout.js"));

        const state = {
          items: [
            { id: "miracle-balm", name: "Miracle Balm", variantLabel: "", qty: 3 },
            { id: "frankincense-salve", name: "Frankincense Salve", variantLabel: "2 oz", qty: 1 }
          ],
          appliedGiftCards: [
            { code: "YALL-1111-2222-3333", balance: 10 },
            { code: "YALL-4444-5555-6666", balance: 5 }
          ],
          appliedPromo: { code: "EXPIRED10", percentOff: 10 },
          promoOpen: false,
          promoError: "",
          giftCardOpen: true,
          giftCardError: ""
        };

        const makeCtx = (checkoutItems) => ({
          state,
          checkoutItems,
          save: () => saveCount++,
          render: () => renderCount++,
          track: () => {},
          trackCheckoutFailed: () => {},
          lineKey: (it) => `${it.id}::${it.variantLabel || ""}`,
          catalogProduct: () => null,
          tr: (_k, _p, fallback) => fallback,
          serverErrorCopy: (_c, _p, fallback) => fallback,
          genericCheckoutError: () => "Checkout unavailable right now.",
          giftCardConflict: "That gift card balance changed; please re-apply it.",
          promoReasonClass: (r) => r,
          isFatalPromoReason: (r) => r === "expired" || r === "unknown" || r === "rejected",
          promoCopy: (r) => `Promo ${r}`
        });

        await freshClient.mount({
          surface: "cart",
          pk: "pk_test_reconcile",
          mountEl: { hidden: true },
          fallbackEl: { hidden: false },
          amountCents: 3000,
          hasPhysicalItems: true,
          getPayload: () => ({
            items: state.items.map((it) => ({
              id: it.id,
              qty: it.qty,
              variant: it.variantLabel
            }))
          }),
          onRefusal: (res, data, payload) =>
            buyNowMod.handleCheckoutRefusal(res, data, makeCtx(payload && payload.items)).message,
          onError: (msg) => errors.push(msg)
        });

        const triggerConfirm = async (status, data) => {
          global.fetch = async () => ({
            ok: false,
            status,
            json: async () => data
          });
          let pf = 0;
          listeners.confirm({
            billingDetails: { email: "buyer@example.com" },
            shippingAddress: { address: { country: "US", state: "SC", postal_code: "29356" } },
            paymentFailed: () => pf++
          });
          await new Promise((r) => setTimeout(r, 20));
          assert.strictEqual(pf, 1, `paymentFailed called once for status ${status}`);
        };

        // 1. 503 transient promo error MUST NOT clear promo or gift cards
        await triggerConfirm(503, {
          error: "Promo check temporarily unavailable.",
          promo: { code: "EXPIRED10", applied: false, reason: "unavailable" }
        });
        assert(state.appliedPromo, "503 preserves appliedPromo");
        assert.strictEqual(state.appliedGiftCards.length, 2, "503 preserves appliedGiftCards");

        // 2. 409 gift card conflict clears ONLY the conflicted gift card
        await triggerConfirm(409, {
          error: "Gift card YALL-1111-2222-3333 balance changed; please check and re-apply it.",
          errorCode: "gift_card_conflict",
          giftCardCode: "YALL-1111-2222-3333"
        });
        assert.deepStrictEqual(
          state.appliedGiftCards.map((c) => c.code),
          ["YALL-4444-5555-6666"],
          "409 removes conflicted gift card only"
        );
        assert(renderCount >= 2 && saveCount >= 1);

        // 3. 400 fatal promo rejection clears appliedPromo and opens promo input
        await triggerConfirm(400, {
          error: "That code has expired.",
          promo: { code: "EXPIRED10", applied: false, reason: "expired" }
        });
        assert.strictEqual(state.appliedPromo, null, "expired promo cleared");
        assert.strictEqual(state.promoOpen, true, "promo section opened");

        // 4. 400 shortened lowers quantity in state.items
        await triggerConfirm(400, {
          error: "Only 1 left.",
          shortened: [{ line: 0, id: "miracle-balm", qty: 1 }]
        });
        assert.strictEqual(state.items[0].qty, 1, "shortened lowers qty from 3 to 1");
        assert(/Only 1 left/.test(errors[errors.length - 1]));

        // 5. 400 unavailable removes sold-out line
        await triggerConfirm(400, {
          error: "Sold out: Frankincense Salve",
          unavailable: [{ id: "frankincense-salve", variant: "2 oz", reason: "sold_out" }]
        });
        assert.strictEqual(state.items.length, 1, "unavailable line removed from cart");
        assert.strictEqual(state.items[0].id, "miracle-balm");
        assert(/Sold out: Frankincense Salve/.test(errors[errors.length - 1]));

        freshClient.unmount("cart");
      } finally {
        global.window = origWindow;
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "syncPdp computes net amountCents after promos and gift cards, unmounts below 50c, and excludes gift card SKU purchases",
    async () => {
      const origWindow = global.window;
      const origDoc = global.document;
      const createdAmounts = [];
      const updatedAmounts = [];
      let unmountCount = 0;

      try {
        global.window = {
          location: { origin: SITE },
          Stripe: () => ({
            elements: (cfg) => {
              createdAmounts.push(cfg.amount);
              return {
                update: (u) => {
                  if (typeof u.amount === "number") updatedAmounts.push(u.amount);
                },
                create: () => ({
                  on: () => {},
                  mount: () => {},
                  unmount: () => {
                    unmountCount++;
                  },
                  destroy: () => {}
                })
              };
            }
          })
        };
        global.document = { documentElement: { getAttribute: () => "dark" } };

        delete require.cache[require.resolve(path.join(ROOT, "assets/js/express-checkout.js"))];
        const freshClient = require(path.join(ROOT, "assets/js/express-checkout.js"));

        const mountEl = { hidden: true };
        const fallbackEl = { hidden: false };
        const buyBtn = {
          disabled: false,
          hidden: false,
          dataset: { itemPrice: "20.00" },
          getAttribute: (k) => (k === "data-item-price" ? "20.00" : null)
        };

        let activeGcCents = 1500;
        let currentItemId = "frankincense-salve";
        const computeNetAmountCents = (item, sub, ship) => {
          if (item && item.id === "yallternative-gift-card") return sub + ship;
          return Math.max(0, sub + ship - activeGcCents);
        };

        // 1. $20 item + $10 shipping - $15 gift card = 1500 cents
        const resPartial = await freshClient.syncPdp({
          pk: "pk_test_pdp_net",
          mountEl,
          buyNowBtn: buyBtn,
          fallbackEl,
          readBuyNowItem: () => ({ id: currentItemId, qty: 1 }),
          computeNetAmountCents
        });
        assert.strictEqual(resPartial.mounted, true);
        assert.strictEqual(createdAmounts[0], 1500, "$20 + $10 - $15 GC = 1500 cents");

        // 2. $30 gift card covers $20 item + $10 shipping -> net 0 -> unmounts & shows fallback
        activeGcCents = 3000;
        const resCovered = await freshClient.syncPdp({
          pk: "pk_test_pdp_net",
          mountEl,
          buyNowBtn: buyBtn,
          fallbackEl,
          readBuyNowItem: () => ({ id: currentItemId, qty: 1 }),
          computeNetAmountCents
        });
        assert.strictEqual(resCovered.mounted, false, "unmounts when GC covers 100%");
        assert.strictEqual(unmountCount, 1);
        assert.strictEqual(mountEl.hidden, true);
        assert.strictEqual(fallbackEl.hidden, false);

        // 3. Gift card SKU purchase excludes gift card balance subtraction -> mounts at $25 (2500c)
        currentItemId = "yallternative-gift-card";
        buyBtn.dataset.itemPrice = "25.00";
        buyBtn.getAttribute = (k) => (k === "data-item-price" ? "25.00" : null);
        const resGcSku = await freshClient.syncPdp({
          pk: "pk_test_pdp_net",
          mountEl,
          buyNowBtn: buyBtn,
          fallbackEl,
          readBuyNowItem: () => ({ id: currentItemId, qty: 1 }),
          computeNetAmountCents
        });
        assert.strictEqual(resGcSku.mounted, true);
        assert.strictEqual(
          createdAmounts[createdAmounts.length - 1],
          2500,
          "gift card SKU ignores active gift card balance"
        );
        freshClient.unmount("pdp");
      } finally {
        global.window = origWindow;
        global.document = origDoc;
      }
    }
  );

  await checkAsync(
    "PDP Express Checkout validates staged promo via resolvePdpPromo (attaches when eligible, omits + notices when under minimum)",
    async () => {
      const origWindow = global.window;
      const origDoc = global.document;
      const origFetch = global.fetch;
      const listeners = {};
      const apiCalls = [];
      const notices = [];
      try {
        global.fetch = async (url, init) => {
          const body = JSON.parse((init && init.body) || "{}");
          apiCalls.push({ url: String(url), body });
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              amountCents: 2400,
              shippingCents: 1000,
              shippingRates: [{ id: "standard-shipping", displayName: "Standard", amount: 1000 }]
            })
          };
        };
        const fakeEl = {
          on(ev, fn) {
            listeners[ev] = fn;
          },
          mount() {},
          unmount() {}
        };
        const fakeElements = {
          create: () => fakeEl,
          update() {},
          submit: async () => ({})
        };
        global.window = {
          Stripe: () => ({
            elements: () => fakeElements,
            confirmPayment: async () => ({})
          }),
          location: { origin: SITE, pathname: "/product.html" },
          YL_CONTENT: { site: { checkoutApiUrl: SITE + "/api/checkout" } }
        };
        const mountEl = {
          hidden: true,
          innerHTML: "",
          dataset: {},
          classList: { toggle() {}, add() {}, remove() {} },
          querySelector: () => null,
          appendChild() {}
        };
        const buyNowBtn = {
          disabled: false,
          hidden: false,
          dataset: { itemId: "beard-salve", itemPrice: "14.00", itemQuantity: "1" },
          getAttribute: (k) =>
            k === "data-item-price" ? "14.00" : k === "data-item-id" ? "beard-salve" : null
        };
        global.document = {
          documentElement: { getAttribute: () => "dark" },
          querySelector: () => null,
          getElementById: (id) =>
            id === "pdpExpressCheckout" ? mountEl : id === "pdpBuyNow" ? buyNowBtn : null
        };
        delete require.cache[require.resolve(path.join(ROOT, "assets/js/express-checkout.js"))];
        const freshClient = require(path.join(ROOT, "assets/js/express-checkout.js"));

        let promoMode = "under-min";
        await freshClient.syncPdp({
          pk: "pk_test_pdp_promo",
          mountEl,
          buyNowBtn,
          fallbackEl: { hidden: true },
          readBuyNowItem: () => ({ id: "beard-salve", qty: 1 }),
          buildBuyNowPayload: (it, opts) => ({
            items: [{ id: it.id, qty: it.qty }],
            ...(opts && opts.discountCode ? { discountCode: opts.discountCode } : {})
          }),
          resolvePdpPromo: async () =>
            promoMode === "eligible"
              ? { discountCode: "BDAY5", notice: "" }
              : {
                  discountCode: "",
                  notice: "BDAY5 needs a $20 minimum — continuing without it."
                },
          onNotice: (msg) => notices.push(msg)
        });

        // 1. Under minimum: quote omits discountCode and calls onNotice
        await new Promise((done, fail) => {
          listeners.shippingaddresschange({
            address: { country: "US", state: "SC", postal_code: "29356" },
            resolve: () => done(),
            reject: () => fail(new Error("unexpected reject"))
          });
        });
        assert.strictEqual(
          apiCalls[0].body.discountCode,
          undefined,
          "under-minimum express quote omits discountCode"
        );
        assert.ok(
          notices.some((m) => m.includes("$20 minimum")),
          "under-minimum express quote reports inline notice"
        );

        // 2. Eligible: quote attaches validated discountCode
        promoMode = "eligible";
        apiCalls.length = 0;
        await new Promise((done, fail) => {
          listeners.shippingaddresschange({
            address: { country: "US", state: "SC", postal_code: "29356" },
            resolve: () => done(),
            reject: () => fail(new Error("unexpected reject"))
          });
        });
        assert.strictEqual(
          apiCalls[0].body.discountCode,
          "BDAY5",
          "eligible express quote attaches validated discountCode"
        );
      } finally {
        global.window = origWindow;
        global.document = origDoc;
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "PDP Express Checkout rejects wallet confirm on requiresConfirmation, updates Elements to full price, allows confirmed retry, and resets on qty/variant/promo change",
    async () => {
      const origWindow = global.window;
      const origDoc = global.document;
      const origFetch = global.fetch;
      const listeners = {};
      const apiCalls = [];
      const updatedAmounts = [];
      let confirmPaymentCalls = 0;
      let lastGate = null;
      let confirmFullPriceFn = null;
      let clearedCount = 0;
      try {
        global.fetch = async (url, init) => {
          const body = JSON.parse((init && init.body) || "{}");
          apiCalls.push({ url: String(url), body });
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              clientSecret: "pi_confirmed_full_secret",
              paymentIntentId: "pi_confirmed_full",
              amountCents: 2400
            })
          };
        };
        const fakeEl = {
          on(ev, fn) {
            listeners[ev] = fn;
          },
          mount() {},
          unmount() {}
        };
        const fakeElements = {
          create: () => fakeEl,
          update(u) {
            if (u && typeof u.amount === "number") updatedAmounts.push(u.amount);
          },
          submit: async () => ({})
        };
        global.window = {
          Stripe: () => ({
            elements: () => fakeElements,
            confirmPayment: async () => {
              confirmPaymentCalls++;
              return {};
            }
          }),
          location: { origin: SITE, pathname: "/product.html" },
          YL_CONTENT: { site: { checkoutApiUrl: SITE + "/api/checkout" } }
        };
        const mountEl = {
          hidden: true,
          innerHTML: "",
          dataset: {},
          classList: { toggle() {}, add() {}, remove() {} },
          querySelector: () => null,
          appendChild() {}
        };
        let qty = 1;
        let variant = "1 oz";
        let promoKey = "SAVE20:0|";
        const buyNowBtn = {
          disabled: false,
          hidden: false,
          dataset: {
            itemId: "frankincense-salve",
            itemPrice: "20.00",
            itemCustom1Options: "2 oz[+0.00]|1 oz[-6.00]",
            itemCustom1Value: "1 oz",
            itemQuantity: "1"
          },
          getAttribute: () => null
        };
        global.document = {
          documentElement: { getAttribute: () => "dark" },
          querySelector: () => null,
          getElementById: (id) =>
            id === "pdpExpressCheckout" ? mountEl : id === "pdpBuyNow" ? buyNowBtn : null
        };
        delete require.cache[require.resolve(path.join(ROOT, "assets/js/express-checkout.js"))];
        const freshClient = require(path.join(ROOT, "assets/js/express-checkout.js"));

        const syncOpts = {
          pk: "pk_test_pdp_gate",
          mountEl,
          buyNowBtn,
          fallbackEl: { hidden: true },
          readBuyNowItem: () => ({ id: "frankincense-salve", variantLabel: variant, qty }),
          // Simulate initially discounted total (e.g. 20% off $14 = $11.20 + $10 ship = 2120c)
          // vs undiscounted full price ($14 + $10 ship = 2400c when noPromo=true).
          computeNetAmountCents: (_it, sub, ship, noPromo) =>
            noPromo ? sub + ship : Math.round(sub * 0.8) + ship,
          getPromoKey: () => promoKey,
          buildBuyNowPayload: (it, opts) => ({
            items: [{ id: it.id, qty: it.qty, variant: it.variantLabel }],
            ...(opts && opts.discountCode ? { discountCode: opts.discountCode } : {})
          }),
          resolvePdpPromo: async () => ({
            discountCode: null,
            notice: "That code has expired.",
            requiresConfirmation: true
          }),
          onPromoConfirmation: (gate, confirmFn) => {
            lastGate = gate;
            confirmFullPriceFn = confirmFn;
          },
          onClearNotice: () => {
            clearedCount++;
          }
        };

        await freshClient.syncPdp(syncOpts);

        // 1. First confirm: rejected before create/confirmPayment, Elements updated to 2400c
        let failedReason = null;
        listeners.confirm({
          paymentFailed: (r) => {
            failedReason = r && r.reason;
          },
          shippingAddress: {
            name: "Alex",
            address: { country: "US", state: "SC", postal_code: "29356" }
          },
          billingDetails: { email: "buyer@example.com" }
        });
        await new Promise((r) => setTimeout(r, 20));
        assert.strictEqual(failedReason, "fail", "rejects wallet sheet before confirmation");
        assert.strictEqual(
          apiCalls.length,
          0,
          "does not POST /api/express-checkout before confirm"
        );
        assert.strictEqual(confirmPaymentCalls, 0, "does not call stripe.confirmPayment");
        assert.strictEqual(
          updatedAmounts[updatedAmounts.length - 1],
          2400,
          "updates Stripe Elements amount to undiscounted 2400c total"
        );
        assert.ok(
          lastGate && lastGate.promoRes.notice.includes("expired"),
          "surfaces inline confirmation gate"
        );
        assert.strictEqual(
          typeof confirmFullPriceFn,
          "function",
          "provides confirmFullPrice action"
        );

        // 2. Confirm full price -> retry confirm succeeds with discountCode omitted
        confirmFullPriceFn();
        failedReason = null;
        listeners.confirm({
          paymentFailed: (r) => {
            failedReason = r && r.reason;
          },
          shippingAddress: {
            name: "Alex",
            address: { country: "US", state: "SC", postal_code: "29356" }
          },
          billingDetails: { email: "buyer@example.com" }
        });
        await new Promise((r) => setTimeout(r, 20));
        assert.strictEqual(failedReason, null, "confirmed retry does not fail wallet sheet");
        assert.strictEqual(apiCalls.length, 1, "confirmed retry posts to /api/express-checkout");
        assert.strictEqual(
          apiCalls[0].body.discountCode,
          undefined,
          "confirmed retry omits discountCode"
        );
        assert.strictEqual(confirmPaymentCalls, 1, "confirmed retry calls stripe.confirmPayment");

        // 3. Changing quantity resets confirmation state -> next confirm requires confirmation again
        qty = 2;
        buyNowBtn.dataset.itemQuantity = "2";
        await freshClient.syncPdp(syncOpts);
        assert.strictEqual(clearedCount, 1, "changing qty clears previous confirmation notice");
        apiCalls.length = 0;
        failedReason = null;
        listeners.confirm({
          paymentFailed: (r) => {
            failedReason = r && r.reason;
          },
          shippingAddress: {
            name: "Alex",
            address: { country: "US", state: "SC", postal_code: "29356" }
          },
          billingDetails: { email: "buyer@example.com" }
        });
        await new Promise((r) => setTimeout(r, 20));
        assert.strictEqual(
          failedReason,
          "fail",
          "changing qty invalidates prior full-price confirmation"
        );
        assert.strictEqual(apiCalls.length, 0, "blocked until shopper confirms new total");

        // 4. Confirm, then change variant -> resets confirmation state
        confirmFullPriceFn();
        variant = "2 oz";
        buyNowBtn.dataset.itemCustom1Value = "2 oz";
        await freshClient.syncPdp(syncOpts);
        assert.strictEqual(clearedCount, 2, "changing variant clears previous confirmation notice");
        failedReason = null;
        listeners.confirm({
          paymentFailed: (r) => {
            failedReason = r && r.reason;
          },
          shippingAddress: {
            name: "Alex",
            address: { country: "US", state: "SC", postal_code: "29356" }
          },
          billingDetails: { email: "buyer@example.com" }
        });
        await new Promise((r) => setTimeout(r, 20));
        assert.strictEqual(
          failedReason,
          "fail",
          "changing variant invalidates prior full-price confirmation"
        );

        // 5. Confirm, then change active promo state -> resets confirmation state
        confirmFullPriceFn();
        promoKey = "OTHER10:4000|";
        await freshClient.syncPdp(syncOpts);
        assert.strictEqual(clearedCount, 3, "changing promo state clears confirmation notice");
        failedReason = null;
        listeners.confirm({
          paymentFailed: (r) => {
            failedReason = r && r.reason;
          },
          shippingAddress: {
            name: "Alex",
            address: { country: "US", state: "SC", postal_code: "29356" }
          },
          billingDetails: { email: "buyer@example.com" }
        });
        await new Promise((r) => setTimeout(r, 20));
        assert.strictEqual(
          failedReason,
          "fail",
          "changing active promo state invalidates prior full-price confirmation"
        );
      } finally {
        global.window = origWindow;
        global.document = origDoc;
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "syncPdp keeps #pdpExpressCheckout mounted on physical products when cart opts.isPickup() is true",
    async () => {
      const origWindow = global.window;
      const origDoc = global.document;
      let mountedCount = 0;
      let unmountedCount = 0;

      const mountEl = {
        id: "pdpExpressCheckout",
        hidden: true,
        parentNode: null,
        setAttribute() {},
        getAttribute() {
          return null;
        }
      };
      const buyBtn = {
        id: "pdpBuyNow",
        hidden: false,
        disabled: false,
        dataset: {
          itemId: "sleep-salve",
          itemName: "Sleep Salve",
          itemPrice: "22",
          itemQuantity: "1"
        },
        getAttribute(name) {
          if (name === "data-item-id") return this.dataset.itemId;
          if (name === "data-item-price") return this.dataset.itemPrice;
          if (name === "data-item-quantity") return this.dataset.itemQuantity;
          return null;
        }
      };
      global.window = {
        Stripe: () => ({
          elements: () => ({
            create: () => ({
              on: (ev, cb) => {
                if (ev === "ready") cb({ availablePaymentMethods: { applePay: true } });
              },
              mount: () => {
                mountedCount++;
              },
              unmount: () => {
                unmountedCount++;
              },
              destroy: () => {}
            }),
            update: () => {}
          })
        })
      };
      global.document = {
        getElementById: (id) =>
          id === "pdpExpressCheckout" ? mountEl : id === "pdpBuyNow" ? buyBtn : null
      };

      try {
        delete require.cache[require.resolve(path.join(ROOT, "assets/js/express-checkout.js"))];
        const freshClient = require(path.join(ROOT, "assets/js/express-checkout.js"));
        const res = await freshClient.syncPdp({
          pk: "pk_test_pdp_pickup_decoupled",
          mountEl,
          buyNowBtn: buyBtn,
          freeShippingThresholdCents: 4000,
          isPickup: () => true,
          readBuyNowItem: () => ({ id: "sleep-salve", qty: 1 }),
          buildBuyNowPayload: (it, extra) => ({ items: [it], ...(extra || {}) })
        });
        assert.strictEqual(
          res.mounted,
          true,
          "physical PDP stays mounted even when isPickup() is true"
        );
        assert.strictEqual(mountedCount, 1, "mounts Express Checkout element");
        assert.strictEqual(unmountedCount, 0, "never unmounts due to cart pickup flag");
        assert.strictEqual(mountEl.hidden, false, "#pdpExpressCheckout remains visible");
      } finally {
        global.window = origWindow;
        global.document = origDoc;
      }
    }
  );

  await checkAsync(
    "Round 3: shippingTampered settles GC/inventory/order while halting fulfillment and alerting owner",
    async () => {
      const origFetch = global.fetch;
      const resendPayloads = [];
      const db = makeMemoryD1();
      const { applyMigrations } = await import(
        pathToFileURL(path.join(ROOT, "workers/migrations-runner.js")).href
      );
      await applyMigrations(db);
      const { reserveInventory } = await import(
        pathToFileURL(path.join(ROOT, "workers/state/inventory.js")).href
      );
      const { reservePromoRedemption, countPromoRedemptions } = await import(
        pathToFileURL(path.join(ROOT, "workers/state/promo-redemptions.js")).href
      );
      const webhookModLocal = await import(
        pathToFileURL(path.join(ROOT, "workers/routes/stripe-webhook.js")).href
      );
      const ledger = await makeRealLedger("YALL-TAMP-TEST-2345", 500);
      const piId = "pi_test_tampered_001";
      const env = {
        SITE_ORIGIN: SITE,
        STRIPE_SECRET_KEY: "sk_test_express",
        STRIPE_TAX_ENABLED: "false",
        RESEND_API_KEY: "re_test_tampered",
        OWNER_NOTIFY_EMAIL: "owner@example.com",
        STATE_DB: db,
        GIFT_CARD_LEDGER: ledger
      };
      await giftCardLedger(env, "YALL-TAMP-TEST-2345").reserve({
        sessionId: piId,
        cents: 500
      });
      await db
        .prepare(
          "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, seed_at, synced_at, updated_at) VALUES (?, 2, 0, 2, 1, 1, 1)"
        )
        .bind(sampleProduct.id)
        .run();
      await reserveInventory(db, piId, [{ productId: sampleProduct.id, qty: 1 }]);
      await reservePromoRedemption(db, {
        sessionId: piId,
        promoId: "promo_TAMP1",
        couponId: "cpn_TAMP1",
        code: "TAMP1",
        maxPromoRedemptions: 1
      });
      try {
        global.fetch = makeFetchMock(async (url, opts) => {
          if (url.includes("/v1/promotion_codes/promo_TAMP1")) {
            if (opts && opts.method === "POST") {
              return new Response(JSON.stringify({ id: "promo_TAMP1", active: false }), {
                status: 200
              });
            }
            return new Response(
              JSON.stringify({
                id: "promo_TAMP1",
                max_redemptions: 1,
                active: true,
                coupon: { id: "cpn_TAMP1" }
              }),
              { status: 200 }
            );
          }
          if (url.includes("api.resend.com")) {
            resendPayloads.push(JSON.parse(opts.body));
            return new Response(JSON.stringify({ id: "email_tamper_alert" }), { status: 200 });
          }
          return null;
        });
        const outcome = await webhookModLocal.processStripeEvent(
          {
            id: "evt_tampered_001",
            type: "payment_intent.succeeded",
            data: {
              object: {
                id: piId,
                amount: Math.round(sampleProduct.price * 100) + 1000,
                amount_received: Math.round(sampleProduct.price * 100) + 1000,
                currency: "usd",
                receipt_email: "buyer@example.com",
                shipping: {
                  name: "Alex Buyer",
                  address: {
                    country: "CA",
                    state: "ON",
                    postal_code: "M5V 2T6",
                    city: "Toronto",
                    line1: "1 Queen St"
                  }
                },
                metadata: {
                  yl_checkout_flow: "express",
                  yl_has_physical: "true",
                  yl_ship_country: "US",
                  yl_ship_state: "SC",
                  yl_ship_zip5: "29356",
                  gift_card_redeemed_code: "YALL-TAMP-TEST-2345",
                  gift_card_redemptions: JSON.stringify([
                    { c: "YALL-TAMP-TEST-2345", a: 500, g: 500, s: 0 }
                  ]),
                  promo_id: "promo_TAMP1",
                  promo_coupon_id: "cpn_TAMP1",
                  yl_items: JSON.stringify([
                    {
                      id: sampleProduct.id,
                      n: sampleProduct.name,
                      q: 1,
                      a: Math.round(sampleProduct.price * 100),
                      k: "product"
                    }
                  ])
                }
              }
            }
          },
          env,
          { waitUntil() {} }
        );
        assert.strictEqual(outcome.shippingTampered, true, "flags shippingTampered");
        assert.ok(outcome.redemption, "settles gift card redemption even when halted");
        assert.ok(outcome.inventory, "commits inventory hold even when halted");
        assert.ok(outcome.orderHistory, "records paid order even when halted");
        const bal = await giftCardLedger(env, "YALL-TAMP-TEST-2345").getBalance();
        assert.strictEqual(bal.balanceCents, 0, "gift card balance is committed, not left active");
        const orderRow = await db
          .prepare("SELECT session_id, status FROM orders WHERE session_id = ?")
          .bind(piId)
          .first();
        assert.ok(orderRow, "tampered paid order is persisted in D1 orders");
        const invRow = await db
          .prepare("SELECT state FROM inventory_holds WHERE session_id = ?")
          .bind(piId)
          .first();
        assert.strictEqual(invRow && invRow.state, "committed", "inventory hold is committed");
        const promoRow = await db
          .prepare("SELECT state FROM promo_redemptions WHERE session_id = ?")
          .bind(piId)
          .first();
        assert.strictEqual(
          promoRow && promoRow.state,
          "committed",
          "promo redemption committed so single-use code stays closed"
        );
        assert.strictEqual(
          (await countPromoRedemptions(db, "promo_TAMP1")).promoCount,
          1,
          "committed promo counts toward redemption cap"
        );
        assert.ok(
          resendPayloads.some((p) =>
            String(p.subject || "").includes("shipping address changed during payment confirmation")
          ),
          "owner alert email sent for tampered express shipping"
        );
        const queued = await db
          .prepare("SELECT COUNT(*) AS n FROM email_queue WHERE id LIKE ?")
          .bind(`%:${piId}`)
          .first();
        assert.strictEqual(Number(queued.n), 0, "no post-purchase emails queued when halted");
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "Round 3: pi_* promo hold stays active past 35m until sweepStalePromoHolds cancels and releases it",
    async () => {
      const db = makeMemoryD1();
      const { applyMigrations } = await import(
        pathToFileURL(path.join(ROOT, "workers/migrations-runner.js")).href
      );
      await applyMigrations(db);
      const { reservePromoRedemption, countPromoRedemptions, sweepStalePromoHolds } = await import(
        pathToFileURL(path.join(ROOT, "workers/state/promo-redemptions.js")).href
      );
      const t0 = 1_700_000_000_000;
      await reservePromoRedemption(
        db,
        {
          sessionId: "pi_async_hold_001",
          promoId: "promo_ASYNC1",
          couponId: "cpn_ASYNC1",
          code: "ASYNC1",
          maxPromoRedemptions: 1
        },
        t0
      );
      const at40m = t0 + 40 * 60 * 1000;
      assert.strictEqual(
        (await countPromoRedemptions(db, "promo_ASYNC1", "cpn_ASYNC1", at40m)).promoCount,
        1,
        "pi_* hold stays counted at +40m"
      );
      const second = await reservePromoRedemption(
        db,
        {
          sessionId: "pi_async_hold_002",
          promoId: "promo_ASYNC1",
          couponId: "cpn_ASYNC1",
          code: "ASYNC1",
          maxPromoRedemptions: 1
        },
        at40m
      );
      assert.strictEqual(second.ok, false, "second redemption blocked at +40m");

      const canceled = [];
      const swept = await sweepStalePromoHolds(db, at40m, 35 * 60 * 1000, {
        beforeRelease: async (sid) => {
          canceled.push(sid);
          return true;
        }
      });
      assert.deepStrictEqual(canceled, ["pi_async_hold_001"], "sweep cancels stale pi_*");
      assert.strictEqual(swept.released, 1, "sweep releases stale hold");
      assert.strictEqual(
        (await countPromoRedemptions(db, "promo_ASYNC1", "cpn_ASYNC1", at40m)).promoCount,
        0,
        "promo count returns to 0 after sweep release"
      );
    }
  );

  await checkAsync(
    "Round 3: reclaimPriorBrowserSessions rejects bare foreign pi_ ID and honors signed reclaimToken",
    async () => {
      const origFetch = global.fetch;
      const canceledIds = [];
      let piSeq = 0;
      try {
        global.fetch = makeFetchMock(async (url, opts) => {
          if (url.includes("/v1/payment_intents/pi_victim_999/cancel")) {
            canceledIds.push("pi_victim_999");
            return new Response(JSON.stringify({ id: "pi_victim_999", status: "canceled" }), {
              status: 200
            });
          }
          if (url.includes("/v1/payment_intents/pi_victim_999")) {
            return new Response(
              JSON.stringify({
                id: "pi_victim_999",
                status: "requires_payment_method",
                metadata: { yl_checkout_flow: "express" }
              }),
              { status: 200 }
            );
          }
          if (
            url.includes("/v1/payment_intents/pi_test_own_") &&
            url.includes("/cancel") &&
            opts.method === "POST"
          ) {
            const m = /pi_test_own_\d+/.exec(url);
            if (m) canceledIds.push(m[0]);
            return new Response(JSON.stringify({ id: m ? m[0] : "", status: "canceled" }), {
              status: 200
            });
          }
          if (
            url.includes("/v1/payment_intents/pi_test_own_") &&
            (!opts || opts.method !== "POST")
          ) {
            const m = /pi_test_own_\d+/.exec(url);
            return new Response(
              JSON.stringify({
                id: m ? m[0] : "",
                status: "requires_payment_method",
                metadata: { yl_checkout_flow: "express" }
              }),
              { status: 200 }
            );
          }
          if (url.includes("/v1/payment_intents") && opts && opts.method === "POST") {
            piSeq++;
            return new Response(
              JSON.stringify({
                id: `pi_test_own_${piSeq}`,
                client_secret: `pi_test_own_${piSeq}_secret`
              }),
              { status: 200 }
            );
          }
          return null;
        });

        const env = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          STRIPE_WEBHOOK_SECRET: "whsec_reclaim_round3",
          STRIPE_TAX_ENABLED: "false"
        };
        const addr = { country: "US", state: "SC", postal_code: "29356" };

        const r1 = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              priorSessions: ["pi_victim_999"],
              shippingAddress: addr
            })
          }),
          env,
          { waitUntil() {} }
        );
        const d1 = await r1.json();
        assert.strictEqual(r1.status, 200);
        assert.ok(
          typeof d1.reclaimToken === "string" && /^[0-9a-f]{64}$/i.test(d1.reclaimToken),
          "create returns 64-hex HMAC reclaimToken"
        );
        assert.strictEqual(
          canceledIds.includes("pi_victim_999"),
          false,
          "bare foreign pi_ without reclaimToken is never canceled"
        );

        const r2 = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              priorSessions: [d1.paymentIntentId],
              priorSessionTokens: { [d1.paymentIntentId]: d1.reclaimToken },
              shippingAddress: addr
            })
          }),
          env,
          { waitUntil() {} }
        );
        assert.strictEqual(r2.status, 200);
        assert.strictEqual(
          canceledIds.includes(d1.paymentIntentId),
          true,
          "own prior pi_ with valid reclaimToken is canceled"
        );
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "Round 3: yl_items preserves distinct long protection-keychain variants and rejects unknown action",
    async () => {
      const origFetch = global.fetch;
      let capturedMeta = null;
      const keychain = catalogJson.products.find((p) => p.id === "protection-keychain");
      assert.ok(keychain && keychain.variants && keychain.variants.options.length >= 2);
      const v1 = keychain.variants.options[0].label;
      const v2 = keychain.variants.options[1].label;
      try {
        global.fetch = makeFetchMock(async (url, opts) => {
          if (url.includes("/v1/payment_intents") && opts && opts.method === "POST") {
            const params = new URLSearchParams(opts.body);
            capturedMeta = {};
            for (const [k, v] of params.entries()) {
              if (k.startsWith("metadata[")) capturedMeta[k.slice(9, -1)] = v;
            }
            return new Response(
              JSON.stringify({ id: "pi_keychain_001", client_secret: "pi_keychain_001_secret" }),
              { status: 200 }
            );
          }
          return null;
        });
        const env = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          STRIPE_TAX_ENABLED: "false"
        };
        const badRes = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "refund",
              items: [{ id: sampleProduct.id, qty: 1 }]
            })
          }),
          env,
          { waitUntil() {} }
        );
        assert.strictEqual(badRes.status, 400, "unknown express action returns 400");

        const res = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [
                { id: "protection-keychain", qty: 1, variant: v1 },
                { id: "protection-keychain", qty: 1, variant: v2 }
              ],
              shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
            })
          }),
          env,
          { waitUntil() {} }
        );
        assert.strictEqual(res.status, 200);
        const parsed = JSON.parse(capturedMeta.yl_items || "[]");
        assert.strictEqual(parsed.length, 2, "both keychain variants serialized");
        assert.strictEqual(parsed[0].v, v1, "first long keychain variant preserved verbatim");
        assert.strictEqual(parsed[1].v, v2, "second long keychain variant preserved verbatim");
        assert.notStrictEqual(parsed[0].v, parsed[1].v, "variants remain distinct");
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "checkoutSource propagates through express-checkout.js, /api/express-checkout metadata, and /api/order-summary",
    async () => {
      const origFetch = global.fetch;
      const capturedSources = [];
      try {
        global.fetch = makeFetchMock(async (url, opts) => {
          if (url.includes("/v1/payment_intents") && opts && opts.method === "POST") {
            const params = new URLSearchParams(opts.body);
            capturedSources.push(params.get("metadata[yl_checkout_source]"));
            return new Response(
              JSON.stringify({ id: "pi_src_test_001", client_secret: "pi_src_test_001_secret" }),
              { status: 200 }
            );
          }
          return null;
        });
        const env = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          STRIPE_TAX_ENABLED: "false"
        };

        for (const [input, expected] of [
          ["buy_now", "buy_now"],
          ["cart", "cart"],
          [undefined, "cart"],
          ["BUY_NOW", "cart"],
          ["tampered", "cart"],
          [123, "cart"]
        ]) {
          const payload = {
            action: "create",
            items: [{ id: sampleProduct.id, qty: 1 }],
            shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
          };
          if (input !== undefined) payload.checkoutSource = input;
          const res = await worker.fetch(
            new Request(`${SITE}/api/express-checkout`, {
              method: "POST",
              headers: { "Content-Type": "application/json", Origin: SITE },
              body: JSON.stringify(payload)
            }),
            env,
            { waitUntil() {} }
          );
          assert.strictEqual(
            res.status,
            200,
            `express create accepts checkoutSource=${String(input)}`
          );
          assert.strictEqual(
            capturedSources[capturedSources.length - 1],
            expected,
            `express metadata.yl_checkout_source coerces ${String(input)} -> ${expected}`
          );
        }
      } finally {
        global.fetch = origFetch;
      }

      // Order summary returns checkoutSource for PaymentIntents and defaults legacy PIs to "cart"
      const summaryMod = await import(
        pathToFileURL(path.join(ROOT, "workers/routes/order-summary.js")).href
      );
      for (const [metaSource, expected] of [
        ["buy_now", "buy_now"],
        ["cart", "cart"],
        [undefined, "cart"],
        ["invalid", "cart"]
      ]) {
        const meta = {
          yl_checkout_flow: "express",
          yl_subtotal_cents: "2200",
          yl_shipping_cents: "1000",
          yl_has_physical: "true"
        };
        if (metaSource !== undefined) meta.yl_checkout_source = metaSource;
        const sumEnv = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          fetchImpl: async () =>
            new Response(
              JSON.stringify({
                id: "pi_test_src_999",
                status: "succeeded",
                amount: 3200,
                amount_received: 3200,
                currency: "usd",
                created: 1700000000,
                metadata: meta
              }),
              { status: 200 }
            )
        };
        const sumReq = new Request(`${SITE}/api/order-summary`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: SITE },
          body: JSON.stringify({ sessionId: "pi_test_src_999" })
        });
        const sumRes = await summaryMod.handleOrderSummary(sumReq, sumEnv, SITE);
        const sumData = await sumRes.json();
        assert.strictEqual(sumRes.status, 200);
        assert.strictEqual(
          sumData.checkoutSource,
          expected,
          `order-summary PI checkoutSource maps ${String(metaSource)} -> ${expected}`
        );
      }

      // Client express-checkout.js sends checkoutSource="buy_now" on pdp surface and "cart" on cart surface
      const origWindow = global.window;
      const origFetchClient = global.fetch;
      try {
        for (const [surface, expected] of [
          ["pdp", "buy_now"],
          ["cart", "cart"]
        ]) {
          const listeners = {};
          let postedCreateBody = null;
          global.window = {
            location: { origin: SITE },
            Stripe: () => ({
              elements: () => ({
                update: () => {},
                submit: async () => ({}),
                create: () => ({
                  on: (ev, cb) => {
                    listeners[ev] = cb;
                  },
                  mount: () => {},
                  unmount: () => {},
                  destroy: () => {}
                })
              }),
              confirmPayment: async () => ({ paymentIntent: { status: "succeeded" } })
            })
          };
          Object.defineProperty(global.window, "location", {
            configurable: true,
            get: () => ({ origin: SITE }),
            set: () => {}
          });
          global.fetch = async (url, opts) => {
            if (String(url).includes("/api/express-checkout")) {
              postedCreateBody = JSON.parse(opts.body);
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  ok: true,
                  paymentIntentId: "pi_client_src_1",
                  clientSecret: "pi_client_src_1_secret"
                })
              };
            }
            throw new Error("Unexpected client fetch: " + url);
          };

          const mountEl = {
            hidden: true,
            setAttribute: () => {},
            removeAttribute: () => {}
          };
          await expressClient.mount({
            surface,
            pk: "pk_test_surface_12345",
            mountEl,
            amountCents: 2200,
            getPayload: () => ({ items: [{ id: sampleProduct.id, qty: 1 }] })
          });
          listeners.confirm({
            billingDetails: { email: "buyer@example.com", name: "Buyer" },
            shippingAddress: {
              name: "Buyer",
              address: { country: "US", state: "SC", postal_code: "29356" }
            }
          });
          await new Promise((r) => setTimeout(r, 20));
          assert.ok(postedCreateBody, `express-checkout.js posted create body for ${surface}`);
          assert.strictEqual(
            postedCreateBody.checkoutSource,
            expected,
            `express-checkout.js surface="${surface}" sends checkoutSource="${expected}"`
          );
          expressClient.unmount(surface);
        }
      } finally {
        global.window = origWindow;
        global.fetch = origFetchClient;
      }
    }
  );

  await checkAsync(
    "PDP Express Checkout onPromoConfirmation moves focus to msgEl before removing confirmBtn (with and without YL_A11y) and showPdpConfirm recovers lost focus",
    async () => {
      const origWindow = global.window;
      const origDoc = global.document;
      const origFetch = global.fetch;
      const origPromoBanner = global.YL_PROMO_BANNER;
      const origA11y = global.YL_A11y;
      try {
        // Part A: express-checkout.js onConfirm transfers focus before removing confirmBtn
        for (const withA11y of [true, false]) {
          const events = [];
          const listeners = {};
          const mockStripe = () => ({
            elements: () => ({
              update: () => {},
              create: () => ({
                on: (ev, cb) => {
                  listeners[ev] = cb;
                },
                mount: () => {
                  if (listeners.ready) listeners.ready({ availablePaymentMethods: { link: true } });
                },
                unmount: () => {},
                destroy: () => {}
              })
            }),
            confirmPayment: async () => ({})
          });

          let capturedShowOpts = null;
          const mockPromoBanner = {
            showPdpConfirm: (_btn, _promoRes, opts) => {
              capturedShowOpts = opts;
            }
          };

          const a11yCalls = [];
          const mockA11y = withA11y
            ? {
                focusFallback: (candidates, opts) => {
                  a11yCalls.push({ candidates, opts });
                  const target = candidates[0];
                  if (target) {
                    if (typeof target.setAttribute === "function") {
                      target.setAttribute("tabindex", "-1");
                    }
                    target.focus();
                    return true;
                  }
                  return false;
                }
              }
            : undefined;

          global.window = {
            Stripe: mockStripe,
            location: { origin: SITE },
            YL_PROMO_BANNER: mockPromoBanner,
            ...(withA11y ? { YL_A11y: mockA11y } : {})
          };
          global.YL_PROMO_BANNER = mockPromoBanner;
          global.YL_A11y = mockA11y;
          global.fetch = async () => new Response("{}", { status: 200 });

          const mountEl = {
            hidden: true,
            dataset: {},
            innerHTML: "",
            style: {},
            setAttribute: () => {},
            removeAttribute: () => {},
            querySelector: () => null
          };
          const buyNowBtn = {
            disabled: false,
            hidden: false,
            dataset: {
              itemId: "frankincense-salve",
              itemPrice: "20.00",
              itemQuantity: "1"
            },
            getAttribute: () => null,
            focus: () => {
              events.push("focus:buyNowBtn");
            }
          };
          global.document = {
            documentElement: { getAttribute: () => "dark" },
            querySelector: () => null,
            getElementById: (id) =>
              id === "pdpExpressCheckout" ? mountEl : id === "pdpBuyNow" ? buyNowBtn : null
          };

          delete require.cache[require.resolve(path.join(ROOT, "assets/js/express-checkout.js"))];
          const freshClient = require(path.join(ROOT, "assets/js/express-checkout.js"));

          await freshClient.syncPdp({
            pk: "pk_test_promo_focus",
            mountEl,
            buyNowBtn,
            fallbackEl: { hidden: true },
            readBuyNowItem: () => ({ id: "frankincense-salve", variantLabel: "", qty: 1 }),
            computeNetAmountCents: (_it, sub, ship) => sub + ship,
            getPromoKey: () => "EXPIRED10",
            buildBuyNowPayload: (it) => ({ items: [{ id: it.id, qty: it.qty }] }),
            resolvePdpPromo: async () => ({
              discountCode: null,
              notice: "That code has expired.",
              requiresConfirmation: true
            })
          });

          listeners.confirm({
            paymentFailed: () => {},
            shippingAddress: {
              name: "Alex",
              address: { country: "US", state: "SC", postal_code: "29356" }
            },
            billingDetails: { email: "buyer@example.com" }
          });
          await new Promise((r) => setTimeout(r, 20));

          assert.ok(capturedShowOpts, `showPdpConfirm called (withA11y=${withA11y})`);
          assert.strictEqual(capturedShowOpts.keepAfterConfirm, true);

          const msgAttrs = {};
          const msgEl = {
            textContent: "That code has expired.",
            setAttribute: (k, v) => {
              msgAttrs[k] = v;
              events.push(`attr:${k}=${v}`);
            },
            focus: () => {
              events.push("focus:msgEl");
            }
          };
          const wrap = {
            focus: () => {
              events.push("focus:wrap");
            }
          };
          const confirmBtn = {
            parentNode: {
              removeChild: (child) => {
                assert.strictEqual(child, confirmBtn);
                confirmBtn.parentNode = null;
                events.push("remove:confirmBtn");
              }
            }
          };

          capturedShowOpts.onConfirm(wrap, msgEl, confirmBtn);

          assert.strictEqual(
            msgAttrs.tabindex,
            "-1",
            `msgEl receives tabindex="-1" (withA11y=${withA11y})`
          );
          assert.ok(
            msgEl.textContent.includes("Full price confirmed"),
            `msgEl text updated (withA11y=${withA11y})`
          );
          assert.strictEqual(
            confirmBtn.parentNode,
            null,
            `confirmBtn removed (withA11y=${withA11y})`
          );
          const focusIdx = events.indexOf("focus:msgEl");
          const removeIdx = events.indexOf("remove:confirmBtn");
          assert.ok(
            focusIdx !== -1 && removeIdx !== -1 && focusIdx < removeIdx,
            `msgEl focused before confirmBtn removed (withA11y=${withA11y}), events=${JSON.stringify(events)}`
          );
          if (withA11y) {
            assert.strictEqual(a11yCalls.length, 1, "calls YL_A11y.focusFallback once");
            assert.strictEqual(a11yCalls[0].opts.allowProgrammatic, true);
          }
        }

        // Part B: promo-banner.js showPdpConfirm recovers focus when keepAfterConfirm onConfirm drops it
        const bodyEl = { tagName: "BODY" };
        const docEl = { tagName: "HTML" };
        const makeEl = (tag) => {
          const el = {
            tagName: tag.toUpperCase(),
            nodeType: 1,
            className: "",
            textContent: "",
            children: [],
            attrs: {},
            listeners: {},
            parentNode: null,
            isConnected: true,
            setAttribute(k, v) {
              this.attrs[k] = String(v);
            },
            getAttribute(k) {
              return this.attrs[k] || null;
            },
            hasAttribute(k) {
              return Object.hasOwn(this.attrs, k);
            },
            appendChild(child) {
              child.parentNode = this;
              child.isConnected = true;
              this.children.push(child);
              return child;
            },
            removeChild(child) {
              const idx = this.children.indexOf(child);
              if (idx >= 0) this.children.splice(idx, 1);
              child.parentNode = null;
              child.isConnected = false;
              if (global.document.activeElement === child) {
                global.document.activeElement = bodyEl;
              }
              return child;
            },
            addEventListener(ev, fn) {
              this.listeners[ev] = fn;
            },
            focus() {
              global.document.activeElement = this;
            },
            querySelector() {
              return null;
            },
            contains(other) {
              let cur = other;
              while (cur) {
                if (cur === this) return true;
                cur = cur.parentNode;
              }
              return false;
            }
          };
          return el;
        };

        global.document = {
          body: bodyEl,
          documentElement: docEl,
          activeElement: bodyEl,
          createElement: makeEl,
          getElementById: () => null,
          querySelector: () => null
        };
        delete require.cache[
          require.resolve(path.join(ROOT, "assets/js/modules/a11y-focus-live.js"))
        ];
        const realA11y = require(path.join(ROOT, "assets/js/modules/a11y-focus-live.js"));
        global.window = { YL_A11y: realA11y };
        global.YL_A11y = realA11y;
        delete require.cache[require.resolve(path.join(ROOT, "assets/js/promo-banner.js"))];
        const promoBanner = require(path.join(ROOT, "assets/js/promo-banner.js"));

        const parentEl = makeEl("div");
        const triggerBtn = makeEl("button");
        parentEl.appendChild(triggerBtn);

        const wrapEl = promoBanner.showPdpConfirm(
          triggerBtn,
          { notice: "Code requires $50 minimum.", reason: "minimum_not_met" },
          {
            keepAfterConfirm: true,
            onConfirm: (_wrap, msgEl, confirmBtn) => {
              msgEl.textContent = "Confirmed at full price.";
              // Intentionally remove confirmBtn without moving focus to verify shared recovery
              confirmBtn.parentNode.removeChild(confirmBtn);
            }
          }
        );

        assert.ok(wrapEl, "showPdpConfirm created notice wrapper");
        const msgEl = wrapEl.children[0];
        const actionsEl = wrapEl.children[1];
        const confirmBtn = actionsEl.children[0];
        assert.strictEqual(
          global.document.activeElement,
          confirmBtn,
          "confirmBtn is initially focused on open"
        );

        confirmBtn.listeners.click();

        assert.strictEqual(
          global.document.activeElement,
          msgEl,
          "showPdpConfirm recovers focus to msgEl when keepAfterConfirm onConfirm drops focus to body"
        );
        assert.strictEqual(msgEl.getAttribute("tabindex"), "-1", "msgEl receives tabindex=-1");
      } finally {
        global.window = origWindow;
        global.document = origDoc;
        global.fetch = origFetch;
        global.YL_PROMO_BANNER = origPromoBanner;
        global.YL_A11y = origA11y;
      }
    }
  );

  await checkAsync(
    "POST /api/express-checkout honors freeGiftOptOut, freeGiftId, and unknown freeGiftId fallback",
    async () => {
      const origFetch = global.fetch;
      const piParams = [];
      try {
        global.fetch = makeFetchMock(async (url, opts) => {
          if (url.includes("api.stripe.com/v1/payment_intents")) {
            piParams.push(new URLSearchParams(String((opts && opts.body) || "")));
            return new Response(
              JSON.stringify({ id: "pi_test_freegift", client_secret: "pi_secret_freegift" }),
              { status: 200 }
            );
          }
          return null;
        });
        const env = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          STRIPE_TAX_ENABLED: "false"
        };
        const qtyForGift = Math.ceil(60 / sampleProduct.price);

        // 1. Opt-out: quote omits free gift line item; create sets metadata[free_gift]="declined"
        const reqQuoteOptOut = new Request(`${SITE}/api/express-checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: SITE },
          body: JSON.stringify({
            action: "quote",
            items: [{ id: sampleProduct.id, qty: qtyForGift }],
            freeGiftOptOut: true,
            shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
          })
        });
        const resQuoteOptOut = await worker.fetch(reqQuoteOptOut, env, { waitUntil() {} });
        const quoteOptOut = await resQuoteOptOut.json();
        assert.strictEqual(resQuoteOptOut.status, 200);
        assert.strictEqual(
          quoteOptOut.lineItems.some((li) => /Pocket Salve/i.test(li.name)),
          false,
          "Express quote omits free salve line when opted out"
        );

        const reqCreateOptOut = new Request(`${SITE}/api/express-checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: SITE },
          body: JSON.stringify({
            action: "create",
            items: [{ id: sampleProduct.id, qty: qtyForGift }],
            free_gift_opt_out: true,
            shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
          })
        });
        const resCreateOptOut = await worker.fetch(reqCreateOptOut, env, { waitUntil() {} });
        assert.strictEqual(resCreateOptOut.status, 200);
        assert.strictEqual(piParams[0].get("metadata[free_gift]"), "declined");
        assert.strictEqual(piParams[0].get("metadata[free_gift_id]"), null);

        // 2. Selected formula: beard-salve
        const reqQuoteFormula = new Request(`${SITE}/api/express-checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: SITE },
          body: JSON.stringify({
            action: "quote",
            items: [{ id: sampleProduct.id, qty: qtyForGift }],
            freeGiftId: "beard-salve",
            shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
          })
        });
        const resQuoteFormula = await worker.fetch(reqQuoteFormula, env, { waitUntil() {} });
        const quoteFormula = await resQuoteFormula.json();
        assert.strictEqual(resQuoteFormula.status, 200);
        assert.ok(
          quoteFormula.lineItems.some(
            (li) => /Bourbon Beard Salve/i.test(li.name) && li.amount === 0
          ),
          "Express quote includes selected Bourbon Beard Salve at $0"
        );

        const reqCreateFormula = new Request(`${SITE}/api/express-checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: SITE },
          body: JSON.stringify({
            action: "create",
            items: [{ id: sampleProduct.id, qty: qtyForGift }],
            free_gift_id: "beard-salve",
            shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
          })
        });
        const resCreateFormula = await worker.fetch(reqCreateFormula, env, { waitUntil() {} });
        assert.strictEqual(resCreateFormula.status, 200);
        assert.strictEqual(piParams[1].get("metadata[free_gift]"), "true");
        assert.strictEqual(piParams[1].get("metadata[free_gift_id]"), "beard-salve");

        // 3. Unknown freeGiftId falls back to default configured salve (frankincense-salve)
        const reqCreateUnknown = new Request(`${SITE}/api/express-checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: SITE },
          body: JSON.stringify({
            action: "create",
            items: [{ id: sampleProduct.id, qty: qtyForGift }],
            freeGiftId: "nonexistent-salve",
            shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
          })
        });
        const resCreateUnknown = await worker.fetch(reqCreateUnknown, env, { waitUntil() {} });
        assert.strictEqual(resCreateUnknown.status, 200);
        assert.strictEqual(piParams[2].get("metadata[free_gift]"), "true");
        assert.strictEqual(piParams[2].get("metadata[free_gift_id]"), "frankincense-salve");
        const chunkedItems = JSON.parse(
          [0, 1, 2, 3, 4]
            .map((i) => piParams[2].get(i === 0 ? "metadata[yl_items]" : `metadata[yl_items_${i}]`))
            .filter(Boolean)
            .join("")
        );
        const freeLine = chunkedItems.find((li) => li.a === 0);
        assert.ok(
          freeLine && /Frankincense Salve \(gift\)$/.test(freeLine.n),
          "Express yl_items preserves full free-salve formula name and (gift) suffix without 60-char truncation"
        );
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "POST /api/express-checkout supports validated local market pickup with $0 shipping, market tax pinning, billing fallback, and invalid pickup rejection",
    async () => {
      const origFetch = global.fetch;
      const sampleEvents = {
        upcoming: [
          {
            name: "Landrum Farmers Market",
            date: "2099-06-14",
            dateLabel: "Sat, Jun 14",
            location: "Landrum, SC",
            zip: "29356"
          },
          {
            name: "Flat Rock Pop-Up",
            date: "2099-07-04",
            dateLabel: "Sat, Jul 4",
            location: "Flat Rock, NC"
          },
          {
            name: "Expired Market",
            date: "2020-01-01",
            dateLabel: "Wed, Jan 1",
            location: "Landrum, SC",
            zip: "29356"
          }
        ],
        workshops: []
      };
      const validLabel = "Landrum Farmers Market — Sat, Jun 14 (Landrum, SC)";
      const noZipLabel = "Flat Rock Pop-Up — Sat, Jul 4 (Flat Rock, NC)";
      const expiredLabel = "Expired Market — Wed, Jan 1 (Landrum, SC)";
      const stripeCalls = [];

      try {
        global.fetch = async (url, opts) => {
          const s = String(url);
          if (s.includes("/assets/data/products.json")) {
            return new Response(JSON.stringify(catalogJson), { status: 200 });
          }
          if (s.includes("/assets/data/content.json")) {
            return new Response(JSON.stringify(contentJson), { status: 200 });
          }
          if (s.includes("/assets/data/events.json")) {
            return new Response(JSON.stringify(sampleEvents), { status: 200 });
          }
          if (s.includes("/v1/tax/calculations")) {
            stripeCalls.push({ path: "/tax/calculations", params: new URLSearchParams(opts.body) });
            return new Response(
              JSON.stringify({ id: "taxcalc_pickup_1", tax_amount_exclusive: 150 }),
              { status: 200 }
            );
          }
          if (s.includes("/v1/payment_intents")) {
            stripeCalls.push({ path: "/payment_intents", params: new URLSearchParams(opts.body) });
            return new Response(
              JSON.stringify({
                id: "pi_test_pickup_001",
                client_secret: "pi_test_pickup_001_secret_xyz"
              }),
              { status: 200 }
            );
          }
          throw new Error("Unexpected fetch: " + s);
        };

        const env = {
          SITE_ORIGIN: SITE,
          STRIPE_SECRET_KEY: "sk_test_express",
          STRIPE_TAX_ENABLED: "true"
        };

        // 1. Valid pickup with market ZIP: $0 shipping, no shippingAddress required,
        //    tax rated at market ZIP/state, metadata[pickup_market] persisted, no shipping params.
        const resValid = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              pickupMarket: validLabel,
              email: "pickup@example.com",
              billingAddress: { country: "US", state: "NC", postal_code: "28801" }
            })
          }),
          env,
          { waitUntil() {} }
        );
        const dataValid = await resValid.json();
        assert.strictEqual(resValid.status, 200, "valid pickup create returns 200");
        assert.strictEqual(dataValid.shippingCents, 0, "valid pickup waives shipping");
        assert.strictEqual(
          dataValid.amountCents,
          Math.round(sampleProduct.price * 100) + 150,
          "amountCents equals subtotal + tax with $0 shipping"
        );
        assert.strictEqual(dataValid.taxCents, 150, "tax calculated for pickup order");

        const taxCall1 = stripeCalls.find((c) => c.path === "/tax/calculations");
        assert.ok(taxCall1, "called Stripe Tax Calculations");
        assert.strictEqual(
          taxCall1.params.get("customer_details[address][postal_code]"),
          "29356",
          "tax rated at market ZIP rather than buyer billing ZIP"
        );
        assert.strictEqual(
          taxCall1.params.get("customer_details[address][state]"),
          "SC",
          "tax rated at market state"
        );
        assert.strictEqual(
          taxCall1.params.get("customer_details[address_source]"),
          "shipping",
          "market address passed as shipping source"
        );

        const piCall1 = stripeCalls.find((c) => c.path === "/payment_intents");
        assert.ok(piCall1, "created PaymentIntent for pickup");
        assert.strictEqual(
          piCall1.params.get("metadata[pickup_market]"),
          validLabel,
          "persists canonical pickup_market metadata"
        );
        assert.strictEqual(
          piCall1.params.get("metadata[pickup_market_rejected]"),
          null,
          "does not set pickup_market_rejected on valid pickup"
        );
        assert.strictEqual(
          piCall1.params.get("shipping[address][country]"),
          null,
          "omits PaymentIntent shipping address on pickup"
        );

        // 2. Valid pickup for market without a ZIP: falls back to billingAddress for tax
        stripeCalls.length = 0;
        const resNoZip = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              pickupMarket: noZipLabel,
              email: "pickup@example.com",
              billingAddress: { country: "US", state: "NC", postal_code: "28731" }
            })
          }),
          env,
          { waitUntil() {} }
        );
        const dataNoZip = await resNoZip.json();
        assert.strictEqual(
          resNoZip.status,
          200,
          "pickup without market ZIP succeeds with billing fallback"
        );
        assert.strictEqual(dataNoZip.shippingCents, 0, "pickup without ZIP still waives shipping");
        const taxCall2 = stripeCalls.find((c) => c.path === "/tax/calculations");
        assert.strictEqual(
          taxCall2.params.get("customer_details[address][postal_code]"),
          "28731",
          "falls back to billingAddress ZIP when market has no ZIP"
        );
        assert.strictEqual(
          taxCall2.params.get("customer_details[address_source]"),
          "billing",
          "uses billing address_source on fallback"
        );

        // 3. Expired or unknown pickupMarket: returns HTTP 409 pickup_market_unavailable (no silent shipping fallback)
        stripeCalls.length = 0;
        const resExpiredQuote = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "quote",
              items: [{ id: sampleProduct.id, qty: 1 }],
              pickupMarket: expiredLabel,
              shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
            })
          }),
          { ...env, STRIPE_TAX_ENABLED: "false" },
          { waitUntil() {} }
        );
        const dataExpiredQuote = await resExpiredQuote.json();
        assert.strictEqual(resExpiredQuote.status, 409, "expired pickup quote returns HTTP 409");
        assert.strictEqual(
          dataExpiredQuote.errorCode,
          "pickup_market_unavailable",
          "expired pickup quote returns pickup_market_unavailable"
        );
        assert.strictEqual(
          dataExpiredQuote.reason,
          "cutoff_passed",
          "expired pickup quote reports cutoff_passed"
        );

        stripeCalls.length = 0;
        const resInvalidCreate = await worker.fetch(
          new Request(`${SITE}/api/express-checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: SITE },
            body: JSON.stringify({
              action: "create",
              items: [{ id: sampleProduct.id, qty: 1 }],
              pickupMarket: "Fake Market — Never",
              shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
            })
          }),
          { ...env, STRIPE_TAX_ENABLED: "false" },
          { waitUntil() {} }
        );
        const dataInvalidCreate = await resInvalidCreate.json();
        assert.strictEqual(resInvalidCreate.status, 409, "unknown pickup create returns HTTP 409");
        assert.strictEqual(
          dataInvalidCreate.errorCode,
          "pickup_market_unavailable",
          "unknown pickup create returns pickup_market_unavailable"
        );
        assert.strictEqual(
          dataInvalidCreate.reason,
          "unknown_market",
          "unknown pickup create reports unknown_market"
        );
        const piCall3 = stripeCalls.find((c) => c.path === "/payment_intents");
        assert.strictEqual(
          piCall3,
          undefined,
          "does not create a PaymentIntent when pickup market is unavailable"
        );
      } finally {
        global.fetch = origFetch;
      }
    }
  );

  await checkAsync(
    "Storefront syncCart and syncPdp keep Express Checkout active in pickup mode, forward pickupMarket, and update amount/click options on toggle",
    async () => {
      const origWindow = global.window;
      const origDoc = global.document;
      const origFetch = global.fetch;
      const listenersBySurface = {};
      const updatedAmounts = [];
      let mountedAmounts = [];

      try {
        let surfaceCounter = 0;
        global.window = {
          location: { origin: SITE },
          Stripe: () => ({
            elements: (opts) => {
              mountedAmounts.push(opts.amount);
              const myIdx = surfaceCounter++;
              return {
                submit: async () => ({}),
                update: (u) => {
                  if (typeof u.amount === "number") updatedAmounts.push(u.amount);
                },
                create: () => ({
                  on: (ev, cb) => {
                    if (!listenersBySurface[myIdx]) listenersBySurface[myIdx] = {};
                    listenersBySurface[myIdx][ev] = cb;
                  },
                  mount: () => {},
                  unmount: () => {},
                  destroy: () => {}
                })
              };
            },
            confirmPayment: async () => ({ paymentIntent: { status: "succeeded" } })
          })
        };

        delete require.cache[require.resolve(path.join(ROOT, "assets/js/express-checkout.js"))];
        const freshClient = require(path.join(ROOT, "assets/js/express-checkout.js"));

        // 1. Cart drawer in pickup mode
        const cartMountEl = { hidden: true };
        const cartBadgesEl = { hidden: false };
        const footEl = {
          querySelector: (sel) => {
            if (sel === ".yl-cart-express-slot") return cartMountEl;
            if (sel === ".yl-cart-trust-badges") return cartBadgesEl;
            return null;
          }
        };
        const buildBodyArgs = [];
        const cartState = {
          items: [{ id: sampleProduct.id, qty: 1 }],
          isPickup: true,
          pickupMarket: "Landrum Farmers Market — Sat, Jun 14 (Landrum, SC)"
        };
        const cartRes = await freshClient.syncCart(
          { footEl, hasPhysical: true, totalDue: 22 },
          "pk_test_pickup_cart",
          true,
          cartState,
          () => 22,
          () => 40,
          (includePickup) => {
            buildBodyArgs.push(includePickup);
            return {
              items: [{ id: sampleProduct.id, qty: 1 }],
              ...(includePickup && cartState.isPickup
                ? { pickupMarket: cartState.pickupMarket }
                : {})
            };
          },
          () => {},
          () => {}
        );
        assert.strictEqual(cartRes.mounted, true, "syncCart stays mounted during pickup");

        let cartPickupClick = null;
        listenersBySurface[0].click({ resolve: (r) => (cartPickupClick = r) });
        assert.strictEqual(
          cartPickupClick.shippingAddressRequired,
          false,
          "cart pickup click sets shippingAddressRequired: false"
        );
        assert.strictEqual(
          cartPickupClick.billingAddressRequired,
          true,
          "cart pickup click sets billingAddressRequired: true"
        );
        assert.strictEqual(
          cartPickupClick.shippingRates,
          undefined,
          "cart pickup click omits shippingRates"
        );

        // Toggle cart from pickup to shipping: amount updates from 2200 -> 3200 and click requires shipping
        cartState.isPickup = false;
        await freshClient.syncCart(
          { footEl, hasPhysical: true, totalDue: 32 },
          "pk_test_pickup_cart",
          true,
          cartState,
          () => 22,
          () => 40,
          (includePickup) => {
            buildBodyArgs.push(includePickup);
            return { items: [{ id: sampleProduct.id, qty: 1 }] };
          },
          () => {},
          () => {}
        );
        assert.ok(
          updatedAmounts.includes(3200),
          "toggling cart off pickup updates amount to include shipping"
        );
        let cartShipClick = null;
        listenersBySurface[0].click({ resolve: (r) => (cartShipClick = r) });
        assert.strictEqual(
          cartShipClick.shippingAddressRequired,
          true,
          "toggling cart off pickup restores shippingAddressRequired: true"
        );
        assert.ok(
          Array.isArray(cartShipClick.shippingRates) && cartShipClick.shippingRates.length === 1,
          "toggling cart off pickup restores shippingRates"
        );

        // Verify confirm forwards buildBodyFn(true) in pickup mode
        cartState.isPickup = true;
        await freshClient.syncCart(
          { footEl, hasPhysical: true, totalDue: 22 },
          "pk_test_pickup_cart",
          true,
          cartState,
          () => 22,
          () => 40,
          (includePickup) => {
            buildBodyArgs.push(includePickup);
            return {
              items: [{ id: sampleProduct.id, qty: 1 }],
              ...(includePickup && cartState.isPickup
                ? { pickupMarket: cartState.pickupMarket }
                : {})
            };
          },
          () => {},
          () => {}
        );
        let postedBody = null;
        global.fetch = async (_url, opts) => {
          postedBody = JSON.parse(opts.body);
          return {
            ok: true,
            status: 200,
            json: async () => ({
              clientSecret: "pi_cart_pickup_secret",
              paymentIntentId: "pi_cart_pickup",
              amountCents: 2200
            })
          };
        };
        listenersBySurface[0].confirm({
          billingDetails: {
            email: "buyer@example.com",
            address: { country: "US", state: "SC", postal_code: "29356" }
          }
        });
        await new Promise((r) => setTimeout(r, 15));
        assert.strictEqual(buildBodyArgs[0], true, "syncCart calls buildBodyFn(true)");
        assert.strictEqual(
          postedBody.pickupMarket,
          cartState.pickupMarket,
          "cart confirm forwards pickupMarket"
        );
        assert.strictEqual(
          postedBody.shippingAddress,
          null,
          "cart pickup confirm sends null shippingAddress"
        );

        // 2. PDP in pickup mode + toggle back to shipping
        const pdpMountEl = { hidden: true };
        const pdpFallbackEl = { hidden: false };
        const buyBtn = {
          disabled: false,
          hidden: false,
          dataset: { itemId: sampleProduct.id, itemPrice: "22", itemQuantity: "1" },
          getAttribute: () => null
        };
        let pdpPickup = true;
        const pdpOpts = {
          pk: "pk_test_pickup_pdp",
          mountEl: pdpMountEl,
          buyNowBtn: buyBtn,
          fallbackEl: pdpFallbackEl,
          freeShippingThresholdCents: 4000,
          isPickup: () => pdpPickup,
          readBuyNowItem: () => ({ id: sampleProduct.id, qty: 1 }),
          buildBuyNowPayload: () => ({
            items: [{ id: sampleProduct.id, qty: 1 }],
            ...(pdpPickup ? { pickupMarket: cartState.pickupMarket } : {})
          })
        };
        const pdpRes1 = await freshClient.syncPdp(pdpOpts);
        assert.strictEqual(pdpRes1.mounted, true, "syncPdp stays mounted during pickup");
        assert.strictEqual(
          mountedAmounts[mountedAmounts.length - 1],
          2200,
          "syncPdp computes $0 shipping when pickup is active"
        );
        let pdpPickupClick = null;
        listenersBySurface[1].click({ resolve: (r) => (pdpPickupClick = r) });
        assert.strictEqual(pdpPickupClick.shippingAddressRequired, false);
        assert.strictEqual(pdpPickupClick.billingAddressRequired, true);
        assert.strictEqual(pdpPickupClick.shippingRates, undefined);

        // Toggle PDP off pickup -> amount updates to 3200 ($22 + $10 shipping)
        pdpPickup = false;
        await freshClient.syncPdp(pdpOpts);
        assert.strictEqual(
          updatedAmounts[updatedAmounts.length - 1],
          3200,
          "toggling PDP off pickup updates amount to include $10 shipping"
        );
        let pdpShipClick = null;
        listenersBySurface[1].click({ resolve: (r) => (pdpShipClick = r) });
        assert.strictEqual(pdpShipClick.shippingAddressRequired, true);
        assert.ok(
          Array.isArray(pdpShipClick.shippingRates) && pdpShipClick.shippingRates.length === 1
        );

        freshClient.unmount("cart");
        freshClient.unmount("pdp");
      } finally {
        global.window = origWindow;
        global.document = origDoc;
        global.fetch = origFetch;
      }
    }
  );
  console.log(`\nExpress checkout tests: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
