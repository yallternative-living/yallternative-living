/**
 * @fileoverview Unit tests for the end-to-end Give-$5/Get-$5 referral program:
 *   - workers/state/referrals.js       (D1 referral_codes + referral_attributions)
 *   - workers/routes/referrals.js      (POST /api/referral, attribution, revocation)
 *   - workers/routes/orders.js         (GET /api/orders referral summary)
 *   - workers/routes/retention-emails.js (referral-reward email + suppression)
 *   - workers/routes/stripe-webhook.js (checkout.session.completed, refund, dispute)
 *
 * Run: node scripts/worker-referrals.test.js
 */

const { DatabaseSync } = require("node:sqlite");
const { makeD1, makeNamespace } = require("./lib/d1-emulator.js");

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) passed++;
  else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) passed++;
  else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

const SITE = "https://yallternativeliving.com";
const SIGNING_SECRET = "referrals-suite-signing-secret-32chars";
const ORIG_FETCH = globalThis.fetch;
let ipCounter = 0;
function freshIp() {
  ipCounter += 1;
  return `203.0.113.${(ipCounter % 240) + 1}`;
}

function makeRes(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body))
  };
}

async function makeEnv(overrides = {}) {
  const { GiftCardLedger } = await import("../workers/state/gift-card-ledger.js");
  const { RateLimitCounter } = await import("../workers/state/rate-limit.js");
  const { applyMigrations, resetSchemaMemo } = await import("../workers/state/migrations.js");
  const { resetSiteSettingsCache } = await import("../workers/state/site-data.js");
  resetSchemaMemo();
  if (typeof resetSiteSettingsCache === "function") resetSiteSettingsCache();
  const db = makeD1(new DatabaseSync(":memory:"));
  await applyMigrations(db);

  const stripeCalls = [];
  const resendCalls = [];
  const promoStore = new Map();
  let promoSeq = 0;

  const siteContent = overrides.siteContent || {
    site: {
      enablePromoCodes: true,
      enableOrderHistory: true,
      enableLoyaltyPoints: true
    }
  };

  const sessions = overrides.sessions || new Map();

  const fetchImpl =
    overrides.fetchImpl ||
    (async (url, init = {}) => {
      const u = String(url);
      const method = String(init.method || "GET").toUpperCase();
      if (u.includes("/assets/data/content.json")) {
        return makeRes(siteContent, 200);
      }
      if (u.startsWith("https://api.resend.com/emails")) {
        const parsed = JSON.parse(String(init.body || "{}"));
        resendCalls.push({ url: u, headers: init.headers || {}, body: parsed });
        return makeRes({ id: `re_msg_${resendCalls.length}` }, 200);
      }
      if (u.startsWith("https://api.stripe.com/v1/")) {
        const rel = u.slice("https://api.stripe.com/v1".length);
        const rawBody = init.body ? String(init.body) : "";
        const params = new URLSearchParams(rawBody);
        const idemKey =
          (init.headers && (init.headers["Idempotency-Key"] || init.headers["idempotency-key"])) ||
          "";
        stripeCalls.push({ method, rel, params, idemKey });

        if (method === "GET" && rel.startsWith("/checkout/sessions/")) {
          const sid = decodeURIComponent(rel.slice("/checkout/sessions/".length).split("?")[0]);
          const found = sessions.get(sid);
          return found
            ? makeRes(found, 200)
            : makeRes({ error: { message: "No such session" } }, 404);
        }
        if (method === "POST" && rel === "/promotion_codes") {
          const existingByIdem = idemKey
            ? Array.from(promoStore.values()).find((p) => p._idemKey === idemKey)
            : null;
          if (existingByIdem) return makeRes(existingByIdem, 200);
          promoSeq += 1;
          const id = `promo_test_${promoSeq}`;
          const purpose = params.get("metadata[purpose]") || "generic";
          const code = purpose === "referral_friend" ? `YALLREF${promoSeq}` : `YALLREW${promoSeq}`;
          const obj = {
            id,
            code,
            active: true,
            times_redeemed: 0,
            max_redemptions: params.has("max_redemptions")
              ? Number(params.get("max_redemptions"))
              : null,
            expires_at: params.has("expires_at") ? Number(params.get("expires_at")) : null,
            restrictions: {
              first_time_transaction: params.get("restrictions[first_time_transaction]") === "true",
              minimum_amount: params.has("restrictions[minimum_amount]")
                ? Number(params.get("restrictions[minimum_amount]"))
                : null
            },
            metadata: Object.fromEntries(
              Array.from(params.entries())
                .filter(([k]) => k.startsWith("metadata["))
                .map(([k, v]) => [k.slice(9, -1), v])
            ),
            _idemKey: idemKey
          };
          promoStore.set(id, obj);
          return makeRes(obj, 200);
        }
        if (method === "GET" && rel.startsWith("/promotion_codes/")) {
          const id = decodeURIComponent(rel.slice("/promotion_codes/".length).split("?")[0]);
          const obj = promoStore.get(id);
          return obj ? makeRes(obj, 200) : makeRes({ error: { message: "Not found" } }, 404);
        }
        if (method === "POST" && rel.startsWith("/promotion_codes/")) {
          const id = decodeURIComponent(rel.slice("/promotion_codes/".length).split("?")[0]);
          const obj = promoStore.get(id);
          if (!obj) return makeRes({ error: { message: "Not found" } }, 404);
          if (params.get("active") === "false") obj.active = false;
          return makeRes(obj, 200);
        }
        return makeRes({ error: { message: `Unhandled Stripe mock ${method} ${rel}` } }, 404);
      }
      return makeRes({ error: `Unhandled fetch ${u}` }, 404);
    });

  globalThis.fetch = fetchImpl;

  return {
    env: {
      SITE_ORIGIN: SITE,
      STRIPE_SECRET_KEY: "sk_test_referrals",
      RESEND_API_KEY: "re_test_referrals",
      MAGIC_LINK_SECRET: SIGNING_SECRET,
      STRIPE_BIRTHDAY_COUPON_ID: "coupon_five_off",
      STATE_DB: db,
      GIFT_CARD_LEDGER: makeNamespace(GiftCardLedger),
      RATE_LIMIT_COUNTER: makeNamespace(RateLimitCounter),
      fetchImpl,
      ...overrides.env
    },
    db,
    sessions,
    stripeCalls,
    resendCalls,
    promoStore
  };
}

