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

  await test("checkout.session.completed single-item PDP subscription runs fulfillPaidSession, persists order, credits Alt-Points, and sends deduplicated SUB_WELCOME email", async () => {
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
    const resendPayloads = [];
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("api.resend.com/emails")) {
        const headers = (init && init.headers) || {};
        const idemKey =
          headers["Idempotency-Key"] ||
          headers["idempotency-key"] ||
          (typeof headers.get === "function" ? headers.get("Idempotency-Key") : "");
        resendPayloads.push({
          idempotencyKey: idemKey,
          body: JSON.parse(String((init && init.body) || "{}"))
        });
        return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
      }
      if (s.includes("/assets/data/content.json")) {
        return new Response(
          JSON.stringify({
            site: {
              enableOrderEmails: true,
              loyalty: {
                enabled: true,
                pointsPerDollar: 1,
                name: "Alt-Points",
                singular: "Alt-Point"
              }
            }
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };
    const subSessionEvent = {
      id: "evt_cs_sub_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_sub_live_1",
          mode: "subscription",
          status: "complete",
          payment_status: "paid",
          created: 1798761600,
          currency: "usd",
          amount_subtotal: 3600,
          amount_total: 3600,
          subscription: "sub_from_cs_1",
          customer: "cus_from_cs_1",
          customer_details: { email: "csbuyer@example.com", name: "Alex Rivera" },
          metadata: {
            yl_product_id: "sleep-salve",
            yl_product_name: "Sleep Salve",
            yl_variant_label: "4 oz",
            yl_interval_key: "every-30-days",
            yl_quantity: "2",
            yl_unit_amount_cents: "1800",
            yl_discount_percent: "10"
          }
        }
      }
    };
    try {
      const ctx = collectingCtx();
      const outcome = await processStripeEvent(subSessionEvent, env, ctx);
      await ctx.settle();

      assert.deepStrictEqual(outcome.subscription, { recorded: true });
      assert.strictEqual(outcome.loyalty && outcome.loyalty.points, 36);
      assert.strictEqual(outcome.orderHistory && outcome.orderHistory.recorded, true);
      assert.deepStrictEqual(outcome.subscriptionWelcome, {
        sent: true,
        sendId: "sub_from_cs_1"
      });

      const subRow = await env.STATE_DB.prepare(
        "SELECT subscription_id, customer_id, status, variant_label, quantity, unit_amount_cents FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_from_cs_1")
        .first();
      assert.deepStrictEqual(
        { ...subRow },
        {
          subscription_id: "sub_from_cs_1",
          customer_id: "cus_from_cs_1",
          status: "active",
          variant_label: "4 oz",
          quantity: 2,
          unit_amount_cents: 1800
        }
      );

      const orderRow = await env.STATE_DB.prepare(
        "SELECT session_id, amount_total, line_items_json FROM orders WHERE session_id = ?"
      )
        .bind("cs_sub_live_1")
        .first();
      assert.strictEqual(orderRow && orderRow.session_id, "cs_sub_live_1");
      assert.strictEqual(orderRow && orderRow.amount_total, 3600);
      const storedLines = JSON.parse((orderRow && orderRow.line_items_json) || "[]");
      assert.strictEqual(storedLines.length, 1);
      assert.strictEqual(storedLines[0].quantity, 2);

      const welcomeSends = resendPayloads.filter(
        (p) => p.idempotencyKey === "sub-welcome-sub_from_cs_1"
      );
      assert.strictEqual(
        welcomeSends.length,
        1,
        "SUB_WELCOME email sent once with idempotency key"
      );
      assert.strictEqual(welcomeSends[0].body.to, "csbuyer@example.com");
      assert.ok(welcomeSends[0].body.text.includes("Every 30 days"));
      assert.ok(welcomeSends[0].body.text.includes("10% off"));
      assert.ok(welcomeSends[0].body.text.includes("https://yallternativeliving.com/orders.html"));
      assert.ok(/renews automatically/i.test(welcomeSends[0].body.text));

      const emailRow = await env.STATE_DB.prepare(
        "SELECT send_key FROM order_emails WHERE send_key = ?"
      )
        .bind("sub-welcome:sub_from_cs_1")
        .first();
      assert.strictEqual(emailRow && emailRow.send_key, "sub-welcome:sub_from_cs_1");

      // Replay deduplicates SUB_WELCOME via order_emails
      const ctxRetry = collectingCtx();
      const retryOutcome = await processStripeEvent(subSessionEvent, env, ctxRetry);
      await ctxRetry.settle();
      assert.deepStrictEqual(retryOutcome.subscriptionWelcome, {
        sent: false,
        reason: "already-sent",
        sendId: "sub_from_cs_1"
      });
      const welcomeAfterRetry = resendPayloads.filter(
        (p) => p.idempotencyKey === "sub-welcome-sub_from_cs_1"
      );
      assert.strictEqual(welcomeAfterRetry.length, 1, "SUB_WELCOME is not re-sent on replay");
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
        "INSERT OR REPLACE INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
      )
        .bind("sleep-salve::2-oz", 0, 0, 0, Date.now())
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
        freeGift: {
          enabled: true,
          threshold: 60,
          name: "Free pocket salve",
          options: ["backroad-soak", "sleep-salve"]
        },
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
            freeGift: { id: "sleep-salve" },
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
      assert.strictEqual(s1.params.get("metadata[free_gift]"), "true");
      assert.strictEqual(
        s1.params.get("metadata[free_gift_id]"),
        "sleep-salve",
        "honors freeGift: { id } object selection instead of defaulting to first option"
      );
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

  await test("pause, resume, quantity, and order-now routes enforce auth, ownership, bounds, stock, Stripe payloads, D1 state, and webhook sync", async () => {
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

    const ownerEmail = "subctrl-owner@example.com";
    const otherEmail = "subctrl-other@example.com";
    const ownerHash = await hashEmail(ownerEmail);
    const tokOwner = await makeToken(ownerEmail);
    const tokOther = await makeToken(otherEmail);
    const startMs = Date.UTC(2027, 1, 14, 12, 0, 0);

    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_ctrl_active",
      customerId: "cus_ctrl_1",
      emailHash: ownerHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      quantity: 1,
      intervalKey: "every-30-days",
      unitAmountCents: 1800,
      currentPeriodEnd: startMs
    });
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_ctrl_paused",
      customerId: "cus_ctrl_1",
      emailHash: ownerHash,
      status: "paused",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      quantity: 1,
      intervalKey: "every-60-days",
      unitAmountCents: 1800,
      currentPeriodEnd: Date.UTC(2027, 2, 20, 12, 0, 0)
    });
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_ctrl_canceled",
      customerId: "cus_ctrl_1",
      emailHash: ownerHash,
      status: "canceled",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      quantity: 1,
      intervalKey: "every-30-days",
      unitAmountCents: 1800,
      currentPeriodEnd: startMs
    });

    await env.STATE_DB.prepare(
      "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("sleep-salve", 3, 0, 3, Date.now())
      .run();

    const stripePosts = [];
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      const method = (init && init.method) || "GET";
      if (s.includes("/v1/subscriptions/") && method === "GET") {
        return new Response(
          JSON.stringify({
            id: "sub_ctrl_active",
            status: "active",
            current_period_end: Math.floor(startMs / 1000),
            items: { data: [{ id: "si_ctrl_1", quantity: 1 }] }
          }),
          { status: 200 }
        );
      }
      if (s.includes("/v1/subscriptions/") && method === "POST") {
        const params = new URLSearchParams(String((init && init.body) || ""));
        stripePosts.push({ url: s, params });
        const resumesAt = Number(params.get("pause_collection[resumes_at]")) || null;
        const nextPeriodSec =
          params.get("billing_cycle_anchor") === "now"
            ? Math.floor(Date.UTC(2027, 2, 1, 12, 0, 0) / 1000)
            : Math.floor(Date.UTC(2027, 3, 1, 12, 0, 0) / 1000);
        return new Response(
          JSON.stringify({
            id: s.split("/").pop(),
            status: "active",
            current_period_end: nextPeriodSec,
            ...(resumesAt ? { pause_collection: { behavior: "void", resumes_at: resumesAt } } : {})
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };

    const postAction = (id, action, tok, body) =>
      worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/${id}/${action}`, {
          method: "POST",
          headers: {
            Origin: siteOrigin,
            "Content-Type": "application/json",
            ...(tok ? { Authorization: `Bearer ${tok}` } : {})
          },
          body: JSON.stringify(body || {})
        }),
        env,
        collectingCtx()
      );

    try {
      // Quantity bounds (400), ownership (404), stock conflict (409), happy path (200)
      for (const badQty of [0, 11, -1, 1.5, "2"]) {
        const r = await postAction("sub_ctrl_active", "quantity", tokOwner, { quantity: badQty });
        assert.strictEqual(r.status, 400, `quantity ${badQty} -> 400`);
      }
      assert.strictEqual(
        (await postAction("sub_ctrl_active", "quantity", tokOther, { quantity: 2 })).status,
        404
      );
      const qtyStock409 = await postAction("sub_ctrl_active", "quantity", tokOwner, {
        quantity: 4
      });
      assert.strictEqual(qtyStock409.status, 409, "quantity exceeding live stock -> 409");

      const qtyOk = await postAction("sub_ctrl_active", "quantity", tokOwner, { quantity: 2 });
      assert.strictEqual(qtyOk.status, 200);
      const qtyBody = await qtyOk.json();
      assert.strictEqual(qtyBody.subscription.quantity, 2);
      assert.strictEqual(qtyBody.subscription.customerId, undefined);
      assert.strictEqual(stripePosts[0].params.get("items[0][id]"), "si_ctrl_1");
      assert.strictEqual(stripePosts[0].params.get("items[0][quantity]"), "2");
      assert.strictEqual(stripePosts[0].params.get("proration_behavior"), "none");
      assert.strictEqual(stripePosts[0].params.get("metadata[yl_quantity]"), "2");
      const qtyRow = await env.STATE_DB.prepare(
        "SELECT quantity FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_ctrl_active")
        .first();
      assert.strictEqual(qtyRow.quantity, 2);

      // Order-now: stock 409 when stock < sub.quantity, happy path clears pause_collection + billing_cycle_anchor=now
      await env.STATE_DB.prepare("UPDATE inventory SET on_hand = 1 WHERE product_id = ?")
        .bind("sleep-salve")
        .run();
      assert.strictEqual(
        (await postAction("sub_ctrl_active", "order-now", tokOwner)).status,
        409,
        "order-now with insufficient live stock -> 409"
      );
      await env.STATE_DB.prepare("UPDATE inventory SET on_hand = 5 WHERE product_id = ?")
        .bind("sleep-salve")
        .run();
      const nowOk = await postAction("sub_ctrl_active", "order-now", tokOwner);
      assert.strictEqual(nowOk.status, 200);
      const nowBody = await nowOk.json();
      assert.strictEqual(nowBody.subscription.currentPeriodEnd, Date.UTC(2027, 2, 1, 12, 0, 0));
      assert.strictEqual(stripePosts[1].params.get("pause_collection"), "");
      assert.strictEqual(stripePosts[1].params.get("billing_cycle_anchor"), "now");
      assert.strictEqual(stripePosts[1].params.get("proration_behavior"), "none");

      // Pause: invalid months -> 400, unowned -> 404, non-active -> 409, happy path -> 200 + D1 paused
      for (const badM of [0, 4, 1.5, "2"]) {
        const r = await postAction("sub_ctrl_active", "pause", tokOwner, { months: badM });
        assert.strictEqual(r.status, 400, `pause months ${badM} -> 400`);
      }
      assert.strictEqual(
        (await postAction("sub_ctrl_active", "pause", tokOther, { months: 2 })).status,
        404
      );
      assert.strictEqual(
        (await postAction("sub_ctrl_paused", "pause", tokOwner, { months: 1 })).status,
        409
      );
      const pauseOk = await postAction("sub_ctrl_active", "pause", tokOwner, { months: 2 });
      assert.strictEqual(pauseOk.status, 200);
      const pauseBody = await pauseOk.json();
      assert.strictEqual(pauseBody.subscription.status, "paused");
      assert.strictEqual(stripePosts[2].params.get("pause_collection[behavior]"), "void");
      assert.ok(Number(stripePosts[2].params.get("pause_collection[resumes_at]")) > 0);
      assert.strictEqual(stripePosts[2].params.get("metadata[yl_paused]"), "1");
      const pausedRow = await env.STATE_DB.prepare(
        "SELECT status FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_ctrl_active")
        .first();
      assert.strictEqual(pausedRow.status, "paused");

      // Resume: canceled -> 409, unowned -> 404, paused -> 200 + D1 active
      assert.strictEqual(
        (await postAction("sub_ctrl_canceled", "resume", tokOwner)).status,
        409,
        "resume canceled subscription -> 409"
      );
      assert.strictEqual((await postAction("sub_ctrl_paused", "resume", tokOther)).status, 404);
      const resumeOk = await postAction("sub_ctrl_paused", "resume", tokOwner);
      assert.strictEqual(resumeOk.status, 200);
      const resumeBody = await resumeOk.json();
      assert.strictEqual(resumeBody.subscription.status, "active");
      assert.strictEqual(stripePosts[3].params.get("pause_collection"), "");
      assert.strictEqual(stripePosts[3].params.get("metadata[yl_paused]"), "");
      const resumedRow = await env.STATE_DB.prepare(
        "SELECT status FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_ctrl_paused")
        .first();
      assert.strictEqual(resumedRow.status, "active");
      assert.strictEqual(
        (await postAction("sub_ctrl_paused", "resume", tokOwner)).status,
        409,
        "resume already-active subscription -> 409"
      );

      // Webhook sync: explicit pause preserves paused, skip without yl_paused stays active, live item.quantity beats stale metadata
      const resumesSec = Math.floor(Date.UTC(2027, 5, 1, 12, 0, 0) / 1000);
      await processStripeEvent(
        {
          id: "evt_wh_pause_qty_1",
          type: "customer.subscription.updated",
          data: {
            object: {
              id: "sub_ctrl_active",
              customer: { id: "cus_ctrl_1", email: ownerEmail },
              status: "active",
              current_period_end: Math.floor(startMs / 1000),
              pause_collection: { behavior: "void", resumes_at: resumesSec },
              metadata: { yl_paused: "1", yl_quantity: "1" },
              items: { data: [{ id: "si_ctrl_1", quantity: 4 }] }
            }
          }
        },
        env,
        null
      );
      let whRow = await env.STATE_DB.prepare(
        "SELECT status, quantity FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_ctrl_active")
        .first();
      assert.strictEqual(whRow.status, "paused", "webhook preserves paused when yl_paused=1");
      assert.strictEqual(whRow.quantity, 4, "webhook reads live item.quantity ahead of stale md");

      await processStripeEvent(
        {
          id: "evt_wh_skip_distinguish_1",
          type: "customer.subscription.updated",
          data: {
            object: {
              id: "sub_ctrl_active",
              customer: { id: "cus_ctrl_1", email: ownerEmail },
              status: "active",
              current_period_end: Math.floor(startMs / 1000),
              pause_collection: { behavior: "void", resumes_at: resumesSec },
              metadata: { yl_quantity: "1" },
              items: { data: [{ id: "si_ctrl_1", quantity: 3 }] }
            }
          }
        },
        env,
        null
      );
      whRow = await env.STATE_DB.prepare(
        "SELECT status, quantity FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_ctrl_active")
        .first();
      assert.strictEqual(
        whRow.status,
        "active",
        "webhook distinguishes one-cycle skip (no yl_paused) from explicit pause"
      );
      assert.strictEqual(whRow.quantity, 3);
    } finally {
      global.fetch = prev;
    }
  });

  await test("multi-item quantity guard, single-item yl_subscribe_items sync, and variant/multi-item stock blocks on quantity and order-now", async () => {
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
    const ownerEmail = "multi-variant-owner@example.com";
    const ownerHash = await hashEmail(ownerEmail);
    const tokOwner = (
      await signToken(secret, {
        purpose: ORDERS_SESSION_PURPOSE,
        subject: await sealSubject(secret, ownerHash),
        scope: await sealText(secret, ownerEmail, ORDERS_SESSION_EMAIL_DOMAIN),
        ttlSeconds: 3600
      })
    ).token;
    const startMs = Date.UTC(2027, 1, 14, 12, 0, 0);

    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_multi_items",
      customerId: "cus_mv_1",
      emailHash: ownerHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve + 1 more",
      variantLabel: "2 oz",
      quantity: 2,
      intervalKey: "every-30-days",
      unitAmountCents: 3600,
      currentPeriodEnd: startMs
    });
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_multi_meta",
      customerId: "cus_mv_1",
      emailHash: ownerHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve + 1 more",
      quantity: 2,
      intervalKey: "every-30-days",
      unitAmountCents: 3600,
      currentPeriodEnd: startMs
    });
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_variant_single",
      customerId: "cus_mv_1",
      emailHash: ownerHash,
      status: "active",
      productId: "tallow-balm",
      productName: "Tallow Balm",
      variantLabel: "2 oz",
      quantity: 1,
      intervalKey: "every-30-days",
      unitAmountCents: 2200,
      currentPeriodEnd: startMs
    });

    const now = Date.now();
    await env.STATE_DB.prepare(
      "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("sleep-salve", 5, 0, 5, now)
      .run();
    await env.STATE_DB.prepare(
      "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("tallow-balm::1-oz", 5, 0, 5, now)
      .run();
    await env.STATE_DB.prepare(
      "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("tallow-balm::2-oz", 1, 0, 1, now)
      .run();

    const catalog = {
      products: [
        { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 20, stock: 5 },
        {
          id: "tallow-balm",
          name: "Tallow Balm",
          category: "salves",
          price: 24,
          variants: {
            label: "Size",
            options: [
              { label: "1 oz", stock: 5 },
              { label: "2 oz", stock: 1, priceDelta: 4 }
            ]
          }
        }
      ],
      bundles: []
    };

    const liveSubs = {
      sub_multi_items: {
        id: "sub_multi_items",
        status: "active",
        current_period_end: Math.floor(startMs / 1000),
        metadata: {
          yl_subscribe_items: JSON.stringify([
            { id: "sleep-salve", q: 1 },
            { id: "tallow-balm", q: 2, v: "2 oz" }
          ])
        },
        items: {
          data: [
            { id: "si_m_1", quantity: 1 },
            { id: "si_m_2", quantity: 2 }
          ]
        }
      },
      sub_multi_meta: {
        id: "sub_multi_meta",
        status: "active",
        current_period_end: Math.floor(startMs / 1000),
        metadata: {
          yl_subscribe_items: JSON.stringify([
            { id: "sleep-salve", q: 1 },
            { id: "tallow-balm", q: 1, v: "1 oz" }
          ])
        },
        items: { data: [{ id: "si_mm_1", quantity: 2 }] }
      },
      sub_variant_single: {
        id: "sub_variant_single",
        status: "active",
        current_period_end: Math.floor(startMs / 1000),
        metadata: {
          yl_variant_label: "2 oz",
          yl_subscribe_items: JSON.stringify([{ id: "tallow-balm", q: 1, v: "2 oz" }])
        },
        items: { data: [{ id: "si_vs_1", quantity: 1 }] }
      }
    };

    const stripePosts = [];
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      const method = (init && init.method) || "GET";
      if (s.includes("/assets/data/products.json")) {
        return new Response(JSON.stringify(catalog), { status: 200 });
      }
      if (s.includes("/assets/data/events.json")) {
        return new Response(JSON.stringify({ upcoming: [], workshops: [], past: [] }), {
          status: 200
        });
      }
      if (s.includes("/v1/subscriptions/") && method === "GET") {
        const id = decodeURIComponent(s.split("/v1/subscriptions/")[1].split("?")[0]);
        const found = liveSubs[id];
        return found
          ? new Response(JSON.stringify(found), { status: 200 })
          : new Response("not found", { status: 404 });
      }
      if (s.includes("/v1/subscriptions/") && method === "POST") {
        const id = decodeURIComponent(s.split("/v1/subscriptions/")[1].split("?")[0]);
        const params = new URLSearchParams(String((init && init.body) || ""));
        stripePosts.push({ id, params });
        return new Response(
          JSON.stringify({
            id,
            status: "active",
            current_period_end: Math.floor(Date.UTC(2027, 2, 1, 12, 0, 0) / 1000)
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };

    const postAction = (id, action, body) =>
      worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/${id}/${action}`, {
          method: "POST",
          headers: {
            Origin: siteOrigin,
            "Content-Type": "application/json",
            Authorization: `Bearer ${tokOwner}`
          },
          body: JSON.stringify(body || {})
        }),
        env,
        collectingCtx()
      );

    try {
      // 1. Multi-item Stripe subscription (items.data.length > 1) -> 409, no Stripe POST, no D1 write
      const multiItemsRes = await postAction("sub_multi_items", "quantity", { quantity: 3 });
      assert.strictEqual(multiItemsRes.status, 409, "multi-item Stripe plan quantity -> 409");
      const multiItemsBody = await multiItemsRes.json();
      assert.ok(
        /billing portal/i.test(multiItemsBody.error),
        "409 message directs subscriber to billing portal"
      );
      assert.strictEqual(stripePosts.length, 0, "no Stripe POST sent for multi-item quantity");
      const multiItemsRow = await env.STATE_DB.prepare(
        "SELECT quantity FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_multi_items")
        .first();
      assert.strictEqual(multiItemsRow.quantity, 2, "D1 quantity unchanged for multi-item plan");

      // 2. Multi-entry yl_subscribe_items metadata -> 409, no Stripe POST, no D1 write
      const multiMetaRes = await postAction("sub_multi_meta", "quantity", { quantity: 3 });
      assert.strictEqual(multiMetaRes.status, 409, "multi-entry yl_subscribe_items -> 409");
      assert.strictEqual(stripePosts.length, 0, "no Stripe POST sent for multi-entry metadata");

      // 3. Variant-counted stock blocks quantity edit when productId::optionKey lacks stock
      const varQty409 = await postAction("sub_variant_single", "quantity", { quantity: 2 });
      assert.strictEqual(varQty409.status, 409, "variant-counted quantity exceeding stock -> 409");
      const varQty409Body = await varQty409.json();
      assert.strictEqual(varQty409Body.errorCode, "sold_out");
      assert.strictEqual(stripePosts.length, 0, "no Stripe POST on variant stock block");

      // 4. Variant-counted stock blocks order-now when productId::optionKey is 0
      await env.STATE_DB.prepare("UPDATE inventory SET on_hand = 0 WHERE product_id = ?")
        .bind("tallow-balm::2-oz")
        .run();
      const varNow409 = await postAction("sub_variant_single", "order-now");
      assert.strictEqual(varNow409.status, 409, "variant-counted order-now with 0 stock -> 409");
      const varNow409Body = await varNow409.json();
      assert.strictEqual(varNow409Body.errorCode, "sold_out");
      assert.strictEqual(stripePosts.length, 0, "no Stripe POST on variant order-now block");

      // 5. Multi-item order-now blocks when secondary item in yl_subscribe_items lacks stock
      await env.STATE_DB.prepare("UPDATE inventory SET on_hand = 1 WHERE product_id = ?")
        .bind("tallow-balm::2-oz")
        .run();
      const multiNow409 = await postAction("sub_multi_items", "order-now");
      assert.strictEqual(
        multiNow409.status,
        409,
        "multi-item order-now blocked when secondary variant lacks stock"
      );
      const multiNow409Body = await multiNow409.json();
      assert.strictEqual(multiNow409Body.errorCode, "sold_out");
      assert.strictEqual(stripePosts.length, 0, "no Stripe POST on multi-item order-now block");

      // 6. Raising tallow-balm::2-oz stock allows single-item quantity (syncing yl_subscribe_items) and multi-item order-now
      await env.STATE_DB.prepare("UPDATE inventory SET on_hand = 3 WHERE product_id = ?")
        .bind("tallow-balm::2-oz")
        .run();
      const varQtyOk = await postAction("sub_variant_single", "quantity", { quantity: 2 });
      assert.strictEqual(varQtyOk.status, 200, "variant-counted quantity succeeds with stock");
      assert.strictEqual(stripePosts.length, 1);
      assert.strictEqual(stripePosts[0].params.get("items[0][quantity]"), "2");
      assert.strictEqual(stripePosts[0].params.get("metadata[yl_quantity]"), "2");
      assert.strictEqual(
        stripePosts[0].params.get("metadata[yl_subscribe_items]"),
        JSON.stringify([{ id: "tallow-balm", q: 2, v: "2 oz" }]),
        "single-entry metadata[yl_subscribe_items] stays synced with updated quantity"
      );
      const varRow = await env.STATE_DB.prepare(
        "SELECT quantity FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_variant_single")
        .first();
      assert.strictEqual(varRow.quantity, 2);

      const multiNowOk = await postAction("sub_multi_items", "order-now");
      assert.strictEqual(multiNowOk.status, 200, "multi-item order-now succeeds when all in stock");
      assert.strictEqual(stripePosts.length, 2);
      assert.strictEqual(stripePosts[1].params.get("billing_cycle_anchor"), "now");
    } finally {
      global.fetch = prev;
    }
  });

  await test("multi-item Day-0 welcome emails omit trailing variant and quantity suffixes while single-item preserves them", async () => {
    resetSchemaMemo();
    const { sendSubscriptionWelcomeEmail } =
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
        return new Response(JSON.stringify({ id: `re_wel_${sentEmails.length}` }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    try {
      // 1. Multi-item summary ("Sleep Salve + 1 more") with yl_variant_label + yl_quantity
      const multiSummaryRes = await sendSubscriptionWelcomeEmail(
        {
          id: "cs_wel_multi_1",
          subscription: "sub_wel_multi_1",
          customer_details: { email: "welcome-multi@example.com" },
          metadata: {
            yl_product_id: "sleep-salve",
            yl_product_name: "Sleep Salve + 1 more",
            yl_variant_label: "2 oz",
            yl_quantity: "2",
            yl_interval_key: "every-30-days",
            yl_discount_percent: "10"
          }
        },
        env
      );
      assert.strictEqual(multiSummaryRes.sent, true);
      const multiSummaryMail = sentEmails.at(-1);
      assert.ok(
        multiSummaryMail.text.includes("Plan: Sleep Salve + 1 more\n"),
        "multi-item welcome email text omits variant and qty suffixes"
      );
      assert.ok(
        !multiSummaryMail.text.includes("(2 oz)") && !multiSummaryMail.html.includes("(2 oz)"),
        "multi-item welcome email omits trailing variant suffix"
      );
      assert.ok(
        !multiSummaryMail.text.includes("× 2") && !multiSummaryMail.html.includes("× 2"),
        "multi-item welcome email omits trailing quantity suffix"
      );

      // 2. Multi-item via yl_subscribe_items metadata even without "+ N more" in yl_product_name
      const multiItemsRes = await sendSubscriptionWelcomeEmail(
        {
          id: "cs_wel_multi_2",
          subscription: "sub_wel_multi_2",
          customer_details: { email: "welcome-multi2@example.com" },
          metadata: {
            yl_product_id: "sleep-salve",
            yl_product_name: "Sleep Salve",
            yl_variant_label: "2 oz",
            yl_quantity: "2",
            yl_interval_key: "every-60-days",
            yl_discount_percent: "10",
            yl_subscribe_items: JSON.stringify([
              { id: "sleep-salve", q: 1, v: "2 oz" },
              { id: "epsom-soak", q: 1 }
            ])
          }
        },
        env
      );
      assert.strictEqual(multiItemsRes.sent, true);
      const multiItemsMail = sentEmails.at(-1);
      assert.ok(
        multiItemsMail.text.includes("Plan: Sleep Salve\n"),
        "multi-item welcome email guarded by yl_subscribe_items omits variant and qty suffixes"
      );
      assert.ok(
        !multiItemsMail.html.includes("(2 oz)") && !multiItemsMail.html.includes("× 2"),
        "multi-item yl_subscribe_items welcome email HTML omits suffixes"
      );

      // 3. Single-item welcome email preserves variant and quantity suffixes
      const singleRes = await sendSubscriptionWelcomeEmail(
        {
          id: "cs_wel_single_1",
          subscription: "sub_wel_single_1",
          customer_details: { email: "welcome-single@example.com" },
          metadata: {
            yl_product_id: "sleep-salve",
            yl_product_name: "Sleep Salve",
            yl_variant_label: "2 oz",
            yl_quantity: "2",
            yl_interval_key: "every-30-days",
            yl_discount_percent: "10",
            yl_subscribe_items: JSON.stringify([{ id: "sleep-salve", q: 2, v: "2 oz" }])
          }
        },
        env
      );
      assert.strictEqual(singleRes.sent, true);
      const singleMail = sentEmails.at(-1);
      assert.ok(
        singleMail.text.includes("Plan: Sleep Salve (2 oz) × 2\n"),
        "single-item welcome email preserves variant and qty suffixes"
      );
    } finally {
      global.fetch = prev;
    }
  });

  await test("POST /api/order-summary returns zero-PII subscription metadata for paid sessions and 404 for unpaid/abandoned sessions", async () => {
    const { handleOrderSummary } = await import("../workers/routes/order-summary.js");
    const env = await makeWorkerEnv(
      {},
      { STRIPE_SECRET_KEY: "sk_test_123", SITE_ORIGIN: "https://yallternativeliving.com" }
    );
    const nextIp = createIpGenerator("198.51.100");
    const prev = global.fetch;
    let mockSession = null;
    global.fetch = async () =>
      new Response(JSON.stringify(mockSession), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    try {
      // 1. Paid, complete subscription session returns safe cadence metadata with zero PII
      mockSession = {
        id: "cs_test_subSummaryPaid01",
        mode: "subscription",
        status: "complete",
        payment_status: "paid",
        created: 1798761600,
        currency: "usd",
        amount_subtotal: 2800,
        amount_total: 2380,
        customer: "cus_secret_pii_1",
        subscription: "sub_secret_pii_1",
        customer_details: {
          email: "private-buyer@example.com",
          name: "Private Buyer",
          address: { line1: "123 Secret St", city: "Landrum", state: "SC", postal_code: "29356" }
        },
        metadata: {
          yl_interval_key: "every-60-days",
          yl_discount_percent: "15",
          yl_product_id: "sleep-salve",
          yl_product_name: "Sleep Salve"
        }
      };
      const paidRes = await handleOrderSummary(
        new Request("https://yallternativeliving.com/api/order-summary", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({ sessionId: "cs_test_subSummaryPaid01" })
        }),
        env,
        "https://yallternativeliving.com"
      );
      assert.strictEqual(paidRes.status, 200);
      const paidData = await paidRes.json();
      assert.strictEqual(paidData.found, true);
      assert.strictEqual(paidData.isSubscription, true);
      assert.strictEqual(paidData.intervalKey, "every-60-days");
      assert.strictEqual(paidData.cadenceLabel, "Every 60 days");
      assert.strictEqual(paidData.discountPercent, 15);
      assert.strictEqual(paidData.managePath, "/orders.html");
      assert.ok(
        typeof paidData.nextRenewalAt === "string" &&
          paidData.nextRenewalAt.startsWith("2027-03-01"),
        `expected nextRenewalAt in March 2027, got ${paidData.nextRenewalAt}`
      );
      const serialized = JSON.stringify(paidData);
      for (const forbidden of [
        "private-buyer@example.com",
        "Private Buyer",
        "123 Secret St",
        "cus_secret_pii_1",
        "sub_secret_pii_1",
        "Sleep Salve"
      ]) {
        assert.ok(!serialized.includes(forbidden), `response must not leak PII: ${forbidden}`);
      }

      // 2. Unpaid / abandoned subscription session returns 404
      mockSession = {
        id: "cs_test_subSummaryOpen01",
        mode: "subscription",
        status: "open",
        payment_status: "unpaid",
        created: 1798761600,
        currency: "usd",
        amount_total: 2380
      };
      const openRes = await handleOrderSummary(
        new Request("https://yallternativeliving.com/api/order-summary", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({ sessionId: "cs_test_subSummaryOpen01" })
        }),
        env,
        "https://yallternativeliving.com"
      );
      assert.strictEqual(openRes.status, 404);
      const openData = await openRes.json();
      assert.deepStrictEqual(openData, { found: false, error: "not_found" });
    } finally {
      global.fetch = prev;
    }
  });

  await test("mixed-cart subscribe checkout covers $0.50 clamp with free shipping and freeGift opt-out", async () => {
    resetSchemaMemo();
    const nextIp = createIpGenerator("198.51.100", { start: 235 });
    const catalog = {
      shop: {
        freeShippingThreshold: 75,
        shippingCost: 10,
        enablePromoCodes: true,
        freeGift: {
          enabled: true,
          threshold: 60,
          name: "Free pocket salve",
          options: ["backroad-soak", "sleep-salve"]
        }
      },
      products: [
        { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 20, stock: 10 },
        { id: "backroad-soak", name: "Backroad Soak", category: "soaks", price: 60, stock: 10 }
      ],
      bundles: []
    };

    const promoMap = {
      NEARFULL: {
        id: "promo_NEARFULL",
        code: "NEARFULL",
        active: true,
        coupon: {
          id: "coup_NEARFULL",
          valid: true,
          amount_off: 7775,
          currency: "usd",
          duration: "once"
        },
        restrictions: {},
        metadata: {}
      }
    };

    const mintedCoupons = [];
    const capturedSessions = [];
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
        const code = String(new URL(s).searchParams.get("code") || "").toUpperCase();
        const found = promoMap[code];
        return new Response(JSON.stringify({ data: found ? [found] : [] }), { status: 200 });
      }
      if (s.includes("api.stripe.com/v1/coupons") && method === "POST") {
        const id = `coup_clamp_${mintedCoupons.length + 1}`;
        mintedCoupons.push({ id, params: new URLSearchParams(String(init.body || "")) });
        return new Response(JSON.stringify({ id }), { status: 200 });
      }
      if (s.includes("api.stripe.com/v1/checkout/sessions") && method === "POST") {
        const id = `cs_clamp_${capturedSessions.length + 1}`;
        capturedSessions.push({ id, params: new URLSearchParams(String(init.body || "")) });
        return new Response(
          JSON.stringify({ id, url: `https://checkout.stripe.com/c/pay/${id}` }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    try {
      const env = await makeWorkerEnv(
        {},
        { STRIPE_SECRET_KEY: "sk_test_clamp", SITE_ORIGIN: "https://yallternativeliving.com" }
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

      // physicalSubtotalCents = 1800 + 6000 = 7800c >= 7500c freeShippingThreshold -> shippingCents = 0.
      // NEARFULL = 7775c -> dueBeforeCap = 25c (in 1..49c) -> foldedDiscountCents clamped to 7750c (leaving 50c due).
      // Also passes freeGift: { optOut: true } to verify opt-out metadata and omission of free-gift line item.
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
            discountCode: "NEARFULL",
            freeGift: { optOut: true }
          })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(res.status, 200);
      assert.strictEqual(mintedCoupons.length, 1);
      assert.strictEqual(
        mintedCoupons[0].params.get("amount_off"),
        "7750",
        "clamps foldedDiscountCents to leave $0.50 Stripe minimum charge when shippingCents === 0"
      );

      const s1 = capturedSessions[0];
      assert.strictEqual(s1.params.get("metadata[promo_discount_cents]"), "7750");
      assert.strictEqual(
        s1.params.get("metadata[free_gift]"),
        "declined",
        "records declined metadata for freeGift: { optOut: true }"
      );
      assert.strictEqual(s1.params.get("metadata[free_gift_id]"), null);
      for (let i = 0; i < 6; i++) {
        const kind = s1.params.get(`line_items[${i}][price_data][product_data][metadata][yl_kind]`);
        assert.notStrictEqual(kind, "free-gift", "omits free-gift line item on opt-out");
        assert.notStrictEqual(
          kind,
          "shipping",
          "omits shipping line item when free shipping applies"
        );
      }
    } finally {
      global.fetch = prev;
    }
  });

  await test("mixed-cart subscribe checkout handles missing coupon id and deletes ephemeral coupon on 502 or pre-session throw", async () => {
    resetSchemaMemo();
    const nextIp = createIpGenerator("198.51.100", { start: 240 });
    const catalog = {
      shop: { freeShippingThreshold: 75, shippingCost: 10, enablePromoCodes: true },
      products: [
        { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 20, stock: 10 }
      ],
      bundles: []
    };
    const promo = {
      id: "promo_SAVE5",
      code: "SAVE5",
      active: true,
      coupon: {
        id: "coup_SAVE5",
        valid: true,
        amount_off: 500,
        currency: "usd",
        duration: "once"
      },
      restrictions: {},
      metadata: {}
    };

    let scenario = "missing_coupon_id";
    let couponSeq = 0;
    const deletedCoupons = [];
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
        return new Response(JSON.stringify({ data: [promo] }), { status: 200 });
      }
      if (s.includes("api.stripe.com/v1/coupons") && method === "POST") {
        if (scenario === "missing_coupon_id") {
          return new Response(JSON.stringify({}), { status: 200 });
        }
        couponSeq++;
        return new Response(JSON.stringify({ id: `coup_err_${couponSeq}` }), { status: 200 });
      }
      if (s.includes("api.stripe.com/v1/coupons/") && method === "DELETE") {
        deletedCoupons.push(s.split("/v1/coupons/")[1]);
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      }
      if (s.includes("api.stripe.com/v1/checkout/sessions") && method === "POST") {
        if (scenario === "missing_url_502") {
          return new Response(JSON.stringify({ id: "cs_no_url_1" }), { status: 200 });
        }
        if (scenario === "session_throw") {
          throw new Error("stripe_network_timeout");
        }
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    try {
      const env = await makeWorkerEnv(
        {},
        { STRIPE_SECRET_KEY: "sk_test_err", SITE_ORIGIN: "https://yallternativeliving.com" }
      );
      await env.STATE_DB.prepare(
        "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
      )
        .bind("sleep-salve", 10, 0, 10, Date.now())
        .run();

      const makeReq = () =>
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({
            items: [{ id: "sleep-salve", qty: 1, subscribe: true }],
            subscribeInterval: "every-30-days",
            discountCode: "SAVE5"
          })
        });

      // 1. Missing coupon id from createEphemeralCheckoutCoupon
      await assert.rejects(
        () => handleSubscribeCheckout(makeReq(), env, "https://yallternativeliving.com", null),
        /Stripe refused the subscription first-order discount coupon/
      );

      // 2. 502 missing session.url deletes appliedGiftCardCouponId
      scenario = "missing_url_502";
      const res502 = await handleSubscribeCheckout(
        makeReq(),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(res502.status, 502);
      assert.deepStrictEqual(
        deletedCoupons,
        ["coup_err_1"],
        "deletes ephemeral coupon when Stripe returns session without url"
      );

      // 3. Pre-session throw in catch deletes appliedGiftCardCouponId
      scenario = "session_throw";
      const throwingOriginEnv = {
        ...env,
        get SITE_ORIGIN() {
          if (couponSeq >= 2) {
            throw new Error("pre_session_origin_boom");
          }
          return "https://yallternativeliving.com";
        }
      };
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            makeReq(),
            throwingOriginEnv,
            "https://yallternativeliving.com",
            null
          ),
        /pre_session_origin_boom/
      );
      assert.deepStrictEqual(
        deletedCoupons,
        ["coup_err_1", "coup_err_2"],
        "deletes ephemeral coupon in catch before sessionCreated becomes true"
      );
    } finally {
      global.fetch = prev;
    }
  });

  await test("mixed-cart subscribe checkout executes end-to-end 400 promo exhaustion, 503 D1 failure, and 409 gift-card conflict rollbacks", async () => {
    resetSchemaMemo();
    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    const nextIp = createIpGenerator("198.51.100", { start: 245 });
    const catalog = {
      shop: { freeShippingThreshold: 75, shippingCost: 10, enablePromoCodes: true },
      products: [
        { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 20, stock: 10 }
      ],
      bundles: []
    };
    const promoMap = {
      RACE1: {
        id: "promo_RACE1",
        code: "RACE1",
        active: true,
        max_redemptions: 1,
        times_redeemed: 0,
        coupon: {
          id: "coup_RACE1",
          valid: true,
          amount_off: 400,
          currency: "usd",
          duration: "once"
        },
        restrictions: {},
        metadata: {}
      },
      OPEN5: {
        id: "promo_OPEN5",
        code: "OPEN5",
        active: true,
        coupon: {
          id: "coup_OPEN5",
          valid: true,
          amount_off: 500,
          currency: "usd",
          duration: "once"
        },
        restrictions: {},
        metadata: {}
      }
    };

    const env = await makeWorkerEnv(
      {},
      { STRIPE_SECRET_KEY: "sk_test_rb", SITE_ORIGIN: "https://yallternativeliving.com" }
    );
    await env.STATE_DB.prepare(
      "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("sleep-salve", 10, 0, 10, Date.now())
      .run();

    const gc1 = "YALL-3333-4444-5555";
    const gc2 = "YALL-6666-7777-8888";
    await giftCardLedger(env, gc1).issue({ code: gc1, initialCents: 600, source: "test" });
    await giftCardLedger(env, gc2).issue({ code: gc2, initialCents: 600, source: "test" });

    let onSessionCreate = null;
    let couponSeq = 0;
    let sessionSeq = 0;
    const deletedCoupons = [];
    const expiredSessions = [];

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
        const code = String(new URL(s).searchParams.get("code") || "").toUpperCase();
        const found = promoMap[code];
        return new Response(JSON.stringify({ data: found ? [found] : [] }), { status: 200 });
      }
      if (s.includes("api.stripe.com/v1/coupons") && method === "POST") {
        couponSeq++;
        return new Response(JSON.stringify({ id: `coup_rb_${couponSeq}` }), { status: 200 });
      }
      if (s.includes("api.stripe.com/v1/coupons/") && method === "DELETE") {
        deletedCoupons.push(s.split("/v1/coupons/")[1]);
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      }
      if (s.includes("api.stripe.com/v1/checkout/sessions/") && s.endsWith("/expire")) {
        expiredSessions.push(s.split("/v1/checkout/sessions/")[1].replace(/\/expire$/, ""));
        return new Response(JSON.stringify({ status: "expired" }), { status: 200 });
      }
      if (s.includes("api.stripe.com/v1/checkout/sessions") && method === "POST") {
        sessionSeq++;
        const id = `cs_rb_${sessionSeq}`;
        if (typeof onSessionCreate === "function") await onSessionCreate(id);
        return new Response(
          JSON.stringify({ id, url: `https://checkout.stripe.com/c/pay/${id}` }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    try {
      // 1. 400 D1 promo exhaustion race during reserveCheckoutHoldsAndPromos
      onSessionCreate = async () => {
        const now = Date.now();
        await env.STATE_DB.prepare(
          "INSERT INTO promo_redemptions (session_id, promo_id, coupon_id, code, state, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)"
        )
          .bind("cs_competing_race", "promo_RACE1", "coup_RACE1", "RACE1", now, now)
          .run();
      };
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
              body: JSON.stringify({
                items: [{ id: "sleep-salve", qty: 1, subscribe: true }],
                subscribeInterval: "every-30-days",
                discountCode: "RACE1"
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 400 && err.details?.promo?.reason === "expired"
      );
      assert.deepStrictEqual(deletedCoupons, ["coup_rb_1"]);
      assert.deepStrictEqual(expiredSessions, ["cs_rb_1"]);
      const invAfter400 = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve")
        .first();
      assert.strictEqual(invAfter400.reserved, 0, "releases inventory on 400 promo exhaustion");

      // Clear competing hold so RACE1 passes evaluateCheckoutPromo again for the 503 test
      await env.STATE_DB.prepare("DELETE FROM promo_redemptions WHERE session_id = ?")
        .bind("cs_competing_race")
        .run();

      // 2. 503 D1 failure on capped promo reservation
      onSessionCreate = null;
      const realPrepare = env.STATE_DB.prepare.bind(env.STATE_DB);
      const failingDb = Object.create(env.STATE_DB);
      failingDb.prepare = (sql) => {
        if (String(sql).includes("INSERT INTO promo_redemptions")) {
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
        return realPrepare(sql);
      };
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
              body: JSON.stringify({
                items: [{ id: "sleep-salve", qty: 1, subscribe: true }],
                subscribeInterval: "every-30-days",
                discountCode: "RACE1"
              })
            }),
            { ...env, STATE_DB: failingDb },
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 503 && err.details?.promo?.reason === "unavailable"
      );
      assert.deepStrictEqual(deletedCoupons, ["coup_rb_1", "coup_rb_2"]);
      assert.deepStrictEqual(expiredSessions, ["cs_rb_1", "cs_rb_2"]);
      const invAfter503 = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve")
        .first();
      assert.strictEqual(invAfter503.reserved, 0, "releases inventory on 503 D1 error");

      // 3. 409 gift-card LedgerError conflict race: drain gc2 after evaluateCheckoutGiftCards
      onSessionCreate = async () => {
        await giftCardLedger(env, gc2).reserve({ sessionId: "cs_other_drain", cents: 500 });
      };
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
              body: JSON.stringify({
                items: [{ id: "sleep-salve", qty: 1, subscribe: true }],
                subscribeInterval: "every-30-days",
                discountCode: "OPEN5",
                giftCardCodes: [gc1, gc2]
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) =>
          err.status === 409 &&
          err.details?.errorCode === "gift_card_conflict" &&
          err.details?.giftCardCode === gc2
      );
      assert.deepStrictEqual(deletedCoupons, ["coup_rb_1", "coup_rb_2", "coup_rb_3"]);
      assert.deepStrictEqual(expiredSessions, ["cs_rb_1", "cs_rb_2", "cs_rb_3"]);
      const gc1After409 = await giftCardLedger(env, gc1).getBalance();
      assert.strictEqual(gc1After409.balanceCents, 600, "releases gc1 hold on gc2 409 conflict");
      const promoAfter409 = await env.STATE_DB.prepare(
        "SELECT state FROM promo_redemptions WHERE session_id = ?"
      )
        .bind("cs_rb_3")
        .first();
      assert.strictEqual(promoAfter409.state, "released", "releases D1 promo hold on 409 conflict");
      const invAfter409 = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve")
        .first();
      assert.strictEqual(invAfter409.reserved, 0, "releases inventory on 409 conflict");
    } finally {
      global.fetch = prev;
    }
  });

  await test("mixed-cart subscribe checkout signs reclaimToken, reclaims prior sessions, and labels partial and full gift-card shipping", async () => {
    resetSchemaMemo();
    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    const { verifyReclaimToken } = await import("../workers/routes/checkout-discounts.js");
    const nextIp = createIpGenerator("198.51.100", { start: 250 });
    const catalog = {
      shop: { freeShippingThreshold: 75, shippingCost: 10, enablePromoCodes: true },
      products: [
        { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 20, stock: 10 }
      ],
      bundles: []
    };

    const mintedCoupons = [];
    const deletedCoupons = [];
    const expiredSessions = [];
    const capturedSessions = [];
    const stripeSessions = {};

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
      if (s.includes("api.stripe.com/v1/coupons") && method === "POST") {
        const id = `coup_ship_${mintedCoupons.length + 1}`;
        mintedCoupons.push({ id, params: new URLSearchParams(String(init.body || "")) });
        return new Response(JSON.stringify({ id }), { status: 200 });
      }
      if (s.includes("api.stripe.com/v1/coupons/") && method === "DELETE") {
        deletedCoupons.push(s.split("/v1/coupons/")[1]);
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      }
      if (s.includes("api.stripe.com/v1/checkout/sessions/") && method === "GET") {
        const id = decodeURIComponent(s.split("/v1/checkout/sessions/")[1]);
        return new Response(JSON.stringify(stripeSessions[id] || {}), { status: 200 });
      }
      if (s.includes("api.stripe.com/v1/checkout/sessions/") && s.endsWith("/expire")) {
        const id = decodeURIComponent(
          s.split("/v1/checkout/sessions/")[1].replace(/\/expire$/, "")
        );
        expiredSessions.push(id);
        if (stripeSessions[id]) stripeSessions[id].status = "expired";
        return new Response(JSON.stringify({ id, status: "expired" }), { status: 200 });
      }
      if (s.includes("api.stripe.com/v1/checkout/sessions") && method === "POST") {
        const id = `cs_ship_${capturedSessions.length + 1}`;
        const params = new URLSearchParams(String(init.body || ""));
        capturedSessions.push({ id, params });
        const meta = {};
        for (const [k, v] of params.entries()) {
          const m = /^metadata\[(.+)\]$/.exec(k);
          if (m) meta[m[1]] = v;
        }
        stripeSessions[id] = { id, status: "open", payment_status: "unpaid", metadata: meta };
        return new Response(
          JSON.stringify({ id, url: `https://checkout.stripe.com/c/pay/${id}` }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    try {
      const env = await makeWorkerEnv(
        {},
        {
          STRIPE_SECRET_KEY: "sk_test_ship",
          STRIPE_WEBHOOK_SECRET: "whsec_test_ship_0123456789",
          SITE_ORIGIN: "https://yallternativeliving.com"
        }
      );
      await env.STATE_DB.prepare(
        "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
      )
        .bind("sleep-salve", 10, 0, 10, Date.now())
        .run();

      const gcPartial = "YALL-7777-8888-9999";
      const gcFull = "YALL-1212-3434-5656";
      await giftCardLedger(env, gcPartial).issue({
        code: gcPartial,
        initialCents: 2200,
        source: "test"
      });
      await giftCardLedger(env, gcFull).issue({ code: gcFull, initialCents: 3500, source: "test" });

      // 1. Partial gift-card shipping coverage: $18 salve + $10 shipping = $28; $22 gift card ->
      //    $18 goods + $4 shipping covered -> shipping line is $6 ("partially covered by gift card")
      const resPartial = await handleSubscribeCheckout(
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({
            items: [{ id: "sleep-salve", qty: 1, subscribe: true }],
            subscribeInterval: "every-30-days",
            giftCardCodes: [gcPartial]
          })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(resPartial.status, 200);
      const data1 = await resPartial.json();
      assert.strictEqual(data1.sessionId, "cs_ship_1");
      assert.match(data1.reclaimToken, /^[0-9a-f]{64}$/, "returns signed 64-char reclaimToken");
      assert.strictEqual(
        await verifyReclaimToken(env, data1.sessionId, data1.reclaimToken),
        true,
        "reclaimToken verifies for sessionId"
      );

      const s1 = capturedSessions[0].params;
      assert.strictEqual(s1.get("metadata[gift_card_shipping_applied_cents]"), "400");
      assert.strictEqual(s1.get("line_items[1][price_data][unit_amount]"), "600");
      assert.strictEqual(
        s1.get("line_items[1][price_data][product_data][name]"),
        "Flat-rate tracked shipping (partially covered by gift card)"
      );

      // 2. Full gift-card shipping coverage + reclaimPriorBrowserSessions using priorSessions + priorSessionTokens
      const resFull = await handleSubscribeCheckout(
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({
            items: [{ id: "sleep-salve", qty: 1, subscribe: true }],
            subscribeInterval: "every-30-days",
            giftCardCodes: [gcFull],
            priorSessions: [data1.sessionId],
            priorSessionTokens: { [data1.sessionId]: data1.reclaimToken }
          })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(resFull.status, 200);
      const data2 = await resFull.json();
      assert.strictEqual(data2.sessionId, "cs_ship_2");
      assert.strictEqual(await verifyReclaimToken(env, data2.sessionId, data2.reclaimToken), true);

      // Prior session cs_ship_1 was reclaimed: expired, coupon deleted, gift card hold released, inventory recycled
      assert.deepStrictEqual(expiredSessions, ["cs_ship_1"]);
      assert.deepStrictEqual(deletedCoupons, ["coup_ship_1"]);
      const gcPartialAfter = await giftCardLedger(env, gcPartial).getBalance();
      assert.strictEqual(
        gcPartialAfter.balanceCents,
        2200,
        "reclaimPriorBrowserSessions releases prior gift-card hold"
      );
      const invAfter = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve")
        .first();
      assert.strictEqual(
        invAfter.reserved,
        1,
        "reclaims prior inventory hold so only new session qty (1) remains reserved"
      );

      // New session covers full $10 shipping -> shipping line is $0 ("covered by gift card")
      const s2 = capturedSessions[1].params;
      assert.strictEqual(s2.get("metadata[gift_card_shipping_applied_cents]"), "1000");
      assert.strictEqual(s2.get("line_items[1][price_data][unit_amount]"), "0");
      assert.strictEqual(
        s2.get("line_items[1][price_data][product_data][name]"),
        "Flat-rate tracked shipping (covered by gift card)"
      );
    } finally {
      global.fetch = prev;
    }
  });

  await test("mixed-cart volume pricing bills 1500c for two one-time 2 oz frankincense-salve tins and rejects unpurchasable items", async () => {
    resetSchemaMemo();
    const { FLAT_SHIPPING_CENTS } = await import("../workers/checkout-internals.js");
    const nextIp = createIpGenerator("198.51.100", { start: 230 });
    const catalog = {
      shop: { freeShippingThreshold: 75 },
      volumePricing: [
        {
          id: "salves-2oz",
          name: "2 oz Salve Multi-Buy",
          category: "salves",
          qualifyingVariant: "2 oz",
          minQuantity: 2,
          unitPrice: 15,
          label: "2+ for $15 each",
          enabled: true
        }
      ],
      products: [
        {
          id: "frankincense-salve",
          name: "Frankincense & Myrrh Salve",
          category: "salves",
          price: 20,
          stock: 10,
          variants: {
            label: "Size",
            options: [
              { label: "2 oz", priceDelta: 0 },
              { label: "4 oz", priceDelta: 12 }
            ]
          }
        },
        { id: "epsom-soak", name: "Epsom Soak", category: "soaks", price: 30, stock: 5 },
        { id: "unpriced-item", name: "Unpriced Item", category: "merch", price: null, stock: 5 },
        { id: "penny-item", name: "Penny Item", category: "merch", price: 0.25, stock: 5 }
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
        return new Response(
          JSON.stringify({
            id: `cs_vol_${capturedParams.length}`,
            url: `https://checkout.stripe.com/c/pay/cs_vol_${capturedParams.length}`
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
      const res = await handleSubscribeCheckout(
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({
            items: [
              { id: "frankincense-salve", variant: "2 oz", qty: 2 },
              { id: "epsom-soak", qty: 1, subscribe: true }
            ],
            subscribeInterval: "every-30-days"
          })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(res.status, 200);
      const params = capturedParams[0];
      assert.strictEqual(
        params.get("line_items[0][price_data][unit_amount]"),
        "1500",
        "two one-time 2 oz salves in a mixed subscription cart must bill 1500 cents each"
      );
      assert.strictEqual(params.get("line_items[0][quantity]"), "2");
      assert.strictEqual(params.get("line_items[0][price_data][recurring][interval]"), null);
      assert.strictEqual(
        params.get("line_items[1][price_data][unit_amount]"),
        "2700",
        "subscribed soak keeps 10% Subscribe & Save discount"
      );
      assert.strictEqual(params.get("line_items[1][price_data][recurring][interval]"), "month");
      // Subtotal is $30 + $27 = $57 < $75 free shipping threshold => FLAT_SHIPPING_CENTS
      assert.strictEqual(
        params.get("line_items[2][price_data][unit_amount]"),
        String(FLAT_SHIPPING_CENTS)
      );

      // Unpurchasable non-subscribed product (resolveUnitAmountCents === null or < STRIPE_MIN_CHARGE_CENTS) -> 400
      for (const badId of ["unpriced-item", "penny-item"]) {
        await assert.rejects(
          () =>
            handleSubscribeCheckout(
              new Request("https://yallternativeliving.com/api/subscribe-checkout", {
                method: "POST",
                headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
                body: JSON.stringify({
                  items: [
                    { id: badId, qty: 1 },
                    { id: "epsom-soak", qty: 1, subscribe: true }
                  ],
                  subscribeInterval: "every-30-days"
                })
              }),
              env,
              "https://yallternativeliving.com",
              null
            ),
          (err) => err.status === 400 && err.details?.errorCode === "product_not_purchasable"
        );
      }
    } finally {
      global.fetch = prev;
    }
  });

  await test("legacy single-item payload routes through unified checkout with D1 holds, expires_at, FLAT_SHIPPING_CENTS, and reclaimToken", async () => {
    resetSchemaMemo();
    const { FLAT_SHIPPING_CENTS } = await import("../workers/checkout-internals.js");
    const nextIp = createIpGenerator("198.51.100", { start: 240 });
    const catalog = {
      shop: { freeShippingThreshold: 75 },
      products: [
        { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 20, stock: 5 }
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
        return new Response(
          JSON.stringify({
            id: "cs_legacy_unified_1",
            url: "https://checkout.stripe.com/c/pay/cs_legacy_unified_1"
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };
    try {
      const env = await makeWorkerEnv(
        {},
        {
          STRIPE_SECRET_KEY: "sk_test_123",
          STRIPE_WEBHOOK_SECRET: "whsec_test_legacy_reclaim",
          SITE_ORIGIN: "https://yallternativeliving.com"
        }
      );
      await env.STATE_DB.prepare(
        "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
      )
        .bind("sleep-salve", 5, 0, 5, Date.now())
        .run();

      const res = await handleSubscribeCheckout(
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({
            productId: "sleep-salve",
            qty: 1,
            intervalKey: "every-30-days"
          })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.sessionId, "cs_legacy_unified_1");
      assert.ok(
        typeof data.reclaimToken === "string" && data.reclaimToken.length > 0,
        "legacy single-item payload must return reclaimToken"
      );

      const params = capturedParams[0];
      assert.strictEqual(params.get("line_items[0][price_data][unit_amount]"), "1800");
      assert.strictEqual(
        params.get("line_items[1][price_data][unit_amount]"),
        String(FLAT_SHIPPING_CENTS),
        "legacy single-item payload below free-shipping threshold must include FLAT_SHIPPING_CENTS"
      );
      assert.ok(
        Number(params.get("expires_at")) > Math.floor(Date.now() / 1000),
        "legacy single-item payload must set expires_at"
      );

      const invRow = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve")
        .first();
      assert.strictEqual(invRow.reserved, 1, "legacy single-item payload must reserve D1 hold");
    } finally {
      global.fetch = prev;
    }
  });

  await test("subscription auth rejects malformed Authorization headers with internal whitespace and email cadence labels read SUBSCRIBE_INTERVALS", async () => {
    resetSchemaMemo();
    const fs = require("fs");
    const path = require("path");
    const secret = "test-magic-link-secret-0123456789";
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        MAGIC_LINK_SECRET: secret,
        SITE_ORIGIN: "https://yallternativeliving.com"
      }
    );
    const email = "strictauth@example.com";
    const tok = (
      await signToken(secret, {
        purpose: ORDERS_SESSION_PURPOSE,
        subject: await sealSubject(secret, await hashEmail(email)),
        scope: await sealText(secret, email, ORDERS_SESSION_EMAIL_DOMAIN),
        ttlSeconds: 3600
      })
    ).token;

    // Valid token with trailing whitespace token segment must be rejected (401)
    const malformedRes = await handleOrdersSubscriptionsGet(
      new Request("https://yallternativeliving.com/api/orders/subscriptions", {
        headers: { Authorization: `Bearer ${tok} extra` }
      }),
      env,
      "https://yallternativeliving.com"
    );
    assert.strictEqual(malformedRes.status, 401);

    const portalMalformedRes = await handleOrdersBillingPortal(
      new Request("https://yallternativeliving.com/api/orders/billing-portal", {
        method: "POST",
        headers: { Authorization: `Bearer ${tok}\textra` }
      }),
      env,
      "https://yallternativeliving.com"
    );
    assert.strictEqual(portalMalformedRes.status, 401);

    // subscription-emails.js must resolve cadence labels from SUBSCRIBE_INTERVALS without local CADENCE_LABELS
    const subEmailsSrc = fs.readFileSync(
      path.join(__dirname, "..", "workers", "routes", "subscription-emails.js"),
      "utf8"
    );
    assert.ok(
      !subEmailsSrc.includes("CADENCE_LABELS"),
      "subscription-emails.js must not define a local CADENCE_LABELS map"
    );
    assert.ok(
      subEmailsSrc.includes("SUBSCRIBE_INTERVALS"),
      "subscription-emails.js must read cadence labels from SUBSCRIBE_INTERVALS"
    );

    const { SUBSCRIBE_INTERVALS } = await import("../workers/checkout-internals.js");
    const { sendSubscriptionRenewalNotice } =
      await import("../workers/routes/subscription-emails.js");
    const sentBodies = [];
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      if (String(url).includes("api.resend.com/emails")) {
        sentBodies.push(JSON.parse(String(init.body || "{}")));
        return new Response(JSON.stringify({ id: "re_cadence_1" }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };
    try {
      const emailEnv = await makeWorkerEnv(
        {},
        {
          RESEND_API_KEY: "re_test_123",
          SITE_ORIGIN: "https://yallternativeliving.com"
        }
      );
      await sendSubscriptionRenewalNotice(
        {
          id: "in_cadence_check_1",
          subscription: "sub_cadence_check_1",
          customer_email: "cadence@example.com",
          amount_due: 1800,
          next_payment_attempt: 1900000000,
          subscription_details: {
            metadata: {
              yl_product_name: "Sleep Salve",
              yl_interval_key: "every-60-days",
              yl_quantity: "1"
            }
          }
        },
        "sub_cadence_check_1",
        emailEnv
      );
      assert.strictEqual(sentBodies.length, 1);
      assert.ok(
        sentBodies[0].html.includes(SUBSCRIBE_INTERVALS["every-60-days"].label),
        "renewal notice must include canonical SUBSCRIBE_INTERVALS label"
      );
    } finally {
      global.fetch = prev;
    }
  });

  await test("mixed-cart composite metadata parity: custom boxes, gift sets, 500-char guard, packing slip, digest, and D1 persistence", async () => {
    resetSchemaMemo();
    const nextIp = createIpGenerator("198.51.100", { start: 245 });
    const {
      appendStripeProductMetadata,
      buildBundleCompositeFields,
      buildCustomBoxCompositeFields
    } = await import("../workers/checkout-internals.js");
    const { MAX_GIFT_TEXT_LEN } = await import("../workers/routes/checkout-discounts.js");
    const { contentsOf } = await import("../workers/routes/stripe-webhook.js");
    const { loadOrderCatalog, productsNeedingChoice } =
      await import("../workers/routes/order-digest.js");
    const { recordOrderRow } = await import("../workers/state/orders.js");

    const catalog = {
      shop: {
        freeShippingThreshold: 250,
        customBox: {
          minItems: 2,
          maxItems: 6,
          discountPercent: 10,
          eligibleCategories: ["salves", "soaks", "body"]
        }
      },
      products: [
        { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 20, stock: 10 },
        { id: "epsom-soak", name: "Epsom Soak", category: "soaks", price: 30, stock: 10 },
        {
          id: "shimmer-oil",
          name: "Shimmer Body Oil",
          category: "body",
          price: 24,
          variants: {
            name: "Scent",
            options: [
              { label: "Lavender", priceDelta: 0, stock: 5 },
              { label: "Cedar", priceDelta: 2, stock: 5 }
            ]
          }
        },
        {
          id: "pride-tee",
          name: "Pride Tee",
          category: "merch",
          price: 25,
          variants: {
            name: "Size",
            options: [
              { label: "Medium", priceDelta: 0, stock: 5 },
              { label: "2X", priceDelta: 5, stock: 5 }
            ]
          }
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
          id: "plain-duo",
          name: "Plain Duo",
          price: 42,
          productIds: ["sleep-salve", "epsom-soak"]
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
        return new Response(
          JSON.stringify({
            id: `cs_composite_${capturedParams.length}`,
            url: `https://checkout.stripe.com/c/pay/cs_composite_${capturedParams.length}`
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
        ["sleep-salve", 10],
        ["epsom-soak", 10],
        ["shimmer-oil::lavender", 5],
        ["shimmer-oil::cedar", 5],
        ["pride-tee::medium", 5],
        ["pride-tee::2x", 5]
      ]) {
        await env.STATE_DB.prepare(
          "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
        )
          .bind(pid, stock, 0, stock, Date.now())
          .run();
      }

      const res = await handleSubscribeCheckout(
        new Request("https://yallternativeliving.com/api/subscribe-checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({
            items: [
              { id: "sleep-salve", qty: 1, subscribe: true },
              {
                id: "custom-box",
                qty: 1,
                boxProductIds: ["sleep-salve", "shimmer-oil"],
                bundleVariants: { "shimmer-oil": "lavender" }
              },
              {
                id: "custom-box",
                qty: 1,
                boxProductIds: ["sleep-salve", "epsom-soak"]
              },
              {
                id: "bundle-plain-duo",
                qty: 1
              },
              {
                id: "bundle-gift-duo",
                qty: 1,
                bundleVariants: { "pride-tee": "2x" }
              }
            ],
            subscribeInterval: "every-30-days"
          })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(res.status, 200);
      assert.strictEqual(capturedParams.length, 1);
      const p = capturedParams[0];

      // 1. Custom box 1 (with variant member): comma-separated names, choices key, description, reorder metadata
      assert.strictEqual(p.get("metadata[custom_box_1]"), "Sleep Salve, Shimmer Body Oil");
      assert.strictEqual(
        p.get("metadata[custom_box_1_choices]"),
        "Shimmer Body Oil — Scent: Lavender"
      );
      assert.strictEqual(
        p.get("line_items[1][price_data][product_data][description]"),
        "Sleep Salve, Shimmer Body Oil | Shimmer Body Oil — Scent: Lavender"
      );
      assert.strictEqual(
        p.get("line_items[1][price_data][product_data][metadata][yl_product_id]"),
        "custom-box"
      );
      assert.strictEqual(
        p.get("line_items[1][price_data][product_data][metadata][yl_kind]"),
        "custom-box"
      );
      assert.deepStrictEqual(
        JSON.parse(p.get("line_items[1][price_data][product_data][metadata][yl_box_product_ids]")),
        ["sleep-salve", "shimmer-oil"]
      );
      assert.deepStrictEqual(
        JSON.parse(p.get("line_items[1][price_data][product_data][metadata][yl_bundle_variants]")),
        { "shimmer-oil": "Lavender" }
      );

      // 2. Custom box 2 (no variant members): indexed custom_box_2, no choices key, no yl_bundle_variants
      assert.strictEqual(p.get("metadata[custom_box_2]"), "Sleep Salve, Epsom Soak");
      assert.strictEqual(p.get("metadata[custom_box_2_choices]"), null);
      assert.strictEqual(
        p.get("line_items[2][price_data][product_data][description]"),
        "Sleep Salve, Epsom Soak"
      );
      assert.deepStrictEqual(
        JSON.parse(p.get("line_items[2][price_data][product_data][metadata][yl_box_product_ids]")),
        ["sleep-salve", "epsom-soak"]
      );
      assert.strictEqual(
        p.get("line_items[2][price_data][product_data][metadata][yl_bundle_variants]"),
        null
      );

      // 3. Plain bundle (no variants): yl_kind=bundle, no gift_set key, no description
      assert.strictEqual(
        p.get("line_items[3][price_data][product_data][metadata][yl_kind]"),
        "bundle"
      );
      assert.strictEqual(p.get("line_items[3][price_data][product_data][description]"), null);
      assert.strictEqual(
        p.get("line_items[3][price_data][product_data][metadata][yl_bundle_variants]"),
        null
      );

      // 4. Variant-configured bundle: gift_set_1 (indexed only for variant bundles), yl_kind=gift-set, description, yl_bundle_variants
      assert.strictEqual(p.get("metadata[gift_set_1]"), "Gift Duo: Pride Tee — Size: 2X");
      assert.strictEqual(p.get("metadata[gift_set_2]"), null);
      assert.strictEqual(
        p.get("line_items[4][price_data][product_data][description]"),
        "Pride Tee — Size: 2X"
      );
      assert.strictEqual(
        p.get("line_items[4][price_data][product_data][metadata][yl_kind]"),
        "gift-set"
      );
      assert.deepStrictEqual(
        JSON.parse(p.get("line_items[4][price_data][product_data][metadata][yl_bundle_variants]")),
        { "pride-tee": "2X" }
      );

      // 5. Extract session metadata object from captured params for webhook & digest verification
      const sessionMeta = {};
      for (const [k, v] of p.entries()) {
        const m = /^metadata\[(.+)\]$/.exec(k);
        if (m) sessionMeta[m[1]] = v;
      }

      // Packing slip (`contentsOf` in stripe-webhook.js)
      assert.deepStrictEqual(contentsOf({ metadata: sessionMeta }), [
        "Box 1 contents: Sleep Salve, Shimmer Body Oil | choices: Shimmer Body Oil — Scent: Lavender",
        "Box 2 contents: Sleep Salve, Epsom Soak",
        "Set choices: Gift Duo: Pride Tee — Size: 2X"
      ]);

      // Daily digest (`productsNeedingChoice` & `recordedChoice` in order-digest.js)
      const digestCatalog = await loadOrderCatalog(env, null);
      assert.deepStrictEqual(
        productsNeedingChoice(
          { metadata: { ...sessionMeta, retention_product_ids: "gift-duo" } },
          digestCatalog
        ),
        [],
        "selected box and bundle variants must produce zero missing-choice alerts"
      );
      const withoutChoices = { ...sessionMeta, retention_product_ids: "gift-duo" };
      delete withoutChoices.custom_box_1_choices;
      delete withoutChoices.gift_set_1;
      assert.deepStrictEqual(
        productsNeedingChoice({ metadata: withoutChoices }, digestCatalog)
          .map((item) => item.id)
          .sort(),
        ["pride-tee", "shimmer-oil"],
        "removing recorded choice keys causes digest to flag both variant members"
      );

      // 6. D1 order persistence (`recordOrderRow` in workers/state/orders.js)
      const expandedItems = [1, 2, 3, 4].map((idx) => {
        const metaPrefix = `line_items[${idx}][price_data][product_data][metadata]`;
        const meta = {};
        for (const key of [
          "yl_product_id",
          "yl_kind",
          "yl_variant",
          "yl_bundle_variants",
          "yl_box_product_ids"
        ]) {
          const val = p.get(`${metaPrefix}[${key}]`);
          if (val !== null) meta[key] = val;
        }
        return {
          description: p.get(`line_items[${idx}][price_data][product_data][name]`),
          quantity: Number(p.get(`line_items[${idx}][quantity]`)),
          price: {
            unit_amount: Number(p.get(`line_items[${idx}][price_data][unit_amount]`)),
            product: { metadata: meta }
          }
        };
      });
      const recorded = await recordOrderRow(env.STATE_DB, {
        sessionId: "cs_composite_1",
        email: "mixed-composite@example.com",
        amountTotal: 15000,
        items: expandedItems
      });
      assert.strictEqual(recorded.recorded, true);
      const savedOrder = await env.STATE_DB.prepare(
        "SELECT line_items_json FROM orders WHERE session_id = ?"
      )
        .bind("cs_composite_1")
        .first();
      const savedLines = JSON.parse(savedOrder.line_items_json);
      assert.strictEqual(savedLines[0].kind, "custom-box");
      assert.deepStrictEqual(savedLines[0].boxProductIds, ["sleep-salve", "shimmer-oil"]);
      assert.deepStrictEqual(savedLines[0].bundleVariants, { "shimmer-oil": "Lavender" });
      assert.strictEqual(savedLines[1].kind, "custom-box");
      assert.deepStrictEqual(savedLines[1].boxProductIds, ["sleep-salve", "epsom-soak"]);
      assert.strictEqual(savedLines[1].bundleVariants, undefined);
      assert.strictEqual(savedLines[2].kind, "bundle");
      assert.strictEqual(savedLines[2].bundleVariants, undefined);
      assert.strictEqual(savedLines[3].kind, "gift-set");
      assert.deepStrictEqual(savedLines[3].bundleVariants, { "pride-tee": "2X" });

      // 7. 500-character product metadata cap and bundleVariantsFit guard
      const oversizedVariants = {};
      for (let i = 0; i < 30; i++) {
        oversizedVariants[`very-long-product-identifier-${i}`] = `Extra-Long-Variant-Label-${i}`;
      }
      assert.ok(JSON.stringify(oversizedVariants).length > 500);
      const guardedParams = new URLSearchParams();
      appendStripeProductMetadata(guardedParams, 0, {
        productId: "custom-box",
        kind: "custom-box",
        boxProductIds: ["sleep-salve", "shimmer-oil"],
        bundleVariants: oversizedVariants
      });
      assert.strictEqual(
        guardedParams.get("line_items[0][price_data][product_data][metadata][yl_product_id]"),
        "custom-box"
      );
      assert.strictEqual(
        guardedParams.get("line_items[0][price_data][product_data][metadata][yl_kind]"),
        "custom-box"
      );
      assert.strictEqual(
        guardedParams.get("line_items[0][price_data][product_data][metadata][yl_bundle_variants]"),
        null,
        "omits yl_bundle_variants when JSON exceeds 500 chars"
      );
      assert.strictEqual(
        guardedParams.get("line_items[0][price_data][product_data][metadata][yl_box_product_ids]"),
        null,
        "omits yl_box_product_ids when bundleVariantsFit is false"
      );

      // 8. Truncation to MAX_GIFT_TEXT_LEN for long box/bundle metadata strings
      const longName = "X".repeat(600);
      const longBox = buildCustomBoxCompositeFields({
        productIds: ["long-prod"],
        productMap: new Map([["long-prod", { id: "long-prod", name: longName }]]),
        boxChoices: [
          { productId: "long-prod", productName: longName, variantName: "Scent", label: "Pine" }
        ],
        lineIndex: 1,
        maxTextLen: MAX_GIFT_TEXT_LEN
      });
      assert.strictEqual(longBox.metadata.custom_box_1.length, MAX_GIFT_TEXT_LEN);
      assert.strictEqual(longBox.metadata.custom_box_1_choices.length, MAX_GIFT_TEXT_LEN);
      const longBundle = buildBundleCompositeFields({
        bundleName: longName,
        bundleChoices: [
          { productId: "long-prod", productName: longName, variantName: "Size", label: "2X" }
        ],
        lineIndex: 1,
        maxTextLen: MAX_GIFT_TEXT_LEN
      });
      assert.strictEqual(longBundle.metadata.gift_set_1.length, MAX_GIFT_TEXT_LEN);
    } finally {
      global.fetch = prev;
    }
  });

  await test("invoice.paid (subscription_update Send Now & subscription_cycle) persists D1 orders rows (in_/pi_), decrements option-counted inventory via unitFor/unitId, and is idempotent on duplicate delivery", async () => {
    resetSchemaMemo();
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        SITE_ORIGIN: "https://yallternativeliving.com"
      }
    );
    const catalog = {
      products: [
        {
          id: "sleep-salve",
          name: "Sleep Salve",
          category: "salves",
          price: 20,
          variants: {
            name: "Size",
            options: [
              { label: "2 oz", priceDelta: 0, stock: 5 },
              { label: "4 oz", priceDelta: 10, stock: 6 }
            ]
          }
        }
      ],
      bundles: []
    };
    const email = "renewal-opt@example.com";
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_opt_inv_1",
      customerId: "cus_opt_inv_1",
      emailHash: await hashEmail(email),
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      variantLabel: "4 oz",
      quantity: 2,
      intervalKey: "every-30-days",
      unitAmountCents: 2700,
      currentPeriodEnd: 1900000000000
    });
    for (const [unitKey, onHand] of [
      ["sleep-salve::4-oz", 6],
      ["cedar-balm::2-oz", 4]
    ]) {
      await env.STATE_DB.prepare(
        "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
      )
        .bind(unitKey, onHand, 0, onHand, Date.now())
        .run();
    }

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
      return new Response(JSON.stringify({}), { status: 200 });
    };

    try {
      // 1. Send now: billing_reason = "subscription_update" with amount_paid > 0
      const sendNowEvent = {
        id: "evt_inv_sendnow_1",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_sendnow_opt_1",
            payment_intent: "pi_sendnow_opt_1",
            subscription: "sub_opt_inv_1",
            customer_email: email,
            billing_reason: "subscription_update",
            amount_paid: 5400,
            subtotal: 5400,
            currency: "usd",
            created: 1798761600,
            subscription_details: {
              metadata: {
                yl_product_id: "sleep-salve",
                yl_product_name: "Sleep Salve",
                yl_variant_label: "4 oz",
                yl_quantity: "2",
                yl_unit_amount_cents: "2700"
              }
            },
            lines: { data: [{ period: { end: 1902600000 } }] }
          }
        }
      };
      const ctx1 = collectingCtx();
      const out1 = await processStripeEvent(sendNowEvent, env, ctx1);
      await ctx1.settle();
      assert.deepStrictEqual(out1.subscriptionRenewal, { subscriptionId: "sub_opt_inv_1" });

      const sendNowOrder = await env.STATE_DB.prepare(
        "SELECT session_id, payment_intent, amount_total, status, delivery, line_items_json FROM orders WHERE session_id = ?"
      )
        .bind("in_sendnow_opt_1")
        .first();
      assert.ok(sendNowOrder, "subscription_update (amount_paid > 0) persists D1 orders row");
      assert.strictEqual(sendNowOrder.payment_intent, "pi_sendnow_opt_1");
      assert.strictEqual(sendNowOrder.amount_total, 5400);
      assert.strictEqual(sendNowOrder.status, "processing");
      assert.strictEqual(sendNowOrder.delivery, "ship");
      const sendNowLines = JSON.parse(sendNowOrder.line_items_json);
      assert.strictEqual(sendNowLines.length, 1);
      assert.strictEqual(sendNowLines[0].productId, "sleep-salve");
      assert.strictEqual(sendNowLines[0].variant, "4 oz");
      assert.strictEqual(sendNowLines[0].quantity, 2);

      let salveInv = await env.STATE_DB.prepare(
        "SELECT on_hand FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve::4-oz")
        .first();
      assert.strictEqual(
        salveInv.on_hand,
        4,
        "Send now decrements option-counted sleep-salve::4-oz via unitFor (6 -> 4)"
      );

      // Duplicate delivery of the same invoice does not double-deduct inventory
      const ctx1Dup = collectingCtx();
      await processStripeEvent({ ...sendNowEvent, id: "evt_inv_sendnow_1_dup" }, env, ctx1Dup);
      await ctx1Dup.settle();
      salveInv = await env.STATE_DB.prepare("SELECT on_hand FROM inventory WHERE product_id = ?")
        .bind("sleep-salve::4-oz")
        .first();
      assert.strictEqual(
        salveInv.on_hand,
        4,
        "duplicate subscription_update webhook delivery does not double-deduct inventory"
      );

      // Zero-dollar subscription_update is ignored
      const zeroUpdate = await processStripeEvent(
        {
          id: "evt_inv_zero_upd",
          type: "invoice.paid",
          data: {
            object: {
              id: "in_zero_upd_1",
              subscription: "sub_opt_inv_1",
              billing_reason: "subscription_update",
              amount_paid: 0
            }
          }
        },
        env,
        null
      );
      assert.strictEqual(zeroUpdate.ignored, true);

      // 2. Scheduled cycle: billing_reason = "subscription_cycle" with unitFor + unitId fallback
      const cycleEvent = {
        id: "evt_inv_cycle_opt_1",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_cycle_opt_1",
            payment_intent: "pi_cycle_opt_1",
            subscription: "sub_opt_inv_1",
            customer_email: email,
            billing_reason: "subscription_cycle",
            amount_paid: 4500,
            subtotal: 4500,
            currency: "usd",
            created: 1798848000,
            subscription_details: {
              metadata: {
                yl_product_id: "sleep-salve",
                yl_product_name: "Sleep Salve + 1 more",
                yl_unit_amount_cents: "2250",
                yl_subscribe_items: JSON.stringify([
                  { id: "sleep-salve", q: 1, v: "4 oz" },
                  { id: "cedar-balm", q: 2, v: "2 oz" }
                ])
              }
            },
            lines: { data: [{ period: { end: 1905200000 } }] }
          }
        }
      };
      const ctx2 = collectingCtx();
      const out2 = await processStripeEvent(cycleEvent, env, ctx2);
      await ctx2.settle();
      assert.deepStrictEqual(out2.subscriptionRenewal, { subscriptionId: "sub_opt_inv_1" });

      const cycleOrder = await env.STATE_DB.prepare(
        "SELECT session_id, payment_intent, amount_total, line_items_json FROM orders WHERE session_id = ?"
      )
        .bind("in_cycle_opt_1")
        .first();
      assert.ok(cycleOrder, "subscription_cycle persists D1 orders row keyed by in_...");
      assert.strictEqual(cycleOrder.payment_intent, "pi_cycle_opt_1");
      assert.strictEqual(JSON.parse(cycleOrder.line_items_json).length, 2);

      salveInv = await env.STATE_DB.prepare("SELECT on_hand FROM inventory WHERE product_id = ?")
        .bind("sleep-salve::4-oz")
        .first();
      let cedarInv = await env.STATE_DB.prepare(
        "SELECT on_hand FROM inventory WHERE product_id = ?"
      )
        .bind("cedar-balm::2-oz")
        .first();
      assert.strictEqual(
        salveInv.on_hand,
        3,
        "subscription_cycle decrements unitFor unit (4 -> 3)"
      );
      assert.strictEqual(
        cedarInv.on_hand,
        2,
        "subscription_cycle decrements unitId fallback unit (4 -> 2)"
      );

      // Duplicate delivery of subscription_cycle does not double-deduct either unit
      const ctx2Dup = collectingCtx();
      await processStripeEvent({ ...cycleEvent, id: "evt_inv_cycle_opt_1_dup" }, env, ctx2Dup);
      await ctx2Dup.settle();
      salveInv = await env.STATE_DB.prepare("SELECT on_hand FROM inventory WHERE product_id = ?")
        .bind("sleep-salve::4-oz")
        .first();
      cedarInv = await env.STATE_DB.prepare("SELECT on_hand FROM inventory WHERE product_id = ?")
        .bind("cedar-balm::2-oz")
        .first();
      assert.strictEqual(salveInv.on_hand, 3, "duplicate cycle webhook keeps sleep-salve::4-oz=3");
      assert.strictEqual(cedarInv.on_hand, 2, "duplicate cycle webhook keeps cedar-balm::2-oz=2");

      // 3. Invoice without in_... id falls back to pi_... as orders.session_id
      const piFallbackEvent = {
        id: "evt_inv_pi_fallback_1",
        type: "invoice.paid",
        data: {
          object: {
            id: "",
            payment_intent: "pi_cycle_fallback_1",
            subscription: "sub_opt_inv_1",
            customer_email: email,
            billing_reason: "subscription_cycle",
            amount_paid: 2700,
            currency: "usd",
            subscription_details: {
              metadata: {
                yl_product_id: "sleep-salve",
                yl_product_name: "Sleep Salve",
                yl_variant_label: "4 oz",
                yl_quantity: "1"
              }
            }
          }
        }
      };
      const ctx3 = collectingCtx();
      await processStripeEvent(piFallbackEvent, env, ctx3);
      await ctx3.settle();
      const piOrder = await env.STATE_DB.prepare(
        "SELECT session_id, payment_intent FROM orders WHERE session_id = ?"
      )
        .bind("pi_cycle_fallback_1")
        .first();
      assert.ok(piOrder, "invoice without in_ id persists D1 orders row keyed by pi_...");
      assert.strictEqual(piOrder.payment_intent, "pi_cycle_fallback_1");
      salveInv = await env.STATE_DB.prepare("SELECT on_hand FROM inventory WHERE product_id = ?")
        .bind("sleep-salve::4-oz")
        .first();
      assert.strictEqual(
        salveInv.on_hand,
        2,
        "pi_-keyed cycle decrements sleep-salve::4-oz (3 -> 2)"
      );
    } finally {
      global.fetch = prev;
    }
  });

  await test("per-invoice alertOwner deduplication keys fire independently for Cycle 1 (in_cycle_1) and Cycle 2 (in_cycle_2)", async () => {
    resetSchemaMemo();
    const { resetAlertMemo } = await import("../workers/routes/alerts.js");
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");
    resetAlertMemo();

    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        RESEND_API_KEY: "re_test_alerts",
        ORDER_NOTIFY_EMAIL: "owner@example.com",
        SITE_ORIGIN: "https://yallternativeliving.com"
      }
    );
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_dedup_cycles",
      customerId: "cus_dedup_cycles",
      emailHash: await hashEmail("cyclebuyer@example.com"),
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      quantity: 2,
      intervalKey: "every-30-days",
      unitAmountCents: 1800
    });
    // Low stock (1 < qty 2) so both low-stock and renewal alerts fire on each cycle
    await env.STATE_DB.prepare(
      "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("sleep-salve", 1, 0, 1, Date.now())
      .run();

    const resendEmails = [];
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("api.resend.com/emails")) {
        resendEmails.push(JSON.parse(String((init && init.body) || "{}")));
        return new Response(JSON.stringify({ id: `re_${resendEmails.length}` }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    try {
      const makeCyclePaid = (evtId, invoiceId) => ({
        id: evtId,
        type: "invoice.paid",
        data: {
          object: {
            id: invoiceId,
            subscription: "sub_dedup_cycles",
            customer_email: "cyclebuyer@example.com",
            billing_reason: "subscription_cycle",
            amount_paid: 3600,
            subscription_details: {
              metadata: {
                yl_product_id: "sleep-salve",
                yl_product_name: "Sleep Salve",
                yl_quantity: "2"
              }
            }
          }
        }
      });

      // Cycle 1 & Cycle 2 invoice.paid
      const ctxC1 = collectingCtx();
      await processStripeEvent(makeCyclePaid("evt_c1_paid", "in_cycle_1"), env, ctxC1);
      await ctxC1.settle();

      const ctxC2 = collectingCtx();
      await processStripeEvent(makeCyclePaid("evt_c2_paid", "in_cycle_2"), env, ctxC2);
      await ctxC2.settle();

      // Cycle 1 & Cycle 2 invoice.payment_failed
      const ctxF1 = collectingCtx();
      await processStripeEvent(
        {
          id: "evt_c1_fail",
          type: "invoice.payment_failed",
          data: {
            object: {
              id: "in_cycle_1",
              subscription: "sub_dedup_cycles",
              customer_email: "cyclebuyer@example.com"
            }
          }
        },
        env,
        ctxF1
      );
      await ctxF1.settle();

      const ctxF2 = collectingCtx();
      await processStripeEvent(
        {
          id: "evt_c2_fail",
          type: "invoice.payment_failed",
          data: {
            object: {
              id: "in_cycle_2",
              subscription: "sub_dedup_cycles",
              customer_email: "cyclebuyer@example.com"
            }
          }
        },
        env,
        ctxF2
      );
      await ctxF2.settle();

      const ownerAlerts = resendEmails.filter((m) => m.to === "owner@example.com");
      const alertKeys = ownerAlerts.map((m) => {
        const match = /Alert key:\s*(\S+)/.exec(String(m.text || ""));
        return match ? match[1] : "";
      });

      for (const expectedKey of [
        "subscription:renewal:in_cycle_1",
        "subscription:low-stock:in_cycle_1",
        "subscription:renewal:in_cycle_2",
        "subscription:low-stock:in_cycle_2",
        "subscription:payment-failed:in_cycle_1",
        "subscription:payment-failed:in_cycle_2"
      ]) {
        assert.ok(
          alertKeys.includes(expectedKey),
          `owner alert fired for distinct per-invoice key ${expectedKey}`
        );
        const jobRow = await env.STATE_DB.prepare("SELECT job FROM job_state WHERE job = ?")
          .bind(`alert:${expectedKey}`)
          .first();
        assert.ok(jobRow, `job_state records alert:${expectedKey}`);
      }

      // Replay of Cycle 1 is deduplicated (no second email for the same invoice key)
      const countBeforeReplay = ownerAlerts.length;
      const ctxReplay = collectingCtx();
      await processStripeEvent(makeCyclePaid("evt_c1_paid_replay", "in_cycle_1"), env, ctxReplay);
      await ctxReplay.settle();
      const countAfterReplay = resendEmails.filter((m) => m.to === "owner@example.com").length;
      assert.strictEqual(
        countAfterReplay,
        countBeforeReplay,
        "replaying in_cycle_1 stays deduplicated within the alert window"
      );
    } finally {
      global.fetch = prev;
      resetAlertMemo();
    }
  });

  await test("mixed subscription checkout rejects workshop tickets (product.isTicket === true) with HTTP 400", async () => {
    resetSchemaMemo();
    const nextIp = createIpGenerator("198.51.100", { start: 250 });
    const catalog = {
      products: [
        { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 20, stock: 5 }
      ],
      bundles: []
    };
    const events = {
      upcoming: [],
      workshops: [
        {
          id: "salve-class",
          name: "Salve Making Class",
          date: "2099-06-15",
          price: 45,
          spots: 10
        }
      ],
      past: []
    };
    let stripeCalls = 0;
    const prev = global.fetch;
    global.fetch = async (url) => {
      const s = String(url);
      if (s.includes("/assets/data/products.json")) {
        return new Response(JSON.stringify(catalog), { status: 200 });
      }
      if (s.includes("/assets/data/events.json")) {
        return new Response(JSON.stringify(events), { status: 200 });
      }
      if (s.includes("api.stripe.com")) {
        stripeCalls++;
        return new Response(JSON.stringify({ id: "cs_never" }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };
    try {
      const env = await makeWorkerEnv(
        {},
        { STRIPE_SECRET_KEY: "sk_test_123", SITE_ORIGIN: "https://yallternativeliving.com" }
      );
      await assert.rejects(
        () =>
          handleSubscribeCheckout(
            new Request("https://yallternativeliving.com/api/subscribe-checkout", {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
              body: JSON.stringify({
                items: [
                  { id: "sleep-salve", qty: 1, subscribe: true },
                  { id: "ticket-salve-class", qty: 1 }
                ],
                subscribeInterval: "every-30-days"
              })
            }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 400 && /workshop tickets cannot be combined/i.test(err.message)
      );
      assert.strictEqual(stripeCalls, 0, "no Stripe session created when workshop ticket rejected");
    } finally {
      global.fetch = prev;
    }
  });

  await test("repeat skip pushing renewal beyond 180-day horizon is rejected with HTTP 409", async () => {
    resetSchemaMemo();
    const { handleOrdersSubscriptionSkip } = await import("../workers/routes/subscriptions.js");
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");
    const secret = "test-magic-link-secret-0123456789";
    const email = "skip-horizon@example.com";
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        MAGIC_LINK_SECRET: secret,
        SITE_ORIGIN: "https://yallternativeliving.com"
      }
    );
    const now = Date.now();
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_skip_cap",
      customerId: "cus_skip_cap",
      emailHash: await hashEmail(email),
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      quantity: 1,
      intervalKey: "every-90-days",
      unitAmountCents: 1800,
      currentPeriodEnd: now + 30 * 86400 * 1000,
      now: now - 10_000
    });
    const tok = (
      await signToken(secret, {
        purpose: ORDERS_SESSION_PURPOSE,
        subject: await sealSubject(secret, await hashEmail(email)),
        scope: await sealText(secret, email, ORDERS_SESSION_EMAIL_DOMAIN),
        ttlSeconds: 3600
      })
    ).token;

    let stripePosts = 0;
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("/v1/subscriptions/sub_skip_cap") && (init?.method || "GET") === "POST") {
        stripePosts++;
        const params = new URLSearchParams(String(init.body || ""));
        const resumesAt = Number(params.get("pause_collection[resumes_at]"));
        return new Response(
          JSON.stringify({
            id: "sub_skip_cap",
            status: "active",
            pause_collection: { behavior: "void", resumes_at: resumesAt }
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };

    try {
      // First skip (+3 months -> ~120 days out) succeeds and updates updated_at > created_at
      const firstRes = await handleOrdersSubscriptionSkip(
        new Request("https://yallternativeliving.com/api/orders/subscriptions/sub_skip_cap/skip", {
          method: "POST",
          headers: { Authorization: `Bearer ${tok}` }
        }),
        env,
        "https://yallternativeliving.com",
        "sub_skip_cap"
      );
      assert.strictEqual(firstRes.status, 200, "first skip within 180-day horizon succeeds");
      assert.strictEqual(stripePosts, 1);

      // Second skip (+3 more months -> ~210 days > 180-day horizon) is rejected with 409
      await assert.rejects(
        () =>
          handleOrdersSubscriptionSkip(
            new Request(
              "https://yallternativeliving.com/api/orders/subscriptions/sub_skip_cap/skip",
              {
                method: "POST",
                headers: { Authorization: `Bearer ${tok}` }
              }
            ),
            env,
            "https://yallternativeliving.com",
            "sub_skip_cap"
          ),
        (err) => err.status === 409
      );
      assert.strictEqual(stripePosts, 1, "rejected repeat skip makes no Stripe call");
    } finally {
      global.fetch = prev;
    }
  });

  await test("order-now reflects past_due status in response and D1 when Stripe returns past_due or unpaid", async () => {
    resetSchemaMemo();
    const { handleOrdersSubscriptionOrderNow } = await import("../workers/routes/subscriptions.js");
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");
    const secret = "test-magic-link-secret-0123456789";
    const email = "ordernow-pastdue@example.com";
    const emailHash = await hashEmail(email);
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        MAGIC_LINK_SECRET: secret,
        SITE_ORIGIN: "https://yallternativeliving.com"
      }
    );
    await env.STATE_DB.prepare(
      "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("sleep-salve", 10, 0, 10, Date.now())
      .run();

    for (const subId of ["sub_on_pastdue", "sub_on_unpaid"]) {
      await upsertSubscription(env.STATE_DB, {
        subscriptionId: subId,
        customerId: "cus_on_pd",
        emailHash,
        status: "active",
        productId: "sleep-salve",
        productName: "Sleep Salve",
        quantity: 1,
        intervalKey: "every-30-days",
        unitAmountCents: 1800
      });
    }

    const tok = (
      await signToken(secret, {
        purpose: ORDERS_SESSION_PURPOSE,
        subject: await sealSubject(secret, emailHash),
        scope: await sealText(secret, email, ORDERS_SESSION_EMAIL_DOMAIN),
        ttlSeconds: 3600
      })
    ).token;

    const statusBySub = { sub_on_pastdue: "past_due", sub_on_unpaid: "unpaid" };
    const nextEndSec = Math.floor(Date.UTC(2027, 4, 1, 12, 0, 0) / 1000);
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("/assets/data/products.json")) {
        return new Response(
          JSON.stringify({
            products: [
              { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 20, stock: 10 }
            ],
            bundles: []
          }),
          { status: 200 }
        );
      }
      if (s.includes("/assets/data/events.json")) {
        return new Response(JSON.stringify({ upcoming: [], workshops: [], past: [] }), {
          status: 200
        });
      }
      for (const [subId, returnedStatus] of Object.entries(statusBySub)) {
        if (s.includes(`/v1/subscriptions/${subId}`)) {
          if ((init?.method || "GET") === "POST") {
            return new Response(
              JSON.stringify({
                id: subId,
                status: returnedStatus,
                current_period_end: nextEndSec
              }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              id: subId,
              status: "active",
              metadata: { yl_product_id: "sleep-salve", yl_quantity: "1" }
            }),
            { status: 200 }
          );
        }
      }
      return new Response("not found", { status: 404 });
    };

    try {
      for (const [subId, returnedStatus] of Object.entries(statusBySub)) {
        const res = await handleOrdersSubscriptionOrderNow(
          new Request(
            `https://yallternativeliving.com/api/orders/subscriptions/${subId}/order-now`,
            {
              method: "POST",
              headers: { Authorization: `Bearer ${tok}` }
            }
          ),
          env,
          "https://yallternativeliving.com",
          subId,
          null
        );
        assert.strictEqual(res.status, 200, `order-now returns 200 for Stripe ${returnedStatus}`);
        const body = await res.json();
        assert.strictEqual(
          body.subscription.status,
          "past_due",
          `order-now response reflects past_due when Stripe returns ${returnedStatus}`
        );
        const row = await env.STATE_DB.prepare(
          "SELECT status FROM subscriptions WHERE subscription_id = ?"
        )
          .bind(subId)
          .first();
        assert.strictEqual(
          row.status,
          "past_due",
          `D1 subscriptions row persists past_due when Stripe returns ${returnedStatus}`
        );
      }
    } finally {
      global.fetch = prev;
    }
  });

  await test("POST /api/orders/subscriptions/:id/swap swaps variant in Stripe and D1, rejects OOS and multi-item with 409", async () => {
    resetSchemaMemo();
    const secret = "test-magic-link-secret-swap-0123456789";
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        MAGIC_LINK_SECRET: secret,
        SITE_ORIGIN: "https://yallternativeliving.com"
      }
    );
    const { default: worker } = await import("../workers/checkout.js");
    const { ensureSchema } = await import("../workers/state/migrations.js");
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");
    await ensureSchema(env.STATE_DB);

    const email = "swapbuyer@example.com";
    const emailHash = await hashEmail(email);
    const tok = (
      await signToken(secret, {
        purpose: ORDERS_SESSION_PURPOSE,
        subject: await sealSubject(secret, emailHash),
        scope: await sealText(secret, email, ORDERS_SESSION_EMAIL_DOMAIN),
        ttlSeconds: 3600
      })
    ).token;

    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_swap_salve",
      customerId: "cus_swap_1",
      emailHash,
      status: "active",
      productId: "frankincense-salve",
      productName: "Y'all Heal Now Miracle Frankincense Salve",
      variantLabel: "2 oz",
      quantity: 1,
      intervalKey: "every-30-days",
      unitAmountCents: 1800,
      currentPeriodEnd: Date.UTC(2027, 2, 14, 12, 0, 0)
    });
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_swap_oil",
      customerId: "cus_swap_1",
      emailHash,
      status: "active",
      productId: "shimmer-oil",
      productName: "Shimmer Body Oil",
      variantLabel: "Seduction",
      quantity: 1,
      intervalKey: "every-30-days",
      unitAmountCents: 1710,
      currentPeriodEnd: Date.UTC(2027, 2, 20, 12, 0, 0)
    });
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_swap_multi",
      customerId: "cus_swap_1",
      emailHash,
      status: "active",
      productId: "frankincense-salve",
      productName: "Y'all Heal Now Miracle Frankincense Salve (+1 more)",
      variantLabel: "2 oz",
      quantity: 1,
      intervalKey: "every-30-days",
      unitAmountCents: 3510,
      currentPeriodEnd: Date.UTC(2027, 2, 25, 12, 0, 0)
    });

    const catalog = {
      products: [
        {
          id: "frankincense-salve",
          name: "Y'all Heal Now Miracle Frankincense Salve",
          category: "salves",
          price: 20,
          inStock: true,
          variants: {
            name: "Size",
            options: [
              { label: "2 oz", priceDelta: 0 },
              { label: "1 oz", priceDelta: -6 }
            ]
          }
        },
        {
          id: "shimmer-oil",
          name: "Shimmer Body Oil",
          category: "body",
          price: 19,
          inStock: true,
          variants: {
            name: "Scent",
            options: [
              { label: "Seduction", priceDelta: 0 },
              { label: "Y'all Means All", priceDelta: 0 },
              { label: "Coconut Barefoot & Dangerous", priceDelta: 0, soldOut: true }
            ]
          }
        }
      ],
      bundles: []
    };

    const stripePosts = [];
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
      if (s.includes("/v1/subscriptions/sub_swap_salve")) {
        if ((init && init.method) === "POST") {
          stripePosts.push({ subId: "sub_swap_salve", body: String(init.body) });
          return new Response(JSON.stringify({ id: "sub_swap_salve", status: "active" }), {
            status: 200
          });
        }
        return new Response(
          JSON.stringify({
            id: "sub_swap_salve",
            status: "active",
            metadata: {
              yl_product_id: "frankincense-salve",
              yl_variant_label: "2 oz",
              yl_subscribe_items: JSON.stringify([{ id: "frankincense-salve", q: 1, v: "2 oz" }])
            },
            items: {
              data: [
                {
                  id: "si_salve_1",
                  price: {
                    product: "prod_salve_1",
                    currency: "usd",
                    unit_amount: 1800,
                    recurring: { interval: "month", interval_count: 1 }
                  }
                }
              ]
            }
          }),
          { status: 200 }
        );
      }
      if (s.includes("/v1/subscriptions/sub_swap_oil")) {
        if ((init && init.method) === "POST") {
          stripePosts.push({ subId: "sub_swap_oil", body: String(init.body) });
          return new Response(JSON.stringify({ id: "sub_swap_oil", status: "active" }), {
            status: 200
          });
        }
        return new Response(
          JSON.stringify({
            id: "sub_swap_oil",
            status: "active",
            metadata: {
              yl_product_id: "shimmer-oil",
              yl_variant_label: "Seduction",
              yl_subscribe_items: JSON.stringify([{ id: "shimmer-oil", q: 1, v: "Seduction" }])
            },
            items: {
              data: [
                {
                  id: "si_oil_1",
                  price: {
                    product: "prod_oil_1",
                    currency: "usd",
                    unit_amount: 1710,
                    recurring: { interval: "month", interval_count: 1 }
                  }
                }
              ]
            }
          }),
          { status: 200 }
        );
      }
      if (s.includes("/v1/subscriptions/sub_swap_multi")) {
        return new Response(
          JSON.stringify({
            id: "sub_swap_multi",
            status: "active",
            metadata: {
              yl_subscribe_items: JSON.stringify([
                { id: "frankincense-salve", q: 1, v: "2 oz" },
                { id: "shimmer-oil", q: 1, v: "Seduction" }
              ])
            },
            items: {
              data: [
                { id: "si_m1", price: { product: "prod_1", currency: "usd", unit_amount: 1800 } },
                { id: "si_m2", price: { product: "prod_2", currency: "usd", unit_amount: 1710 } }
              ]
            }
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };

    try {
      const nextIp = createIpGenerator("198.51.100");
      const postSwap = (subId, payload) =>
        worker.fetch(
          new Request(`https://yallternativeliving.com/api/orders/subscriptions/${subId}/swap`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${tok}`,
              Origin: "https://yallternativeliving.com",
              "CF-Connecting-IP": nextIp()
            },
            body: JSON.stringify(payload)
          }),
          env,
          collectingCtx()
        );

      // 1. Valid size swap (2 oz -> 1 oz): $20 - $6 = $14 -> 10% off = 1260 cents
      const resSalve = await postSwap("sub_swap_salve", { variantLabel: "1 oz" });
      assert.strictEqual(resSalve.status, 200);
      const salveData = await resSalve.json();
      assert.strictEqual(salveData.ok, true);
      assert.strictEqual(salveData.subscription.variantLabel, "1 oz");
      assert.strictEqual(salveData.subscription.unitAmountCents, 1260);
      assert.strictEqual(stripePosts.length, 1);
      const p1 = new URLSearchParams(stripePosts[0].body);
      assert.strictEqual(p1.get("items[0][id]"), "si_salve_1");
      assert.strictEqual(p1.get("items[0][price_data][unit_amount]"), "1260");
      assert.strictEqual(p1.get("proration_behavior"), "none");
      assert.strictEqual(p1.get("metadata[yl_variant_label]"), "1 oz");
      assert.strictEqual(p1.get("metadata[yl_unit_amount_cents]"), "1260");
      assert.deepStrictEqual(JSON.parse(p1.get("metadata[yl_subscribe_items]")), [
        { id: "frankincense-salve", q: 1, v: "1 oz" }
      ]);
      const d1Salve = await env.STATE_DB.prepare(
        "SELECT variant_label, unit_amount_cents FROM subscriptions WHERE subscription_id = ?"
      )
        .bind("sub_swap_salve")
        .first();
      assert.strictEqual(d1Salve.variant_label, "1 oz");
      assert.strictEqual(Number(d1Salve.unit_amount_cents), 1260);

      // 2. Idempotent swap to already-active variant makes no Stripe POST
      const resSame = await postSwap("sub_swap_salve", { variantLabel: "1 oz" });
      assert.strictEqual(resSame.status, 200);
      assert.strictEqual(stripePosts.length, 1);

      // 3. Out-of-stock variant rejected with 409
      const resOos = await postSwap("sub_swap_oil", {
        variantLabel: "Coconut Barefoot & Dangerous"
      });
      assert.strictEqual(resOos.status, 409);
      const oosData = await resOos.json();
      assert.strictEqual(oosData.errorCode, "sold_out");

      // 4. Multi-item subscription rejected with 409 pointing to billing portal
      const resMulti = await postSwap("sub_swap_multi", { variantLabel: "1 oz" });
      assert.strictEqual(resMulti.status, 409);
      const multiData = await resMulti.json();
      assert.ok(/billing portal/i.test(multiData.error || ""));

      // 5. Unknown variant rejected with 400
      const resBad = await postSwap("sub_swap_oil", { variantLabel: "No Such Scent" });
      assert.strictEqual(resBad.status, 400);
    } finally {
      global.fetch = prev;
    }
  });

  await test("stripeDelete sends DELETE to Stripe API and returns null on non-2xx", async () => {
    const { stripeDelete } = await import("../workers/routes/stripe.js");
    const env = { STRIPE_SECRET_KEY: "sk_test_del" };
    const seen = [];
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      seen.push({ url: String(url), method: init.method, auth: init.headers.Authorization });
      if (String(url).includes("ii_fail")) {
        return new Response(JSON.stringify({ error: { message: "No such invoiceitem" } }), {
          status: 404
        });
      }
      return new Response(JSON.stringify({ id: "ii_ok_1", deleted: true }), { status: 200 });
    };
    try {
      const ok = await stripeDelete(env, "/invoiceitems/ii_ok_1");
      assert.strictEqual(ok.deleted, true);
      assert.strictEqual(seen[0].method, "DELETE");
      assert.strictEqual(seen[0].url, "https://api.stripe.com/v1/invoiceitems/ii_ok_1");
      assert.strictEqual(seen[0].auth, "Bearer sk_test_del");
      assert.strictEqual(await stripeDelete(env, "/invoiceitems/ii_fail"), null);
    } finally {
      global.fetch = prev;
    }
  });

  await test("subscription one-time add-ons: GET pendingAddons, POST add-addon validations, and POST remove-addon", async () => {
    resetSchemaMemo();
    const { default: worker } = await import("../workers/checkout.js");
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");
    const secret = "test-addon-secret-0123456789abcdef";
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_addon",
        MAGIC_LINK_SECRET: secret,
        SITE_ORIGIN: "https://yallternativeliving.com"
      }
    );
    const email = "addon-buyer@example.com";
    const emailHash = await hashEmail(email);
    const tok = (
      await signToken(secret, {
        purpose: ORDERS_SESSION_PURPOSE,
        subject: await sealSubject(secret, emailHash),
        scope: await sealText(secret, email, ORDERS_SESSION_EMAIL_DOMAIN),
        ttlSeconds: 3600
      })
    ).token;

    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_addon_active",
      customerId: "cus_addon_1",
      emailHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      intervalKey: "every-30-days",
      quantity: 1,
      unitAmountCents: 1800,
      currentPeriodEnd: 1900000000000
    });
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_addon_paused",
      customerId: "cus_addon_1",
      emailHash,
      status: "paused",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      intervalKey: "every-30-days",
      quantity: 1,
      unitAmountCents: 1800,
      currentPeriodEnd: 1900000000000
    });
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_addon_other",
      customerId: "cus_other_9",
      emailHash: await hashEmail("other@example.com"),
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      intervalKey: "every-30-days",
      quantity: 1,
      unitAmountCents: 1800,
      currentPeriodEnd: 1900000000000
    });
    await env.STATE_DB.prepare(
      "INSERT OR REPLACE INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("oatmeal-soap", 4, 0, 4, Date.now())
      .run();

    const catalog = {
      products: [
        {
          id: "oatmeal-soap",
          name: "Oatmeal Honey Soap",
          category: "soaps",
          price: 9,
          stock: 4,
          inStock: true
        },
        {
          id: "body-butter",
          name: "Whipped Body Butter",
          category: "butters",
          price: 22,
          stock: 5,
          inStock: true,
          variants: {
            label: "Size",
            options: [
              { label: "4 oz", priceDelta: 0, inStock: true },
              { label: "8 oz", priceDelta: 10, inStock: true },
              { label: "2 oz", priceDelta: -6, soldOut: true }
            ]
          }
        },
        {
          id: "oos-salve",
          name: "Out of Stock Salve",
          category: "salves",
          price: 18,
          stock: 0,
          inStock: false
        },
        {
          id: "yallternative-gift-card",
          name: "Gift Card",
          category: "gift-cards",
          price: 25,
          inStock: true
        },
        {
          id: "custom-box-starter",
          name: "Build Your Own Box",
          category: "custom-boxes",
          price: 45,
          inStock: true
        },
        {
          id: "winter-bundle",
          name: "Winter Bundle",
          category: "bundles",
          price: 38,
          inStock: true
        },
        {
          id: "herbal-workshop",
          name: "Salve Making Workshop",
          category: "workshops",
          price: 55,
          inStock: true
        }
      ],
      bundles: []
    };

    const pendingStore = [
      {
        id: "ii_existing_1",
        customer: "cus_addon_1",
        subscription: "sub_addon_active",
        invoice: null,
        amount: 900,
        quantity: 1,
        description: "Oatmeal Honey Soap (one-time add-on)",
        metadata: {
          yl_addon: "1",
          yl_product_id: "oatmeal-soap",
          yl_product_name: "Oatmeal Honey Soap",
          yl_variant_label: "",
          yl_qty: "1",
          yl_subscription_id: "sub_addon_active"
        }
      },
      {
        id: "ii_non_addon",
        customer: "cus_addon_1",
        subscription: "sub_addon_active",
        invoice: null,
        amount: 500,
        quantity: 1,
        description: "Manual adjustment",
        metadata: {}
      }
    ];
    const stripeCreates = [];
    const stripeDeletes = [];
    let iiSeq = 100;

    const prev = global.fetch;
    global.fetch = async (url, init = {}) => {
      const s = String(url);
      const method = (init.method || "GET").toUpperCase();
      if (s.includes("/assets/data/products.json")) {
        return new Response(JSON.stringify(catalog), { status: 200 });
      }
      if (s.includes("/assets/data/events.json")) {
        return new Response(JSON.stringify({ upcoming: [], workshops: [], past: [] }), {
          status: 200
        });
      }
      if (s.includes("/v1/invoiceitems?") && method === "GET") {
        return new Response(JSON.stringify({ data: pendingStore.filter((x) => !x.invoice) }), {
          status: 200
        });
      }
      if (s.endsWith("/v1/invoiceitems") && method === "POST") {
        const params = new URLSearchParams(String(init.body || ""));
        stripeCreates.push(params);
        const id = `ii_created_${++iiSeq}`;
        const created = {
          id,
          customer: params.get("customer"),
          subscription: params.get("subscription"),
          invoice: null,
          amount: Number(params.get("unit_amount")) * Number(params.get("quantity") || 1),
          quantity: Number(params.get("quantity") || 1),
          description: params.get("description"),
          metadata: {
            yl_addon: params.get("metadata[yl_addon]"),
            yl_product_id: params.get("metadata[yl_product_id]"),
            yl_product_name: params.get("metadata[yl_product_name]"),
            yl_variant_label: params.get("metadata[yl_variant_label]") || "",
            yl_qty: params.get("metadata[yl_qty]"),
            yl_subscription_id: params.get("metadata[yl_subscription_id]")
          }
        };
        pendingStore.push(created);
        return new Response(JSON.stringify(created), { status: 200 });
      }
      const singleMatch = s.match(/\/v1\/invoiceitems\/([^/?]+)$/);
      if (singleMatch && method === "GET") {
        const found = pendingStore.find((x) => x.id === singleMatch[1]);
        if (!found)
          return new Response(JSON.stringify({ error: { message: "Not found" } }), { status: 404 });
        return new Response(JSON.stringify(found), { status: 200 });
      }
      if (singleMatch && method === "DELETE") {
        stripeDeletes.push(singleMatch[1]);
        const idx = pendingStore.findIndex((x) => x.id === singleMatch[1]);
        if (idx >= 0) pendingStore.splice(idx, 1);
        return new Response(JSON.stringify({ id: singleMatch[1], deleted: true }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    try {
      // 1. GET /api/orders/subscriptions returns pendingAddons and strips customerId + emailHash
      const listRes = await handleOrdersSubscriptionsGet(
        new Request("https://yallternativeliving.com/api/orders/subscriptions", {
          headers: { Authorization: `Bearer ${tok}` }
        }),
        env,
        "https://yallternativeliving.com"
      );
      const listData = await listRes.json();
      assert.strictEqual(listRes.status, 200);
      const activeSub = listData.subscriptions.find((s) => s.subscriptionId === "sub_addon_active");
      const pausedSub = listData.subscriptions.find((s) => s.subscriptionId === "sub_addon_paused");
      assert.strictEqual(activeSub.customerId, undefined);
      assert.strictEqual(activeSub.emailHash, undefined);
      assert.strictEqual(activeSub.pendingAddons.length, 1);
      assert.strictEqual(activeSub.pendingAddons[0].invoiceItemId, "ii_existing_1");
      assert.strictEqual(activeSub.pendingAddons[0].amountCents, 900);
      assert.deepStrictEqual(pausedSub.pendingAddons, []);

      const nextIp = createIpGenerator("198.51.101");
      const postAddon = (subId, action, payload) =>
        worker.fetch(
          new Request(
            `https://yallternativeliving.com/api/orders/subscriptions/${subId}/${action}`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${tok}`,
                Origin: "https://yallternativeliving.com",
                "CF-Connecting-IP": nextIp()
              },
              body: JSON.stringify(payload)
            }
          ),
          env,
          collectingCtx()
        );

      // 2. Rejections BEFORE calling Stripe POST /v1/invoiceitems
      assert.strictEqual(
        (
          await postAddon("sub_addon_paused", "add-addon", {
            productId: "oatmeal-soap",
            quantity: 1
          })
        ).status,
        409
      );
      assert.strictEqual(
        (
          await postAddon("sub_addon_other", "add-addon", {
            productId: "oatmeal-soap",
            quantity: 1
          })
        ).status,
        404
      );
      for (const badId of [
        "yallternative-gift-card",
        "custom-box-starter",
        "winter-bundle",
        "herbal-workshop"
      ]) {
        const r = await postAddon("sub_addon_active", "add-addon", {
          productId: badId,
          quantity: 1
        });
        assert.strictEqual(r.status, 400, `expected 400 for ${badId}`);
      }
      assert.strictEqual(
        (
          await postAddon("sub_addon_active", "add-addon", {
            productId: "oatmeal-soap",
            quantity: 0
          })
        ).status,
        400
      );
      assert.strictEqual(
        (
          await postAddon("sub_addon_active", "add-addon", {
            productId: "oatmeal-soap",
            quantity: 6
          })
        ).status,
        400
      );
      assert.strictEqual(
        (await postAddon("sub_addon_active", "add-addon", { productId: "oos-salve", quantity: 1 }))
          .status,
        409
      );
      assert.strictEqual(
        (
          await postAddon("sub_addon_active", "add-addon", {
            productId: "body-butter",
            variantLabel: "2 oz",
            quantity: 1
          })
        ).status,
        409
      );
      assert.strictEqual(
        (
          await postAddon("sub_addon_active", "add-addon", {
            productId: "oatmeal-soap",
            quantity: 5
          })
        ).status,
        409
      );
      assert.strictEqual(
        stripeCreates.length,
        0,
        "no Stripe POST should happen on rejected requests"
      );

      // 3. Happy path with variant pricing: $22 + $10 = $32 (3200 cents) x 2
      const okVar = await postAddon("sub_addon_active", "add-addon", {
        productId: "body-butter",
        variantLabel: "8 oz",
        quantity: 2
      });
      assert.strictEqual(okVar.status, 200);
      const okVarData = await okVar.json();
      assert.strictEqual(okVarData.ok, true);
      assert.strictEqual(okVarData.addon.amountCents, 6400);
      assert.strictEqual(okVarData.addon.variantLabel, "8 oz");
      assert.strictEqual(okVarData.addon.quantity, 2);
      assert.strictEqual(okVarData.subscription.pendingAddons.length, 2);
      assert.strictEqual(stripeCreates.length, 1);
      assert.strictEqual(stripeCreates[0].get("unit_amount"), "3200");
      assert.strictEqual(stripeCreates[0].get("quantity"), "2");
      assert.strictEqual(stripeCreates[0].get("metadata[yl_addon]"), "1");
      assert.strictEqual(stripeCreates[0].get("metadata[yl_subscription_id]"), "sub_addon_active");

      // 4. Fill up to 5-item cap and verify 6th is rejected with 409
      for (let k = 0; k < 3; k++) {
        const r = await postAddon("sub_addon_active", "add-addon", {
          productId: "oatmeal-soap",
          quantity: 1
        });
        assert.strictEqual(r.status, 200);
      }
      const capRes = await postAddon("sub_addon_active", "add-addon", {
        productId: "oatmeal-soap",
        quantity: 1
      });
      assert.strictEqual(capRes.status, 409);

      // 5. remove-addon validations and happy path
      assert.strictEqual(
        (await postAddon("sub_addon_active", "remove-addon", { invoiceItemId: "bad_id" })).status,
        400
      );
      assert.strictEqual(
        (await postAddon("sub_addon_active", "remove-addon", { invoiceItemId: "ii_non_addon" }))
          .status,
        404
      );
      // Mark one as already invoiced -> must return 404
      pendingStore.push({
        id: "ii_invoiced_1",
        customer: "cus_addon_1",
        subscription: "sub_addon_active",
        invoice: "in_already_paid",
        amount: 900,
        quantity: 1,
        metadata: { yl_addon: "1", yl_subscription_id: "sub_addon_active" }
      });
      assert.strictEqual(
        (await postAddon("sub_addon_active", "remove-addon", { invoiceItemId: "ii_invoiced_1" }))
          .status,
        404
      );
      // Happy path delete
      const remRes = await postAddon("sub_addon_active", "remove-addon", {
        invoiceItemId: "ii_existing_1"
      });
      assert.strictEqual(remRes.status, 200);
      const remData = await remRes.json();
      assert.strictEqual(remData.ok, true);
      assert.strictEqual(remData.removedInvoiceItemId, "ii_existing_1");
      assert.strictEqual(remData.subscription.pendingAddons.length, 4);
      assert.deepStrictEqual(stripeDeletes, ["ii_existing_1"]);
    } finally {
      global.fetch = prev;
    }
  });

  await test("invoice.paid records one-time add-ons, deducts D1 stock, alerts owner, and invoice.upcoming email lists add-ons", async () => {
    resetSchemaMemo();
    const { extractInvoiceDetails, subscriptionRenewalNoticeEmail } =
      await import("../workers/routes/subscription-emails.js");
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_inv",
        RESEND_API_KEY: "re_test_inv",
        OWNER_ALERT_EMAIL: "owner@yallternativeliving.com",
        SITE_ORIGIN: "https://yallternativeliving.com"
      }
    );
    const email = "renewal-addons@example.com";
    const emailHash = await hashEmail(email);
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_inv_addon_1",
      customerId: "cus_inv_addon_1",
      emailHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      intervalKey: "every-30-days",
      quantity: 1,
      unitAmountCents: 1800,
      currentPeriodEnd: 1900000000000
    });
    // Seed D1 stock for both subscription item and add-on item
    await env.STATE_DB.prepare(
      "INSERT OR REPLACE INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("sleep-salve", 10, 0, 10, Date.now())
      .run();
    await env.STATE_DB.prepare(
      "INSERT OR REPLACE INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("oatmeal-soap", 8, 0, 8, Date.now())
      .run();

    // Put invoiceitem BEFORE subscription line to verify primary line extraction is order-independent
    const invoicePayload = {
      id: "in_addon_paid_1",
      subscription: "sub_inv_addon_1",
      customer: "cus_inv_addon_1",
      customer_email: email,
      customer_name: "Jamie Lee",
      billing_reason: "subscription_cycle",
      amount_paid: 3600,
      amount_due: 3600,
      next_payment_attempt: 1900000000,
      lines: {
        data: [
          {
            type: "invoiceitem",
            description: "Oatmeal Honey Soap (one-time add-on)",
            amount: 1800,
            quantity: 2,
            metadata: {
              yl_addon: "1",
              yl_product_id: "oatmeal-soap",
              yl_product_name: "Oatmeal Honey Soap",
              yl_variant_label: "4 oz",
              yl_qty: "2",
              yl_subscription_id: "sub_inv_addon_1"
            }
          },
          {
            type: "subscription",
            description: "1 × Sleep Salve",
            amount: 1800,
            quantity: 1,
            period: { end: 1902592000 },
            metadata: {
              yl_product_id: "sleep-salve",
              yl_product_name: "Sleep Salve",
              yl_interval_key: "every-30-days"
            }
          }
        ]
      }
    };

    // 1. Verify extractInvoiceDetails & subscriptionRenewalNoticeEmail for invoice.upcoming
    const details = extractInvoiceDetails(invoicePayload);
    assert.strictEqual(details.productLabel, "Sleep Salve");
    assert.strictEqual(details.addons.length, 1);
    assert.strictEqual(details.addons[0], "Oatmeal Honey Soap (4 oz) × 2 — $18.00");

    const notice = subscriptionRenewalNoticeEmail({
      name: "Jamie Lee",
      productLabel: details.productLabel,
      amountCents: details.amountCents,
      renewDate: "March 18, 2030",
      intervalLabel: "Every 30 days",
      addons: details.addons,
      origin: "https://yallternativeliving.com"
    });
    assert.ok(
      notice.html.includes("One-time add-ons"),
      "HTML email must show One-time add-ons row"
    );
    assert.ok(
      notice.html.includes("Oatmeal Honey Soap (4 oz)"),
      "HTML email must list add-on name + variant"
    );
    assert.ok(notice.html.includes("$18.00"), "HTML email must list add-on price");
    assert.ok(notice.text.includes("One-time add-ons:"), "Text email must list One-time add-ons");

    // 2. Verify invoice.paid webhook records both lines, deducts D1 stock, and alerts owner
    const sentEmails = [];
    const prev = global.fetch;
    global.fetch = async (url, init = {}) => {
      const s = String(url);
      if (s.includes("api.resend.com/emails")) {
        sentEmails.push(JSON.parse(String(init.body || "{}")));
        return new Response(JSON.stringify({ id: "re_addon_ok" }), { status: 200 });
      }
      if (s.includes("/v1/customers/cus_inv_addon_1")) {
        return new Response(JSON.stringify({ id: "cus_inv_addon_1", email, name: "Jamie Lee" }), {
          status: 200
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    try {
      const ctx = collectingCtx();
      await processStripeEvent(
        { id: "evt_inv_addon_paid_1", type: "invoice.paid", data: { object: invoicePayload } },
        env,
        ctx
      );
      if (typeof ctx.flush === "function") await ctx.flush();
      else if (Array.isArray(ctx.promises)) await Promise.all(ctx.promises);

      const orderRow = await env.STATE_DB.prepare(
        "SELECT line_items_json, amount_total FROM orders WHERE session_id = ?"
      )
        .bind("in_addon_paid_1")
        .first();
      assert.ok(orderRow, "renewal order must be persisted in D1");
      assert.strictEqual(Number(orderRow.amount_total), 3600);
      const items = JSON.parse(orderRow.line_items_json);
      assert.strictEqual(items.length, 2);
      assert.strictEqual(items[0].productId, "sleep-salve");
      assert.strictEqual(
        items[0].unitCents,
        1800,
        "subscription unitCents must exclude add-on total"
      );
      assert.strictEqual(items[1].productId, "oatmeal-soap");
      assert.strictEqual(items[1].quantity, 2);
      assert.strictEqual(items[1].unitCents, 900);
      assert.strictEqual(items[1].variant, "4 oz");
      assert.strictEqual(items[1].kind, "addon");

      // D1 stock deducted for both items
      const salveStock = await env.STATE_DB.prepare(
        "SELECT on_hand FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve")
        .first();
      const soapStock = await env.STATE_DB.prepare(
        "SELECT on_hand FROM inventory WHERE product_id = ?"
      )
        .bind("oatmeal-soap")
        .first();
      assert.strictEqual(Number(salveStock.on_hand), 9);
      assert.strictEqual(Number(soapStock.on_hand), 6);

      // Owner alert mentions add-ons
      const ownerAlert = sentEmails.find((m) =>
        /Subscription renewed/i.test(String(m.subject || ""))
      );
      assert.ok(ownerAlert, "owner alert email should be sent");
      assert.ok(
        /Oatmeal Honey Soap/i.test(String(ownerAlert.text || "") + String(ownerAlert.html || "")),
        "owner alert should mention attached add-on"
      );
    } finally {
      global.fetch = prev;
    }
  });

  await test("add-addon enforces cumulative stock with existing pending add-ons and order-now checks pending add-on stock & clears pendingAddons", async () => {
    resetSchemaMemo();
    const { default: worker } = await import("../workers/checkout.js");
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");

    const secret = "test-magic-link-secret-addon-cumul";
    const siteOrigin = "https://yallternativeliving.com";
    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        MAGIC_LINK_SECRET: secret,
        SITE_ORIGIN: siteOrigin
      }
    );
    const email = "cumul-addon@example.com";
    const emailHash = await hashEmail(email);
    const tok = (
      await signToken(secret, {
        purpose: ORDERS_SESSION_PURPOSE,
        subject: await sealSubject(secret, emailHash),
        scope: await sealText(secret, email, ORDERS_SESSION_EMAIL_DOMAIN),
        ttlSeconds: 3600
      })
    ).token;

    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_addon_cumul_1",
      customerId: "cus_addon_cumul_1",
      emailHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      variantLabel: "2 oz",
      quantity: 1,
      intervalKey: "every-30-days",
      unitAmountCents: 1800,
      currentPeriodEnd: Date.UTC(2030, 4, 1)
    });
    const now = Date.now();
    await env.STATE_DB.prepare(
      "INSERT INTO inventory (product_id, on_hand, seed_stock, updated_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?)"
    )
      .bind("sleep-salve", 5, 5, now, "scarce-soap", 2, 2, now)
      .run();

    const catalog = {
      products: [
        {
          id: "sleep-salve",
          name: "Sleep Salve",
          category: "salves",
          price: 20,
          stock: 5,
          inStock: true
        },
        {
          id: "scarce-soap",
          name: "Scarce Soap",
          category: "body",
          price: 10,
          stock: 2,
          inStock: true
        }
      ],
      shop: { shippingFlat: 6, freeShippingThreshold: 40 }
    };
    const pendingStore = [
      {
        id: "ii_scarce_1",
        customer: "cus_addon_cumul_1",
        subscription: "sub_addon_cumul_1",
        invoice: null,
        amount: 2000,
        quantity: 2,
        description: "Scarce Soap — One-time add-on",
        metadata: {
          yl_addon: "1",
          yl_product_id: "scarce-soap",
          yl_product_name: "Scarce Soap",
          yl_variant_label: "",
          yl_quantity: "2",
          yl_unit_amount_cents: "1000",
          yl_subscription_id: "sub_addon_cumul_1"
        }
      }
    ];
    const prev = global.fetch;
    global.fetch = async (url, init = {}) => {
      const s = String(url);
      const method = String((init && init.method) || "GET").toUpperCase();
      if (s.includes("/assets/data/products.json")) {
        return new Response(JSON.stringify(catalog), { status: 200 });
      }
      if (s.includes("/assets/data/content.json")) {
        return new Response(JSON.stringify({ site: {} }), { status: 200 });
      }
      if (s.includes("/assets/data/events.json")) {
        return new Response(JSON.stringify({ upcoming: [], workshops: [], past: [] }), {
          status: 200
        });
      }
      if (s.includes("/v1/invoiceitems?") && method === "GET") {
        return new Response(JSON.stringify({ data: pendingStore }), { status: 200 });
      }
      if (s.includes("/v1/subscriptions/sub_addon_cumul_1") && method === "GET") {
        return new Response(
          JSON.stringify({
            id: "sub_addon_cumul_1",
            status: "active",
            metadata: { yl_product_id: "sleep-salve", yl_variant_label: "2 oz" }
          }),
          { status: 200 }
        );
      }
      if (s.includes("/v1/subscriptions/sub_addon_cumul_1") && method === "POST") {
        return new Response(
          JSON.stringify({
            id: "sub_addon_cumul_1",
            status: "active",
            current_period_end: Math.floor(Date.UTC(2030, 5, 1) / 1000)
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };
    try {
      const nextIp = createIpGenerator("198.51.102");
      // Repeat add-addon for scarce-soap (2 already pending, only 2 on_hand) must fail 409
      const dupRes = await worker.fetch(
        new Request(
          "https://yallternativeliving.com/api/orders/subscriptions/sub_addon_cumul_1/add-addon",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${tok}`,
              Origin: siteOrigin,
              "CF-Connecting-IP": nextIp()
            },
            body: JSON.stringify({ productId: "scarce-soap", quantity: 1 })
          }
        ),
        env
      );
      assert.strictEqual(
        dupRes.status,
        409,
        "cumulative stock check must reject add-addon exceeding remaining stock alongside existing pending add-ons"
      );

      // Drop scarce-soap on_hand to 1 -> order-now must reject 409 because pending add-on needs 2
      await env.STATE_DB.prepare("UPDATE inventory SET on_hand = 1 WHERE product_id = ?")
        .bind("scarce-soap")
        .run();
      const oosNowRes = await worker.fetch(
        new Request(
          "https://yallternativeliving.com/api/orders/subscriptions/sub_addon_cumul_1/order-now",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${tok}`,
              Origin: siteOrigin,
              "CF-Connecting-IP": nextIp()
            },
            body: JSON.stringify({})
          }
        ),
        env
      );
      assert.strictEqual(
        oosNowRes.status,
        409,
        "order-now must reject when an attached pending add-on lacks stock"
      );

      // Restore scarce-soap stock to 3 -> order-now succeeds and clears pendingAddons: []
      await env.STATE_DB.prepare("UPDATE inventory SET on_hand = 3 WHERE product_id = ?")
        .bind("scarce-soap")
        .run();
      const okNowRes = await worker.fetch(
        new Request(
          "https://yallternativeliving.com/api/orders/subscriptions/sub_addon_cumul_1/order-now",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${tok}`,
              Origin: siteOrigin,
              "CF-Connecting-IP": nextIp()
            },
            body: JSON.stringify({})
          }
        ),
        env
      );
      const okNowData = await okNowRes.json();
      assert.strictEqual(okNowRes.status, 200);
      assert.deepStrictEqual(
        okNowData.subscription.pendingAddons,
        [],
        "order-now response must clear pendingAddons once swept onto immediate invoice"
      );
      assert.strictEqual(
        okNowData.subscription.appliedDiscount,
        null,
        "order-now response must clear appliedDiscount once immediate renewal is triggered"
      );
    } finally {
      global.fetch = prev;
    }
  });

  await test("PR #1118: cadence, swap (on targetItem), and add-addon preserve/fallback tax_behavior and cache isTaxEnabled(env, ctx)", async () => {
    resetSchemaMemo();
    const { default: worker } = await import("../workers/checkout.js");
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");
    const { resetTaxStatusCache } = await import("../workers/checkout-internals.js");
    const secret = "test-magic-link-secret-0123456789";
    const siteOrigin = "https://yallternativeliving.com";
    const email = "taxbehav@example.com";
    const emailHash = await hashEmail(email);
    const tok = (
      await signToken(secret, {
        purpose: ORDERS_SESSION_PURPOSE,
        subject: await sealSubject(secret, emailHash),
        scope: await sealText(secret, email, ORDERS_SESSION_EMAIL_DOMAIN),
        ttlSeconds: 3600
      })
    ).token;
    const nextIp = createIpGenerator(198, 51, 100, 120);

    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_taxbehav",
        MAGIC_LINK_SECRET: secret,
        SITE_ORIGIN: siteOrigin
      }
    );
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_tax_multi_1",
      customerId: "cus_tax_1",
      emailHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve + 1 more",
      variantLabel: "2 oz",
      quantity: 2,
      intervalKey: "every-30-days",
      unitAmountCents: 3870,
      currentPeriodEnd: Date.now() + 20 * 86400 * 1000
    });
    const catalog = {
      products: [
        {
          id: "sleep-salve",
          name: "Sleep Salve",
          category: "salves",
          price: 20,
          inStock: true,
          variants: {
            label: "Size",
            options: [
              { label: "2 oz", priceDelta: 0, stock: 10 },
              { label: "4 oz", priceDelta: 5, stock: 10 }
            ]
          }
        },
        {
          id: "bath-soak",
          name: "Bath Soak",
          category: "soaks",
          price: 23,
          inStock: true,
          variants: {
            label: "Scent",
            options: [
              { label: "Lavender", priceDelta: 0, stock: 10 },
              { label: "Eucalyptus", priceDelta: 0, stock: 10 }
            ]
          }
        }
      ],
      bundles: []
    };

    const postedBodies = [];
    const invoiceItemBodies = [];
    let taxProbeCalls = 0;
    let taxProbeActive = true;
    let liveSubPayload = {
      id: "sub_tax_multi_1",
      status: "active",
      automatic_tax: { enabled: false },
      metadata: {
        yl_subscribe_items: JSON.stringify([
          { id: "sleep-salve", q: 1, v: "2 oz" },
          { id: "bath-soak", q: 1, v: "Lavender" }
        ])
      },
      items: {
        data: [
          {
            id: "si_tax_1",
            quantity: 1,
            price: {
              product: "prod_tax_1",
              currency: "usd",
              unit_amount: 1800,
              tax_behavior: "inclusive",
              recurring: { interval: "month", interval_count: 1 }
            }
          },
          {
            id: "si_tax_2",
            quantity: 1,
            price: {
              product: "prod_tax_2",
              currency: "usd",
              unit_amount: 2070,
              tax_behavior: "unspecified",
              recurring: { interval: "month", interval_count: 1 }
            }
          }
        ]
      }
    };

    const taxCachePuts = [];
    const prevCaches = global.caches;
    global.caches = {
      default: {
        match: async () => undefined,
        put: async (req, res) => {
          taxCachePuts.push({
            url: String(req),
            body: await res
              .clone()
              .json()
              .catch(() => null)
          });
        }
      }
    };
    const prev = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      const method = (init && init.method) || "GET";
      if (s.includes("/assets/data/products.json")) {
        return new Response(JSON.stringify(catalog), { status: 200 });
      }
      if (s.includes("/v1/tax/settings")) {
        taxProbeCalls += 1;
        return new Response(JSON.stringify({ status: taxProbeActive ? "active" : "pending" }), {
          status: 200
        });
      }
      if (s.includes("/v1/invoiceitems") && method === "GET") {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (s.includes("/v1/invoiceitems") && method === "POST") {
        invoiceItemBodies.push(new URLSearchParams(String(init.body || "")));
        return new Response(
          JSON.stringify({
            id: "ii_tax_1",
            customer: "cus_tax_1",
            subscription: "sub_tax_multi_1",
            amount: 2000,
            quantity: 1,
            metadata: { yl_addon: "1", yl_product_id: "sleep-salve", yl_variant_label: "2 oz" }
          }),
          { status: 200 }
        );
      }
      if (s.includes("/v1/subscriptions/sub_tax_multi_1") && method === "GET") {
        return new Response(JSON.stringify(liveSubPayload), { status: 200 });
      }
      if (s.includes("/v1/subscriptions/sub_tax_multi_1") && method === "POST") {
        postedBodies.push(new URLSearchParams(String(init.body || "")));
        return new Response(
          JSON.stringify({
            id: "sub_tax_multi_1",
            status: "active",
            current_period_end: 1900000000
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };

    try {
      // 1. Cadence preserves item0=inclusive and falls back item1=exclusive via single tax probe
      if (typeof resetTaxStatusCache === "function") resetTaxStatusCache();
      const ctx1 = collectingCtx();
      const cadRes = await worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/sub_tax_multi_1/cadence`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tok}`,
            Origin: siteOrigin,
            "CF-Connecting-IP": nextIp()
          },
          body: JSON.stringify({ intervalKey: "every-60-days" })
        }),
        env,
        ctx1
      );
      await ctx1.settle();
      assert.strictEqual(cadRes.status, 200);
      assert.strictEqual(postedBodies[0].get("items[0][price_data][tax_behavior]"), "inclusive");
      assert.strictEqual(postedBodies[0].get("items[1][price_data][tax_behavior]"), "exclusive");
      assert.strictEqual(taxProbeCalls, 1, "isTaxEnabled should probe once across multi-item loop");
      assert.ok(taxCachePuts.some((p) => p.body && p.body.active === true));

      // 2. Swap on item 2 (targetItem != item0) resolves targetItem's tax_behavior (NOT item0's inclusive!)
      liveSubPayload.items.data[1].price.tax_behavior = "exclusive";
      const swapRes = await worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/sub_tax_multi_1/swap`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tok}`,
            Origin: siteOrigin,
            "CF-Connecting-IP": nextIp()
          },
          body: JSON.stringify({ stripeItemId: "si_tax_2", variantLabel: "Eucalyptus" })
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(swapRes.status, 200);
      assert.strictEqual(
        postedBodies[1].get("items[0][price_data][tax_behavior]"),
        "exclusive",
        "swap must resolve tax_behavior from targetItem, not item0"
      );

      // 3. add-addon passes ctx to isTaxEnabled(env, ctx) and sets exclusive + tax_code
      taxCachePuts.length = 0;
      if (typeof resetTaxStatusCache === "function") resetTaxStatusCache();
      const ctxAddon = collectingCtx();
      const addonRes = await worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/sub_tax_multi_1/add-addon`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tok}`,
            Origin: siteOrigin,
            "CF-Connecting-IP": nextIp()
          },
          body: JSON.stringify({ productId: "sleep-salve", variantLabel: "2 oz", quantity: 1 })
        }),
        env,
        ctxAddon
      );
      await ctxAddon.settle();
      assert.strictEqual(addonRes.status, 200);
      assert.strictEqual(invoiceItemBodies[0].get("tax_behavior"), "exclusive");
      assert.strictEqual(invoiceItemBodies[0].get("tax_code"), "txcd_99999999");
      assert.ok(taxCachePuts.some((p) => p.body && p.body.active === true));

      // 4. Tax disabled omits tax_behavior
      taxProbeActive = false;
      if (typeof resetTaxStatusCache === "function") resetTaxStatusCache();
      liveSubPayload.items.data[1].price.tax_behavior = "unspecified";
      const swapOffRes = await worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/sub_tax_multi_1/swap`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tok}`,
            Origin: siteOrigin,
            "CF-Connecting-IP": nextIp()
          },
          body: JSON.stringify({ stripeItemId: "si_tax_2", variantLabel: "Eucalyptus" })
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(swapOffRes.status, 200);
      assert.strictEqual(postedBodies[2].get("items[0][price_data][tax_behavior]"), null);
    } finally {
      global.fetch = prev;
      global.caches = prevCaches;
    }
  });

  await test("PR #1120 + #1127 + red-team: catalog-only add-ons, coalesced GET hydration, multi-item quantity/swap, and cumulative stock across all 4 mutators", async () => {
    resetSchemaMemo();
    const { default: worker } = await import("../workers/checkout.js");
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");
    const secret = "test-magic-link-secret-0123456789";
    const siteOrigin = "https://yallternativeliving.com";
    const email = "multiwave@example.com";
    const emailHash = await hashEmail(email);
    const tok = (
      await signToken(secret, {
        purpose: ORDERS_SESSION_PURPOSE,
        subject: await sealSubject(secret, emailHash),
        scope: await sealText(secret, email, ORDERS_SESSION_EMAIL_DOMAIN),
        ttlSeconds: 3600
      })
    ).token;
    const nextIp = createIpGenerator(198, 51, 100, 140);

    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_multiwave",
        MAGIC_LINK_SECRET: secret,
        SITE_ORIGIN: siteOrigin
      }
    );
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_wave_multi_1",
      customerId: "cus_wave_1",
      emailHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve + 1 more",
      variantLabel: "2 oz",
      quantity: 2,
      intervalKey: "every-30-days",
      unitAmountCents: 3600,
      currentPeriodEnd: Date.now() + 20 * 86400 * 1000
    });
    await env.STATE_DB.prepare(
      "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("sleep-salve::2-oz", 4, 0, 4, Date.now())
      .run();
    await env.STATE_DB.prepare(
      "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("sleep-salve::4-oz", 3, 0, 3, Date.now())
      .run();

    const catalog = {
      products: [
        {
          id: "sleep-salve",
          name: "Sleep Salve",
          category: "salves",
          price: 20,
          inStock: true,
          variants: {
            label: "Size",
            options: [
              { label: "2 oz", priceDelta: 0, stock: 4 },
              { label: "4 oz", priceDelta: 5, stock: 3 }
            ]
          }
        },
        {
          id: "ticket-salve-class",
          name: "Salve Workshop Seat",
          category: "salves",
          price: 45,
          isTicket: true,
          inStock: true
        },
        {
          id: "unprefixed-fake-bundle",
          name: "Sneaky Bundle Product",
          category: "salves",
          price: 35,
          productIds: ["sleep-salve"],
          inStock: true
        }
      ],
      bundles: [
        { id: "cozy-set", name: "Cozy Set", price: 32, productIds: ["sleep-salve"], inStock: true }
      ]
    };

    let catalogFetches = 0;
    const perSubGets = [];
    const customerListGets = [];
    const stripePosts = [];
    let pendingAddons = [
      {
        id: "ii_wave_addon_1",
        customer: "cus_wave_1",
        subscription: "sub_wave_multi_1",
        amount: 2000,
        quantity: 1,
        metadata: {
          yl_addon: "1",
          yl_product_id: "sleep-salve",
          yl_product_name: "Sleep Salve",
          yl_variant_label: "4 oz",
          yl_quantity: "1",
          yl_unit_amount_cents: "2500"
        }
      }
    ];
    // Stale yl_subscribe_items says qty=1 for item 2, while live Stripe item.quantity is 2!
    let liveSub = {
      id: "sub_wave_multi_1",
      customer: "cus_wave_1",
      status: "active",
      discounts: [
        {
          id: "di_wave_1",
          promotion_code: { id: "promo_wave_1", code: "YL-WAVE-5" },
          coupon: { id: "cpn_wave_1", amount_off: 500, duration: "once", valid: true }
        }
      ],
      metadata: {
        yl_subscribe_items: JSON.stringify([
          { id: "sleep-salve", q: 1, v: "2 oz" },
          { id: "sleep-salve", q: 1, v: "4 oz" }
        ])
      },
      items: {
        data: [
          {
            id: "si_wave_1",
            quantity: 1,
            price: {
              product: "prod_wave_1",
              currency: "usd",
              unit_amount: 1800,
              recurring: { interval: "month", interval_count: 1 }
            }
          },
          {
            id: "si_wave_2",
            quantity: 2,
            price: {
              product: "prod_wave_2",
              currency: "usd",
              unit_amount: 2250,
              recurring: { interval: "month", interval_count: 1 }
            }
          }
        ]
      }
    };

    const prev = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      const method = (init && init.method) || "GET";
      if (s.includes("/assets/data/products.json")) {
        catalogFetches += 1;
        return new Response(JSON.stringify(catalog), { status: 200 });
      }
      if (s.includes("/v1/invoiceitems") && method === "GET") {
        return new Response(JSON.stringify({ data: pendingAddons }), { status: 200 });
      }
      if (s.includes("/v1/subscriptions?customer=")) {
        customerListGets.push(s);
        return new Response(JSON.stringify({ data: [liveSub] }), { status: 200 });
      }
      if (s.includes("/v1/subscriptions/sub_wave_multi_1") && method === "GET") {
        perSubGets.push(s);
        return new Response(JSON.stringify(liveSub), { status: 200 });
      }
      if (s.includes("/v1/subscriptions/sub_wave_multi_1") && method === "POST") {
        const params = new URLSearchParams(String((init && init.body) || ""));
        stripePosts.push(params);
        return new Response(
          JSON.stringify({
            id: "sub_wave_multi_1",
            status: "active",
            current_period_end: 1900000000
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };

    const callPost = (action, body) =>
      worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/sub_wave_multi_1/${action}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tok}`,
            Origin: siteOrigin,
            "CF-Connecting-IP": nextIp()
          },
          body: JSON.stringify(body || {})
        }),
        env,
        collectingCtx()
      );

    try {
      // 1. Coalesced GET /api/orders/subscriptions uses ONE batched customer list call (zero per-sub GETs)
      const listRes = await worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions`, {
          headers: { Authorization: `Bearer ${tok}`, Origin: siteOrigin }
        }),
        env,
        collectingCtx()
      );
      const listData = await listRes.json();
      assert.strictEqual(listRes.status, 200);
      assert.strictEqual(
        customerListGets.length,
        1,
        "one batched Stripe customer subscriptions GET"
      );
      assert.strictEqual(perSubGets.length, 0, "zero N+1 per-subscription GETs on list");
      assert.strictEqual(catalogFetches, 1, "catalog loaded once for multi-item hydration");
      assert.strictEqual(listData.subscriptions[0].isMultiItem, true);
      assert.strictEqual(listData.subscriptions[0].items.length, 2);
      assert.strictEqual(listData.subscriptions[0].items[1].quantity, 2);
      assert.strictEqual(listData.subscriptions[0].appliedDiscount.code, "YL-WAVE-5");

      // 2. #1120 catalog-only add-on rejections (tickets, unprefixed bundles, productIds)
      for (const badId of [
        "ticket-salve-class",
        "cozy-set",
        "bundle-cozy-set",
        "unprefixed-fake-bundle"
      ]) {
        const badRes = await callPost("add-addon", { productId: badId, quantity: 1 });
        assert.strictEqual(badRes.status, 400, `add-addon must reject ${badId} with 400`);
      }

      // 3. Cumulative stock across live Stripe item quantity (2) + pending add-on (1) = 3 for 4 oz (on_hand=3):
      //    - add-addon of +1 (total 4 > 3) -> 409! (Even though stale yl_subscribe_items said qty=1!)
      const addonOverRes = await callPost("add-addon", {
        productId: "sleep-salve",
        variantLabel: "4 oz",
        quantity: 1
      });
      assert.strictEqual(
        addonOverRes.status,
        409,
        "add-addon must use live Stripe item.quantity + pending add-ons"
      );

      //    - quantity raising si_wave_2 from 2 -> 3 (3 + 1 addon = 4 > 3) -> 409!
      const qtyOverRes = await callPost("quantity", { stripeItemId: "si_wave_2", quantity: 3 });
      assert.strictEqual(
        qtyOverRes.status,
        409,
        "quantity must enforce cumulative stock with pending add-ons"
      );

      //    - swap moving si_wave_1 (qty 1) from 2 oz -> 4 oz (1 + sibling 2 + addon 1 = 4 > 3) -> 409!
      const swapOverRes = await callPost("swap", {
        stripeItemId: "si_wave_1",
        variantLabel: "4 oz"
      });
      assert.strictEqual(
        swapOverRes.status,
        409,
        "swap must enforce cumulative stock across multi-item siblings + pending add-ons"
      );

      //    - order-now when stock drops to 2 (needs 2 live + 1 addon = 3 > 2) -> 409!
      await env.STATE_DB.prepare("UPDATE inventory SET on_hand = 2 WHERE product_id = ?")
        .bind("sleep-salve::4-oz")
        .run();
      const nowOverRes = await callPost("order-now", {});
      assert.strictEqual(
        nowOverRes.status,
        409,
        "order-now must enforce cumulative stock using live Stripe item.quantity + pending add-ons"
      );

      // Restore 4 oz stock to 3 before happy-path multi-item quantity & swap checks
      await env.STATE_DB.prepare("UPDATE inventory SET on_hand = 3 WHERE product_id = ?")
        .bind("sleep-salve::4-oz")
        .run();

      // 4. Multi-item quantity & swap happy path + invalid/omitted stripeItemId checks
      assert.strictEqual((await callPost("quantity", { quantity: 2 })).status, 409);
      assert.strictEqual(
        (await callPost("quantity", { stripeItemId: "bad", quantity: 2 })).status,
        400
      );
      assert.strictEqual(
        (await callPost("quantity", { stripeItemId: "si_other_999", quantity: 2 })).status,
        404
      );

      const qtyOk = await callPost("quantity", { stripeItemId: "si_wave_1", quantity: 2 });
      const qtyOkData = await qtyOk.json();
      assert.strictEqual(qtyOk.status, 200);
      assert.strictEqual(qtyOkData.subscription.quantity, 4);
      assert.strictEqual(qtyOkData.subscription.items[0].quantity, 2);
      assert.strictEqual(stripePosts[0].get("items[0][id]"), "si_wave_1");
      assert.strictEqual(stripePosts[0].get("items[0][quantity]"), "2");

      // Swap si_wave_2 (4 oz -> 2 oz): needs 1 (si_wave_1) + 2 (si_wave_2) = 3 <= 4 on_hand -> 200!
      const swapOk = await callPost("swap", { stripeItemId: "si_wave_2", variantLabel: "2 oz" });
      const swapOkData = await swapOk.json();
      assert.strictEqual(swapOk.status, 200);
      assert.strictEqual(swapOkData.subscription.items[1].variantLabel, "2 oz");
      assert.strictEqual(stripePosts[1].get("items[0][id]"), "si_wave_2");
      assert.strictEqual(stripePosts[1].get("metadata[yl_variant_label]"), null);
    } finally {
      global.fetch = prev;
    }
  });

  await test("PR #1137 + red-team: apply-reward site flags, Stripe promo validation, TOCTOU lock, 35m non-expiry, cancel-before-billing release, and unexpanded di_... invoice.paid settlement", async () => {
    resetSchemaMemo();
    const { default: worker } = await import("../workers/checkout.js");
    const { upsertSubscription } = await import("../workers/state/subscriptions.js");
    const { recordReward, listActiveRewards } = await import("../workers/state/loyalty.js");
    const { saveReferralAttribution, listActiveReferralRewards } =
      await import("../workers/state/referrals.js");
    const {
      countPromoRedemptions,
      isPromoExhaustedInD1,
      reservePromoRedemption,
      sweepStalePromoHolds
    } = await import("../workers/state/promo-redemptions.js");
    const { revokeReferralForOrder } = await import("../workers/routes/referrals.js");

    const secret = "test-magic-link-secret-0123456789";
    const siteOrigin = "https://yallternativeliving.com";
    const email = "rewarder@example.com";
    const emailHash = await hashEmail(email);
    const tok = (
      await signToken(secret, {
        purpose: ORDERS_SESSION_PURPOSE,
        subject: await sealSubject(secret, emailHash),
        scope: await sealText(secret, email, ORDERS_SESSION_EMAIL_DOMAIN),
        ttlSeconds: 3600
      })
    ).token;
    const nextIp = createIpGenerator(198, 51, 100, 170);

    const env = await makeWorkerEnv(
      {},
      {
        STRIPE_SECRET_KEY: "sk_test_rewards",
        MAGIC_LINK_SECRET: secret,
        SITE_ORIGIN: siteOrigin
      }
    );
    const now = Date.now();
    const futureExp = Math.floor(now / 1000) + 30 * 86400;

    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_rw_1",
      customerId: "cus_rw_1",
      emailHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      quantity: 1,
      intervalKey: "every-30-days",
      unitAmountCents: 1800,
      currentPeriodEnd: now + 20 * 86400 * 1000
    });
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_rw_2",
      customerId: "cus_rw_1",
      emailHash,
      status: "active",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      quantity: 1,
      intervalKey: "every-30-days",
      unitAmountCents: 1800,
      currentPeriodEnd: now + 20 * 86400 * 1000
    });
    await upsertSubscription(env.STATE_DB, {
      subscriptionId: "sub_rw_cheap",
      customerId: "cus_rw_1",
      emailHash,
      status: "active",
      productId: "lip-balm",
      productName: "Lip Balm",
      quantity: 1,
      intervalKey: "every-30-days",
      unitAmountCents: 525,
      currentPeriodEnd: now + 20 * 86400 * 1000
    });

    await recordReward(
      env.STATE_DB,
      {
        id: "rw_alt_1",
        email,
        code: "YL-ALT-5",
        promoId: "promo_alt_1",
        amountCents: 500,
        pointsSpent: 100,
        expiresAt: futureExp
      },
      now
    );
    await recordReward(
      env.STATE_DB,
      {
        id: "rw_forever",
        email,
        code: "YL-FOREVER",
        promoId: "promo_forever",
        amountCents: 500,
        pointsSpent: 100,
        expiresAt: futureExp
      },
      now
    );
    await recordReward(
      env.STATE_DB,
      {
        id: "rw_minspend",
        email,
        code: "YL-MIN25",
        promoId: "promo_min25",
        amountCents: 500,
        pointsSpent: 100,
        expiresAt: futureExp
      },
      now
    );
    await saveReferralAttribution(
      env.STATE_DB,
      {
        referredSessionId: "cs_referred_rw_1",
        referrerCanonical: email,
        referrerEmailHash: emailHash,
        referredCanonicalHash: await hashEmail("friend@example.com"),
        friendCode: "FRIEND5",
        friendPromoId: "promo_friend_1",
        rewardPromoId: "promo_ref_1",
        rewardCode: "YL-REF-5",
        rewardExpiresAt: futureExp,
        status: "rewarded"
      },
      now
    );
    await env.STATE_DB.prepare(
      "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("sleep-salve", 5, 0, 5, now)
      .run();

    let siteConfig = { enablePromoCodes: true, enableLoyaltyPoints: true };
    const promoFixtures = {
      promo_alt_1: {
        id: "promo_alt_1",
        code: "YL-ALT-5",
        active: true,
        max_redemptions: 1,
        times_redeemed: 0,
        coupon: { id: "cpn_alt_5", valid: true, duration: "once", amount_off: 500 }
      },
      promo_ref_1: {
        id: "promo_ref_1",
        code: "YL-REF-5",
        active: true,
        max_redemptions: 1,
        times_redeemed: 0,
        coupon: { id: "cpn_ref_5", valid: true, duration: "once", amount_off: 500 }
      },
      promo_forever: {
        id: "promo_forever",
        code: "YL-FOREVER",
        active: true,
        max_redemptions: 1,
        times_redeemed: 0,
        coupon: { id: "cpn_forever", valid: true, duration: "forever", amount_off: 500 }
      },
      promo_min25: {
        id: "promo_min25",
        code: "YL-MIN25",
        active: true,
        max_redemptions: 1,
        times_redeemed: 0,
        restrictions: { minimum_amount: 2500 },
        coupon: { id: "cpn_min25", valid: true, duration: "once", amount_off: 500 }
      }
    };
    const subDiscounts = { sub_rw_1: [], sub_rw_2: [], sub_rw_cheap: [] };
    const subAmounts = { sub_rw_1: 1800, sub_rw_2: 1800, sub_rw_cheap: 525 };
    let failNextAttach = false;
    let attachPostCount = 0;
    let expandedInvoiceFetches = 0;

    const prev = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      const method = (init && init.method) || "GET";
      if (s.includes("/assets/data/content.json")) {
        return new Response(JSON.stringify({ site: siteConfig }), { status: 200 });
      }
      if (s.includes("/v1/promotion_codes/") && method === "GET") {
        const id = decodeURIComponent(s.split("/v1/promotion_codes/")[1].split("?")[0]);
        const fixture = promoFixtures[id];
        if (!fixture) return new Response("not found", { status: 404 });
        return new Response(JSON.stringify(fixture), { status: 200 });
      }
      if (s.includes("/v1/promotion_codes/") && method === "POST") {
        const id = decodeURIComponent(s.split("/v1/promotion_codes/")[1].split("?")[0]);
        if (promoFixtures[id]) promoFixtures[id].active = false;
        return new Response(JSON.stringify({ id, active: false }), { status: 200 });
      }
      if (s.includes("/v1/subscriptions/") && method === "GET") {
        const sid = decodeURIComponent(s.split("/v1/subscriptions/")[1].split("?")[0]);
        return new Response(
          JSON.stringify({
            id: sid,
            status: "active",
            discounts: subDiscounts[sid] || [],
            items: {
              data: [
                { id: `si_${sid}`, quantity: 1, price: { unit_amount: subAmounts[sid] || 1800 } }
              ]
            }
          }),
          { status: 200 }
        );
      }
      if (s.includes("/v1/subscriptions/") && method === "POST") {
        attachPostCount += 1;
        if (failNextAttach) {
          failNextAttach = false;
          return new Response(JSON.stringify({ error: { message: "boom" } }), { status: 500 });
        }
        const sid = decodeURIComponent(s.split("/v1/subscriptions/")[1].split("?")[0]);
        const params = new URLSearchParams(String((init && init.body) || ""));
        const pid = params.get("discounts[0][promotion_code]");
        const pObj = promoFixtures[pid];
        subDiscounts[sid] = [
          { id: `di_${sid}`, promotion_code: pObj, coupon: pObj && pObj.coupon }
        ];
        return new Response(
          JSON.stringify({ id: sid, status: "active", discounts: subDiscounts[sid] }),
          { status: 200 }
        );
      }
      if (s.includes("/v1/invoices/in_unexp_1?expand[]=discounts.promotion_code")) {
        expandedInvoiceFetches += 1;
        return new Response(
          JSON.stringify({
            id: "in_unexp_1",
            subscription: "sub_rw_1",
            discounts: [
              {
                id: "di_unexp_1",
                promotion_code: {
                  id: "promo_alt_1",
                  code: "YL-ALT-5",
                  coupon: { id: "cpn_alt_5", amount_off: 500 }
                }
              }
            ]
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };

    const applyReward = (sid, code) =>
      worker.fetch(
        new Request(`${siteOrigin}/api/orders/subscriptions/${sid}/apply-reward`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tok}`,
            Origin: siteOrigin,
            "CF-Connecting-IP": nextIp()
          },
          body: JSON.stringify({ code })
        }),
        env,
        collectingCtx()
      );

    try {
      // 1. Site feature flags gate apply-reward (enablePromoCodes / enableLoyaltyPoints)
      siteConfig = { enablePromoCodes: false, enableLoyaltyPoints: true };
      assert.strictEqual((await applyReward("sub_rw_1", "YL-ALT-5")).status, 404);
      siteConfig = { enablePromoCodes: true, enableLoyaltyPoints: false };
      assert.strictEqual((await applyReward("sub_rw_1", "YL-ALT-5")).status, 404);
      siteConfig = { enablePromoCodes: true, enableLoyaltyPoints: true };

      // 2. Pre-attach Stripe validations: duration !== "once", restrictions.minimum_amount, min charge
      assert.strictEqual(
        (await applyReward("sub_rw_1", "YL-FOREVER")).status,
        400,
        "non-once coupon duration must be rejected"
      );
      assert.strictEqual(
        (await applyReward("sub_rw_1", "YL-MIN25")).status,
        400,
        "minimum_amount above subscription subtotal must be rejected"
      );
      assert.strictEqual(
        (await applyReward("sub_rw_cheap", "YL-ALT-5")).status,
        400,
        "subtotal < discount + STRIPE_MIN_CHARGE_CENTS must be rejected"
      );
      assert.strictEqual(attachPostCount, 0, "no Stripe subscription update on rejected promos");

      // 3. Stripe attach failure releases promo_redemptions hold immediately
      failNextAttach = true;
      assert.strictEqual((await applyReward("sub_rw_1", "YL-ALT-5")).status, 502);
      assert.strictEqual(
        (await isPromoExhaustedInD1(env, { id: "promo_alt_1", max_redemptions: 1 })).valueOf(),
        false,
        "failed Stripe attach must release sub_% hold"
      );

      // 4. Concurrent TOCTOU race across sub_rw_1 and sub_rw_2 for the SAME reward: only ONE wins
      attachPostCount = 0;
      const [r1, r2] = await Promise.all([
        applyReward("sub_rw_1", "YL-ALT-5"),
        applyReward("sub_rw_2", "YL-ALT-5")
      ]);
      const statuses = [r1.status, r2.status].sort();
      assert.deepStrictEqual(statuses, [200, 409], "only one concurrent apply-reward may succeed");
      assert.strictEqual(attachPostCount, 1, "Stripe POST fires only once under TOCTOU race");
      const winnerSubId = r1.status === 200 ? "sub_rw_1" : "sub_rw_2";

      // 5. While attached (unbilled): loyalty_rewards stays 'active', sub_% hold does NOT expire after 35m,
      //    checkout cannot double-spend it, and listActiveRewards hides it!
      const altRowBeforeInvoice = await env.STATE_DB.prepare(
        "SELECT status FROM loyalty_rewards WHERE id = ?"
      )
        .bind("rw_alt_1")
        .first();
      assert.strictEqual(altRowBeforeInvoice.status, "active");
      const afterTwoHours = Date.now() + 2 * 60 * 60 * 1000;
      assert.strictEqual(
        (await countPromoRedemptions(env.STATE_DB, "promo_alt_1", null, afterTwoHours)).promoCount,
        1,
        "sub_% hold must stay active past 35m TTL"
      );
      assert.strictEqual(
        await isPromoExhaustedInD1(env, { id: "promo_alt_1", max_redemptions: 1 }, afterTwoHours),
        true,
        "isPromoExhaustedInD1 must treat active sub_% hold as unavailable"
      );
      const swept = await sweepStalePromoHolds(env.STATE_DB, afterTwoHours);
      assert.strictEqual(swept.released, 0, "sweepStalePromoHolds must not expire sub_% holds");
      const checkoutRace = await reservePromoRedemption(
        env.STATE_DB,
        {
          sessionId: "cs_race_1",
          promoId: "promo_alt_1",
          code: "YL-ALT-5",
          maxPromoRedemptions: 1
        },
        afterTwoHours
      );
      assert.strictEqual(checkoutRace.ok, false, "checkout cannot double-spend a sub-held reward");
      const activeVaultWhileHeld = await listActiveRewards(env.STATE_DB, email, now);
      assert.strictEqual(
        activeVaultWhileHeld.some((r) => r.promoId === "promo_alt_1"),
        false,
        "listActiveRewards must hide rewards currently held on a subscription"
      );

      // 6. Cancel-before-billing lifecycle on referral reward:
      //    Attach promo_ref_1 to the other sub -> listActiveReferralRewards hides it ->
      //    customer.subscription.deleted releases hold -> reward becomes available again!
      const otherSubId = winnerSubId === "sub_rw_1" ? "sub_rw_2" : "sub_rw_1";
      const refAttachRes = await applyReward(otherSubId, "YL-REF-5");
      assert.strictEqual(refAttachRes.status, 200);
      assert.strictEqual(
        (await listActiveReferralRewards(env.STATE_DB, email, now)).some(
          (r) => r.promoId === "promo_ref_1"
        ),
        false,
        "listActiveReferralRewards must hide referral rewards held on a subscription"
      );
      await processStripeEvent(
        {
          id: "evt_sub_del_cancel_1",
          type: "customer.subscription.deleted",
          data: { object: { id: otherSubId, customer: "cus_rw_1", status: "canceled" } }
        },
        env,
        null
      );
      assert.strictEqual(
        await isPromoExhaustedInD1(env, { id: "promo_ref_1", max_redemptions: 1 }, afterTwoHours),
        false,
        "customer.subscription.deleted must release unbilled sub_% promo hold"
      );
      assert.strictEqual(
        (await listActiveReferralRewards(env.STATE_DB, email, now)).some(
          (r) => r.promoId === "promo_ref_1"
        ),
        true,
        "canceled-before-billing referral reward must reappear as available"
      );
      // Refunding the referred order before billing revokes cleanly without false clawback
      const revokeRes = await revokeReferralForOrder(
        env,
        "cs_referred_rw_1",
        "order_refunded",
        now
      );
      assert.strictEqual(revokeRes.revoked, true);
      assert.strictEqual(revokeRes.alreadyRedeemed, false);

      // 7. invoice.paid with unexpanded string discount ID ("di_unexp_1") AND fully discounted
      //    immediate renewal (amount_paid=0, subtotal=1800) expands invoice, marks reward redeemed,
      //    commits promo_redemptions (releasing sub_% hold), records order, and decrements stock!
      const invOutcome = await processStripeEvent(
        {
          id: "evt_inv_unexp_1",
          type: "invoice.paid",
          data: {
            object: {
              id: "in_unexp_1",
              subscription: winnerSubId,
              billing_reason: "subscription_update",
              amount_paid: 0,
              subtotal: 1800,
              currency: "usd",
              customer_email: email,
              discounts: ["di_unexp_1"],
              lines: {
                data: [
                  {
                    type: "subscription",
                    period: { end: Math.floor(now / 1000) + 30 * 86400 },
                    metadata: {
                      yl_product_id: "sleep-salve",
                      yl_product_name: "Sleep Salve",
                      yl_quantity: "1",
                      yl_unit_amount_cents: "1800"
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
      assert.strictEqual(
        expandedInvoiceFetches,
        1,
        "unexpanded di_... must trigger invoice expand"
      );
      assert.strictEqual(invOutcome.subscriptionRenewal.subscriptionId, winnerSubId);
      const settledAlt = await env.STATE_DB.prepare(
        "SELECT status FROM loyalty_rewards WHERE id = ?"
      )
        .bind("rw_alt_1")
        .first();
      assert.strictEqual(settledAlt.status, "redeemed", "invoice.paid must mark reward redeemed");
      assert.strictEqual(
        (await countPromoRedemptions(env.STATE_DB, "promo_alt_1")).promoCount,
        1,
        "committed invoice + released sub hold must count as 1 (no double-count)"
      );
      const orderRow = await env.STATE_DB.prepare(
        "SELECT session_id, amount_total, amount_subtotal FROM orders WHERE session_id = ?"
      )
        .bind("in_unexp_1")
        .first();
      assert.strictEqual(orderRow && orderRow.session_id, "in_unexp_1");
      assert.strictEqual(orderRow && orderRow.amount_total, 0);
      assert.strictEqual(orderRow && orderRow.amount_subtotal, 1800);
      const invAfter = await env.STATE_DB.prepare(
        "SELECT on_hand FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve")
        .first();
      assert.strictEqual(
        invAfter.on_hand,
        4,
        "fully discounted immediate renewal must decrement stock"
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
