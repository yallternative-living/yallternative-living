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
      const contentPath = path.join(ROOT, "assets/data/content.json");
      const headersPath = path.join(ROOT, "_headers");
      const tomlPath = path.join(ROOT, "netlify.toml");
      const origContent = fs.readFileSync(contentPath, "utf8");
      const origHeaders = fs.readFileSync(headersPath, "utf8");
      const origToml = fs.readFileSync(tomlPath, "utf8");

      try {
        const parsed = JSON.parse(origContent);
        parsed.site.stripePublishableKey = "pk_test_expressCheckoutKey123456";
        fs.writeFileSync(contentPath, JSON.stringify(parsed, null, 2) + "\n", "utf8");

        execFileSync(process.execPath, [path.join(ROOT, "scripts/build-security-headers.js")], {
          cwd: ROOT,
          stdio: "pipe"
        });

        const newHeaders = fs.readFileSync(headersPath, "utf8");
        const newToml = fs.readFileSync(tomlPath, "utf8");
        assert(
          newHeaders.includes(
            'Permissions-Policy: geolocation=(), microphone=(), camera=(), usb=(), payment=(self "https://js.stripe.com" "https://checkout.stripe.com")'
          ),
          "_headers Permissions-Policy allows https://js.stripe.com and https://checkout.stripe.com"
        );
        assert(
          newToml.includes(
            'Permissions-Policy = \'geolocation=(), microphone=(), camera=(), usb=(), payment=(self "https://js.stripe.com" "https://checkout.stripe.com")\''
          ) ||
            newToml.includes(
              'payment=(self \\"https://js.stripe.com\\" \\"https://checkout.stripe.com\\")'
            ),
          "netlify.toml Permissions-Policy allows Stripe origins"
        );
        assert(newHeaders.includes("https://js.stripe.com"), "_headers CSP includes js.stripe.com");
        assert(
          newHeaders.includes("https://api.stripe.com"),
          "_headers CSP includes api.stripe.com"
        );
      } finally {
        fs.writeFileSync(contentPath, origContent, "utf8");
        fs.writeFileSync(headersPath, origHeaders, "utf8");
        fs.writeFileSync(tomlPath, origToml, "utf8");
      }
    }
  );

  // -------------------------------------------------------------------------
  // 2. Worker POST /api/express-checkout
  // -------------------------------------------------------------------------
  console.log("\n--- 2. Worker POST /api/express-checkout ---");

  const workerMod = await import(pathToFileURL(path.join(ROOT, "workers/checkout.js")).href);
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
    "POST /api/express-checkout rejects non-US shipping and market pickup orders",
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
        assert.strictEqual(resPickup.status, 400, "rejects market pickup on express route");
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
            giftCardCode: "YALL-ABCD-EFGH-2345"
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

  // -------------------------------------------------------------------------
  // 3. Webhook payment_intent.succeeded & payment_intent.canceled
  // -------------------------------------------------------------------------
  console.log("\n--- 3. Webhook Express PaymentIntent Events ---");

  const webhookMod = await import(
    pathToFileURL(path.join(ROOT, "workers/routes/stripe-webhook.js")).href
  );
  const { ensureSchema } = await import(
    pathToFileURL(path.join(ROOT, "workers/state/migrations.js")).href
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
        const db = makeMemoryD1();
        await ensureSchema(db);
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

  console.log(`\nExpress checkout tests: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