async function run() {
  const worker = (await import("../workers/checkout.js")).default;
  const { attributeReferralForOrder, revokeReferralForOrder } =
    await import("../workers/routes/referrals.js");
  const { drainEmailQueue } = await import("../workers/routes/retention-emails.js");
  const { hashEmail, recordOrder, suppressEmail } = await import("../workers/state/retention.js");
  const { sealSubject, signToken } = await import("../workers/state/magic-link.js");
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { getReferralAttribution } = await import("../workers/state/referrals.js");

  console.log("1. POST /api/referral issuance, idempotency, restrictions, and privacy");
  {
    const { env, sessions, stripeCalls } = await makeEnv();
    sessions.set("cs_test_paidbuyer1", {
      id: "cs_test_paidbuyer1",
      status: "complete",
      payment_status: "paid",
      customer_details: { email: "Alice.Buyer+shop@gmail.com" }
    });
    sessions.set("cs_test_unpaid1234", {
      id: "cs_test_unpaid1234",
      status: "open",
      payment_status: "unpaid",
      customer_details: { email: "unpaid@example.com" }
    });

    const unconfirmed = await worker.fetch(
      new Request(`${SITE}/api/referral`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({ sessionId: "cs_test_unpaid1234" })
      }),
      env
    );
    eq(unconfirmed.status, 404, "unconfirmed session is rejected with 404");

    const res1 = await worker.fetch(
      new Request(`${SITE}/api/referral`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({ sessionId: "cs_test_paidbuyer1" })
      }),
      env
    );
    eq(res1.status, 200, "confirmed session returns 200");
    const body1 = await res1.json();
    eq(body1.configured, true, "configured is true");
    eq(body1.code, "YALLREF1", "returns friend promo code");
    eq(
      body1.shareUrl,
      `${SITE}/shop.html?ref=YALLREF1`,
      "returns shareUrl with ?ref= query parameter"
    );
    assert(
      !JSON.stringify(body1).toLowerCase().includes("alice"),
      "response never leaks buyer email address"
    );

    const promoPost = stripeCalls.find((c) => c.method === "POST" && c.rel === "/promotion_codes");
    assert(Boolean(promoPost), "minted Stripe Promotion Code");
    eq(
      promoPost.params.get("restrictions[first_time_transaction]"),
      "true",
      "enforces first_time_transaction on friend code"
    );
    eq(
      promoPost.params.get("restrictions[minimum_amount]"),
      "2000",
      "enforces $20 minimum subtotal on friend code"
    );
    eq(
      promoPost.params.get("restrictions[minimum_amount_currency]"),
      "usd",
      "sets minimum amount currency to usd"
    );
    eq(
      promoPost.params.get("max_redemptions"),
      "25",
      "friend code is reusable across friends with a bounded cap"
    );
    const allMetadataValues = Array.from(promoPost.params.entries())
      .filter(([k]) => k.startsWith("metadata["))
      .map(([, v]) => v)
      .join(" ");
    assert(
      !allMetadataValues.toLowerCase().includes("alice") && !allMetadataValues.includes("@"),
      "Stripe metadata stores only email hashes, never raw emails"
    );

    // Calling again with canonical alias returns the EXACT same stable code with zero new Stripe calls
    sessions.set("cs_test_paidbuyer2", {
      id: "cs_test_paidbuyer2",
      status: "complete",
      payment_status: "paid",
      customer_details: { email: "alicebuyer@gmail.com" }
    });
    const stripeCountBefore = stripeCalls.filter((c) => c.rel === "/promotion_codes").length;
    const res2 = await worker.fetch(
      new Request(`${SITE}/api/referral`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({ sessionId: "cs_test_paidbuyer2" })
      }),
      env
    );
    const body2 = await res2.json();
    eq(body2.code, body1.code, "canonical alias receives the same stable referral code");
    eq(
      stripeCalls.filter((c) => c.rel === "/promotion_codes").length,
      stripeCountBefore,
      "no duplicate Stripe Promotion Code minted on repeat call"
    );
  }

  console.log("2. Referral issuance respects enablePromoCodes=false and IP rate limits");
  {
    const { env, sessions } = await makeEnv({
      siteContent: { site: { enablePromoCodes: false } }
    });
    sessions.set("cs_test_disabled123", {
      id: "cs_test_disabled123",
      status: "complete",
      payment_status: "paid",
      customer_details: { email: "buyer@example.com" }
    });
    const res = await worker.fetch(
      new Request(`${SITE}/api/referral`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({ sessionId: "cs_test_disabled123" })
      }),
      env
    );
    eq(res.status, 404, "returns 404 when enablePromoCodes is false");
  }
  {
    const { env, sessions } = await makeEnv();
    sessions.set("cs_test_ratelimit1", {
      id: "cs_test_ratelimit1",
      status: "complete",
      payment_status: "paid",
      customer_details: { email: "rl@example.com" }
    });
    const ip = freshIp();
    let got429 = false;
    for (let i = 0; i < 12; i++) {
      const res = await worker.fetch(
        new Request(`${SITE}/api/referral`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: SITE,
            "CF-Connecting-IP": ip
          },
          body: JSON.stringify({ sessionId: "cs_test_ratelimit1" })
        }),
        env
      );
      if (res.status === 429) {
        got429 = true;
        break;
      }
    }
    assert(got429, "IP rate limit returns 429 after burst");
  }

  console.log(
    "3. Attribution, self-referral blocking, idempotency, reward email, and refund revocation"
  );
  {
    const { env, db, sessions, stripeCalls, resendCalls, promoStore } = await makeEnv();
    sessions.set("cs_test_referrerord1", {
      id: "cs_test_referrerord1",
      status: "complete",
      payment_status: "paid",
      customer_details: { email: "Referrer.One@gmail.com" }
    });
    const issueRes = await worker.fetch(
      new Request(`${SITE}/api/referral`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({ sessionId: "cs_test_referrerord1" })
      }),
      env
    );
    const issued = await issueRes.json();
    const friendPromo = Array.from(promoStore.values()).find((p) => p.code === issued.code);
    assert(Boolean(friendPromo), "friend promo exists in Stripe store");

    // Self-referral attempt via Gmail dot/plus canonical match
    const selfResult = await attributeReferralForOrder(env, null, {
      id: "cs_test_self_ref_1",
      metadata: { promo_id: friendPromo.id },
      customer_details: { email: "referrerone+alt@gmail.com" }
    });
    eq(selfResult.attributed, false, "self-referral is not attributed");
    eq(selfResult.reason, "self_referral", "self-referral reports self_referral reason");
    eq(
      await getReferralAttribution(db, "cs_test_self_ref_1"),
      null,
      "no attribution row created for self-referral"
    );

    // Valid friend checkout
    const friendSession = {
      id: "cs_test_friend_order_1",
      metadata: { promo_id: friendPromo.id },
      customer_details: { email: "brandnewfriend@example.com" }
    };
    const attr1 = await attributeReferralForOrder(env, null, friendSession);
    eq(attr1.attributed, true, "qualifying referred order is attributed");
    eq(attr1.rewarded, true, "single-use $5 referrer reward code is minted");
    assert(Boolean(attr1.rewardCode), "reward code returned");

    const rewardPromoObj = promoStore.get(attr1.rewardPromoId);
    eq(rewardPromoObj.max_redemptions, 1, "referrer reward code is single-use");
    assert(
      !JSON.stringify(rewardPromoObj.metadata).includes("@"),
      "referrer reward metadata contains no raw email"
    );

    // Redelivered webhook creates no duplicate attribution and mints no second code
    const promoMintsBefore = stripeCalls.filter(
      (c) => c.method === "POST" && c.rel === "/promotion_codes"
    ).length;
    const attrDup = await attributeReferralForOrder(env, null, friendSession);
    eq(attrDup.attributed, false, "redelivered webhook does not re-attribute");
    eq(attrDup.duplicate, true, "redelivered webhook reports duplicate");
    eq(
      stripeCalls.filter((c) => c.method === "POST" && c.rel === "/promotion_codes").length,
      promoMintsBefore,
      "redelivered webhook mints no extra reward code"
    );

    // Drain email queue sends the referral-reward email
    const drained = await drainEmailQueue(env, null, Date.now() + 1000);
    eq(drained.sent, 1, "drainEmailQueue sends 1 referral-reward email");
    eq(resendCalls.length, 1, "Resend received 1 email");
    eq(resendCalls[0].body.to, "referrer.one@gmail.com", "reward email goes to referrer");
    assert(
      resendCalls[0].body.html.includes(attr1.rewardCode),
      "reward email HTML includes minted reward code"
    );

    // GET /api/orders returns referral link and counts without exposing email
    const referrerHash = await hashEmail("referrer.one@gmail.com");
    await recordOrder(db, {
      orderId: "cs_test_referrer_order",
      email: "referrer.one@gmail.com",
      productIds: ["sleep-salve"],
      categories: ["body-care"]
    });
    await recordOrderRow(db, {
      sessionId: "cs_test_referrer_order",
      email: "referrer.one@gmail.com",
      paymentIntent: "pi_test_referrer_order",
      created: Date.now(),
      amountTotal: 3200,
      currency: "usd",
      status: "paid",
      items: [{ name: "Sleep Salve", quantity: 1, unitCents: 1800 }]
    });
    const orderToken = await signToken(SIGNING_SECRET, {
      subject: await sealSubject(SIGNING_SECRET, referrerHash),
      purpose: "orders",
      ttlSeconds: 3600
    });
    const ordersRes = await worker.fetch(
      new Request(`${SITE}/api/orders?token=${encodeURIComponent(orderToken.token)}`, {
        method: "GET",
        headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
      }),
      env
    );
    eq(ordersRes.status, 200, "GET /api/orders returns 200");
    const ordersBody = await ordersRes.json();
    eq(ordersBody.referral.code, issued.code, "/api/orders returns buyer referral code");
    eq(ordersBody.referral.completedReferrals, 1, "/api/orders returns completedReferrals=1");
    eq(ordersBody.referral.earnedRewards, 1, "/api/orders returns earnedRewards=1");
    assert(
      !JSON.stringify(ordersBody).toLowerCase().includes("referrer.one@gmail.com"),
      "/api/orders response never exposes customer email"
    );

    // Full refund revokes the unredeemed referrer promotion code and marks attribution revoked
    const revoked = await revokeReferralForOrder(env, "cs_test_friend_order_1", "order_refunded");
    eq(revoked.revoked, true, "refund revokes referral attribution");
    eq(revoked.promoDeactivated, true, "unredeemed referrer promo code deactivated in Stripe");
    eq(promoStore.get(attr1.rewardPromoId).active, false, "Stripe promo object is now inactive");
    const attrRow = await getReferralAttribution(db, "cs_test_friend_order_1");
    eq(attrRow.status, "revoked", "attribution row status is revoked");
  }

  console.log("4. Suppressed referrer receives no reward code and no email");
  {
    const { env, db, sessions, promoStore, resendCalls } = await makeEnv();
    sessions.set("cs_test_supref1234", {
      id: "cs_test_supref1234",
      status: "complete",
      payment_status: "paid",
      customer_details: { email: "optedout@example.com" }
    });
    const issueRes = await worker.fetch(
      new Request(`${SITE}/api/referral`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({ sessionId: "cs_test_supref1234" })
      }),
      env
    );
    const issued = await issueRes.json();
    const friendPromo = Array.from(promoStore.values()).find((p) => p.code === issued.code);

    await suppressEmail(db, "optedout@example.com", "unsubscribe");
    const attr = await attributeReferralForOrder(env, null, {
      id: "cs_test_sup_friend_1",
      metadata: { promo_id: friendPromo.id },
      customer_details: { email: "friend2@example.com" }
    });
    eq(attr.rewarded, false, "suppressed referrer is not minted a reward code");
    eq(attr.reason, "suppressed", "suppressed referrer reports suppressed reason");
    await drainEmailQueue(env, null, Date.now() + 1000);
    eq(resendCalls.length, 0, "zero emails sent to suppressed referrer");
  }

  console.log("5. Red-team #450 C1/C2: existing-customer rejection & refund-after-redeem lock");
  {
    const { env, db, sessions, promoStore } = await makeEnv();
    sessions.set("cs_test_rtref12345", {
      id: "cs_test_rtref12345",
      status: "complete",
      payment_status: "paid",
      customer_details: { email: "referrer.rt@example.com" }
    });
    const issueRes = await worker.fetch(
      new Request(`${SITE}/api/referral`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({ sessionId: "cs_test_rtref12345" })
      }),
      env
    );
    const issued = await issueRes.json();
    const friendPromo = Array.from(promoStore.values()).find((p) => p.code === issued.code);

    // 5a. Existing customer with prior order cannot trigger a referral reward
    await recordOrderRow(db, {
      sessionId: "cs_test_prior_order_9",
      email: "returning.buyer@example.com",
      paymentIntent: "pi_prior_9",
      created: Math.floor(Date.now() / 1000) - 86400,
      amountTotal: 3500,
      currency: "usd",
      items: []
    });
    const existingRes = await attributeReferralForOrder(env, null, {
      id: "cs_test_returning_ref_1",
      amount_subtotal: 3000,
      metadata: { promo_id: friendPromo.id },
      customer_details: { email: "returning.buyer@example.com" }
    });
    eq(existingRes.attributed, false, "existing customer cannot trigger referral reward");
    eq(existingRes.reason, "existing_customer", "reports existing_customer reason");

    // 5b. Refund after referrer already redeemed reward locks attribution as revoked_redeemed
    const attrSpent = await attributeReferralForOrder(env, null, {
      id: "cs_test_spent_ref_1",
      amount_subtotal: 3000,
      metadata: { promo_id: friendPromo.id },
      customer_details: { email: "fresh.friend@example.com" }
    });
    eq(attrSpent.rewarded, true, "fresh friend triggers referral reward");
    // Simulate referrer spending the reward via Express/GC (active=false, times_redeemed=0)
    promoStore.get(attrSpent.rewardPromoId).active = false;
    const revSpent = await revokeReferralForOrder(env, "cs_test_spent_ref_1", "order_refunded");
    eq(revSpent.revoked, true, "spent referral attribution transitions to revoked_redeemed");
    eq(revSpent.alreadyRedeemed, true, "detects Express/GC active=false alreadyRedeemed");
    const spentRow = await getReferralAttribution(db, "cs_test_spent_ref_1");
    eq(spentRow.status, "revoked_redeemed", "row status is revoked_redeemed");
    // Second order by the same friend must STILL be blocked (no infinite farming loop)
    const repeatRes = await attributeReferralForOrder(env, null, {
      id: "cs_test_spent_ref_2",
      amount_subtotal: 3000,
      metadata: { promo_id: friendPromo.id },
      customer_details: { email: "fresh.friend@example.com" }
    });
    eq(repeatRes.attributed, false, "refund-after-redeem blocks repeat referral farming");
    eq(repeatRes.reason, "already_referred", "reports already_referred after revoked_redeemed");
  }

  console.log(`\nworker-referrals.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run()
  .finally(() => {
    globalThis.fetch = ORIG_FETCH;
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
