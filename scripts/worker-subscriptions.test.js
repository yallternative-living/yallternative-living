#!/usr/bin/env node
"use strict";

const assert = require("assert");
const { makeWorkerEnv } = require("./lib/worker-test-env.js");

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}\n    ${err && err.stack ? err.stack : err}`);
  }
}

async function run() {
  console.log("\n=== worker-subscriptions.test.js ===");
  const { isSubscribableProduct, computeSubscriptionUnitCents } =
    await import("../workers/checkout-internals.js");
  const { handleSubscribeCheckout, handleOrdersSubscriptionsGet, handleOrdersBillingPortal } =
    await import("../workers/routes/subscriptions.js");
  const { processStripeEvent } = await import("../workers/routes/stripe-webhook.js");
  const { resetSchemaMemo } = await import("../workers/state/migrations.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const { sealSubject, sealText, signToken } = await import("../workers/state/magic-link.js");
  const { ORDERS_SESSION_PURPOSE, ORDERS_SESSION_EMAIL_DOMAIN } =
    await import("../workers/routes/orders-session.js");

  await test("eligibility and 10% recurring unit price math", () => {
    assert.strictEqual(
      isSubscribableProduct({ id: "sleep-salve", category: "salves", inStock: true }),
      true
    );
    assert.strictEqual(
      isSubscribableProduct({ id: "tank-top", category: "apparel", inStock: true }),
      false
    );
    assert.strictEqual(
      isSubscribableProduct({ id: "yallternative-gift-card", category: "gift-cards" }),
      false
    );
    assert.strictEqual(computeSubscriptionUnitCents(20, 0, 10), 1800);
    assert.strictEqual(computeSubscriptionUnitCents(20, -6, 10), 1260);
  });

  await test("subscribe checkout creates recurring session and blocks ineligible/oversold items", async () => {
    resetSchemaMemo();
    const env = await makeWorkerEnv(
      {},
      { STRIPE_SECRET_KEY: "sk_test_123", SITE_ORIGIN: "https://yallternativeliving.com" }
    );
    const captured = [];
    const catalog = {
      products: [
        { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 20, stock: 2 },
        { id: "tank-top", name: "Tank Top", category: "apparel", price: 30, stock: 5 }
      ],
      bundles: []
    };
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("/assets/data/products.json")) {
        return new Response(JSON.stringify(catalog), { status: 200 });
      }
      if (s.includes("/assets/data/events.json")) {
        return new Response(JSON.stringify({ upcoming: [], workshops: [], past: [] }), {
          status: 200
        });
      }
      if (s.includes("api.stripe.com/v1/checkout/sessions")) {
        captured.push(init.body);
        return new Response(
          JSON.stringify({ id: "cs_sub_1", url: "https://checkout.stripe.com/c/pay/cs_sub_1" }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };
    try {
      const res = await handleSubscribeCheckout(
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ productId: "sleep-salve", qty: 1, intervalKey: "every-30-days" })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      const data = await res.json();
      assert.strictEqual(res.status, 200);
      assert.strictEqual(data.url, "https://checkout.stripe.com/c/pay/cs_sub_1");
      const sentParams = new URLSearchParams(String(captured[0]));
      assert.strictEqual(sentParams.get("mode"), "subscription");
      assert.strictEqual(sentParams.get("line_items[0][price_data][unit_amount]"), "1800");
      assert.strictEqual(sentParams.get("metadata[yl_product_id]"), "sleep-salve");
      assert.strictEqual(
        sentParams.get("subscription_data[metadata][yl_product_id]"),
        "sleep-salve"
      );

      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ productId: "tank-top", qty: 1, intervalKey: "every-30-days" })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 400
      );

      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                productId: "sleep-salve",
                qty: 5,
                intervalKey: "every-30-days"
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 409
      );
    } finally {
      global.fetch = prev;
    }
  });

  await test("webhook lifecycle syncs D1 and serves orders list + billing portal", async () => {
    resetSchemaMemo();
    const secret = "test-magic-link-secret-0123456789";
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        MAGIC_LINK_SECRET: secret,
        SITE_ORIGIN: "https://yallternativeliving.com"
      }
    );
    const email = "subbuyer@example.com";
    const emailHash = await hashEmail(email);
    const prev = global.fetch;
    const portalCalls = [];
    global.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("/v1/customers/cus_sub_1")) {
        return new Response(JSON.stringify({ id: "cus_sub_1", email }), { status: 200 });
      }
      if (s.includes("/v1/billing_portal/sessions")) {
        portalCalls.push(String(init.body));
        return new Response(JSON.stringify({ url: "https://billing.stripe.com/session/bps_1" }), {
          status: 200
        });
      }
      return new Response(JSON.stringify({ id: "re_ok" }), { status: 200 });
    };
    try {
      await processStripeEvent(
        {
          id: "evt_sub_1",
          type: "customer.subscription.created",
          data: {
            object: {
              id: "sub_123",
              customer: "cus_sub_1",
              status: "active",
              current_period_end: 1900000000,
              metadata: {
                yl_product_id: "sleep-salve",
                yl_product_name: "Sleep Salve",
                yl_interval_key: "every-30-days",
                yl_quantity: "1",
                yl_unit_amount_cents: "1800"
              }
            }
          }
        },
        env,
        null
      );
      await processStripeEvent(
        {
          id: "evt_inv_fail_1",
          type: "invoice.payment_failed",
          data: { object: { id: "in_fail_1", subscription: "sub_123" } }
        },
        env,
        null
      );

      const tok = (
        await signToken(secret, {
          purpose: ORDERS_SESSION_PURPOSE,
          subject: await sealSubject(secret, emailHash),
          scope: await sealText(secret, email, ORDERS_SESSION_EMAIL_DOMAIN),
          ttlSeconds: 3600
        })
      ).token;
      const listRes = await handleOrdersSubscriptionsGet(
        new Request("https://yallternativeliving.com/api/orders/subscriptions", {
          headers: { Authorization: `Bearer ${tok}` }
        }),
        env,
        "https://yallternativeliving.com"
      );
      const listData = await listRes.json();
      assert.strictEqual(listData.subscriptions.length, 1);
      assert.strictEqual(listData.subscriptions[0].status, "past_due");
      assert.strictEqual(listData.subscriptions[0].customerId, undefined);
      assert.strictEqual(listData.canOpenBillingPortal, true);

      const portalRes = await handleOrdersBillingPortal(
        new Request("https://yallternativeliving.com/api/orders/billing-portal", {
          method: "POST",
          headers: { Authorization: `Bearer ${tok}` }
        }),
        env,
        "https://yallternativeliving.com"
      );
      const portalData = await portalRes.json();
      assert.strictEqual(portalData.url, "https://billing.stripe.com/session/bps_1");
      assert.ok(portalCalls[0].includes("customer=cus_sub_1"));
    } finally {
      global.fetch = prev;
    }
  });

  console.log(`\nworker-subscriptions.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
