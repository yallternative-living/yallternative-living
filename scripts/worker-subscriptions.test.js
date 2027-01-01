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
      // $90 >= $75 free shipping (no shipping line) AND >= $60 free pocket salve ($0 line_items[2])
      assert.strictEqual(p2.get("line_items[2][price_data][unit_amount]"), "0");
      assert.strictEqual(
        p2.get("line_items[2][price_data][product_data][metadata][yl_kind]"),
        "free-gift"
      );
      assert.strictEqual(p2.get("line_items[3][price_data][unit_amount]"), null);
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

      // 2. reserveForCheckout fails after Stripe creates session -> calls expireSession + throws 400 item_sold_out (via shared reserveCheckoutHoldsAndPromos)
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
        (err) => err.status === 400 && err.details?.errorCode === "item_sold_out"
      );
      assert.deepStrictEqual(expiredSessions, ["cs_race_1"]);
    } finally {
      global.fetch = prev;
    }
  });

  await test("invoice.upcoming sends transactional renewal notice, falls back to customer lookup, and deduplicates replays", async () => {
    resetSchemaMemo();
    const { ensureSchema } = await import("../workers/state/migrations.js");
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");
    const { orderEmailSent, SUB_RENEWAL_NOTICE } = await import("../workers/state/order-emails.js");
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        RESEND_API_KEY: "re_test_123",
        SITE_ORIGIN: "https://yallternativeliving.com"
      }
    );
    await ensureSchema(env.STATE_DB);
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_up_1",
      customerId: "cus_up_1",
      emailHash: await hashEmail("renew@example.com"),
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      variantLabel: "4 oz",
      quantity: 1,
      intervalKey: "every-30-days",
      unitAmountCents: 1800,
      currentPeriodEnd: 1900000000 * 1000,
      cancelAtPeriodEnd: false
    });

    const resendCalls = [];
    const stripeCustomerCalls = [];
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("/v1/customers/cus_up_1")) {
        stripeCustomerCalls.push(s);
        return new Response(JSON.stringify({ id: "cus_up_1", email: "renew@example.com" }), {
          status: 200
        });
      }
      if (s.includes("api.resend.com/emails")) {
        resendCalls.push({
          headers: init.headers || {},
          body: JSON.parse(String(init.body || "{}"))
        });
        return new Response(JSON.stringify({ id: "re_up_1" }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };
    try {
      // Missing subscription ID is ignored
      const missingSub = await processStripeEvent(
        { id: "evt_up_nosub", type: "invoice.upcoming", data: { object: { amount_due: 1800 } } },
        env,
        null
      );
      assert.strictEqual(missingSub.ignored, true);

      // Active subscription without customer_email falls back to stripeGet(/customers/cus_up_1)
      const upcomingEvent = {
        id: "evt_up_1",
        type: "invoice.upcoming",
        data: {
          object: {
            id: null,
            subscription: "sub_up_1",
            customer: "cus_up_1",
            amount_due: 1800,
            next_payment_attempt: 1900000000,
            subscription_details: {
              metadata: {
                yl_product_id: "sleep-salve",
                yl_product_name: "Sleep Salve",
                yl_variant_label: "4 oz",
                yl_interval_key: "every-30-days"
              }
            }
          }
        }
      };
      const first = await processStripeEvent(upcomingEvent, env, null);
      assert.strictEqual(first.subscriptionRenewalNotice.sent, true);
      assert.strictEqual(stripeCustomerCalls.length, 1);
      assert.strictEqual(resendCalls.length, 1);

      const sent = resendCalls[0];
      assert.strictEqual(sent.body.to, "renew@example.com");
      assert.strictEqual(sent.headers["Idempotency-Key"], "sub-renewal-notice-sub_up_1:1900000000");
      assert.ok(sent.body.html.includes("yl-sheet"), "uses renderEmailShell");
      assert.ok(sent.body.html.includes("Sleep Salve (4 oz)"), "includes product + variant");
      assert.ok(sent.body.html.includes("$18.00"), "includes estimated total");
      assert.ok(sent.body.html.includes("Every 30 days"), "includes cadence");
      assert.ok(
        sent.body.html.includes('href="https://yallternativeliving.com/orders.html"'),
        "links cleanly to /orders.html"
      );
      assert.ok(
        !/orders\.html\?/.test(sent.body.html) && !sent.body.html.includes("renew@example.com"),
        "zero PII or query tokens in renewal email"
      );
      assert.ok(
        /renew automatically/i.test(sent.body.text) && /cancel at any time/i.test(sent.body.text),
        "includes clear auto-renewal and cancellation copy"
      );
      assert.strictEqual(
        await orderEmailSent(env.STATE_DB, SUB_RENEWAL_NOTICE, "sub_up_1:1900000000"),
        true
      );

      // Replay with a new Stripe event id for the same renewal cycle sends no duplicate email
      const replay = await processStripeEvent({ ...upcomingEvent, id: "evt_up_2" }, env, null);
      assert.strictEqual(replay.subscriptionRenewalNotice.sent, false);
      assert.strictEqual(replay.subscriptionRenewalNotice.reason, "already-sent");
      assert.strictEqual(resendCalls.length, 1);
    } finally {
      global.fetch = prev;
    }
  });

  await test("invoice.upcoming skips paused, canceled, cancel_at_period_end, and pause_collection subscriptions", async () => {
    resetSchemaMemo();
    const { ensureSchema } = await import("../workers/state/migrations.js");
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        RESEND_API_KEY: "re_test_123",
        SITE_ORIGIN: "https://yallternativeliving.com"
      }
    );
    await ensureSchema(env.STATE_DB);
    const cases = [
      { id: "sub_skip_paused", status: "paused", cancelAtPeriodEnd: false },
      { id: "sub_skip_canceled", status: "canceled", cancelAtPeriodEnd: false },
      { id: "sub_skip_cancel_end", status: "active", cancelAtPeriodEnd: true }
    ];
    for (const c of cases) {
      await upsertSubscription(env.STATE_DB, {
        subscriptionId: c.id,
        customerId: `cus_${c.id}`,
        emailHash: await hashEmail("skip@example.com"),
        status: c.status,
        productId: "sleep-salve",
        productName: "Sleep Salve",
        intervalKey: "every-30-days",
        unitAmountCents: 1800,
        currentPeriodEnd: 1900000000 * 1000,
        cancelAtPeriodEnd: c.cancelAtPeriodEnd
      });
    }

    let resendCount = 0;
    const prev = global.fetch;
    global.fetch = async (url) => {
      if (String(url).includes("api.resend.com/emails")) resendCount++;
      return new Response(JSON.stringify({ id: "re_nope" }), { status: 200 });
    };
    try {
      for (const c of cases) {
        const out = await processStripeEvent(
          {
            id: `evt_${c.id}`,
            type: "invoice.upcoming",
            data: {
              object: {
                subscription: c.id,
                customer_email: "skip@example.com",
                amount_due: 1800,
                next_payment_attempt: 1900000000
              }
            }
          },
          env,
          null
        );
        assert.strictEqual(out.subscriptionRenewalNotice.sent, false, `skipped ${c.id}`);
        assert.strictEqual(out.subscriptionRenewalNotice.reason, "inactive-subscription");
      }

      // Embedded Stripe pause_collection object also skips
      const pausedObjOut = await processStripeEvent(
        {
          id: "evt_pause_coll",
          type: "invoice.upcoming",
          data: {
            object: {
              subscription: {
                id: "sub_pause_coll",
                status: "active",
                pause_collection: { behavior: "void" }
              },
              customer_email: "skip@example.com",
              amount_due: 1800,
              next_payment_attempt: 1900000000
            }
          }
        },
        env,
        null
      );
      assert.strictEqual(pausedObjOut.subscriptionRenewalNotice.sent, false);
      assert.strictEqual(pausedObjOut.subscriptionRenewalNotice.reason, "inactive-subscription");
      assert.strictEqual(resendCount, 0, "no renewal emails sent for inactive subscriptions");
    } finally {
      global.fetch = prev;
    }
  });

  await test("subscription emails respect bounce/invalid suppression while allowing marketing opt-outs", async () => {
    resetSchemaMemo();
    const { ensureSchema } = await import("../workers/state/migrations.js");
    const { suppressEmail } = await import("../workers/state/retention.js");
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        RESEND_API_KEY: "re_test_123",
        SITE_ORIGIN: "https://yallternativeliving.com"
      }
    );
    await ensureSchema(env.STATE_DB);
    await suppressEmail(env.STATE_DB, "bounced@example.com", "bounce");
    await suppressEmail(env.STATE_DB, "optedout@example.com", "unsubscribe");

    const sentTo = [];
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      if (String(url).includes("api.resend.com/emails")) {
        const body = JSON.parse(String(init.body || "{}"));
        sentTo.push(body.to);
        return new Response(JSON.stringify({ id: "re_ok" }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };
    try {
      const bouncedOut = await processStripeEvent(
        {
          id: "evt_sup_bounce",
          type: "invoice.upcoming",
          data: {
            object: {
              subscription: "sub_sup_1",
              customer_email: "bounced@example.com",
              amount_due: 1800,
              next_payment_attempt: 1900001000
            }
          }
        },
        env,
        null
      );
      assert.strictEqual(bouncedOut.subscriptionRenewalNotice.sent, false);
      assert.strictEqual(bouncedOut.subscriptionRenewalNotice.reason, "suppressed");

      const invalidOut = await processStripeEvent(
        {
          id: "evt_sup_invalid",
          type: "invoice.upcoming",
          data: {
            object: {
              subscription: "sub_sup_2",
              customer_email: "not-an-email",
              amount_due: 1800,
              next_payment_attempt: 1900001000
            }
          }
        },
        env,
        null
      );
      assert.strictEqual(invalidOut.subscriptionRenewalNotice.sent, false);
      assert.strictEqual(invalidOut.subscriptionRenewalNotice.reason, "suppressed");

      const optOutUpcoming = await processStripeEvent(
        {
          id: "evt_sup_unsub",
          type: "invoice.upcoming",
          data: {
            object: {
              subscription: "sub_sup_3",
              customer_email: "optedout@example.com",
              amount_due: 1800,
              next_payment_attempt: 1900001000
            }
          }
        },
        env,
        null
      );
      assert.strictEqual(
        optOutUpcoming.subscriptionRenewalNotice.sent,
        true,
        "marketing unsubscribe must not block transactional renewal notice"
      );
      assert.deepStrictEqual(sentTo, ["optedout@example.com"]);
    } finally {
      global.fetch = prev;
    }
  });

  await test("invoice.payment_failed updates D1 past_due, alerts owner, sends dunning email once, and retries on Resend failure", async () => {
    resetSchemaMemo();
    const { ensureSchema } = await import("../workers/state/migrations.js");
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");
    const { orderEmailSent, SUB_PAYMENT_FAILED } = await import("../workers/state/order-emails.js");
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        RESEND_API_KEY: "re_test_123",
        ORDER_NOTIFY_EMAIL: "owner@example.com",
        SITE_ORIGIN: "https://yallternativeliving.com"
      }
    );
    await ensureSchema(env.STATE_DB);
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_dun_1",
      customerId: "cus_dun_1",
      emailHash: await hashEmail("dunning@example.com"),
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      intervalKey: "every-30-days",
      unitAmountCents: 1800,
      currentPeriodEnd: 1900000000 * 1000,
      cancelAtPeriodEnd: false
    });

    let failSubscriberOnce = true;
    const subscriberEmails = [];
    const ownerAlerts = [];
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      if (String(url).includes("api.resend.com/emails")) {
        const body = JSON.parse(String(init.body || "{}"));
        if (body.to === "owner@example.com") {
          ownerAlerts.push(body);
          return new Response(JSON.stringify({ id: "re_owner" }), { status: 200 });
        }
        if (failSubscriberOnce) {
          failSubscriberOnce = false;
          return new Response("resend down", { status: 500 });
        }
        subscriberEmails.push({ headers: init.headers || {}, body });
        return new Response(JSON.stringify({ id: "re_sub" }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };
    try {
      const failEvent = {
        id: "evt_dun_1",
        type: "invoice.payment_failed",
        data: {
          object: {
            id: "in_dun_1",
            subscription: "sub_dun_1",
            customer_email: "dunning@example.com",
            amount_due: 2800
          }
        }
      };

      // First attempt: Resend refuses (500) -> throws so Stripe retries, order_emails NOT recorded
      const ctx1 = collectingCtx();
      await assert.rejects(() => processStripeEvent(failEvent, env, ctx1), /Resend refused/);
      await ctx1.settle();
      assert.strictEqual(
        await orderEmailSent(env.STATE_DB, SUB_PAYMENT_FAILED, "sub_dun_1:in_dun_1"),
        false,
        "must not record order_emails when Resend refuses delivery"
      );

      // Retry succeeds: updates past_due, alerts owner, sends recovery email, records order_emails
      const ctx2 = collectingCtx();
      const second = await processStripeEvent({ ...failEvent, id: "evt_dun_2" }, env, ctx2);
      await ctx2.settle();
      assert.strictEqual(second.subscriptionPaymentFailed.email.sent, true);
      assert.strictEqual(subscriberEmails.length, 1);
      assert.ok(ownerAlerts.length >= 1, "owner alert sent");

      const row = await env.STATE_DB.prepare(
        "SELECT status FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_dun_1")
        .first();
      assert.strictEqual(row.status, "past_due");
      assert.strictEqual(
        await orderEmailSent(env.STATE_DB, SUB_PAYMENT_FAILED, "sub_dun_1:in_dun_1"),
        true
      );

      const sent = subscriberEmails[0];
      assert.strictEqual(sent.body.to, "dunning@example.com");
      assert.strictEqual(sent.headers["Idempotency-Key"], "sub-payment-failed-sub_dun_1:in_dun_1");
      assert.ok(sent.body.html.includes("yl-sheet"), "uses renderEmailShell");
      assert.ok(sent.body.html.includes("$28.00"), "includes failed amount");
      assert.ok(sent.body.html.includes("Past due"), "includes past due status");
      assert.ok(
        sent.body.html.includes('href="https://yallternativeliving.com/orders.html"'),
        "links cleanly to /orders.html"
      );
      assert.ok(
        !/orders\.html\?/.test(sent.body.html) && !sent.body.html.includes("dunning@example.com"),
        "zero PII or query tokens in dunning email"
      );

      // Duplicate delivery sends no second subscriber email
      const ctx3 = collectingCtx();
      const dup = await processStripeEvent({ ...failEvent, id: "evt_dun_3" }, env, ctx3);
      await ctx3.settle();
      assert.strictEqual(dup.subscriptionPaymentFailed.email.sent, false);
      assert.strictEqual(dup.subscriptionPaymentFailed.email.reason, "already-sent");
      assert.strictEqual(subscriberEmails.length, 1);
    } finally {
      global.fetch = prev;
    }
  });

  await test("multi-item subscription renewal and payment-failed emails omit variant and qty suffixes while single-item preserves them", async () => {
    resetSchemaMemo();
    const { sendSubscriptionRenewalNotice, sendSubscriptionPaymentFailedEmail } =
      await import("../workers/routes/subscription-emails.js");
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        RESEND_API_KEY: "re_test_123",
        SITE_ORIGIN: "https://yallternativeliving.com"
      }
    );

    const sentEmails = [];
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      if (String(url).includes("api.resend.com/emails")) {
        sentEmails.push(JSON.parse(String(init.body || "{}")));
        return new Response(JSON.stringify({ id: `re_lbl_${sentEmails.length}` }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };
    try {
      // 1. Producer multi-item format ("<name> + <n> more") WITH yl_variant_label + yl_quantity
      const multiWithVariantInv = {
        id: "in_multi_var_1",
        customer_email: "multi@example.com",
        amount_due: 3200,
        next_payment_attempt: 1900002000,
        subscription_details: {
          metadata: {
            yl_product_name: "Sleep Salve + 1 more",
            yl_variant_label: "2 oz",
            yl_quantity: "2",
            yl_interval_key: "every-30-days"
          }
        }
      };
      const renewRes = await sendSubscriptionRenewalNotice(multiWithVariantInv, "sub_multi_1", env);
      assert.strictEqual(renewRes.sent, true);
      const renewBody = sentEmails.at(-1);
      assert.ok(
        renewBody.text.includes("Item: Sleep Salve + 1 more\n"),
        "renewal plain text renders clean multi-item summary without variant or qty"
      );
      assert.ok(
        renewBody.html.includes("Sleep Salve + 1 more") &&
          !renewBody.html.includes("(2 oz)") &&
          !renewBody.html.includes("× 2"),
        "renewal HTML omits variant and × qty for multi-item summary"
      );

      const failRes = await sendSubscriptionPaymentFailedEmail(
        multiWithVariantInv,
        "sub_multi_1",
        env
      );
      assert.strictEqual(failRes.sent, true);
      const failBody = sentEmails.at(-1);
      assert.ok(
        failBody.text.includes("Item: Sleep Salve + 1 more\n"),
        "payment-failed plain text renders clean multi-item summary without variant or qty"
      );
      assert.ok(
        failBody.html.includes("Sleep Salve + 1 more") &&
          !failBody.html.includes("(2 oz)") &&
          !failBody.html.includes("× 2"),
        "payment-failed HTML omits variant and × qty for multi-item summary"
      );

      // 2. Producer multi-item format WITHOUT yl_variant_label
      const multiNoVariantInv = {
        id: "in_multi_novar_1",
        customer_email: "multi@example.com",
        amount_due: 3200,
        next_payment_attempt: 1900002100,
        subscription_details: {
          metadata: {
            yl_product_name: "Sleep Salve + 1 more",
            yl_quantity: "2",
            yl_interval_key: "every-30-days"
          }
        }
      };
      await sendSubscriptionRenewalNotice(multiNoVariantInv, "sub_multi_2", env);
      const noVarRenew = sentEmails.at(-1);
      assert.ok(
        noVarRenew.text.includes("Item: Sleep Salve + 1 more\n") &&
          !noVarRenew.html.includes("× 2"),
        "renewal omits × qty for multi-item summary without variant"
      );
      await sendSubscriptionPaymentFailedEmail(multiNoVariantInv, "sub_multi_2", env);
      const noVarFail = sentEmails.at(-1);
      assert.ok(
        noVarFail.text.includes("Item: Sleep Salve + 1 more\n") && !noVarFail.html.includes("× 2"),
        "payment-failed omits × qty for multi-item summary without variant"
      );

      // 3. Legacy "(+<n> more)" format
      const legacyMultiInv = {
        id: "in_multi_legacy_1",
        customer_email: "multi@example.com",
        amount_due: 3200,
        subscription_details: {
          metadata: {
            yl_product_name: "Sleep Salve (+1 more)",
            yl_variant_label: "2 oz",
            yl_quantity: "2"
          }
        }
      };
      await sendSubscriptionRenewalNotice(legacyMultiInv, "sub_multi_legacy", env);
      const legacyBody = sentEmails.at(-1);
      assert.ok(
        legacyBody.text.includes("Item: Sleep Salve (+1 more)\n") &&
          !legacyBody.html.includes("(2 oz)") &&
          !legacyBody.html.includes("× 2"),
        "legacy (+N more) summary omits variant and × qty"
      );

      // 4. Multi-item detected via yl_subscribe_items (>1 item) even without "+ N more" name
      const jsonMultiInv = {
        id: "in_multi_json_1",
        customer_email: "multi@example.com",
        amount_due: 3600,
        subscription_details: {
          metadata: {
            yl_product_name: "Sleep Salve Bundle",
            yl_variant_label: "2 oz",
            yl_quantity: "2",
            yl_subscribe_items: JSON.stringify([
              { id: "sleep-salve", q: 1, v: "2 oz" },
              { id: "bath-soak", q: 1 }
            ])
          }
        }
      };
      await sendSubscriptionRenewalNotice(jsonMultiInv, "sub_multi_json", env);
      const jsonBody = sentEmails.at(-1);
      assert.ok(
        jsonBody.text.includes("Item: Sleep Salve Bundle\n") &&
          !jsonBody.html.includes("(2 oz)") &&
          !jsonBody.html.includes("× 2"),
        "yl_subscribe_items with >1 item suppresses variant and × qty"
      );

      // 5. Single-item subscription with variant + qty > 1 preserves "Item: Sleep Salve (2 oz) × 2"
      const singleItemInv = {
        id: "in_single_qty2_1",
        customer_email: "single@example.com",
        amount_due: 3600,
        next_payment_attempt: 1900002200,
        subscription_details: {
          metadata: {
            yl_product_name: "Sleep Salve",
            yl_variant_label: "2 oz",
            yl_quantity: "2",
            yl_subscribe_items: JSON.stringify([{ id: "sleep-salve", q: 2, v: "2 oz" }]),
            yl_interval_key: "every-30-days"
          }
        }
      };
      await sendSubscriptionRenewalNotice(singleItemInv, "sub_single_1", env);
      const singleRenew = sentEmails.at(-1);
      assert.ok(
        singleRenew.text.includes("Item: Sleep Salve (2 oz) × 2\n") &&
          singleRenew.html.includes("Sleep Salve (2 oz) × 2"),
        "single-item renewal keeps variant and × qty"
      );
      await sendSubscriptionPaymentFailedEmail(singleItemInv, "sub_single_1", env);
      const singleFail = sentEmails.at(-1);
      assert.ok(
        singleFail.text.includes("Item: Sleep Salve (2 oz) × 2\n") &&
          singleFail.html.includes("Sleep Salve (2 oz) × 2"),
        "single-item payment-failed keeps variant and × qty"
      );
    } finally {
      global.fetch = prev;
    }
  });

  await test("subscription email guards: resend-unconfigured, no-email, isAddressBlocked without STATE_DB, invoice.upcoming Resend 500 throw, and sendId fallbacks", async () => {
    resetSchemaMemo();
    const { ensureSchema } = await import("../workers/state/migrations.js");
    const { orderEmailSent, SUB_RENEWAL_NOTICE } = await import("../workers/state/order-emails.js");
    const { sendSubscriptionRenewalNotice, subscriptionInvoiceSendId } =
      await import("../workers/routes/subscription-emails.js");

    // 1. subscriptionInvoiceSendId timestamp & fallbackSuffix chain
    assert.strictEqual(
      subscriptionInvoiceSendId("sub_fb_1", { id: "in_explicit_1", period_end: 1700000001 }),
      "sub_fb_1:in_explicit_1"
    );
    assert.strictEqual(
      subscriptionInvoiceSendId("sub_fb_1", {
        next_payment_attempt: 1700000010,
        period_end: 1700000020
      }),
      "sub_fb_1:1700000010"
    );
    assert.strictEqual(
      subscriptionInvoiceSendId("sub_fb_1", {
        period_end: 1700000020,
        lines: { data: [{ period: { start: 1700000030, end: 1700000040 } }] },
        created: 1700000050
      }),
      "sub_fb_1:1700000020"
    );
    assert.strictEqual(
      subscriptionInvoiceSendId("sub_fb_1", {
        lines: { data: [{ period: { start: 1700000030, end: 1700000040 } }] },
        created: 1700000050
      }),
      "sub_fb_1:1700000030"
    );
    assert.strictEqual(
      subscriptionInvoiceSendId("sub_fb_1", {
        lines: { data: [{ period: { end: 1700000040 } }] },
        created: 1700000050
      }),
      "sub_fb_1:1700000040"
    );
    assert.strictEqual(
      subscriptionInvoiceSendId("sub_fb_1", { created: 1700000050 }),
      "sub_fb_1:1700000050"
    );
    assert.strictEqual(subscriptionInvoiceSendId("sub_fb_1", {}, "upcoming"), "sub_fb_1:upcoming");
    assert.strictEqual(subscriptionInvoiceSendId("sub_fb_1", {}, "!!!"), "sub_fb_1:cycle");

    let resendCalls = 0;
    const prev = global.fetch;
    global.fetch = async (url) => {
      const s = String(url);
      if (s.includes("/v1/customers/cus_no_email")) {
        return new Response(JSON.stringify({ id: "cus_no_email", email: "" }), { status: 200 });
      }
      if (s.includes("api.resend.com/emails")) {
        resendCalls++;
        return new Response(JSON.stringify({ id: `re_guard_${resendCalls}` }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };
    try {
      // 2. RESEND_API_KEY unset -> reason: "resend-unconfigured"
      const noResendEnv = await makeWorkerEnv(
        {},
        {
          STRIPE_SECRET_KEY: "sk_test_123",
          RESEND_API_KEY: "",
          SITE_ORIGIN: "https://yallternativeliving.com"
        }
      );
      const unconfigured = await sendSubscriptionRenewalNotice(
        {
          id: "in_no_key",
          customer_email: "buyer@example.com",
          amount_due: 1800
        },
        "sub_guard_1",
        noResendEnv
      );
      assert.strictEqual(unconfigured.sent, false);
      assert.strictEqual(unconfigured.reason, "resend-unconfigured");
      assert.strictEqual(unconfigured.sendId, "sub_guard_1:in_no_key");
      assert.strictEqual(resendCalls, 0);

      // 3. Unresolvable subscriber email -> reason: "no-email"
      const configuredEnv = await makeWorkerEnv(
        {},
        {
          STRIPE_SECRET_KEY: "sk_test_123",
          RESEND_API_KEY: "re_test_123",
          SITE_ORIGIN: "https://yallternativeliving.com"
        }
      );
      await ensureSchema(configuredEnv.STATE_DB);
      const noEmail = await sendSubscriptionRenewalNotice(
        {
          id: "in_no_email",
          customer: "cus_no_email",
          amount_due: 1800
        },
        "sub_guard_2",
        configuredEnv
      );
      assert.strictEqual(noEmail.sent, false);
      assert.strictEqual(noEmail.reason, "no-email");
      assert.strictEqual(noEmail.sendId, "sub_guard_2:in_no_email");
      assert.strictEqual(resendCalls, 0);

      // 4. isAddressBlocked without STATE_DB (fallback regex check)
      const noDbEnv = {
        STATE_DB: null,
        RESEND_API_KEY: "re_test_123",
        SITE_ORIGIN: "https://yallternativeliving.com"
      };
      const blockedNoDb = await sendSubscriptionRenewalNotice(
        {
          id: "in_nodb_bad",
          customer_email: "not-a-valid-address",
          amount_due: 1800
        },
        "sub_guard_3",
        noDbEnv
      );
      assert.strictEqual(blockedNoDb.sent, false);
      assert.strictEqual(blockedNoDb.reason, "suppressed");
      assert.strictEqual(resendCalls, 0);

      const allowedNoDb = await sendSubscriptionRenewalNotice(
        {
          id: "in_nodb_ok",
          customer_email: "valid@example.com",
          amount_due: 1800
        },
        "sub_guard_3",
        noDbEnv
      );
      assert.strictEqual(allowedNoDb.sent, true);
      assert.strictEqual(resendCalls, 1);

      // 5. Resend non-OK throws on invoice.upcoming and does NOT record order_emails
      global.fetch = async (url) => {
        if (String(url).includes("api.resend.com/emails")) {
          return new Response("resend unavailable", { status: 502 });
        }
        return new Response("not found", { status: 404 });
      };
      await assert.rejects(
        () =>
          processStripeEvent(
            {
              id: "evt_up_502",
              type: "invoice.upcoming",
              data: {
                object: {
                  subscription: "sub_guard_502",
                  customer_email: "retry@example.com",
                  amount_due: 1800,
                  next_payment_attempt: 1900009999
                }
              }
            },
            configuredEnv,
            null
          ),
        /Resend refused/
      );
      assert.strictEqual(
        await orderEmailSent(
          configuredEnv.STATE_DB,
          SUB_RENEWAL_NOTICE,
          "sub_guard_502:1900009999"
        ),
        false,
        "must not record order_emails when Resend refuses invoice.upcoming delivery"
      );
    } finally {
      global.fetch = prev;
    }
  });

  await test("multi-item cadence updates preserve per-item prices and handle single-item fallback, no-ops, 502s, and resumes_at precedence", async () => {
    resetSchemaMemo();
    const { default: worker } = await import("../workers/checkout.js");
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");
    const secret = "test-magic-link-secret-cadence-edge";
    const siteOrigin = "https://yallternativeliving.com";
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        MAGIC_LINK_SECRET: secret,
        SITE_ORIGIN: siteOrigin
      }
    );
    const ownerEmail = "multi@example.com";
    const ownerHash = await hashEmail(ownerEmail);
    const tokOwner = (
      await signToken(secret, {
        purpose: ORDERS_SESSION_PURPOSE,
        subject: await sealSubject(secret, ownerHash),
        scope: await sealText(secret, ownerEmail, ORDERS_SESSION_EMAIL_DOMAIN),
        ttlSeconds: 3600
      })
    ).token;

    const startMs = Date.UTC(2027, 4, 10, 12, 0, 0);
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_multi_cad_1",
      customerId: "cus_multi_1",
      emailHash: ownerHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve + 1 more",
      quantity: 2,
      intervalKey: "every-30-days",
      unitAmountCents: 4500, // combined bundle total (1800 + 2700)
      currentPeriodEnd: startMs
    });
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_single_fallback_1",
      customerId: "cus_multi_1",
      emailHash: ownerHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      quantity: 1,
      intervalKey: "every-30-days",
      unitAmountCents: 1800,
      currentPeriodEnd: startMs
    });

    let stripeGetHandler = null;
    let stripePostHandler = null;
    let stripeGets = 0;
    const stripePosts = [];
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      const method = (init && init.method) || "GET";
      if (s.includes("/v1/subscriptions/") && method === "GET") {
        stripeGets++;
        return stripeGetHandler(s);
      }
      if (s.includes("/v1/subscriptions/") && method === "POST") {
        const params = new URLSearchParams(String((init && init.body) || ""));
        stripePosts.push(params);
        return stripePostHandler(s, params);
      }
      return new Response("not found", { status: 404 });
    };

    const postCadence = (subId, intervalKey) =>
      worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/${subId}/cadence`, {
          method: "POST",
          headers: {
            Origin: siteOrigin,
            "Content-Type": "application/json",
            Authorization: `Bearer ${tokOwner}`
          },
          body: JSON.stringify({ intervalKey })
        }),
        env,
        collectingCtx()
      );

    try {
      // 1. Same-interval no-op returns 200 without calling Stripe
      const noopRes = await postCadence("sub_multi_cad_1", "every-30-days");
      assert.strictEqual(noopRes.status, 200);
      const noopBody = await noopRes.json();
      assert.strictEqual(noopBody.ok, true);
      assert.strictEqual(noopBody.subscription.intervalKey, "every-30-days");
      assert.strictEqual(stripeGets, 0);
      assert.strictEqual(stripePosts.length, 0);

      // 2. Two-item cadence update sends items[0] and items[1] with per-item unit_amount, product, currency
      const periodEndSec = Math.floor(Date.UTC(2027, 6, 10, 12, 0, 0) / 1000);
      const resumesAtSec = Math.floor(Date.UTC(2027, 7, 10, 12, 0, 0) / 1000);
      stripeGetHandler = () =>
        new Response(
          JSON.stringify({
            id: "sub_multi_cad_1",
            status: "active",
            current_period_end: Math.floor(startMs / 1000),
            items: {
              data: [
                {
                  id: "si_salve_1",
                  price: { product: "prod_salve", unit_amount: 1800, currency: "usd" }
                },
                {
                  id: "si_soak_2",
                  price: { product: { id: "prod_soak" }, unit_amount: 2700, currency: "usd" }
                }
              ]
            }
          }),
          { status: 200 }
        );
      stripePostHandler = () =>
        new Response(
          JSON.stringify({
            id: "sub_multi_cad_1",
            status: "active",
            current_period_end: periodEndSec,
            pause_collection: { behavior: "void", resumes_at: resumesAtSec }
          }),
          { status: 200 }
        );

      const multiRes = await postCadence("sub_multi_cad_1", "every-60-days");
      assert.strictEqual(multiRes.status, 200);
      const multiBody = await multiRes.json();
      assert.strictEqual(multiBody.ok, true);
      assert.strictEqual(multiBody.subscription.intervalKey, "every-60-days");
      // pause_collection.resumes_at takes precedence over earlier current_period_end
      assert.strictEqual(multiBody.subscription.currentPeriodEnd, resumesAtSec * 1000);
      assert.strictEqual(stripePosts.length, 1);

      const p = stripePosts[0];
      assert.strictEqual(p.get("items[0][id]"), "si_salve_1");
      assert.strictEqual(p.get("items[0][price_data][currency]"), "usd");
      assert.strictEqual(p.get("items[0][price_data][product]"), "prod_salve");
      assert.strictEqual(p.get("items[0][price_data][unit_amount]"), "1800");
      assert.strictEqual(p.get("items[0][price_data][recurring][interval]"), "month");
      assert.strictEqual(p.get("items[0][price_data][recurring][interval_count]"), "2");
      assert.strictEqual(p.get("items[1][id]"), "si_soak_2");
      assert.strictEqual(p.get("items[1][price_data][currency]"), "usd");
      assert.strictEqual(p.get("items[1][price_data][product]"), "prod_soak");
      assert.strictEqual(p.get("items[1][price_data][unit_amount]"), "2700");
      assert.strictEqual(p.get("items[1][price_data][recurring][interval]"), "month");
      assert.strictEqual(p.get("items[1][price_data][recurring][interval_count]"), "2");
      assert.strictEqual(p.get("proration_behavior"), "none");
      assert.strictEqual(p.get("metadata[yl_interval_key]"), "every-60-days");

      const multiRow = await env.STATE_DB.prepare(
        "SELECT interval_key, current_period_end FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_multi_cad_1")
        .first();
      assert.strictEqual(multiRow.interval_key, "every-60-days");
      assert.strictEqual(multiRow.current_period_end, resumesAtSec * 1000);

      // 3. Single-item subscription falls back to sub.unitAmountCents when price.unit_amount is absent
      stripePosts.length = 0;
      stripeGetHandler = () =>
        new Response(
          JSON.stringify({
            id: "sub_single_fallback_1",
            status: "active",
            current_period_end: Math.floor(startMs / 1000),
            items: {
              data: [{ id: "si_only_1", price: { product: "prod_salve" } }]
            }
          }),
          { status: 200 }
        );
      stripePostHandler = () =>
        new Response(
          JSON.stringify({
            id: "sub_single_fallback_1",
            status: "active",
            current_period_end: periodEndSec
          }),
          { status: 200 }
        );
      const fallbackRes = await postCadence("sub_single_fallback_1", "every-90-days");
      assert.strictEqual(fallbackRes.status, 200);
      assert.strictEqual(stripePosts.length, 1);
      assert.strictEqual(stripePosts[0].get("items[0][price_data][unit_amount]"), "1800");
      assert.strictEqual(stripePosts[0].get("items[0][price_data][currency]"), "usd");

      // 4. Missing-field 502s perform no Stripe POST and no D1 write
      const invalidPayloads = [
        { id: "sub_multi_cad_1", items: { data: [] } },
        {
          id: "sub_multi_cad_1",
          items: {
            data: [
              { id: "si_ok", price: { product: "prod_salve", unit_amount: 1800 } },
              { price: { product: "prod_soak", unit_amount: 2700 } }
            ]
          }
        },
        {
          id: "sub_multi_cad_1",
          items: {
            data: [
              { id: "si_ok", price: { product: "prod_salve", unit_amount: 1800 } },
              { id: "si_no_prod", price: { unit_amount: 2700 } }
            ]
          }
        },
        {
          id: "sub_multi_cad_1",
          items: {
            data: [
              { id: "si_ok", price: { product: "prod_salve", unit_amount: 1800 } },
              { id: "si_no_amt", price: { product: "prod_soak" } }
            ]
          }
        },
        {
          id: "sub_multi_cad_1",
          items: {
            data: [{ id: "si_zero_amt", price: { product: "prod_salve", unit_amount: 0 } }]
          }
        }
      ];
      for (const payload of invalidPayloads) {
        stripePosts.length = 0;
        stripeGetHandler = () => new Response(JSON.stringify(payload), { status: 200 });
        const badRes = await postCadence("sub_multi_cad_1", "every-90-days");
        assert.strictEqual(badRes.status, 502);
        assert.strictEqual(stripePosts.length, 0, "invalid item must not call stripePost");
      }
      const unchangedAfterInvalid = await env.STATE_DB.prepare(
        "SELECT interval_key FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_multi_cad_1")
        .first();
      assert.strictEqual(unchangedAfterInvalid.interval_key, "every-60-days");

      // 5. Stripe POST failure returns 502 without mutating D1
      stripePosts.length = 0;
      stripeGetHandler = () =>
        new Response(
          JSON.stringify({
            id: "sub_multi_cad_1",
            items: {
              data: [{ id: "si_salve_1", price: { product: "prod_salve", unit_amount: 1800 } }]
            }
          }),
          { status: 200 }
        );
      stripePostHandler = () => new Response("upstream error", { status: 500 });
      const postFailRes = await postCadence("sub_multi_cad_1", "every-90-days");
      assert.strictEqual(postFailRes.status, 502);
      assert.strictEqual(stripePosts.length, 1);
      const unchangedAfterPostFail = await env.STATE_DB.prepare(
        "SELECT interval_key FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_multi_cad_1")
        .first();
      assert.strictEqual(unchangedAfterPostFail.interval_key, "every-60-days");
    } finally {
      global.fetch = prev;
    }
  });

  await test("skip month-end clamping, live Stripe fallback, 502, guard branches, and router URI decode 404", async () => {
    resetSchemaMemo();
    const { default: worker } = await import("../workers/checkout.js");
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");
    const secret = "test-magic-link-secret-skip-edge";
    const siteOrigin = "https://yallternativeliving.com";
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        MAGIC_LINK_SECRET: secret,
        SITE_ORIGIN: siteOrigin
      }
    );
    const ownerEmail = "skipper@example.com";
    const ownerHash = await hashEmail(ownerEmail);
    const tokOwner = (
      await signToken(secret, {
        purpose: ORDERS_SESSION_PURPOSE,
        subject: await sealSubject(secret, ownerHash),
        scope: await sealText(secret, ownerEmail, ORDERS_SESSION_EMAIL_DOMAIN),
        ttlSeconds: 3600
      })
    ).token;

    const jan31NonLeap = Date.UTC(2027, 0, 31, 12, 0, 0);
    const jan31Leap = Date.UTC(2028, 0, 31, 12, 0, 0);

    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_clamp_nonleap",
      customerId: "cus_skip_1",
      emailHash: ownerHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      intervalKey: "every-30-days",
      unitAmountCents: 1800,
      currentPeriodEnd: jan31NonLeap
    });
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_clamp_leap",
      customerId: "cus_skip_1",
      emailHash: ownerHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      intervalKey: "every-30-days",
      unitAmountCents: 1800,
      currentPeriodEnd: jan31Leap
    });
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_null_period",
      customerId: "cus_skip_1",
      emailHash: ownerHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      intervalKey: "every-30-days",
      unitAmountCents: 1800,
      currentPeriodEnd: null
    });
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_zero_period",
      customerId: "cus_skip_1",
      emailHash: ownerHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      intervalKey: "every-60-days",
      unitAmountCents: 1800,
      currentPeriodEnd: 0
    });
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_canceling_1",
      customerId: "cus_skip_1",
      emailHash: ownerHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      intervalKey: "every-30-days",
      unitAmountCents: 1800,
      currentPeriodEnd: jan31NonLeap,
      cancelAtPeriodEnd: true
    });

    let failSkipPost = false;
    const liveFallbacks = new Map();
    const stripeGets = [];
    const stripePosts = [];
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      const method = (init && init.method) || "GET";
      if (s.includes("/v1/subscriptions/") && method === "GET") {
        const id = s.split("/v1/subscriptions/")[1];
        stripeGets.push(id);
        const live = liveFallbacks.get(id);
        return new Response(JSON.stringify(live || { id, status: "active" }), { status: 200 });
      }
      if (s.includes("/v1/subscriptions/") && method === "POST") {
        const params = new URLSearchParams(String((init && init.body) || ""));
        stripePosts.push({ url: s, params });
        if (failSkipPost) return new Response("upstream error", { status: 500 });
        const id = s.split("/v1/subscriptions/")[1];
        const resumesAt = Number(params.get("pause_collection[resumes_at]")) || null;
        return new Response(
          JSON.stringify({
            id,
            status: "active",
            pause_collection: { behavior: "void", resumes_at: resumesAt }
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };

    const postSkip = (rawSubId, customEnv = env) =>
      worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/${rawSubId}/skip`, {
          method: "POST",
          headers: { Origin: siteOrigin, Authorization: `Bearer ${tokOwner}` }
        }),
        customEnv,
        collectingCtx()
      );

    try {
      // 1. Month-end clamping: Jan 31, 2027 -> Feb 28, 2027 (non-leap year)
      const nonLeapRes = await postSkip("sub_clamp_nonleap");
      assert.strictEqual(nonLeapRes.status, 200);
      const nonLeapBody = await nonLeapRes.json();
      assert.strictEqual(
        nonLeapBody.subscription.currentPeriodEnd,
        Date.UTC(2027, 1, 28, 12, 0, 0)
      );

      // 2. Month-end clamping: Jan 31, 2028 -> Feb 29, 2028 (leap year)
      const leapRes = await postSkip("sub_clamp_leap");
      assert.strictEqual(leapRes.status, 200);
      const leapBody = await leapRes.json();
      assert.strictEqual(leapBody.subscription.currentPeriodEnd, Date.UTC(2028, 1, 29, 12, 0, 0));

      // 3. Live Stripe fallback when currentPeriodEnd is null (uses current_period_end)
      const futurePeriodEndMs = Date.UTC(2030, 3, 15, 12, 0, 0); // Apr 15, 2030
      liveFallbacks.set("sub_null_period", {
        id: "sub_null_period",
        current_period_end: Math.floor(futurePeriodEndMs / 1000)
      });
      const nullRes = await postSkip("sub_null_period");
      assert.strictEqual(nullRes.status, 200);
      const nullBody = await nullRes.json();
      assert.ok(stripeGets.includes("sub_null_period"));
      assert.strictEqual(nullBody.subscription.currentPeriodEnd, Date.UTC(2030, 4, 15, 12, 0, 0));

      // 4. Live Stripe fallback when currentPeriodEnd is 0 (prefers later pause_collection.resumes_at)
      const futureResumesMs = Date.UTC(2030, 5, 10, 12, 0, 0); // Jun 10, 2030
      liveFallbacks.set("sub_zero_period", {
        id: "sub_zero_period",
        current_period_end: Math.floor(futurePeriodEndMs / 1000),
        pause_collection: { behavior: "void", resumes_at: Math.floor(futureResumesMs / 1000) }
      });
      const zeroRes = await postSkip("sub_zero_period");
      assert.strictEqual(zeroRes.status, 200);
      const zeroBody = await zeroRes.json();
      assert.ok(stripeGets.includes("sub_zero_period"));
      assert.strictEqual(zeroBody.subscription.currentPeriodEnd, Date.UTC(2030, 7, 10, 12, 0, 0));

      // 5. Skip Stripe POST 502 leaves D1 unchanged
      failSkipPost = true;
      const beforeFail = await env.STATE_DB.prepare(
        "SELECT current_period_end FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_clamp_nonleap")
        .first();
      const skip502 = await postSkip("sub_clamp_nonleap");
      assert.strictEqual(skip502.status, 502);
      const afterFail = await env.STATE_DB.prepare(
        "SELECT current_period_end FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_clamp_nonleap")
        .first();
      assert.strictEqual(afterFail.current_period_end, beforeFail.current_period_end);
      failSkipPost = false;

      // 6. Guard branches: missing STATE_DB -> 503, invalid SUB_ID_RE -> 404, cancelAtPeriodEnd -> 409
      const noDb503 = await postSkip("sub_clamp_nonleap", { ...env, STATE_DB: undefined });
      assert.strictEqual(noDb503.status, 503);

      const badId404 = await postSkip("not_a_sub_id");
      assert.strictEqual(badId404.status, 404);

      const canceling409 = await postSkip("sub_canceling_1");
      assert.strictEqual(canceling409.status, 409);

      // 7. Router decodeURIComponent URIError catch -> 404
      const malformedUri404 = await postSkip("%E0%A4%A");
      assert.strictEqual(malformedUri404.status, 404);
    } finally {
      global.fetch = prev;
    }
  });

  await test("webhook edge cases: mixed-cart checkout.session.expired releases holds, derivedIntervalKey fallback, and malformed yl_subscribe_items fallback", async () => {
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

    // Seed inventory and reserve holds for a mixed-cart subscription session
    for (const [pid, stock] of [
      ["sleep-salve", 5],
      ["merch-tee", 4]
    ]) {
      await env.STATE_DB.prepare(
        "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
      )
        .bind(pid, stock, 0, stock, Date.now())
        .run();
    }
    await reserveForCheckout(env, "cs_mixed_expired_1", [
      { productId: "sleep-salve", qty: 2 },
      { productId: "merch-tee", qty: 1 }
    ]);

    const alertSubjects = [];
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("api.resend.com/emails")) {
        try {
          const payload = JSON.parse(String((init && init.body) || "{}"));
          if (payload.subject) alertSubjects.push(payload.subject);
        } catch {
          // ignore
        }
        return new Response(JSON.stringify({ id: "re_ok" }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    try {
      // 1. checkout.session.expired releases mixed-cart inventory holds
      const ctxExp = collectingCtx();
      await processStripeEvent(
        {
          id: "evt_mixed_expired_1",
          type: "checkout.session.expired",
          data: {
            object: {
              id: "cs_mixed_expired_1",
              mode: "subscription",
              metadata: { yl_mixed_cart: "1" }
            }
          }
        },
        env,
        ctxExp
      );
      await ctxExp.settle();

      const salveAfterExp = await env.STATE_DB.prepare(
        "SELECT on_hand, reserved FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve")
        .first();
      const merchAfterExp = await env.STATE_DB.prepare(
        "SELECT on_hand, reserved FROM inventory WHERE product_id = ?"
      )
        .bind("merch-tee")
        .first();
      assert.strictEqual(salveAfterExp.on_hand, 5);
      assert.strictEqual(salveAfterExp.reserved, 0);
      assert.strictEqual(merchAfterExp.on_hand, 4);
      assert.strictEqual(merchAfterExp.reserved, 0);

      // 2. customer.subscription.updated derives intervalKey from recurring.interval_count when yl_interval_key is absent
      for (const [count, expectedKey] of [
        [2, "every-60-days"],
        [3, "every-90-days"],
        [1, "every-30-days"]
      ]) {
        await processStripeEvent(
          {
            id: `evt_sub_derived_${count}`,
            type: "customer.subscription.updated",
            data: {
              object: {
                id: "sub_derived_1",
                customer: { id: "cus_derived_1", email: "derived@example.com" },
                status: "active",
                current_period_end: Math.floor(Date.UTC(2027, 6, 1, 12, 0, 0) / 1000),
                metadata: { yl_product_id: "sleep-salve", yl_product_name: "Sleep Salve" },
                items: {
                  data: [
                    {
                      quantity: 1,
                      price: {
                        unit_amount: 1800,
                        recurring: { interval: "month", interval_count: count }
                      }
                    }
                  ]
                }
              }
            }
          },
          env,
          null
        );
        const row = await env.STATE_DB.prepare(
          "SELECT interval_key FROM subscriptions WHERE subscription_id = ?"
        )
          .bind("sub_derived_1")
          .first();
        assert.strictEqual(row.interval_key, expectedKey);
      }

      // 3. invoice.paid falls back to yl_product_id when yl_subscribe_items contains malformed JSON
      await env.STATE_DB.prepare(
        "INSERT OR REPLACE INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
      )
        .bind("sleep-salve", 1, 0, 1, Date.now())
        .run();
      alertSubjects.length = 0;
      const ctxInv = collectingCtx();
      await processStripeEvent(
        {
          id: "evt_inv_bad_json_1",
          type: "invoice.paid",
          data: {
            object: {
              id: "in_bad_json_1",
              subscription: "sub_derived_1",
              billing_reason: "subscription_cycle",
              subscription_details: {
                metadata: {
                  yl_product_id: "sleep-salve",
                  yl_product_name: "Sleep Salve",
                  yl_quantity: "2",
                  yl_subscribe_items: "{malformed-json"
                }
              },
              lines: { data: [{ period: { end: 1906000000 } }] }
            }
          }
        },
        env,
        ctxInv
      );
      await ctxInv.settle();

      assert.ok(
        alertSubjects.some((s) => s.includes("sleep-salve")),
        "malformed yl_subscribe_items must fall back to yl_product_id for low-stock alert"
      );
    } finally {
      global.fetch = prev;
    }
  });

  await test("mixed-cart subscribe checkout validates bundle variants, availability, and pricing server-side", async () => {
    resetSchemaMemo();
    const env = await makeWorkerEnv(
      {},
      { STRIPE_SECRET_KEY: "sk_test_123", SITE_ORIGIN: "https://yallternativeliving.com" }
    );
    const nextIp = createIpGenerator(210);
    const captured = [];
    const catalog = {
      shop: { freeShippingThreshold: 75 },
      products: [
        {
          id: "miracle-balm",
          name: "Miracle Balm",
          category: "salves",
          price: 20,
          stock: 10
        },
        {
          id: "frankincense-salve",
          name: "Frankincense Salve",
          category: "salves",
          price: 20,
          stock: 10
        },
        {
          id: "hand-scrub",
          name: "Hand Scrub",
          category: "body",
          price: 15,
          stock: 10
        },
        {
          id: "bug-spray",
          name: "Bug Spray",
          category: "body",
          price: 12,
          stock: 10
        },
        {
          id: "shea-butter",
          name: "Shea Butter",
          category: "body",
          price: 18,
          stock: 10,
          variants: {
            name: "Size",
            options: [
              { label: "4 oz", priceDelta: 0 },
              { label: "8 oz", priceDelta: 6 },
              { label: "16 oz", priceDelta: 12, soldOut: true }
            ]
          }
        },
        {
          id: "sold-out-soak",
          name: "Sold Out Soak",
          category: "soaks",
          price: 16,
          inStock: false
        },
        {
          id: "d1-zero-salve",
          name: "D1 Zero Salve",
          category: "salves",
          price: 16,
          stock: 5
        }
      ],
      bundles: [
        {
          id: "starter-self-care-set",
          name: "Grit & Grace Starter Set",
          productIds: ["frankincense-salve", "hand-scrub", "bug-spray"],
          discountPercent: 10,
          price: 40
        },
        {
          id: "night-ritual-set",
          name: "Backwoods Burnout Recovery Kit",
          productIds: ["miracle-balm", "shea-butter"],
          discountPercent: 10,
          price: 34
        },
        {
          id: "unavailable-member-set",
          name: "Unavailable Member Set",
          productIds: ["miracle-balm", "sold-out-soak"],
          price: 30
        },
        {
          id: "d1-soldout-set",
          name: "D1 Soldout Set",
          productIds: ["miracle-balm", "d1-zero-salve"],
          price: 30
        },
        {
          id: "broken-empty-set",
          name: "Broken Empty Set",
          productIds: [],
          price: 30
        }
      ]
    };

    // Seed D1 inventory with 0 on_hand for d1-zero-salve
    await env.STATE_DB.prepare(
      "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("d1-zero-salve", 0, 0, 5, Date.now())
      .run();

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
        captured.push(new URLSearchParams(String(init.body)));
        return new Response(
          JSON.stringify({
            id: `cs_bundle_${captured.length}`,
            url: `https://checkout.stripe.com/c/pay/cs_bundle_${captured.length}`
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };

    const postMixed = (items) =>
      handleSubscribeCheckout(
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({ items, subscribeInterval: "every-30-days" })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );

    try {
      // 1. Negative client-supplied bundleVariants priceDelta on a no-variant bundle
      //    must NOT lower unit_amount to 50 cents; must charge exact catalog price (4000 cents).
      const resNoVar = await postMixed([
        { id: "miracle-balm", qty: 1, subscribe: true },
        { id: "bundle-starter-self-care-set", qty: 1, bundleVariants: [{ priceDelta: -9999 }] }
      ]);
      assert.strictEqual(resNoVar.status, 200);
      const params1 = captured[captured.length - 1];
      assert.strictEqual(params1.get("line_items[1][price_data][unit_amount]"), "4000");

      // 2. Negative client-supplied array bundleVariants on a variant-bearing bundle fails closed (400).
      await assert.rejects(
        () =>
          postMixed([
            { id: "miracle-balm", qty: 1, subscribe: true },
            { id: "bundle-night-ritual-set", qty: 1, bundleVariants: [{ priceDelta: -9999 }] }
          ]),
        (err) =>
          err.status === 400 && err.details && err.details.errorCode === "bundle_missing_choice"
      );

      // 3. Valid catalog bundleVariants map computes server-side priceDelta ($34 + $6 = $40 -> 4000 cents).
      const resValidVar = await postMixed([
        { id: "miracle-balm", qty: 1, subscribe: true },
        { id: "bundle-night-ritual-set", qty: 1, bundleVariants: { "shea-butter": "8 oz" } }
      ]);
      assert.strictEqual(resValidVar.status, 200);
      const params2 = captured[captured.length - 1];
      assert.strictEqual(params2.get("line_items[1][price_data][unit_amount]"), "4000");

      // 4. Sold-out bundle variant option fails closed with 400 (bundle_member_sold_out).
      await assert.rejects(
        () =>
          postMixed([
            { id: "miracle-balm", qty: 1, subscribe: true },
            { id: "bundle-night-ritual-set", qty: 1, bundleVariants: { "shea-butter": "16 oz" } }
          ]),
        (err) =>
          err.status === 400 && err.details && err.details.errorCode === "bundle_member_sold_out"
      );

      // 5. Unknown variant label fails closed with 400 (bundle_unavailable_choice).
      await assert.rejects(
        () =>
          postMixed([
            { id: "miracle-balm", qty: 1, subscribe: true },
            {
              id: "bundle-night-ritual-set",
              qty: 1,
              bundleVariants: { "shea-butter": "99 oz" }
            }
          ]),
        (err) =>
          err.status === 400 && err.details && err.details.errorCode === "bundle_unavailable_choice"
      );

      // 6. Unknown member key in bundleVariants fails closed with 400 (bundle_invalid_choice).
      await assert.rejects(
        () =>
          postMixed([
            { id: "miracle-balm", qty: 1, subscribe: true },
            {
              id: "bundle-night-ritual-set",
              qty: 1,
              bundleVariants: { "shea-butter": "4 oz", "fake-member": "x" }
            }
          ]),
        (err) =>
          err.status === 400 && err.details && err.details.errorCode === "bundle_invalid_choice"
      );

      // 7. Bundle with a statically sold-out member fails closed with 400 (bundle_member_unavailable).
      await assert.rejects(
        () =>
          postMixed([
            { id: "miracle-balm", qty: 1, subscribe: true },
            { id: "bundle-unavailable-member-set", qty: 1 }
          ]),
        (err) =>
          err.status === 400 && err.details && err.details.errorCode === "bundle_member_unavailable"
      );

      // 8. Bundle with a live D1 out-of-stock member fails closed with 400 (bundle_member_unavailable).
      await assert.rejects(
        () =>
          postMixed([
            { id: "miracle-balm", qty: 1, subscribe: true },
            { id: "bundle-d1-soldout-set", qty: 1 }
          ]),
        (err) =>
          err.status === 400 && err.details && err.details.errorCode === "bundle_member_unavailable"
      );

      // 9. Bundle with empty/unpriceable productIds fails closed with 400 (never clamped to 50 cents).
      await assert.rejects(
        () =>
          postMixed([
            { id: "miracle-balm", qty: 1, subscribe: true },
            { id: "bundle-broken-empty-set", qty: 1 }
          ]),
        (err) =>
          err.status === 400 && err.details && err.details.errorCode === "product_not_purchasable"
      );
    } finally {
      global.fetch = prev;
    }
  });
  await test("mixed-cart subscribe checkout folds promo + Alt-Points + gift card + free pocket salve + gift wrap + order note into one duration=once coupon, commits on completed, and releases on expired", async () => {
    resetSchemaMemo();
    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    const nextIp = createIpGenerator("198.51.100", { start: 230 });
    const catalog = {
      shop: {
        freeShippingThreshold: 75,
        shippingCost: 10,
        enablePromoCodes: true,
        freeGiftThreshold: 60,
        giftWrap: { enabled: true, price: 5, label: "Add gift wrapping" }
      },
      products: [
        { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 20, stock: 10 },
        { id: "backroad-soak", name: "Backroad Soak", category: "soaks", price: 45, stock: 10 }
      ],
      bundles: []
    };

    const promoMap = {
      SAVE10: {
        id: "promo_SAVE10",
        code: "SAVE10",
        active: true,
        coupon: { id: "coup_SAVE10", valid: true, percent_off: 10, duration: "once" },
        restrictions: {},
        metadata: {}
      },
      "ALT-5": {
        id: "promo_ALT5",
        code: "ALT-5",
        active: true,
        max_redemptions: 1,
        times_redeemed: 0,
        coupon: {
          id: "coup_ALT5",
          valid: true,
          amount_off: 500,
          currency: "usd",
          duration: "once"
        },
        restrictions: {},
        metadata: { purpose: "loyalty" }
      },
      BIG99: {
        id: "promo_BIG99",
        code: "BIG99",
        active: true,
        max_redemptions: 1,
        times_redeemed: 0,
        coupon: {
          id: "coup_BIG99",
          valid: true,
          amount_off: 10000,
          currency: "usd",
          duration: "once"
        },
        restrictions: {},
        metadata: {}
      }
    };

    const mintedCoupons = [];
    const deletedCoupons = [];
    const capturedSessions = [];
    let sessionSeq = 0;

    const prev = global.fetch;
    global.fetch = async (url, init = {}) => {
      const s = String(url);
      const method = String(init.method || "GET").toUpperCase();
      if (s.includes("/assets/data/products.json")) {
        return new Response(JSON.stringify(catalog), { status: 200 });
      }
      if (s.includes("/assets/data/events.json")) {
        return new Response(JSON.stringify({ upcoming: [], workshops: [], past: [] }), {
          status: 200
        });
      }
      if (s.includes("api.stripe.com/v1/promotion_codes")) {
        const u = new URL(s);
        const code = String(u.searchParams.get("code") || "").toUpperCase();
        const found = promoMap[code];
        return new Response(JSON.stringify({ data: found ? [found] : [] }), { status: 200 });
      }
      if (s.includes("api.stripe.com/v1/coupons") && method === "POST") {
        const params = new URLSearchParams(String(init.body || ""));
        const id = `coup_ephem_${mintedCoupons.length + 1}`;
        mintedCoupons.push({ id, params });
        return new Response(JSON.stringify({ id }), { status: 200 });
      }
      if (s.includes("api.stripe.com/v1/coupons/") && method === "DELETE") {
        deletedCoupons.push(s.split("/v1/coupons/")[1]);
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      }
      if (s.includes("api.stripe.com/v1/checkout/sessions") && method === "POST") {
        sessionSeq++;
        const id = `cs_mixed_disc_${sessionSeq}`;
        capturedSessions.push({ id, params: new URLSearchParams(String(init.body || "")) });
        return new Response(
          JSON.stringify({ id, url: `https://checkout.stripe.com/c/pay/${id}` }),
          { status: 200 }
        );
      }
      if (s.includes("api.resend.com/emails")) {
        return new Response(JSON.stringify({ id: "re_ok" }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    try {
      const env = await makeWorkerEnv(
        {},
        {
          STRIPE_SECRET_KEY: "sk_test_123",
          RESEND_API_KEY: "re_test_123",
          ORDER_NOTIFY_EMAIL: "owner@example.com",
          SITE_ORIGIN: "https://yallternativeliving.com"
        }
      );
      for (const [pid, stock] of [
        ["sleep-salve", 10],
        ["backroad-soak", 10]
      ]) {
        await env.STATE_DB.prepare(
          "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
        )
          .bind(pid, stock, 0, stock, Date.now())
          .run();
      }

      const gcCode = "YALL-2222-3333-4444";
      await giftCardLedger(env, gcCode).issue({
        code: gcCode,
        initialCents: 2000,
        source: "test"
      });

      // 1. Mixed cart: Sleep Salve ($20 -> $18 recurring) + Backroad Soak ($45 one-time) + Gift Wrap ($5) = $68 merchandise
      //    >= $60 free pocket salve ($0), < $75 free shipping (+$10 shipping)
      //    SAVE10 (10% of $68 = 680c) + ALT-5 (500c) = 1180c promo + gift card 2000c = 3180c total ephemeral coupon
      const res = await handleSubscribeCheckout(
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({
            items: [
              { id: "sleep-salve", qty: 1, subscribe: true },
              { id: "backroad-soak", qty: 1 }
            ],
            subscribeInterval: "every-30-days",
            discountCode: "SAVE10",
            loyaltyRewardCodes: ["ALT-5"],
            giftCardCodes: [gcCode],
            freeGift: "sleep-salve",
            giftWrap: true,
            orderNote: "Leave on the front porch"
          })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(res.status, 200);
      assert.strictEqual(mintedCoupons.length, 1, "mints exactly one duration=once coupon");
      assert.strictEqual(mintedCoupons[0].params.get("duration"), "once");
      assert.strictEqual(mintedCoupons[0].params.get("amount_off"), "3180");

      const s1 = capturedSessions[0];
      assert.strictEqual(s1.params.get("mode"), "subscription");
      assert.strictEqual(s1.params.get("discounts[0][coupon]"), "coup_ephem_1");
      assert.strictEqual(s1.params.get("metadata[gift_card_ephemeral_coupon_id]"), "coup_ephem_1");
      assert.strictEqual(s1.params.get("metadata[promo_via]"), "ephemeral_coupon");
      assert.strictEqual(s1.params.get("metadata[promo_discount_cents]"), "1180");
      assert.strictEqual(
        s1.params.get("metadata[promo_redemption_ids]"),
        "promo_SAVE10,promo_ALT5"
      );
      assert.strictEqual(s1.params.get("metadata[order_note]"), "Leave on the front porch");
      assert.strictEqual(s1.params.get("metadata[gift_wrap]"), "true");
      assert.ok(s1.params.get("metadata[gift_card_redemptions]"), "records gift_card_redemptions");

      // Verify line items: recurring salve (1800), one-time soak (4500), $0 free-gift, $5 gift-wrap, $10 shipping
      const kinds = [];
      for (let i = 0; i < 6; i++) {
        const amt = s1.params.get(`line_items[${i}][price_data][unit_amount]`);
        if (amt === null) break;
        const kind = s1.params.get(`line_items[${i}][price_data][product_data][metadata][yl_kind]`);
        kinds.push({ amt, kind });
      }
      assert.ok(
        kinds.some((k) => k.kind === "free-gift" && k.amt === "0"),
        "includes $0 free pocket salve line item"
      );
      assert.ok(
        kinds.some((k) => k.kind === "gift-wrap" && k.amt === "500"),
        "includes $5 gift wrap line item"
      );
      assert.ok(
        kinds.some((k) => k.kind === "shipping" && k.amt === "1000"),
        "includes $10 flat shipping line item"
      );

      // Verify D1 promo holds active
      const promoHolds = await env.STATE_DB.prepare(
        "SELECT promo_id, state FROM promo_redemptions WHERE session_id = ? ORDER BY promo_id"
      )
        .bind("cs_mixed_disc_1")
        .all();
      assert.deepStrictEqual(
        (promoHolds.results || []).map((r) => [r.promo_id, r.state]),
        [
          ["promo_ALT5", "active"],
          ["promo_SAVE10", "active"]
        ]
      );

      // Verify checkout.session.completed commits D1 promos, commits gift card, and deletes ephemeral coupon
      const completedMeta = {};
      for (const [k, v] of s1.params.entries()) {
        const m = /^metadata\[(.+)\]$/.exec(k);
        if (m) completedMeta[m[1]] = v;
      }
      const ctxDone = collectingCtx();
      await processStripeEvent(
        {
          id: "evt_mixed_disc_done",
          type: "checkout.session.completed",
          data: {
            object: {
              id: "cs_mixed_disc_1",
              mode: "subscription",
              payment_status: "paid",
              amount_total: 4670,
              currency: "usd",
              subscription: "sub_mixed_disc_1",
              customer: "cus_mixed_disc_1",
              customer_details: { email: "disc@example.com", name: "Disc Buyer" },
              metadata: completedMeta
            }
          }
        },
        env,
        ctxDone
      );
      await ctxDone.settle();

      const committedPromos = await env.STATE_DB.prepare(
        "SELECT promo_id, state FROM promo_redemptions WHERE session_id = ? ORDER BY promo_id"
      )
        .bind("cs_mixed_disc_1")
        .all();
      assert.deepStrictEqual(
        (committedPromos.results || []).map((r) => [r.promo_id, r.state]),
        [
          ["promo_ALT5", "committed"],
          ["promo_SAVE10", "committed"]
        ],
        "checkout.session.completed commits stacked promo holds"
      );
      const gcAfterCommit = await giftCardLedger(env, gcCode).getBalance();
      assert.strictEqual(gcAfterCommit.balanceCents, 0, "gift card balance committed to 0");

      // 2. Single promo exceeding subtotal caps at $0.50 Stripe min charge, and checkout.session.expired releases all holds
      const res2 = await handleSubscribeCheckout(
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({
            items: [{ id: "sleep-salve", qty: 1, subscribe: true }],
            subscribeInterval: "every-30-days",
            discountCode: "BIG99"
          })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(res2.status, 200);
      assert.strictEqual(mintedCoupons.length, 2);
      assert.strictEqual(mintedCoupons[1].params.get("duration"), "once");
      // Sleep Salve ($18 = 1800c) + shipping ($10 = 1000c) = 2800c gross, promo BIG99 capped to merchandise 1800c
      // (or subtotal - 50c if no shipping). Here promo applies to merchandise (1800c), leaving $10 shipping >= 50c.
      assert.strictEqual(mintedCoupons[1].params.get("amount_off"), "1800");

      const s2 = capturedSessions[1];
      const expiredMeta = {};
      for (const [k, v] of s2.params.entries()) {
        const m = /^metadata\[(.+)\]$/.exec(k);
        if (m) expiredMeta[m[1]] = v;
      }
      const ctxExp = collectingCtx();
      await processStripeEvent(
        {
          id: "evt_mixed_disc_exp",
          type: "checkout.session.expired",
          data: {
            object: {
              id: "cs_mixed_disc_2",
              mode: "subscription",
              metadata: expiredMeta
            }
          }
        },
        env,
        ctxExp
      );
      await ctxExp.settle();

      const releasedPromo = await env.STATE_DB.prepare(
        "SELECT state FROM promo_redemptions WHERE session_id = ? AND promo_id = ?"
      )
        .bind("cs_mixed_disc_2", "promo_BIG99")
        .first();
      assert.strictEqual(
        releasedPromo?.state,
        "released",
        "checkout.session.expired releases D1 promo hold"
      );
      const salveAfterExp = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve")
        .first();
      assert.strictEqual(salveAfterExp.reserved, 0, "checkout.session.expired releases inventory");
      assert.ok(
        deletedCoupons.includes("coup_ephem_2"),
        "checkout.session.expired deletes ephemeral coupon"
      );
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
