#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Direct unit test suite for `workers/routes/checkout-discounts.js`.
 *
 * Uses deterministic in-memory fakes for D1, the gift-card Durable Object
 * ledger, and Stripe/Resend `fetch` to test reclaim token signing/verification,
 * prior-session reclamation, promo evaluation, gift-card shipping allocation,
 * and `reserveCheckoutHoldsAndPromos` unwind and owner-alert paths.
 *
 * Run: node scripts/worker-checkout-discounts.test.js
 */

const assert = require("assert");
const { makeWorkerEnv, collectingCtx, captureLogs } = require("./lib/worker-test-env.js");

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

async function seedInventory(db, rows) {
  const now = Date.now();
  for (const [productId, onHand, reserved = 0] of rows) {
    await db
      .prepare(
        "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, updated_at) VALUES (?, ?, ?, ?, ?)"
      )
      .bind(productId, onHand, reserved, onHand, now)
      .run();
  }
}

async function run() {
  console.log("\n=== worker-checkout-discounts.test.js ===");

  const {
    signReclaimToken,
    verifyReclaimToken,
    priorSessionIds,
    priorSessionTokensOf,
    extractPresentedGiftCards,
    reclaimPriorBrowserSessions,
    evaluateCheckoutPromo,
    evaluateCheckoutGiftCards,
    reserveCheckoutHoldsAndPromos,
    MAX_LOYALTY_REWARDS_PER_ORDER
  } = await import("../workers/routes/checkout-discounts.js");
  const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
  const { reserveInventory } = await import("../workers/state/inventory.js");

  await test("signReclaimToken and verifyReclaimToken enforce secret precedence, format, and tamper detection", async () => {
    const envWebhook = {
      STRIPE_WEBHOOK_SECRET: "whsec_test_reclaim_secret_0123456789",
      MAGIC_LINK_SECRET: "magic_test_reclaim_secret_0123456789",
      STRIPE_SECRET_KEY: "sk_test_reclaim_secret_0123456789"
    };
    const envMagic = {
      MAGIC_LINK_SECRET: "magic_test_reclaim_secret_0123456789",
      STRIPE_SECRET_KEY: "sk_test_reclaim_secret_0123456789"
    };
    const envStripeOnly = {
      STRIPE_SECRET_KEY: "sk_test_reclaim_secret_0123456789"
    };

    const tokWebhook = await signReclaimToken(envWebhook, "cs_test_reclaim_1");
    const tokMagic = await signReclaimToken(envMagic, "cs_test_reclaim_1");
    const tokStripe = await signReclaimToken(envStripeOnly, "cs_test_reclaim_1");

    assert.match(tokWebhook, /^[0-9a-f]{64}$/, "returns 64-char lowercase hex HMAC");
    assert.notStrictEqual(tokWebhook, tokMagic, "prefers STRIPE_WEBHOOK_SECRET over MAGIC_LINK");
    assert.notStrictEqual(tokMagic, tokStripe, "prefers MAGIC_LINK_SECRET over STRIPE_SECRET_KEY");

    assert.strictEqual(await verifyReclaimToken(envWebhook, "cs_test_reclaim_1", tokWebhook), true);
    assert.strictEqual(
      await verifyReclaimToken(envWebhook, "cs_test_reclaim_1", tokWebhook.toUpperCase()),
      true,
      "accepts case-insensitive 64-char hex"
    );

    const flipped = (tokWebhook[0] === "a" ? "b" : "a") + tokWebhook.slice(1);
    assert.strictEqual(
      await verifyReclaimToken(envWebhook, "cs_test_reclaim_1", flipped),
      false,
      "rejects tampered token"
    );
    assert.strictEqual(
      await verifyReclaimToken(envWebhook, "cs_test_reclaim_other", tokWebhook),
      false,
      "rejects token for different session id"
    );
    assert.strictEqual(
      await verifyReclaimToken(envWebhook, "cs_test_reclaim_1", "not-a-hex-token"),
      false,
      "rejects malformed token"
    );
    assert.strictEqual(
      await verifyReclaimToken(envWebhook, "cs_test_reclaim_1", null),
      false,
      "rejects non-string token"
    );
    assert.strictEqual(await signReclaimToken({}, "cs_test_reclaim_1"), "");
    assert.strictEqual(await signReclaimToken(envWebhook, ""), "");
    assert.strictEqual(await verifyReclaimToken({}, "cs_test_reclaim_1", tokWebhook), false);
  });

  await test("priorSessionIds, priorSessionTokensOf, and extractPresentedGiftCards normalize and bound inputs", () => {
    const ids = priorSessionIds({
      priorSessions: [
        "cs_valid_session_1",
        "pi_valid_intent_2",
        "bad_prefix_123456",
        "cs_valid_session_3",
        "cs_over_limit_4"
      ]
    });
    assert.deepStrictEqual(
      [...ids],
      ["cs_valid_session_1", "pi_valid_intent_2"],
      "caps raw slice to MAX_HOLDS_RECLAIMED (3) and filters invalid prefixes"
    );

    assert.deepStrictEqual(
      priorSessionTokensOf({ prior_session_tokens: { cs_valid_session_1: "abc" } }),
      { cs_valid_session_1: "abc" }
    );
    assert.strictEqual(priorSessionTokensOf({ priorSessionTokens: ["not-an-object"] }), null);

    const cards = extractPresentedGiftCards({
      giftCardCode: "yall-1111-2222-3333",
      gift_card_codes: ["YALL-4444-5555-6666", "  "]
    });
    assert.deepStrictEqual([...cards], ["YALL-1111-2222-3333", "YALL-4444-5555-6666"]);
  });

  await test("reclaimPriorBrowserSessions reclaims token-authorized and shared-card unpaid sessions, skips unauthorized and paid sessions", async () => {
    const env = await makeWorkerEnv(
      { resets: ["alert", "inventory", "siteSettings"] },
      {
        STRIPE_SECRET_KEY: "sk_test_reclaim",
        STRIPE_WEBHOOK_SECRET: "whsec_test_reclaim_0123456789"
      }
    );
    await seedInventory(env.STATE_DB, [
      ["sleep-salve", 10, 0],
      ["backroad-soak", 10, 0]
    ]);

    const now = Date.now();
    // Seed active inventory holds + D1 promo holds for sessions to be reclaimed or preserved.
    await reserveInventory(env.STATE_DB, "cs_reclaim_tok", [{ productId: "sleep-salve", qty: 1 }]);
    await reserveInventory(env.STATE_DB, "cs_reclaim_card", [{ productId: "sleep-salve", qty: 1 }]);
    await reserveInventory(env.STATE_DB, "pi_reclaim_exp", [{ productId: "sleep-salve", qty: 1 }]);
    await reserveInventory(env.STATE_DB, "cs_paid_keep", [{ productId: "backroad-soak", qty: 1 }]);

    await env.STATE_DB.prepare(
      "INSERT INTO promo_redemptions (session_id, promo_id, coupon_id, code, state, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)"
    )
      .bind("cs_reclaim_tok", "promo_TOK", "coup_TOK", "TOK10", now, now)
      .run();
    await env.STATE_DB.prepare(
      "INSERT INTO promo_redemptions (session_id, promo_id, coupon_id, code, state, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)"
    )
      .bind("cs_paid_keep", "promo_PAID", "coup_PAID", "PAID10", now, now)
      .run();

    const gc1 = "YALL-1111-2222-3333";
    const gc2 = "YALL-4444-5555-6666";
    await giftCardLedger(env, gc1).issue({ code: gc1, initialCents: 3000, source: "test" });
    await giftCardLedger(env, gc2).issue({ code: gc2, initialCents: 2000, source: "test" });
    await giftCardLedger(env, gc1).reserve({ sessionId: "cs_reclaim_tok", cents: 1000 });
    await giftCardLedger(env, gc2).reserve({ sessionId: "cs_reclaim_card", cents: 1000 });
    await giftCardLedger(env, gc1).reserve({ sessionId: "pi_reclaim_exp", cents: 500 });

    const tok1 = await signReclaimToken(env, "cs_reclaim_tok");
    const tokPi = await signReclaimToken(env, "pi_reclaim_exp");
    const tokPaid = await signReclaimToken(env, "cs_paid_keep");

    const stripeObjects = {
      cs_reclaim_tok: {
        id: "cs_reclaim_tok",
        status: "open",
        payment_status: "unpaid",
        metadata: {
          gift_card_ephemeral_coupon_id: "coup_ephem_tok",
          gift_card_redeemed_code: gc1
        }
      },
      cs_reclaim_card: {
        id: "cs_reclaim_card",
        status: "open",
        payment_status: "unpaid",
        metadata: {
          gift_card_ephemeral_coupon_id: "coup_ephem_card",
          gift_card_redemptions: JSON.stringify([{ c: gc2, a: 1000, g: 1000, s: 0 }])
        }
      },
      cs_unauth_other_card: {
        id: "cs_unauth_other_card",
        status: "open",
        payment_status: "unpaid",
        metadata: {
          gift_card_ephemeral_coupon_id: "coup_ephem_other",
          gift_card_redeemed_code: "YALL-9999-8888-7777"
        }
      },
      cs_paid_keep: {
        id: "cs_paid_keep",
        status: "complete",
        payment_status: "paid",
        metadata: {
          gift_card_ephemeral_coupon_id: "coup_ephem_paid"
        }
      },
      pi_reclaim_exp: {
        id: "pi_reclaim_exp",
        status: "requires_payment_method",
        metadata: {
          yl_checkout_flow: "express",
          gift_card_ephemeral_coupon_id: "coup_should_not_delete",
          gift_card_redeemed_code: gc1
        }
      }
    };

    const fetchedIds = [];
    const expiredIds = [];
    const canceledPiIds = [];
    const deletedCoupons = [];

    const prevFetch = global.fetch;
    global.fetch = async (url, init = {}) => {
      const s = String(url);
      const method = String(init.method || "GET").toUpperCase();
      if (method === "GET" && s.includes("/v1/checkout/sessions/")) {
        const id = decodeURIComponent(s.split("/v1/checkout/sessions/")[1]);
        fetchedIds.push(id);
        return new Response(JSON.stringify(stripeObjects[id] || {}), { status: 200 });
      }
      if (method === "GET" && s.includes("/v1/payment_intents/")) {
        const id = decodeURIComponent(s.split("/v1/payment_intents/")[1]);
        fetchedIds.push(id);
        return new Response(JSON.stringify(stripeObjects[id] || {}), { status: 200 });
      }
      if (method === "POST" && s.includes("/v1/checkout/sessions/") && s.endsWith("/expire")) {
        const id = decodeURIComponent(
          s.split("/v1/checkout/sessions/")[1].replace(/\/expire$/, "")
        );
        expiredIds.push(id);
        return new Response(JSON.stringify({ id, status: "expired" }), { status: 200 });
      }
      if (method === "POST" && s.includes("/v1/payment_intents/") && s.endsWith("/cancel")) {
        const id = decodeURIComponent(s.split("/v1/payment_intents/")[1].replace(/\/cancel$/, ""));
        canceledPiIds.push(id);
        return new Response(JSON.stringify({ id, status: "canceled" }), { status: 200 });
      }
      if (method === "DELETE" && s.includes("/v1/coupons/")) {
        deletedCoupons.push(decodeURIComponent(s.split("/v1/coupons/")[1]));
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    try {
      // Unauthorized without presented gift cards skips even calling Stripe GET
      await reclaimPriorBrowserSessions(env, new Set(["cs_unauth_no_cards"]), {}, new Set());
      assert.deepStrictEqual(fetchedIds, [], "skips Stripe GET when no token and no gift cards");

      await reclaimPriorBrowserSessions(
        env,
        new Set([
          "cs_reclaim_tok",
          "cs_reclaim_card",
          "cs_unauth_other_card",
          "cs_paid_keep",
          "pi_reclaim_exp"
        ]),
        {
          cs_reclaim_tok: tok1,
          cs_paid_keep: tokPaid,
          pi_reclaim_exp: tokPi
        },
        new Set([gc2])
      );

      assert.deepStrictEqual(
        expiredIds,
        ["cs_reclaim_tok", "cs_reclaim_card"],
        "expires only token-authorized and shared-card open/unpaid sessions"
      );
      assert.deepStrictEqual(canceledPiIds, ["pi_reclaim_exp"], "cancels express PaymentIntent");
      assert.deepStrictEqual(
        deletedCoupons,
        ["coup_ephem_tok", "coup_ephem_card"],
        "deletes ephemeral coupons for reclaimed cs_* sessions only"
      );

      const tokPromo = await env.STATE_DB.prepare(
        "SELECT state FROM promo_redemptions WHERE session_id = ?"
      )
        .bind("cs_reclaim_tok")
        .first();
      assert.strictEqual(
        tokPromo.state,
        "released",
        "releases D1 promo hold for reclaimed session"
      );

      const paidPromo = await env.STATE_DB.prepare(
        "SELECT state FROM promo_redemptions WHERE session_id = ?"
      )
        .bind("cs_paid_keep")
        .first();
      assert.strictEqual(paidPromo.state, "active", "does not release promo hold for paid session");

      const salveInv = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve")
        .first();
      assert.strictEqual(
        salveInv.reserved,
        0,
        "releases inventory holds for all reclaimed sessions"
      );

      const soakInv = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("backroad-soak")
        .first();
      assert.strictEqual(soakInv.reserved, 1, "keeps inventory hold for paid session");

      const gc1Bal = await giftCardLedger(env, gc1).getBalance();
      const gc2Bal = await giftCardLedger(env, gc2).getBalance();
      assert.strictEqual(gc1Bal.balanceCents, 3000, "releases gc1 holds from cs_ and pi_");
      assert.strictEqual(gc2Bal.balanceCents, 2000, "releases gc2 hold from shared-card reclaim");
    } finally {
      global.fetch = prevFetch;
    }
  });

  await test("evaluateCheckoutPromo validates stacking, D1 exhaustion, unavailable Stripe lookup, and refusal guards", async () => {
    const env = await makeWorkerEnv(
      { resets: ["alert", "inventory", "siteSettings"] },
      { STRIPE_SECRET_KEY: "sk_test_promo" }
    );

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
      CAP1: {
        id: "promo_CAP1",
        code: "CAP1",
        active: true,
        max_redemptions: 1,
        times_redeemed: 0,
        coupon: {
          id: "coup_CAP1",
          valid: true,
          amount_off: 400,
          currency: "usd",
          duration: "once"
        },
        restrictions: {},
        metadata: {}
      },
      FULLOFF: {
        id: "promo_FULLOFF",
        code: "FULLOFF",
        active: true,
        coupon: {
          id: "coup_FULLOFF",
          valid: true,
          amount_off: 5000,
          currency: "usd",
          duration: "once"
        },
        restrictions: {},
        metadata: {}
      }
    };

    let forceStripe500 = false;
    const prevFetch = global.fetch;
    global.fetch = async (url) => {
      const s = String(url);
      if (s.includes("api.stripe.com/v1/promotion_codes")) {
        if (forceStripe500) {
          return new Response("stripe down", { status: 500 });
        }
        const code = String(new URL(s).searchParams.get("code") || "").toUpperCase();
        const found = promoMap[code];
        return new Response(JSON.stringify({ data: found ? [found] : [] }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    try {
      const settingsOn = Promise.resolve({ enablePromoCodes: true });
      const settingsOff = Promise.resolve({ enablePromoCodes: false });

      // Empty input -> zeroed result
      const emptyRes = await evaluateCheckoutPromo(env, null, {}, {}, 5000, false, {
        preloadedSiteSettings: settingsOn
      });
      assert.strictEqual(emptyRes.promoDiscountCents, 0);
      assert.deepStrictEqual(emptyRes.allPromoMetas, []);

      // Gift card purchase refusal
      await assert.rejects(
        () =>
          evaluateCheckoutPromo(env, null, { discountCode: "SAVE10" }, {}, 5000, true, {
            preloadedSiteSettings: settingsOn
          }),
        (err) => err.status === 400 && err.details?.promo?.reason === "gift_card_purchase"
      );

      // Promo codes disabled
      await assert.rejects(
        () =>
          evaluateCheckoutPromo(env, null, { discountCode: "SAVE10" }, {}, 5000, false, {
            preloadedSiteSettings: settingsOff
          }),
        (err) => err.status === 400 && err.details?.promo?.reason === "disabled"
      );

      // Single promo sets appliedPromotionCodeId
      const singleMeta = {};
      const singleRes = await evaluateCheckoutPromo(
        env,
        null,
        { discountCode: "save10" },
        singleMeta,
        5000,
        false,
        { preloadedSiteSettings: settingsOn }
      );
      assert.strictEqual(singleRes.appliedPromotionCodeId, "promo_SAVE10");
      assert.strictEqual(singleRes.promoDiscountCents, 500);
      assert.strictEqual(singleMeta.discount_code, "SAVE10");
      assert.strictEqual(singleMeta.promo_redemption_ids, "promo_SAVE10");

      // Stacked marketing promo + Alt-Points loyalty reward
      const stackedMeta = {};
      const stackedRes = await evaluateCheckoutPromo(
        env,
        null,
        { discountCode: "SAVE10", loyaltyRewardCodes: ["ALT-5"] },
        stackedMeta,
        5000,
        false,
        { preloadedSiteSettings: settingsOn }
      );
      assert.strictEqual(stackedRes.appliedPromotionCodeId, null);
      assert.strictEqual(stackedRes.marketingPromoDiscountCents, 500);
      assert.strictEqual(stackedRes.loyaltyDiscountCents, 500);
      assert.strictEqual(stackedRes.promoDiscountCents, 1000);
      assert.strictEqual(stackedMeta.promo_redemption_ids, "promo_SAVE10,promo_ALT5");
      assert.strictEqual(stackedMeta.loyalty_reward_codes, "ALT-5");
      assert.deepStrictEqual(stackedRes.promoOutcome.loyaltyRewardCodes, ["ALT-5"]);

      // Non-reward promo cannot be stacked in loyaltyRewardCodes
      await assert.rejects(
        () =>
          evaluateCheckoutPromo(
            env,
            null,
            { discountCode: "SAVE10", loyaltyRewardCodes: ["CAP1"] },
            {},
            5000,
            false,
            { preloadedSiteSettings: settingsOn }
          ),
        (err) => err.status === 400 && err.details?.promo?.reason === "rejected"
      );

      // Subtotal already covered by marketing promo rejects extra loyalty reward
      await assert.rejects(
        () =>
          evaluateCheckoutPromo(
            env,
            null,
            { discountCode: "FULLOFF", loyaltyRewardCodes: ["ALT-5"] },
            {},
            5000,
            false,
            { preloadedSiteSettings: settingsOn }
          ),
        (err) => err.status === 400 && err.details?.promo?.reason === "rejected"
      );

      // Too many loyalty rewards (> MAX_LOYALTY_REWARDS_PER_ORDER)
      const tooMany = Array.from(
        { length: MAX_LOYALTY_REWARDS_PER_ORDER + 1 },
        (_, i) => `ALT-EXTRA-${i + 1}`
      );
      await assert.rejects(
        () =>
          evaluateCheckoutPromo(env, null, { loyaltyRewardCodes: tooMany }, {}, 5000, false, {
            preloadedSiteSettings: settingsOn
          }),
        (err) => err.status === 400
      );

      // D1 exhaustion check -> 400 expired
      const now = Date.now();
      await env.STATE_DB.prepare(
        "INSERT INTO promo_redemptions (session_id, promo_id, coupon_id, code, state, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)"
      )
        .bind("cs_other_active", "promo_CAP1", "coup_CAP1", "CAP1", now, now)
        .run();
      await assert.rejects(
        () =>
          evaluateCheckoutPromo(env, null, { discountCode: "CAP1" }, {}, 5000, false, {
            preloadedSiteSettings: settingsOn
          }),
        (err) => err.status === 400 && err.details?.promo?.reason === "expired"
      );

      // Unknown promo -> 400 unknown
      await assert.rejects(
        () =>
          evaluateCheckoutPromo(env, null, { discountCode: "NOPE999" }, {}, 5000, false, {
            preloadedSiteSettings: settingsOn
          }),
        (err) => err.status === 400 && err.details?.promo?.reason === "unknown"
      );

      // Stripe unavailable -> 503 unavailable
      forceStripe500 = true;
      await assert.rejects(
        () =>
          evaluateCheckoutPromo(env, null, { discountCode: "SAVE10" }, {}, 5000, false, {
            preloadedSiteSettings: settingsOn
          }),
        (err) => err.status === 503 && err.details?.promo?.reason === "unavailable"
      );
    } finally {
      global.fetch = prevFetch;
    }
  });

  await test("evaluateCheckoutGiftCards handles shipping allocation, $0.50 clamp, multi-card coupon creation, reclaim, and errors", async () => {
    const env = await makeWorkerEnv(
      { resets: ["alert", "inventory", "siteSettings"] },
      { STRIPE_SECRET_KEY: "sk_test_gc" }
    );

    const gc1 = "YALL-AAAA-BBBB-CCCC";
    const gc2 = "YALL-DDDD-EEEE-FFFF";
    const gcEmpty = "YALL-0000-0000-0001";
    await giftCardLedger(env, gc1).issue({ code: gc1, initialCents: 2500, source: "test" });
    await giftCardLedger(env, gc2).issue({ code: gc2, initialCents: 1500, source: "test" });
    await giftCardLedger(env, gcEmpty).issue({ code: gcEmpty, initialCents: 500, source: "test" });
    await giftCardLedger(env, gcEmpty).reserve({ sessionId: "cs_spend_all", cents: 500 });
    await giftCardLedger(env, gcEmpty).commit({ sessionId: "cs_spend_all" });

    const mintedCoupons = [];
    const expiredSessions = [];
    const prevFetch = global.fetch;
    global.fetch = async (url, init = {}) => {
      const s = String(url);
      const method = String(init.method || "GET").toUpperCase();
      if (method === "POST" && s.includes("/v1/coupons")) {
        const params = new URLSearchParams(String(init.body || ""));
        const id = `coup_gc_${mintedCoupons.length + 1}`;
        mintedCoupons.push({ id, params });
        return new Response(JSON.stringify({ id }), { status: 200 });
      }
      if (method === "POST" && s.includes("/v1/checkout/sessions/") && s.endsWith("/expire")) {
        const id = decodeURIComponent(
          s.split("/v1/checkout/sessions/")[1].replace(/\/expire$/, "")
        );
        expiredSessions.push(id);
        return new Response(JSON.stringify({ id, status: "expired" }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    try {
      // Empty list -> zeroed
      const empty = await evaluateCheckoutGiftCards(env, {}, {}, [], false, 3000, 0, 1000);
      assert.strictEqual(empty.appliedGiftCardDiscountCents, 0);
      assert.strictEqual(empty.gcShippingAppliedCents, 0);

      // Guard errors
      await assert.rejects(
        () => evaluateCheckoutGiftCards(env, {}, {}, [gc1], true, 3000, 0, 1000),
        (err) => err.status === 400 && err.details?.errorCode === "gift_card_purchase_conflict"
      );
      await assert.rejects(
        () =>
          evaluateCheckoutGiftCards(
            { ...env, GIFT_CARD_LEDGER: undefined },
            {},
            {},
            [gc1],
            false,
            3000,
            0,
            1000
          ),
        (err) => err.status === 400 && err.details?.errorCode === "gift_card_unavailable"
      );
      await assert.rejects(
        () => evaluateCheckoutGiftCards(env, {}, {}, ["NOT-A-GC"], false, 3000, 0, 1000),
        (err) => err.status === 400 && err.details?.errorCode === "gift_card_invalid_format"
      );
      await assert.rejects(
        () => evaluateCheckoutGiftCards(env, {}, {}, [gcEmpty], false, 3000, 0, 1000),
        (err) => err.status === 400 && err.details?.errorCode === "gift_card_empty"
      );

      // Partial shipping coverage: goods 2000c, promo 0, shipping 1000c, card 2500c -> goods 2000c + shipping 500c
      const partialMeta = {};
      const partialRes = await evaluateCheckoutGiftCards(
        env,
        {},
        partialMeta,
        [gc1],
        false,
        2000,
        0,
        1000
      );
      assert.strictEqual(partialRes.gcGoodsAppliedCents, 2000);
      assert.strictEqual(partialRes.gcShippingAppliedCents, 500);
      assert.strictEqual(partialRes.appliedGiftCardDiscountCents, 2500);
      assert.strictEqual(partialMeta.gift_card_shipping_applied_cents, "500");

      // Multi-card full shipping coverage + ephemeral coupon creation + promo folding
      // goods 3000c, promo 500c -> remainingGoods 2500c, shipping 1000c -> maxCoverable 3500c
      // gc1 (2500c) covers all remainingGoods (2500c); gc2 (1500c) covers full shipping (1000c)
      const multiMeta = {};
      const multiRes = await evaluateCheckoutGiftCards(
        env,
        {},
        multiMeta,
        [gc1, gc2],
        false,
        3000,
        500,
        1000,
        {
          createEphemeralCoupon: true,
          promoCodeMeta: { promoId: "promo_SAVE5", code: "SAVE5" }
        }
      );
      assert.strictEqual(multiRes.gcGoodsAppliedCents, 2500);
      assert.strictEqual(multiRes.gcShippingAppliedCents, 1000);
      assert.strictEqual(multiRes.appliedGiftCardDiscountCents, 3500);
      assert.strictEqual(multiRes.appliedGiftCardCouponId, "coup_gc_1");
      assert.strictEqual(
        mintedCoupons[0].params.get("amount_off"),
        "3000",
        "coupon folds promo (500c) + gcGoods (2500c), excluding shipping (1000c)"
      );
      assert.strictEqual(multiMeta.gift_card_ephemeral_coupon_id, "coup_gc_1");
      assert.strictEqual(multiMeta.gift_card_shipping_applied_cents, "1000");
      assert.strictEqual(multiMeta.promo_discount_cents, "500");
      const redemptions = JSON.parse(multiMeta.gift_card_redemptions);
      assert.deepStrictEqual(redemptions, [
        { c: gc1, a: 2500, g: 2500, s: 0 },
        { c: gc2, a: 1000, g: 0, s: 1000 }
      ]);

      // $0.50 Stripe minimum charge clamp:
      // goods 2530c, shipping 0 -> maxCoverable 2530c, gc1 = 2500c -> dueAfterCards = 30c (< 50c)
      // Clamps totalGcAppliedCents to 2530 - 50 = 2480c so remaining due is 50c.
      const clampRes = await evaluateCheckoutGiftCards(env, {}, {}, [gc1], false, 2530, 0, 0);
      assert.strictEqual(clampRes.appliedGiftCardDiscountCents, 2480);
      assert.strictEqual(clampRes.gcGoodsAppliedCents, 2480);

      // allowReclaim reclaims unpaid hold from priorSessions when balance is held
      await giftCardLedger(env, gc1).reserve({ sessionId: "cs_stale_hold_1", cents: 2000 });
      const reclaimRes = await evaluateCheckoutGiftCards(
        env,
        { priorSessions: ["cs_stale_hold_1"] },
        {},
        [gc1],
        false,
        2000,
        0,
        0,
        { allowReclaim: true }
      );
      assert.deepStrictEqual(expiredSessions, ["cs_stale_hold_1"]);
      assert.strictEqual(reclaimRes.appliedGiftCardDiscountCents, 2000);
    } finally {
      global.fetch = prevFetch;
    }
  });

  await test("reserveCheckoutHoldsAndPromos unwinds coupon, session, and inventory on 400 promo exhaustion and 503 D1 error", async () => {
    const env = await makeWorkerEnv(
      { resets: ["alert", "inventory", "siteSettings"] },
      { STRIPE_SECRET_KEY: "sk_test_unwind" }
    );
    await seedInventory(env.STATE_DB, [["sleep-salve", 5, 0]]);

    const expiredSessions = [];
    const deletedCoupons = [];
    const prevFetch = global.fetch;
    global.fetch = async (url, init = {}) => {
      const s = String(url);
      const method = String(init.method || "GET").toUpperCase();
      if (method === "POST" && s.includes("/v1/checkout/sessions/") && s.endsWith("/expire")) {
        expiredSessions.push(
          decodeURIComponent(s.split("/v1/checkout/sessions/")[1].replace(/\/expire$/, ""))
        );
        return new Response(JSON.stringify({ status: "expired" }), { status: 200 });
      }
      if (method === "DELETE" && s.includes("/v1/coupons/")) {
        deletedCoupons.push(decodeURIComponent(s.split("/v1/coupons/")[1]));
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    try {
      // 1. Inventory refusal -> 400 item_sold_out + unwinds session and coupon
      await assert.rejects(
        () =>
          reserveCheckoutHoldsAndPromos(
            env,
            null,
            "cs_inv_fail",
            [{ productId: "sleep-salve", name: "Sleep Salve", qty: 99, lineId: "sleep-salve" }],
            [],
            [],
            { appliedGiftCardCouponId: "coup_inv_fail" }
          ),
        (err) => err.status === 400 && err.details?.errorCode === "item_sold_out"
      );
      assert.deepStrictEqual(expiredSessions, ["cs_inv_fail"]);
      assert.deepStrictEqual(deletedCoupons, ["coup_inv_fail"]);

      // 2. Workshop ticket uncounted -> 503 tickets_uncounted + unwinds session and coupon
      await assert.rejects(
        () =>
          reserveCheckoutHoldsAndPromos(
            env,
            null,
            "cs_tix_fail",
            [
              {
                productId: "workshop-missing-row",
                name: "Salve Workshop",
                qty: 1,
                lineId: "workshop-missing-row",
                isTicket: true
              }
            ],
            [],
            [],
            { appliedGiftCardCouponId: "coup_tix_fail" }
          ),
        (err) => err.status === 503 && err.details?.errorCode === "tickets_uncounted"
      );
      assert.ok(expiredSessions.includes("cs_tix_fail"));
      assert.ok(deletedCoupons.includes("coup_tix_fail"));

      // 3. D1 promo exhaustion (400): first promo succeeds, second capped promo already exhausted ->
      //    releases first promo hold, expires session, deletes coupon, releases inventory
      const now = Date.now();
      await env.STATE_DB.prepare(
        "INSERT INTO promo_redemptions (session_id, promo_id, coupon_id, code, state, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)"
      )
        .bind("cs_competing", "promo_EXHAUSTED", "coup_EXH", "EXH1", now, now)
        .run();

      await assert.rejects(
        () =>
          reserveCheckoutHoldsAndPromos(
            env,
            null,
            "cs_promo_400",
            [{ productId: "sleep-salve", name: "Sleep Salve", qty: 2, lineId: "sleep-salve" }],
            [
              { promoId: "promo_OPEN", couponId: "coup_OPEN", code: "OPEN10" },
              {
                promoId: "promo_EXHAUSTED",
                couponId: "coup_EXH",
                code: "EXH1",
                maxPromoRedemptions: 1,
                stripePromoTimesRedeemed: 0
              }
            ],
            [],
            { appliedGiftCardCouponId: "coup_promo_400", forceReservePromos: true }
          ),
        (err) => err.status === 400 && err.details?.promo?.reason === "expired"
      );
      assert.ok(expiredSessions.includes("cs_promo_400"), "expires session on 400 promo unwind");
      assert.ok(deletedCoupons.includes("coup_promo_400"), "deletes coupon on 400 promo unwind");

      const invAfter400 = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve")
        .first();
      assert.strictEqual(invAfter400.reserved, 0, "releases inventory on 400 promo unwind");

      const firstPromoRow = await env.STATE_DB.prepare(
        "SELECT state FROM promo_redemptions WHERE session_id = ? AND promo_id = ?"
      )
        .bind("cs_promo_400", "promo_OPEN")
        .first();
      assert.strictEqual(
        firstPromoRow.state,
        "released",
        "releases earlier promo hold when second promo is exhausted"
      );

      // 4. D1 error on capped promo -> 503 unavailable + unwinds session, coupon, and inventory
      const realPrepare = env.STATE_DB.prepare.bind(env.STATE_DB);
      const failingDb = Object.create(env.STATE_DB);
      failingDb.prepare = (sql) => {
        if (String(sql).includes("INSERT INTO promo_redemptions")) {
          return {
            bind() {
              return {
                async run() {
                  throw new Error("D1_ERROR: SQLITE_BUSY");
                }
              };
            }
          };
        }
        return realPrepare(sql);
      };
      const envDbFail = { ...env, STATE_DB: failingDb };

      await captureLogs(async () => {
        await assert.rejects(
          () =>
            reserveCheckoutHoldsAndPromos(
              envDbFail,
              null,
              "cs_promo_503",
              [{ productId: "sleep-salve", name: "Sleep Salve", qty: 1, lineId: "sleep-salve" }],
              [
                {
                  promoId: "promo_CAPPED",
                  couponId: "coup_CAPPED",
                  code: "CAP503",
                  maxPromoRedemptions: 5,
                  stripePromoTimesRedeemed: 0
                }
              ],
              [],
              { appliedGiftCardCouponId: "coup_promo_503", forceReservePromos: true }
            ),
          (err) => err.status === 503 && err.details?.promo?.reason === "unavailable"
        );
      });
      assert.ok(expiredSessions.includes("cs_promo_503"), "expires session on 503 D1 error");
      assert.ok(deletedCoupons.includes("coup_promo_503"), "deletes coupon on 503 D1 error");
      const invAfter503 = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve")
        .first();
      assert.strictEqual(invAfter503.reserved, 0, "releases inventory on 503 D1 error");
    } finally {
      global.fetch = prevFetch;
    }
  });

  await test("reserveCheckoutHoldsAndPromos handles multi-card 409 conflict, expire retries, and alertOwner on unwind failure", async () => {
    const env = await makeWorkerEnv(
      { resets: ["alert", "inventory", "siteSettings"] },
      {
        STRIPE_SECRET_KEY: "sk_test_gc_unwind",
        RESEND_API_KEY: "re_test_alerts",
        ORDER_NOTIFY_EMAIL: "owner@example.com"
      }
    );
    await seedInventory(env.STATE_DB, [["sleep-salve", 10, 0]]);

    const gcA = "YALL-1111-AAAA-1111";
    const gcB = "YALL-2222-BBBB-2222";
    await giftCardLedger(env, gcA).issue({ code: gcA, initialCents: 2000, source: "test" });
    await giftCardLedger(env, gcB).issue({ code: gcB, initialCents: 500, source: "test" });

    let expireBehavior = "retry_once";
    let expireAttempts = 0;
    let deleteCouponSucceeds = true;
    const deletedCoupons = [];
    const resendEmails = [];

    const prevFetch = global.fetch;
    global.fetch = async (url, init = {}) => {
      const s = String(url);
      const method = String(init.method || "GET").toUpperCase();
      if (method === "DELETE" && s.includes("/v1/coupons/")) {
        const id = decodeURIComponent(s.split("/v1/coupons/")[1]);
        deletedCoupons.push(id);
        return new Response(JSON.stringify({ deleted: deleteCouponSucceeds }), {
          status: deleteCouponSucceeds ? 200 : 500
        });
      }
      if (method === "POST" && s.includes("/v1/checkout/sessions/") && s.endsWith("/expire")) {
        expireAttempts++;
        if (expireBehavior === "retry_once") {
          return new Response(JSON.stringify({ status: "expired" }), {
            status: expireAttempts === 1 ? 500 : 200
          });
        }
        if (expireBehavior === "always_fail") {
          return new Response("stripe error", { status: 500 });
        }
        return new Response(JSON.stringify({ status: "expired" }), { status: 200 });
      }
      if (method === "POST" && s.includes("api.resend.com/emails")) {
        resendEmails.push(JSON.parse(String(init.body || "{}")));
        return new Response(JSON.stringify({ id: "re_alert_1" }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    try {
      // Case 1: Card A reserves (1000c), Card B fails with LedgerError (requests 1000c > 500c balance).
      // expireSession fails attempt 1, succeeds attempt 2 -> full unwind succeeds, NO alertOwner email.
      const ctxRetry = collectingCtx();
      await captureLogs(async () => {
        await assert.rejects(
          () =>
            reserveCheckoutHoldsAndPromos(
              env,
              ctxRetry,
              "cs_gc_retry_ok",
              [{ productId: "sleep-salve", name: "Sleep Salve", qty: 2, lineId: "sleep-salve" }],
              [{ promoId: "promo_GC_RETRY", couponId: "coup_R", code: "RETRY10" }],
              [
                { code: gcB, appliedCents: 1000 },
                { code: gcA, appliedCents: 1000 }
              ],
              { appliedGiftCardCouponId: "coup_gc_retry_ok" }
            ),
          (err) =>
            err.status === 409 &&
            err.details?.errorCode === "gift_card_conflict" &&
            err.details?.giftCardCode === gcB
        );
      });
      await ctxRetry.settle();

      assert.strictEqual(expireAttempts, 2, "retries expireSession on first failure");
      assert.deepStrictEqual(deletedCoupons, ["coup_gc_retry_ok"]);
      assert.strictEqual(
        resendEmails.length,
        0,
        "does not alert owner when retry succeeds and coupon is deleted"
      );

      // Card A hold was rolled back, promo hold was released, inventory was released
      const gcABal = await giftCardLedger(env, gcA).getBalance();
      assert.strictEqual(
        gcABal.balanceCents,
        2000,
        "releases earlier card A hold on card B failure"
      );
      const promoRow = await env.STATE_DB.prepare(
        "SELECT state FROM promo_redemptions WHERE session_id = ?"
      )
        .bind("cs_gc_retry_ok")
        .first();
      assert.strictEqual(promoRow.state, "released", "releases D1 promo hold on 409 conflict");
      const invRow = await env.STATE_DB.prepare(
        "SELECT reserved FROM inventory WHERE product_id = ?"
      )
        .bind("sleep-salve")
        .first();
      assert.strictEqual(invRow.reserved, 0, "releases inventory hold on 409 conflict");

      // Case 2: Unwind fails (both expireSession attempts fail AND deleteCoupon fails) ->
      //         dispatches alertOwner with masked gift-card code and still throws 409.
      expireBehavior = "always_fail";
      expireAttempts = 0;
      deleteCouponSucceeds = false;
      const ctxAlert = collectingCtx();
      await captureLogs(async () => {
        await assert.rejects(
          () =>
            reserveCheckoutHoldsAndPromos(
              env,
              ctxAlert,
              "cs_gc_unwind_alert",
              [{ productId: "sleep-salve", name: "Sleep Salve", qty: 1, lineId: "sleep-salve" }],
              [],
              [{ code: gcB, appliedCents: 1000 }],
              { appliedGiftCardCouponId: "coup_gc_stuck" }
            ),
          (err) => err.status === 409 && err.details?.errorCode === "gift_card_conflict"
        );
      });
      await ctxAlert.settle();

      assert.strictEqual(expireAttempts, 2, "attempts expireSession twice before alerting");
      assert.strictEqual(
        resendEmails.length,
        1,
        "dispatches alertOwner email on incomplete unwind"
      );
      const alertBody = `${resendEmails[0].subject || ""}\n${resendEmails[0].text || ""}`;
      assert.ok(alertBody.includes("cs_gc_unwind_alert"), "alert includes checkout session id");
      assert.ok(alertBody.includes("coup_gc_stuck"), "alert includes coupon id");
      assert.ok(alertBody.includes("YALL-****-****-2222"), "alert masks gift card code");
      assert.ok(!alertBody.includes(gcB), "alert never leaks full gift card code");
    } finally {
      global.fetch = prevFetch;
    }
  });

  console.log(`\nworker-checkout-discounts.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
