#!/usr/bin/env node
"use strict";

const assert = require("assert");
const { makeWorkerEnv, createIpGenerator, collectingCtx } = require("./lib/worker-test-env.js");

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

  await test("checkout.session.completed subscription mode upserts D1 without one-time fulfillment", async () => {
    resetSchemaMemo();
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        RESEND_API_KEY: "re_test_123",
        ORDER_NOTIFY_EMAIL: "owner@example.com",
        SITE_ORIGIN: "https://yallternativeliving.com"
      }
    );
    const ctx = collectingCtx();
    const fetchCalls = [];
    const prev = global.fetch;
    global.fetch = async (url) => {
      fetchCalls.push(String(url));
      return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
    };
    try {
      const outcome = await processStripeEvent(
        {
          id: "evt_cs_sub_1",
          type: "checkout.session.completed",
          data: {
            object: {
              id: "cs_sub_live_1",
              mode: "subscription",
              payment_status: "paid",
              subscription: "sub_from_cs_1",
              customer: "cus_from_cs_1",
              customer_details: { email: "csbuyer@example.com" },
              metadata: {
                yl_product_id: "sleep-salve",
                yl_product_name: "Sleep Salve",
                yl_variant_label: "4 oz",
                yl_interval_key: "every-30-days",
                yl_quantity: "2",
                yl_unit_amount_cents: "1800"
              }
            }
          }
        },
        env,
        ctx
      );
      await ctx.settle();
      assert.deepStrictEqual(outcome.subscription, { recorded: true });
      assert.strictEqual(outcome.fulfillment, undefined);
      assert.strictEqual(outcome.order, undefined);
      assert.strictEqual(
        fetchCalls.filter((u) => u.includes("api.resend.com")).length,
        0,
        "one-time fulfillment emails must not fire for subscription checkout completion"
      );
      const row = await env.STATE_DB.prepare(
        "SELECT subscription_id, customer_id, status, variant_label, quantity, unit_amount_cents FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_from_cs_1")
        .first();
      assert.deepStrictEqual(
        { ...row },
        {
          subscription_id: "sub_from_cs_1",
          customer_id: "cus_from_cs_1",
          status: "active",
          variant_label: "4 oz",
          quantity: 2,
          unit_amount_cents: 1800
        }
      );
    } finally {
      global.fetch = prev;
    }
  });

  await test("customer.subscription.updated, customer.subscription.deleted, invoice.paid, and missing-sub payment_failed", async () => {
    resetSchemaMemo();
    const { resetAlertMemoForTests } = await import("../workers/state/alerts.js").catch(() => ({
      resetAlertMemoForTests: null
    }));
    if (typeof resetAlertMemoForTests === "function") resetAlertMemoForTests();
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        RESEND_API_KEY: "re_test_123",
        ORDER_NOTIFY_EMAIL: "owner@example.com",
        SITE_ORIGIN: "https://yallternativeliving.com"
      }
    );
    await env.STATE_DB.prepare(
      "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("sleep-salve", 1, 0, 1, Date.now())
      .run();

    const alertSubjects = [];
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("/v1/customers/")) {
        return new Response(JSON.stringify({ id: "cus_life_1", email: "life@example.com" }), {
          status: 200
        });
      }
      if (s.includes("api.resend.com/emails")) {
        try {
          const payload = JSON.parse(String(init.body || "{}"));
          if (payload.subject) alertSubjects.push(payload.subject);
        } catch {
          // ignore
        }
        return new Response(JSON.stringify({ id: "re_ok" }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };
    try {
      const ctx1 = collectingCtx();
      await processStripeEvent(
        {
          id: "evt_sub_upd_1",
          type: "customer.subscription.updated",
          data: {
            object: {
              id: "sub_life_1",
              customer: "cus_life_1",
              status: "active",
              current_period_end: 1900000100,
              cancel_at_period_end: true,
              metadata: {
                yl_product_id: "sleep-salve",
                yl_product_name: "Sleep Salve",
                yl_interval_key: "every-30-days",
                yl_quantity: "2",
                yl_unit_amount_cents: "1800"
              }
            }
          }
        },
        env,
        ctx1
      );
      await ctx1.settle();
      let row = await env.STATE_DB.prepare(
        "SELECT status, current_period_end, cancel_at_period_end FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_life_1")
        .first();
      assert.strictEqual(row.status, "active");
      assert.strictEqual(row.current_period_end, 1900000100 * 1000);
      assert.strictEqual(row.cancel_at_period_end, 1);

      // Non-cycle invoice.paid is ignored
      const nonCycleOutcome = await processStripeEvent(
        {
          id: "evt_inv_create_1",
          type: "invoice.paid",
          data: {
            object: {
              id: "in_create_1",
              subscription: "sub_life_1",
              billing_reason: "subscription_create"
            }
          }
        },
        env,
        null
      );
      assert.strictEqual(nonCycleOutcome.ignored, true);

      // Cycle invoice.paid updates period end and triggers both low-stock and renewal alerts
      const ctx2 = collectingCtx();
      const paidOutcome = await processStripeEvent(
        {
          id: "evt_inv_cycle_1",
          type: "invoice.paid",
          data: {
            object: {
              id: "in_cycle_1",
              subscription: "sub_life_1",
              billing_reason: "subscription_cycle",
              subscription_details: {
                metadata: {
                  yl_product_id: "sleep-salve",
                  yl_product_name: "Sleep Salve",
                  yl_quantity: "2"
                }
              },
              lines: { data: [{ period: { end: 1902600000 } }] }
            }
          }
        },
        env,
        ctx2
      );
      await ctx2.settle();
      assert.deepStrictEqual(paidOutcome.subscriptionRenewal, { subscriptionId: "sub_life_1" });
      row = await env.STATE_DB.prepare(
        "SELECT status, current_period_end FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_life_1")
        .first();
      assert.strictEqual(row.status, "active");
      assert.strictEqual(row.current_period_end, 1902600000 * 1000);
      assert.ok(alertSubjects.some((s) => /Low stock for subscription renewal/i.test(s)));
      assert.ok(alertSubjects.some((s) => /Subscription renewed:/i.test(s)));

      // invoice.payment_failed without subscription ID is ignored
      const missingSubOutcome = await processStripeEvent(
        {
          id: "evt_inv_fail_nosub",
          type: "invoice.payment_failed",
          data: { object: { id: "in_nosub_1" } }
        },
        env,
        null
      );
      assert.strictEqual(missingSubOutcome.ignored, true);

      // customer.subscription.deleted forces status = "canceled" even if payload says "active"
      await processStripeEvent(
        {
          id: "evt_sub_del_1",
          type: "customer.subscription.deleted",
          data: {
            object: {
              id: "sub_life_1",
              customer: "cus_life_1",
              status: "active",
              current_period_end: 1902600000,
              metadata: { yl_product_id: "sleep-salve", yl_product_name: "Sleep Salve" }
            }
          }
        },
        env,
        null
      );
      row = await env.STATE_DB.prepare("SELECT status FROM subscriptions WHERE subscription_id = ?")
        .bind("sub_life_1")
        .first();
      assert.strictEqual(row.status, "canceled");
    } finally {
      global.fetch = prev;
    }
  });

  await test("handleSubscribeCheckout validates cadence, variant delta, stock/D1 409, es-419 locale, 429, and Stripe 502", async () => {
    resetSchemaMemo();
    const nextIp = createIpGenerator("198.51.100", { start: 50 });
    const catalog = {
      products: [
        {
          id: "sleep-salve",
          name: "Sleep Salve",
          category: "salves",
          price: 20,
          stock: 5,
          variants: {
            label: "Size",
            options: [
              { label: "2 oz", priceDelta: 0, stock: 5 },
              { label: "4 oz", priceDelta: 10, stock: 5 },
              { label: "8 oz", priceDelta: 20, soldOut: true, stock: 0 }
            ]
          }
        }
      ],
      bundles: []
    };
    const capturedParams = [];
    let stripeSessionBody = { id: "cs_var_1", url: "https://checkout.stripe.com/c/pay/cs_var_1" };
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
        capturedParams.push(new URLSearchParams(String(init.body)));
        return new Response(JSON.stringify(stripeSessionBody), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };
    try {
      const env = await makeWorkerEnv(
        {},
        { STRIPE_SECRET_KEY: "sk_test_123", SITE_ORIGIN: "https://yallternativeliving.com" }
      );
      const ip = nextIp();

      // Invalid intervalKey -> 400
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
              body: JSON.stringify({
                productId: "sleep-salve",
                qty: 1,
                intervalKey: "every-999-days"
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 400
      );

      // Variant priceDelta (+10 => 30 * 0.9 = 2700 cents) and es -> es-419 locale
      const okRes = await handleSubscribeCheckout(
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
          body: JSON.stringify({
            productId: "sleep-salve",
            variantLabel: "4 oz",
            qty: 1,
            intervalKey: "every-30-days",
            locale: "es"
          })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(okRes.status, 200);
      assert.strictEqual(capturedParams[0].get("line_items[0][price_data][unit_amount]"), "2700");
      assert.strictEqual(capturedParams[0].get("locale"), "es-419");

      // Sold-out variant -> 409
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
              body: JSON.stringify({
                productId: "sleep-salve",
                variantLabel: "8 oz",
                qty: 1,
                intervalKey: "every-30-days"
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 409
      );

      // Missing session.url -> 502
      stripeSessionBody = { id: "cs_no_url" };
      const badStripeRes = await handleSubscribeCheckout(
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
          body: JSON.stringify({
            productId: "sleep-salve",
            variantLabel: "2 oz",
            qty: 1,
            intervalKey: "every-30-days"
          })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(badStripeRes.status, 502);

      // D1 availableCounts override blocks checkout with 409 even when catalog says stock: 5
      await env.STATE_DB.prepare(
        "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
      )
        .bind("sleep-salve", 0, 0, 0, Date.now())
        .run();
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
              body: JSON.stringify({
                productId: "sleep-salve",
                variantLabel: "2 oz",
                qty: 1,
                intervalKey: "every-30-days"
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 409
      );

      // Rate limit exceeded -> 429
      const rlEnv = await makeWorkerEnv(
        {},
        {
          STRIPE_SECRET_KEY: "sk_test_123",
          SITE_ORIGIN: "https://yallternativeliving.com",
          RATE_LIMIT_COUNTER: {
            idFromName: (k) => k,
            get: () => ({
              async fetch() {
                return new Response(JSON.stringify({ success: false }), { status: 200 });
              }
            })
          }
        }
      );
      const rlRes = await handleSubscribeCheckout(
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({ productId: "sleep-salve", qty: 1, intervalKey: "every-30-days" })
        }),
        rlEnv,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(rlRes.status, 429);
    } finally {
      global.fetch = prev;
    }
  });

  await test("orders subscriptions and billing portal enforce auth, missing STATE_DB, cross-buyer isolation, and Stripe 502", async () => {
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
    const makeToken = async (email) =>
      (
        await signToken(secret, {
          purpose: ORDERS_SESSION_PURPOSE,
          subject: await sealSubject(secret, await hashEmail(email)),
          scope: await sealText(secret, email, ORDERS_SESSION_EMAIL_DOMAIN),
          ttlSeconds: 3600
        })
      ).token;

    const { upsertSubscription, findOwnedCustomerId } =
      await import("../workers/state/subscriptions.js");
    const buyerA = "buyera@example.com";
    const buyerB = "buyerb@example.com";
    const hashA = await hashEmail(buyerA);
    const hashB = await hashEmail(buyerB);
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_owner_a",
      customerId: "cus_owner_a",
      emailHash: hashA,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve"
    });
    assert.strictEqual(await findOwnedCustomerId(env.STATE_DB, hashA), "cus_owner_a");
    assert.strictEqual(await findOwnedCustomerId(env.STATE_DB, hashB), "");

    // Missing/invalid Bearer token -> 401
    for (const badHeaders of [{}, { Authorization: "Bearer not-a-real-token" }]) {
      const get401 = await handleOrdersSubscriptionsGet(
        new Request("https://yallternativeliving.com/api/orders/subscriptions", {
          headers: badHeaders
        }),
        env,
        "https://yallternativeliving.com"
      );
      assert.strictEqual(get401.status, 401);
      const post401 = await handleOrdersBillingPortal(
        new Request("https://yallternativeliving.com/api/orders/billing-portal", {
          method: "POST",
          headers: badHeaders
        }),
        env,
        "https://yallternativeliving.com"
      );
      assert.strictEqual(post401.status, 401);
    }

    const tokA = await makeToken(buyerA);
    const tokB = await makeToken(buyerB);

    // Missing STATE_DB: GET -> 200 empty list, POST -> 503
    const noDbEnv = {
      STRIPE_SECRET_KEY: "sk_test_123",
      MAGIC_LINK_SECRET: secret,
      SITE_ORIGIN: "https://yallternativeliving.com"
    };
    const noDbGet = await handleOrdersSubscriptionsGet(
      new Request("https://yallternativeliving.com/api/orders/subscriptions", {
        headers: { Authorization: `Bearer ${tokA}` }
      }),
      noDbEnv,
      "https://yallternativeliving.com"
    );
    assert.strictEqual(noDbGet.status, 200);
    assert.deepStrictEqual(await noDbGet.json(), {
      ok: true,
      subscriptions: [],
      canOpenBillingPortal: false
    });
    const noDbPost = await handleOrdersBillingPortal(
      new Request("https://yallternativeliving.com/api/orders/billing-portal", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokA}` }
      }),
      noDbEnv,
      "https://yallternativeliving.com"
    );
    assert.strictEqual(noDbPost.status, 503);

    // Cross-buyer isolation: Buyer B gets 404 on billing portal when only Buyer A has a customer_id
    const crossBuyerRes = await handleOrdersBillingPortal(
      new Request("https://yallternativeliving.com/api/orders/billing-portal", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokB}` }
      }),
      env,
      "https://yallternativeliving.com"
    );
    assert.strictEqual(crossBuyerRes.status, 404);

    // Stripe billing portal missing url -> 502
    const prev = global.fetch;
    global.fetch = async () => new Response(JSON.stringify({ id: "bps_no_url" }), { status: 200 });
    try {
      const portal502 = await handleOrdersBillingPortal(
        new Request("https://yallternativeliving.com/api/orders/billing-portal", {
          method: "POST",
          headers: { Authorization: `Bearer ${tokA}` }
        }),
        env,
        "https://yallternativeliving.com"
      );
      assert.strictEqual(portal502.status, 502);
    } finally {
      global.fetch = prev;
    }
  });

  await test("router dispatch via worker.fetch() covers OPTIONS, /api/* normalization, 405, 403, ClientError mapping, and happy paths", async () => {
    resetSchemaMemo();
    const { default: worker } = await import("../workers/checkout.js");
    const secret = "test-magic-link-secret-0123456789";
    const siteOrigin = "https://yallternativeliving.com";
    const evilOrigin = "https://evil.example";
    const nextIp = createIpGenerator("198.51.100", { start: 120 });
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        MAGIC_LINK_SECRET: secret,
        SITE_ORIGIN: siteOrigin,
        ALLOWED_ORIGIN: siteOrigin
      }
    );
    const email = "routerbuyer@example.com";
    const emailHash = await hashEmail(email);
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_router_1",
      customerId: "cus_router_1",
      emailHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve"
    });
    const tok = (
      await signToken(secret, {
        purpose: ORDERS_SESSION_PURPOSE,
        subject: await sealSubject(secret, emailHash),
        scope: await sealText(secret, email, ORDERS_SESSION_EMAIL_DOMAIN),
        ttlSeconds: 3600
      })
    ).token;

    const catalog = {
      products: [
        { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 20, stock: 5 }
      ],
      bundles: []
    };
    const prev = global.fetch;
    global.fetch = async (url) => {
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
        return new Response(
          JSON.stringify({ id: "cs_router_1", url: "https://checkout.stripe.com/c/pay/cs_r1" }),
          { status: 200 }
        );
      }
      if (s.includes("/v1/billing_portal/sessions")) {
        return new Response(JSON.stringify({ url: "https://billing.stripe.com/session/bps_r1" }), {
          status: 200
        });
      }
      return new Response("not found", { status: 404 });
    };

    try {
      // OPTIONS CORS preflight on all 3 subscription routes (with & without /api prefix)
      for (const path of [
        "/api/subscribe-checkout",
        "/subscribe-checkout",
        "/api/orders/subscriptions",
        "/orders/subscriptions",
        "/api/orders/billing-portal",
        "/orders/billing-portal"
      ]) {
        const optRes = await worker.fetch(
          new Request(`${siteOrigin}${path}`, {
            method: "OPTIONS",
            headers: { Origin: siteOrigin }
          }),
          env,
          collectingCtx()
        );
        assert.strictEqual(optRes.status, 204, `OPTIONS ${path}`);
        assert.strictEqual(optRes.headers.get("Access-Control-Allow-Origin"), siteOrigin);
      }

      // 405 wrong method guards
      const getSub405 = await worker.fetch(
        new Request(`${siteOrigin}/api/subscribe-checkout`, {
          method: "GET",
          headers: { Origin: siteOrigin }
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(getSub405.status, 405, "GET /api/subscribe-checkout -> 405");

      const postOrdersSub405 = await worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions`, {
          method: "POST",
          headers: { Origin: siteOrigin }
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(postOrdersSub405.status, 405, "POST /api/orders/subscriptions -> 405");

      const getPortal405 = await worker.fetch(
        new Request(`${siteOrigin}/api/orders/billing-portal`, {
          method: "GET",
          headers: { Origin: siteOrigin }
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(getPortal405.status, 405, "GET /api/orders/billing-portal -> 405");

      // 403 disallowed Origin on POST routes
      for (const path of ["/api/subscribe-checkout", "/api/orders/billing-portal"]) {
        const res403 = await worker.fetch(
          new Request(`${siteOrigin}${path}`, {
            method: "POST",
            headers: { Origin: evilOrigin, "Content-Type": "application/json" },
            body: "{}"
          }),
          env,
          collectingCtx()
        );
        assert.strictEqual(res403.status, 403, `disallowed Origin POST ${path} -> 403`);
      }

      // ClientError JSON mapping on POST /api/subscribe-checkout
      const badCadenceRes = await worker.fetch(
        new Request(`${siteOrigin}/api/subscribe-checkout`, {
          method: "POST",
          headers: {
            Origin: siteOrigin,
            "Content-Type": "application/json",
            "CF-Connecting-IP": nextIp()
          },
          body: JSON.stringify({
            productId: "sleep-salve",
            qty: 1,
            intervalKey: "every-999-days"
          })
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(badCadenceRes.status, 400);
      const badCadenceJson = await badCadenceRes.json();
      assert.ok(typeof badCadenceJson.error === "string" && badCadenceJson.error.length > 0);

      // Happy paths through worker.fetch() (including non-/api normalized route)
      const subOk = await worker.fetch(
        new Request(`${siteOrigin}/subscribe-checkout`, {
          method: "POST",
          headers: {
            Origin: siteOrigin,
            "Content-Type": "application/json",
            "CF-Connecting-IP": nextIp()
          },
          body: JSON.stringify({
            productId: "sleep-salve",
            qty: 1,
            intervalKey: "every-30-days"
          })
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(subOk.status, 200);
      assert.strictEqual((await subOk.json()).url, "https://checkout.stripe.com/c/pay/cs_r1");

      const listOk = await worker.fetch(
        new Request(`${siteOrigin}/orders/subscriptions`, {
          method: "GET",
          headers: { Origin: siteOrigin, Authorization: `Bearer ${tok}` }
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(listOk.status, 200);
      assert.strictEqual((await listOk.json()).subscriptions.length, 1);

      const portalOk = await worker.fetch(
        new Request(`${siteOrigin}/api/orders/billing-portal`, {
          method: "POST",
          headers: { Origin: siteOrigin, Authorization: `Bearer ${tok}` }
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(portalOk.status, 200);
      assert.strictEqual((await portalOk.json()).url, "https://billing.stripe.com/session/bps_r1");
    } finally {
      global.fetch = prev;
    }
  });

  await test("skip and cadence routes enforce auth, ownership, status, Stripe payloads, D1 persistence, and Origin allowlist", async () => {
    resetSchemaMemo();
    const { default: worker } = await import("../workers/checkout.js");
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");
    const secret = "test-magic-link-secret-0123456789";
    const siteOrigin = "https://yallternativeliving.com";
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        MAGIC_LINK_SECRET: secret,
        SITE_ORIGIN: siteOrigin
      }
    );
    const makeToken = async (email) =>
      (
        await signToken(secret, {
          purpose: ORDERS_SESSION_PURPOSE,
          subject: await sealSubject(secret, await hashEmail(email)),
          scope: await sealText(secret, email, ORDERS_SESSION_EMAIL_DOMAIN),
          ttlSeconds: 3600
        })
      ).token;

    const ownerEmail = "owner@example.com";
    const otherEmail = "other@example.com";
    const ownerHash = await hashEmail(ownerEmail);
    const tokOwner = await makeToken(ownerEmail);
    const tokOther = await makeToken(otherEmail);
    const startMs = Date.UTC(2027, 1, 14, 12, 0, 0); // Feb 14, 2027

    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_active_1",
      customerId: "cus_owner_1",
      emailHash: ownerHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      variantLabel: "2 oz",
      quantity: 1,
      intervalKey: "every-30-days",
      unitAmountCents: 1800,
      currentPeriodEnd: startMs
    });
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_paused_1",
      customerId: "cus_owner_1",
      emailHash: ownerHash,
      status: "paused",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      intervalKey: "every-30-days",
      unitAmountCents: 1800,
      currentPeriodEnd: startMs
    });

    const stripePosts = [];
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      const method = (init && init.method) || "GET";
      if (s.endsWith("/v1/subscriptions/sub_active_1") && method === "GET") {
        return new Response(
          JSON.stringify({
            id: "sub_active_1",
            status: "active",
            current_period_end: Math.floor(startMs / 1000),
            items: {
              data: [
                {
                  id: "si_item_1",
                  price: { product: "prod_salve_1", unit_amount: 1800 }
                }
              ]
            }
          }),
          { status: 200 }
        );
      }
      if (s.endsWith("/v1/subscriptions/sub_active_1") && method === "POST") {
        const params = new URLSearchParams(String((init && init.body) || ""));
        stripePosts.push(params);
        const resumesAt = Number(params.get("pause_collection[resumes_at]")) || null;
        return new Response(
          JSON.stringify({
            id: "sub_active_1",
            status: "active",
            current_period_end: Math.floor(startMs / 1000),
            ...(resumesAt ? { pause_collection: { behavior: "void", resumes_at: resumesAt } } : {})
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };

    try {
      // Disallowed Origin -> 403, GET -> 405, unauthenticated -> 401
      const badOrigin = await worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/sub_active_1/skip`, {
          method: "POST",
          headers: { Origin: "https://evil.example", Authorization: `Bearer ${tokOwner}` }
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(badOrigin.status, 403);

      const get405 = await worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/sub_active_1/cadence`, {
          method: "GET",
          headers: { Origin: siteOrigin, Authorization: `Bearer ${tokOwner}` }
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(get405.status, 405);

      const unauth401 = await worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/sub_active_1/skip`, {
          method: "POST",
          headers: { Origin: siteOrigin }
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(unauth401.status, 401);

      // Cross-buyer ownership check -> 404, inactive status -> 409
      const unowned404 = await worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/sub_active_1/skip`, {
          method: "POST",
          headers: { Origin: siteOrigin, Authorization: `Bearer ${tokOther}` }
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(unowned404.status, 404);

      const inactive409 = await worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/sub_paused_1/skip`, {
          method: "POST",
          headers: { Origin: siteOrigin, Authorization: `Bearer ${tokOwner}` }
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(inactive409.status, 409);

      // Skip happy path
      const skipRes = await worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/sub_active_1/skip`, {
          method: "POST",
          headers: { Origin: siteOrigin, Authorization: `Bearer ${tokOwner}` }
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(skipRes.status, 200);
      const skipBody = await skipRes.json();
      assert.strictEqual(skipBody.ok, true);
      assert.strictEqual(skipBody.subscription.customerId, undefined);
      assert.strictEqual(skipBody.subscription.emailHash, undefined);
      const expectedNextMs = Date.UTC(2027, 2, 14, 12, 0, 0); // Mar 14, 2027
      assert.strictEqual(skipBody.subscription.currentPeriodEnd, expectedNextMs);
      assert.strictEqual(stripePosts[0].get("pause_collection[behavior]"), "void");
      assert.strictEqual(
        stripePosts[0].get("pause_collection[resumes_at]"),
        String(Math.floor(expectedNextMs / 1000))
      );

      // Invalid cadence -> 400
      const badCadence = await worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/sub_active_1/cadence`, {
          method: "POST",
          headers: {
            Origin: siteOrigin,
            "Content-Type": "application/json",
            Authorization: `Bearer ${tokOwner}`
          },
          body: JSON.stringify({ intervalKey: "every-7-days" })
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(badCadence.status, 400);

      // Cadence switch happy path (30 -> 60 days)
      const cadRes = await worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/sub_active_1/cadence`, {
          method: "POST",
          headers: {
            Origin: siteOrigin,
            "Content-Type": "application/json",
            Authorization: `Bearer ${tokOwner}`
          },
          body: JSON.stringify({ intervalKey: "every-60-days" })
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(cadRes.status, 200);
      const cadBody = await cadRes.json();
      assert.strictEqual(cadBody.subscription.intervalKey, "every-60-days");
      assert.strictEqual(cadBody.subscription.customerId, undefined);
      const cadParams = stripePosts[1];
      assert.strictEqual(cadParams.get("items[0][id]"), "si_item_1");
      assert.strictEqual(cadParams.get("items[0][price_data][currency]"), "usd");
      assert.strictEqual(cadParams.get("items[0][price_data][product]"), "prod_salve_1");
      assert.strictEqual(cadParams.get("items[0][price_data][unit_amount]"), "1800");
      assert.strictEqual(cadParams.get("items[0][price_data][recurring][interval]"), "month");
      assert.strictEqual(cadParams.get("items[0][price_data][recurring][interval_count]"), "2");
      assert.strictEqual(cadParams.get("proration_behavior"), "none");
      assert.strictEqual(cadParams.get("metadata[yl_interval_key]"), "every-60-days");

      // Webhook customer.subscription.updated preserves pause_collection.resumes_at & interval_key
      const resumesSec = Math.floor(Date.UTC(2027, 4, 14, 12, 0, 0) / 1000);
      await processStripeEvent(
        {
          id: "evt_sub_pause_sync_1",
          type: "customer.subscription.updated",
          data: {
            object: {
              id: "sub_active_1",
              customer: { id: "cus_owner_1", email: ownerEmail },
              status: "active",
              current_period_end: Math.floor(startMs / 1000),
              pause_collection: { behavior: "void", resumes_at: resumesSec },
              metadata: { yl_interval_key: "every-90-days" },
              items: { data: [{ price: { recurring: { interval: "month", interval_count: 3 } } }] }
            }
          }
        },
        env,
        null
      );
      const syncedRow = await env.STATE_DB.prepare(
        "SELECT interval_key, current_period_end FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_active_1")
        .first();
      assert.strictEqual(syncedRow.interval_key, "every-90-days");
      assert.strictEqual(syncedRow.current_period_end, resumesSec * 1000);
    } finally {
      global.fetch = prev;
    }
  });

  await test("mixed-cart handleSubscribeCheckout builds recurring + one-time line_items, shipping, inventory holds, and blocks conflicts", async () => {
    resetSchemaMemo();
    const nextIp = createIpGenerator("198.51.100", { start: 200 });
    const catalog = {
      shop: { freeShippingThreshold: 75 },
      products: [
        { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 20, stock: 5 },
        { id: "epsom-soak", name: "Epsom Soak", category: "soaks", price: 30, stock: 4 },
        { id: "merch-tee", name: "Tank Top", category: "merch", price: 25, stock: 6 },
        {
          id: "gift-card",
          name: "Gift Card",
          category: "gift-cards",
          isGiftCard: true,
          price: 50,
          stock: 99
        }
      ],
      bundles: []
    };
    const capturedParams = [];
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
        capturedParams.push(new URLSearchParams(String(init.body)));
        const idx = capturedParams.length;
        return new Response(
          JSON.stringify({
            id: `cs_mixed_${idx}`,
            url: `https://checkout.stripe.com/c/pay/cs_mixed_${idx}`
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };
    try {
      const env = await makeWorkerEnv(
        {},
        { STRIPE_SECRET_KEY: "sk_test_123", SITE_ORIGIN: "https://yallternativeliving.com" }
      );
      for (const [pid, stock] of [
        ["sleep-salve", 5],
        ["epsom-soak", 4],
        ["merch-tee", 6]
      ]) {
        await env.STATE_DB.prepare(
          "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
        )
          .bind(pid, stock, 0, stock, Date.now())
          .run();
      }

      // 1. Mixed cart below free-shipping threshold ($18 recurring + $25 one-time = $43 < $75 => +$10 shipping)
      const res = await handleSubscribeCheckout(
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({
            items: [
              { id: "sleep-salve", qty: 1, subscribe: true },
              { id: "merch-tee", qty: 1 }
            ],
            subscribeInterval: "every-60-days"
          })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.sessionId, "cs_mixed_1");
      const p1 = capturedParams[0];
      assert.strictEqual(p1.get("mode"), "subscription");
      // Line 0: recurring salve at 10% off ($20 -> 1800 cents, every 2 months)
      assert.strictEqual(p1.get("line_items[0][price_data][unit_amount]"), "1800");
      assert.strictEqual(p1.get("line_items[0][price_data][recurring][interval]"), "month");
      assert.strictEqual(p1.get("line_items[0][price_data][recurring][interval_count]"), "2");
      // Line 1: one-time merch at full price ($25 -> 2500 cents, no recurring)
      assert.strictEqual(p1.get("line_items[1][price_data][unit_amount]"), "2500");
      assert.strictEqual(p1.get("line_items[1][price_data][recurring][interval]"), null);
      // Line 2: $10 flat shipping (1000 cents, one-time)
      assert.strictEqual(p1.get("line_items[2][price_data][unit_amount]"), "1000");
      assert.strictEqual(p1.get("line_items[2][price_data][recurring][interval]"), null);
      // Metadata
      assert.strictEqual(p1.get("metadata[yl_mixed_cart]"), "1");
      assert.deepStrictEqual(JSON.parse(p1.get("metadata[yl_subscribe_items]")), [
        { id: "sleep-salve", q: 1 }
      ]);
      assert.deepStrictEqual(
        JSON.parse(p1.get("subscription_data[metadata][yl_subscribe_items]")),
        [{ id: "sleep-salve", q: 1 }]
      );
      const parsedAll = JSON.parse(p1.get("metadata[yl_items]"));
      assert.strictEqual(parsedAll.length, 2);
      assert.strictEqual(parsedAll[0].id, "sleep-salve");
      assert.strictEqual(parsedAll[1].id, "merch-tee");

      // Inventory holds reserved in D1 for both items
      const salveHold = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve")
        .first();
      const merchHold = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("merch-tee")
        .first();
      assert.strictEqual(salveHold.reserved, 1);
      assert.strictEqual(merchHold.reserved, 1);

      // 2. Mixed cart above free-shipping threshold ($18*2 + $27*2 = $90 >= $75 => no shipping line)
      const freeShipRes = await handleSubscribeCheckout(
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({
            items: [
              { id: "sleep-salve", qty: 2, subscribe: true },
              { id: "epsom-soak", qty: 2, subscribe: true }
            ],
            subscribeInterval: "every-90-days"
          })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(freeShipRes.status, 200);
      const p2 = capturedParams[1];
      assert.strictEqual(p2.get("line_items[2][price_data][unit_amount]"), null);
      assert.deepStrictEqual(JSON.parse(p2.get("metadata[yl_subscribe_items]")), [
        { id: "sleep-salve", q: 2 },
        { id: "epsom-soak", q: 2 }
      ]);

      // 3. Conflict: pickup -> 400
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
              body: JSON.stringify({
                items: [{ id: "sleep-salve", qty: 1, subscribe: true }],
                pickup: true
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 400
      );

      // 4. Conflict: gift card in cart -> 400
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
              body: JSON.stringify({
                items: [
                  { id: "sleep-salve", qty: 1, subscribe: true },
                  { id: "gift-card", qty: 1 }
                ]
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 400
      );

      // 5. Ineligible item marked subscribe -> 400
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
              body: JSON.stringify({
                items: [{ id: "merch-tee", qty: 1, subscribe: true }]
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 400
      );

      // 6. No subscribed items in items array -> 400
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
              body: JSON.stringify({
                items: [{ id: "merch-tee", qty: 1 }]
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 400
      );
    } finally {
      global.fetch = prev;
    }
  });

  await test("mixed-cart checkout.session.completed upserts D1 subscription AND commits inventory; multi-item invoice.paid checks every subscribed product", async () => {
    resetSchemaMemo();
    const { resetAlertMemo } = await import("../workers/routes/alerts.js");
    resetAlertMemo();
    const { reserveForCheckout } = await import("../workers/routes/inventory.js");

    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        RESEND_API_KEY: "re_test_123",
        ORDER_NOTIFY_EMAIL: "owner@example.com",
        SITE_ORIGIN: "https://yallternativeliving.com"
      }
    );

    // Seed inventory and reserve holds as handleMixedCartSubscribeCheckout does
    for (const [pid, stock] of [
      ["sleep-salve", 5],
      ["epsom-soak", 2],
      ["merch-tee", 4]
    ]) {
      await env.STATE_DB.prepare(
        "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
      )
        .bind(pid, stock, 0, stock, Date.now())
        .run();
    }
    await reserveForCheckout(env, "cs_mixed_complete_1", [
      { productId: "sleep-salve", qty: 2 },
      { productId: "merch-tee", qty: 1 }
    ]);

    const alertSubjects = [];
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("api.resend.com/emails")) {
        try {
          const payload = JSON.parse(String(init.body || "{}"));
          if (payload.subject) alertSubjects.push(payload.subject);
        } catch {
          // ignore
        }
        return new Response(JSON.stringify({ id: "re_ok" }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };
    try {
      const ctx = collectingCtx();
      const outcome = await processStripeEvent(
        {
          id: "evt_mixed_complete_1",
          type: "checkout.session.completed",
          data: {
            object: {
              id: "cs_mixed_complete_1",
              mode: "subscription",
              payment_status: "paid",
              amount_total: 6100,
              currency: "usd",
              subscription: "sub_mixed_1",
              customer: "cus_mixed_1",
              customer_details: { email: "mixedbuyer@example.com", name: "Mixed Buyer" },
              metadata: {
                yl_mixed_cart: "1",
                yl_product_id: "sleep-salve",
                yl_product_name: "Sleep Salve",
                yl_interval_key: "every-30-days",
                yl_quantity: "2",
                yl_unit_amount_cents: "1800",
                yl_subscribe_items: JSON.stringify([{ id: "sleep-salve", q: 2 }]),
                yl_items: JSON.stringify([
                  { id: "sleep-salve", n: "Sleep Salve", q: 2, a: 1800, v: "", k: "product" },
                  { id: "merch-tee", n: "Tank Top", q: 1, a: 2500, v: "", k: "product" }
                ])
              }
            }
          }
        },
        env,
        ctx
      );
      await ctx.settle();

      assert.deepStrictEqual(outcome.subscription, { recorded: true });
      assert.ok(
        outcome.inventory,
        "mixed-cart subscription session must run fulfillPaidSession and commit inventory"
      );

      // Subscription row recorded
      const subRow = await env.STATE_DB.prepare(
        "SELECT subscription_id, status, product_id, quantity FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_mixed_1")
        .first();
      assert.strictEqual(subRow.subscription_id, "sub_mixed_1");
      assert.strictEqual(subRow.status, "active");

      // Inventory committed & decremented for BOTH subscribed initial item and one-time item
      const salveInv = await env.STATE_DB.prepare(
        "SELECT on_hand, reserved FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve")
        .first();
      const merchInv = await env.STATE_DB.prepare(
        "SELECT on_hand, reserved FROM inventory WHERE product_id = ?"
      )
        .bind("merch-tee")
        .first();
      assert.strictEqual(salveInv.on_hand, 3, "sleep-salve on_hand decremented from 5 to 3");
      assert.strictEqual(salveInv.reserved, 0, "sleep-salve reserved cleared to 0");
      assert.strictEqual(merchInv.on_hand, 3, "merch-tee on_hand decremented from 4 to 3");
      assert.strictEqual(merchInv.reserved, 0, "merch-tee reserved cleared to 0");

      // Multi-item invoice.paid renewal stock check inspects every product in yl_subscribe_items
      await env.STATE_DB.prepare(
        "INSERT OR REPLACE INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
      )
        .bind("sleep-salve", 1, 0, 1, Date.now())
        .run();
      await env.STATE_DB.prepare(
        "INSERT OR REPLACE INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
      )
        .bind("epsom-soak", 0, 0, 0, Date.now())
        .run();

      alertSubjects.length = 0;
      const ctx2 = collectingCtx();
      await processStripeEvent(
        {
          id: "evt_inv_multi_1",
          type: "invoice.paid",
          data: {
            object: {
              id: "in_multi_1",
              subscription: "sub_mixed_1",
              billing_reason: "subscription_cycle",
              subscription_details: {
                metadata: {
                  yl_product_id: "sleep-salve",
                  yl_product_name: "Sleep Salve (+1 more)",
                  yl_quantity: "2",
                  yl_subscribe_items: JSON.stringify([
                    { id: "sleep-salve", q: 2 },
                    { id: "epsom-soak", q: 1 }
                  ])
                }
              },
              lines: { data: [{ period: { end: 1905000000 } }] }
            }
          }
        },
        env,
        ctx2
      );
      await ctx2.settle();

      assert.ok(
        alertSubjects.some((s) => s.includes("sleep-salve")),
        "renewal low-stock alert fired for sleep-salve"
      );
      assert.ok(
        alertSubjects.some((s) => s.includes("epsom-soak")),
        "renewal low-stock alert fired for epsom-soak"
      );
    } finally {
      global.fetch = prev;
    }
  });

  await test("mixed-cart checkout reserves custom box and bundle component holds, enforces bundle availability, and caps shared stock", async () => {
    resetSchemaMemo();
    const nextIp = createIpGenerator("198.51.100", { start: 220 });
    const catalog = {
      shop: {
        freeShippingThreshold: 150,
        customBox: {
          minItems: 2,
          maxItems: 6,
          discountPercent: 10,
          eligibleCategories: ["salves", "soaks"]
        }
      },
      products: [
        { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 20, stock: 5 },
        { id: "epsom-soak", name: "Epsom Soak", category: "soaks", price: 30, stock: 4 },
        {
          id: "pride-tee",
          name: "Pride Tee",
          category: "merch",
          price: 25,
          variants: {
            name: "Size",
            options: [
              { label: "Medium", priceDelta: 0, stock: 2 },
              { label: "2X", priceDelta: 5, stock: 2 },
              { label: "Small", priceDelta: 0, stock: 0, soldOut: true }
            ]
          }
        },
        {
          id: "future-balm",
          name: "Future Balm",
          category: "salves",
          price: 18,
          stock: 3,
          comingSoon: true
        },
        {
          id: "sold-out-soak",
          name: "Sold Out Soak",
          category: "soaks",
          price: 22,
          stock: 0,
          inStock: false
        }
      ],
      bundles: [
        {
          id: "gift-duo",
          name: "Gift Duo",
          price: 45,
          productIds: ["epsom-soak", "pride-tee"]
        },
        {
          id: "broken-bundle",
          name: "Broken Bundle",
          price: 35,
          productIds: ["epsom-soak", "future-balm"]
        }
      ]
    };

    const capturedParams = [];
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
        capturedParams.push(new URLSearchParams(String(init.body)));
        const idx = capturedParams.length;
        return new Response(
          JSON.stringify({
            id: `cs_comp_${idx}`,
            url: `https://checkout.stripe.com/c/pay/cs_comp_${idx}`
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };

    try {
      const env = await makeWorkerEnv(
        {},
        { STRIPE_SECRET_KEY: "sk_test_123", SITE_ORIGIN: "https://yallternativeliving.com" }
      );
      for (const [pid, stock] of [
        ["sleep-salve", 5],
        ["epsom-soak", 4],
        ["pride-tee::medium", 2],
        ["pride-tee::2x", 2]
      ]) {
        await env.STATE_DB.prepare(
          "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
        )
          .bind(pid, stock, 0, stock, Date.now())
          .run();
      }

      // 1. Subscribed salve + custom box containing that salve and soak reserves every component unit
      const boxRes = await handleSubscribeCheckout(
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({
            items: [
              { id: "sleep-salve", qty: 1, subscribe: true },
              { id: "custom-box", qty: 1, boxProductIds: ["sleep-salve", "epsom-soak"] }
            ],
            subscribeInterval: "every-30-days"
          })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(boxRes.status, 200);
      assert.strictEqual(capturedParams.length, 1);
      // Custom box: ($20 + $30) * 0.9 = $45.00 -> 4500 cents
      assert.strictEqual(capturedParams[0].get("line_items[1][price_data][unit_amount]"), "4500");

      const salveAfterBox = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve")
        .first();
      const soakAfterBox = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("epsom-soak")
        .first();
      assert.strictEqual(salveAfterBox.reserved, 2, "1 sub + 1 box component reserved");
      assert.strictEqual(soakAfterBox.reserved, 1, "1 box component reserved");

      // 2. Subscribed salve + gift bundle with variant upgrade reserves bundle members and applies priceDelta
      const bundleRes = await handleSubscribeCheckout(
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({
            items: [
              { id: "sleep-salve", qty: 1, subscribe: true },
              { id: "bundle-gift-duo", qty: 1, bundleVariants: { "pride-tee": "2x" } }
            ],
            subscribeInterval: "every-30-days"
          })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(bundleRes.status, 200);
      assert.strictEqual(capturedParams.length, 2);
      // Bundle: $45 + $5 (2X priceDelta) = $50 -> 5000 cents
      assert.strictEqual(capturedParams[1].get("line_items[1][price_data][unit_amount]"), "5000");

      const salveAfterBundle = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve")
        .first();
      const soakAfterBundle = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("epsom-soak")
        .first();
      const tee2xAfterBundle = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("pride-tee::2x")
        .first();
      assert.strictEqual(salveAfterBundle.reserved, 3);
      assert.strictEqual(soakAfterBundle.reserved, 2);
      assert.strictEqual(tee2xAfterBundle.reserved, 1);

      // 3. Unavailable bundle member (comingSoon) fails before Stripe session creation
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
              body: JSON.stringify({
                items: [
                  { id: "sleep-salve", qty: 1, subscribe: true },
                  { id: "bundle-broken-bundle", qty: 1 }
                ]
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 400 && err.details?.errorCode === "bundle_member_unavailable"
      );
      assert.strictEqual(
        capturedParams.length,
        2,
        "Stripe not called for unavailable bundle member"
      );

      // 4. Missing bundle variant choice fails before Stripe session creation
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
              body: JSON.stringify({
                items: [
                  { id: "sleep-salve", qty: 1, subscribe: true },
                  { id: "bundle-gift-duo", qty: 1 }
                ]
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 400 && err.details?.errorCode === "bundle_missing_choice"
      );
      assert.strictEqual(capturedParams.length, 2, "Stripe not called for missing bundle choice");

      // 5. Duplicate stockKey lines exceeding remaining stock (2 left for sleep-salve) -> 409 sold_out
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
              body: JSON.stringify({
                items: [
                  { id: "sleep-salve", qty: 2, subscribe: true },
                  { id: "sleep-salve", qty: 1 }
                ]
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 409 && err.details?.errorCode === "sold_out"
      );
      assert.strictEqual(capturedParams.length, 2, "Stripe not called on duplicate stockKey cap");

      // 6. Shared component stock cap across subscription line + custom box (only 2 sleep-salve left) -> 409 sold_out
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
              body: JSON.stringify({
                items: [
                  { id: "sleep-salve", qty: 2, subscribe: true },
                  { id: "custom-box", qty: 1, boxProductIds: ["sleep-salve", "epsom-soak"] }
                ]
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 409 && err.details?.errorCode === "sold_out"
      );
      assert.strictEqual(capturedParams.length, 2, "Stripe not called on exhausted box component");

      // 7. Coming-soon product -> 409 sold_out
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
              body: JSON.stringify({
                items: [
                  { id: "sleep-salve", qty: 1, subscribe: true },
                  { id: "future-balm", qty: 1 }
                ]
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 409 && err.details?.errorCode === "sold_out"
      );

      // 8. Sold-out product -> 409 sold_out
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
              body: JSON.stringify({
                items: [
                  { id: "sleep-salve", qty: 1, subscribe: true },
                  { id: "sold-out-soak", qty: 1 }
                ]
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 409 && err.details?.errorCode === "sold_out"
      );

      // 9. Sold-out variant option -> 409 sold_out
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
              body: JSON.stringify({
                items: [
                  { id: "sleep-salve", qty: 1, subscribe: true },
                  { id: "pride-tee", qty: 1, variant: "Small" }
                ]
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 409 && err.details?.errorCode === "sold_out"
      );
      assert.strictEqual(capturedParams.length, 2, "Stripe not called for 409 pre-checks");
    } finally {
      global.fetch = prev;
    }
  });

  await test("mixed-cart checkout returns 502 on missing Stripe URL and expires session on reserveForCheckout failure", async () => {
    resetSchemaMemo();
    const nextIp = createIpGenerator("198.51.100", { start: 240 });
    const catalog = {
      shop: { freeShippingThreshold: 75 },
      products: [
        { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 20, stock: 1 },
        { id: "epsom-soak", name: "Epsom Soak", category: "soaks", price: 30, stock: 2 }
      ],
      bundles: []
    };

    const env = await makeWorkerEnv(
      {},
      { STRIPE_SECRET_KEY: "sk_test_123", SITE_ORIGIN: "https://yallternativeliving.com" }
    );
    await env.STATE_DB.prepare(
      "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("sleep-salve", 1, 0, 1, Date.now())
      .run();
    await env.STATE_DB.prepare(
      "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("epsom-soak", 2, 0, 2, Date.now())
      .run();

    let mode = "missing_url";
    const expiredSessions = [];
    const prev = global.fetch;
    global.fetch = async (url) => {
      const s = String(url);
      if (s.includes("/assets/data/products.json")) {
        return new Response(JSON.stringify(catalog), { status: 200 });
      }
      if (s.includes("/assets/data/events.json")) {
        return new Response(JSON.stringify({ upcoming: [], workshops: [], past: [] }), {
          status: 200
        });
      }
      const expireMatch = /api\.stripe\.com\/v1\/checkout\/sessions\/([^/]+)\/expire/.exec(s);
      if (expireMatch) {
        expiredSessions.push(decodeURIComponent(expireMatch[1]));
        return new Response(JSON.stringify({ id: expireMatch[1], status: "expired" }), {
          status: 200
        });
      }
      if (s.includes("api.stripe.com/v1/checkout/sessions")) {
        if (mode === "missing_url") {
          return new Response(JSON.stringify({ id: "cs_missing_url" }), { status: 200 });
        }
        if (mode === "race_out_of_stock") {
          // Simulate another shopper reserving the last sleep-salve unit while Stripe creates the session
          await env.STATE_DB.prepare("UPDATE inventory SET reserved = on_hand WHERE product_id = ?")
            .bind("sleep-salve")
            .run();
          return new Response(
            JSON.stringify({
              id: "cs_race_1",
              url: "https://checkout.stripe.com/c/pay/cs_race_1"
            }),
            { status: 200 }
          );
        }
      }
      return new Response("not found", { status: 404 });
    };

    try {
      // 1. Missing session.url -> HTTP 502
      const res502 = await handleSubscribeCheckout(
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({
            items: [
              { id: "sleep-salve", qty: 1, subscribe: true },
              { id: "epsom-soak", qty: 1 }
            ]
          })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(res502.status, 502);

      // 2. reserveForCheckout fails after Stripe creates session -> calls expireSession + throws 409 sold_out
      mode = "race_out_of_stock";
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
              body: JSON.stringify({
                items: [
                  { id: "sleep-salve", qty: 1, subscribe: true },
                  { id: "epsom-soak", qty: 1 }
                ]
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 409 && err.details?.errorCode === "sold_out"
      );
      assert.deepStrictEqual(expiredSessions, ["cs_race_1"]);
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
