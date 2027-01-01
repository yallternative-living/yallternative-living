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
const { makeD1 } = require("./lib/d1-emulator.js");
const { createIpGenerator, makeWorkerEnv } = require("./lib/worker-test-env.js");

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
const freshIp = createIpGenerator("203.0.113");

function makeRes(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body))
  };
}

async function makeEnv(overrides = {}) {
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

  const env = await makeWorkerEnv(
    {
      resets: ["siteSettings"],
      defaults: {
        SITE_ORIGIN: SITE,
        STRIPE_SECRET_KEY: "sk_test_referrals",
        RESEND_API_KEY: "re_test_referrals",
        MAGIC_LINK_SECRET: SIGNING_SECRET,
        STRIPE_BIRTHDAY_COUPON_ID: "coupon_five_off"
      }
    },
    { fetchImpl, ...overrides.env }
  );

  return {
    env,
    db: env.STATE_DB,
    sessions,
    stripeCalls,
    resendCalls,
    promoStore
  };
}

async function run() {
  const checkoutWorker = (await import("../workers/checkout.js")).default;
  const ordersWorker = (await import("../workers/orders.js")).default;
  const worker = {
    fetch(request, env, ctx) {
      const p = new URL(request.url).pathname;
      if (/^\/(?:api\/)?orders(?:\/|$)/.test(p)) {
        return ordersWorker.fetch(request, env, ctx);
      }
      return checkoutWorker.fetch(request, env, ctx);
    }
  };
  const { attributeReferralForOrder, revokeReferralForOrder } =
    await import("../workers/routes/referrals.js");
  const { drainEmailQueue } = await import("../workers/routes/retention-emails.js");
  const { hashEmail, recordOrder, suppressEmail } = await import("../workers/state/retention.js");
  const { sealSubject, sealText, signToken } = await import("../workers/state/magic-link.js");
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
    eq(
      Array.isArray(ordersBody.referral.activeRewards) && ordersBody.referral.activeRewards.length,
      1,
      "/api/orders returns 1 active referral reward"
    );
    eq(
      ordersBody.referral.activeRewards[0].code,
      attr1.rewardCode,
      "/api/orders activeRewards includes minted code"
    );
    eq(
      ordersBody.referral.activeRewards[0].amountCents,
      500,
      "/api/orders activeRewards includes amountCents=500"
    );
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

  console.log("4. Suppressed referrer still mints & vaults reward code while skipping email");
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
    eq(attr.attributed, true, "suppressed referrer order is attributed");
    eq(attr.rewarded, true, "suppressed referrer still receives minted reward code");
    eq(attr.emailSuppressed, true, "suppressed referrer flags emailSuppressed=true");
    eq(attr.emailId, null, "suppressed referrer queues no email id");
    assert(Boolean(attr.rewardCode), "suppressed referrer receives reward code");
    assert(
      Number(attr.rewardExpiresAt) > Math.floor(Date.now() / 1000),
      "suppressed referrer reward has future rewardExpiresAt"
    );

    const supRow = await getReferralAttribution(db, "cs_test_sup_friend_1");
    eq(supRow.status, "rewarded", "suppressed referrer attribution saved as rewarded");
    eq(supRow.reward_code, attr.rewardCode, "suppressed referrer reward_code persisted");
    eq(
      Number(supRow.reward_expires_at),
      Number(attr.rewardExpiresAt),
      "suppressed referrer reward_expires_at persisted"
    );

    await drainEmailQueue(env, null, Date.now() + 1000);
    eq(resendCalls.length, 0, "zero emails sent to suppressed referrer");

    // Verify suppressed referrer sees activeRewards in GET /api/orders and POST /api/loyalty-balance
    const supHash = await hashEmail("optedout@example.com");
    await recordOrder(db, {
      orderId: "cs_test_supref1234",
      email: "optedout@example.com",
      productIds: ["sleep-salve"],
      categories: ["body-care"]
    });
    await recordOrderRow(db, {
      sessionId: "cs_test_supref1234",
      email: "optedout@example.com",
      paymentIntent: "pi_test_supref1234",
      created: Math.floor(Date.now() / 1000),
      amountTotal: 3200,
      currency: "usd",
      status: "paid",
      items: []
    });
    const supOrdersToken = await signToken(SIGNING_SECRET, {
      subject: await sealSubject(SIGNING_SECRET, supHash),
      purpose: "orders",
      ttlSeconds: 3600
    });
    const supOrdersRes = await worker.fetch(
      new Request(`${SITE}/api/orders?token=${encodeURIComponent(supOrdersToken.token)}`, {
        method: "GET",
        headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
      }),
      env
    );
    eq(supOrdersRes.status, 200, "GET /api/orders returns 200 for suppressed referrer");
    const supOrdersBody = await supOrdersRes.json();
    eq(
      supOrdersBody.referral.activeRewards.length,
      1,
      "suppressed referrer sees 1 active reward in GET /api/orders"
    );
    eq(
      supOrdersBody.referral.activeRewards[0].code,
      attr.rewardCode,
      "GET /api/orders activeRewards matches minted code"
    );

    const balRes = await worker.fetch(
      new Request(`${SITE}/api/loyalty-balance`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${supOrdersBody.sessionToken}`,
          Origin: SITE,
          "CF-Connecting-IP": freshIp()
        },
        body: "{}"
      }),
      env
    );
    eq(balRes.status, 200, "POST /api/loyalty-balance returns 200 for suppressed referrer");
    const balBody = await balRes.json();
    eq(
      Array.isArray(balBody.activeRewards) && balBody.activeRewards.length,
      1,
      "POST /api/loyalty-balance returns 1 active referral reward"
    );
    eq(
      balBody.activeRewards[0].code,
      attr.rewardCode,
      "POST /api/loyalty-balance activeRewards includes minted code"
    );
    eq(
      balBody.activeRewards[0].promoId,
      attr.rewardPromoId,
      "POST /api/loyalty-balance activeRewards includes promoId"
    );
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

  console.log(
    "6. Checkout webhook marks referral rewards redeemed (cart-applied + manual) & filters expired"
  );
  {
    const { env, db, sessions, promoStore } = await makeEnv();
    const { processStripeEvent } = await import("../workers/routes/stripe-webhook.js");
    const { getReferralStats, listActiveReferralRewards } =
      await import("../workers/state/referrals.js");

    sessions.set("cs_test_redeemowner1", {
      id: "cs_test_redeemowner1",
      status: "complete",
      payment_status: "paid",
      customer_details: { email: "vault.owner@example.com" }
    });
    const issueRes = await worker.fetch(
      new Request(`${SITE}/api/referral`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({ sessionId: "cs_test_redeemowner1" })
      }),
      env
    );
    const issued = await issueRes.json();
    const friendPromo = Array.from(promoStore.values()).find((p) => p.code === issued.code);

    const now = Date.now();
    const r1 = await attributeReferralForOrder(
      env,
      null,
      {
        id: "cs_test_ref_friend_a",
        amount_subtotal: 3000,
        metadata: { promo_id: friendPromo.id },
        customer_details: { email: "friend.a@example.com" }
      },
      now
    );
    const r2 = await attributeReferralForOrder(
      env,
      null,
      {
        id: "cs_test_ref_friend_b",
        amount_subtotal: 3000,
        metadata: { promo_id: friendPromo.id },
        customer_details: { email: "friend.b@example.com" }
      },
      now + 1000
    );
    // Insert an expired reward to ensure expiry filtering excludes it
    await db
      .prepare(
        `INSERT INTO referral_attributions
           (referred_session_id, referrer_canonical, referrer_email_hash,
            referred_canonical_hash, friend_code, friend_promo_id,
            reward_promo_id, reward_code, reward_email_id, reward_expires_at,
            status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'rewarded', ?, ?)`
      )
      .bind(
        "cs_test_ref_expired",
        "vault.owner@example.com",
        await hashEmail("vault.owner@example.com"),
        await hashEmail("expired.friend@example.com"),
        issued.code,
        friendPromo.id,
        "promo_expired_1",
        "EXPIRED5",
        Math.floor(now / 1000) - 60,
        now - 31 * 86400 * 1000,
        now - 31 * 86400 * 1000
      )
      .run();

    const activeBefore = await listActiveReferralRewards(db, "vault.owner@example.com", now + 2000);
    eq(activeBefore.length, 2, "activeRewards returns only the 2 unexpired rewards");

    // 6a. Cart-applied redemption via metadata.promo_id
    await processStripeEvent(
      {
        id: "evt_test_spend_r1",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_test_spendr100",
            payment_status: "paid",
            status: "complete",
            amount_subtotal: 2500,
            amount_total: 2000,
            currency: "usd",
            customer_details: { email: "vault.owner@example.com" },
            metadata: { promo_id: r1.rewardPromoId },
            total_details: { amount_discount: 500 }
          }
        }
      },
      env,
      null
    );
    const row1After = await getReferralAttribution(db, "cs_test_ref_friend_a");
    eq(row1After.status, "redeemed", "cart-applied referral reward transitions to redeemed");

    const activeMid = await listActiveReferralRewards(db, "vault.owner@example.com", now + 3000);
    eq(activeMid.length, 1, "redeemed reward leaves activeRewards immediately");
    eq(activeMid[0].code, r2.rewardCode, "remaining active reward is r2");

    // 6b. Manual promo entry inside Stripe Checkout (no metadata.promo_id)
    await processStripeEvent(
      {
        id: "evt_test_spend_r2",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_test_spendr200",
            payment_status: "paid",
            status: "complete",
            amount_subtotal: 2500,
            amount_total: 2000,
            currency: "usd",
            customer_details: { email: "vault.owner@example.com" },
            metadata: {},
            total_details: {
              amount_discount: 500,
              breakdown: {
                discounts: [{ discount: { promotion_code: r2.rewardPromoId } }]
              }
            }
          }
        }
      },
      env,
      null
    );
    const row2After = await getReferralAttribution(db, "cs_test_ref_friend_b");
    eq(row2After.status, "redeemed", "manually entered referral reward transitions to redeemed");

    const activeAfter = await listActiveReferralRewards(db, "vault.owner@example.com", now + 4000);
    eq(activeAfter.length, 0, "all redeemed rewards removed from activeRewards");

    const statsAfter = await getReferralStats(db, "vault.owner@example.com");
    eq(statsAfter.earnedRewards, 3, "earnedRewards still counts redeemed referral rewards");

    // 6c. Refunding a referred order whose reward was already marked 'redeemed' -> 'revoked_redeemed'
    const revAfterRedeem = await revokeReferralForOrder(
      env,
      "cs_test_ref_friend_a",
      "order_refunded"
    );
    eq(revAfterRedeem.revoked, true, "refund after redeemed revokes attribution");
    eq(revAfterRedeem.alreadyRedeemed, true, "recognizes status=redeemed as alreadyRedeemed");
    const row1Revoked = await getReferralAttribution(db, "cs_test_ref_friend_a");
    eq(row1Revoked.status, "revoked_redeemed", "transitions redeemed -> revoked_redeemed");
  }

  console.log("7. v20 -> v21 migration preserves existing referral_attributions rows");
  {
    const { applyMigrations, resetSchemaMemo, SCHEMA_VERSION } =
      await import("../workers/migrations-runner.js");
    resetSchemaMemo();
    const raw = new DatabaseSync(":memory:");
    raw.exec(`
      CREATE TABLE schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, applied_at INTEGER NOT NULL);
      INSERT INTO schema_version (id, version, applied_at) VALUES (1, 20, 1700000000000);
      CREATE TABLE referral_attributions (
        referred_session_id     TEXT PRIMARY KEY,
        referrer_canonical      TEXT NOT NULL,
        referrer_email_hash     TEXT NOT NULL,
        referred_canonical_hash TEXT NOT NULL,
        friend_code             TEXT NOT NULL,
        friend_promo_id         TEXT NOT NULL,
        reward_promo_id         TEXT,
        reward_code             TEXT,
        reward_email_id         TEXT,
        status                  TEXT NOT NULL CHECK (status IN ('rewarded','suppressed','revoked','revoked_redeemed')),
        created_at              INTEGER NOT NULL,
        updated_at              INTEGER NOT NULL
      );
      INSERT INTO referral_attributions VALUES
        ('cs_legacy_1', 'a@example.com', 'h1', 'b1', 'FR1', 'promo_f1', 'promo_r1', 'REW1', 'em1', 'rewarded', 1700000000000, 1700000000000);
    `);
    const migDb = makeD1(raw);
    const migRes = await applyMigrations(migDb);
    eq(migRes.applied, true, "v20 -> v21 migration runs");
    eq(migRes.version, SCHEMA_VERSION, "schema reaches current SCHEMA_VERSION");
    const migrated = await getReferralAttribution(migDb, "cs_legacy_1");
    eq(migrated.reward_code, "REW1", "legacy referral row preserved across v21 rebuild");
    const { markReferralRewardRedeemed } = await import("../workers/state/referrals.js");
    const marked = await markReferralRewardRedeemed(migDb, "promo_r1");
    eq(marked.redeemed, true, "migrated table accepts status='redeemed'");
  }

  console.log(
    "8. Unpaid active promo hold does not bypass Stripe deactivation during referral clawback"
  );
  {
    const { env, db } = await makeEnv();
    const { reservePromoRedemption } = await import("../workers/state/promo-redemptions.js");
    const { getReferralAttributionByRewardPromoId, saveReferralAttribution } =
      await import("../workers/state/referrals.js");
    const holdPromoId = "promo_reward_active_hold";
    await saveReferralAttribution(db, {
      referredSessionId: "cs_test_ref_active_hold",
      referrerCanonical: "holder@example.com",
      referrerEmailHash: await hashEmail("holder@example.com"),
      referredCanonicalHash: await hashEmail("friendhold@example.com"),
      friendCode: "FRIENDHOLD",
      friendPromoId: "promo_friend_hold",
      rewardPromoId: holdPromoId,
      rewardCode: "REF-HOLD-5",
      rewardEmailId: null,
      rewardExpiresAt: Math.floor(Date.now() / 1000) + 86400,
      status: "rewarded"
    });
    await reservePromoRedemption(db, {
      sessionId: "cs_abandoned_checkout",
      promoId: holdPromoId,
      couponId: "coup_ref_5",
      maxPromoRedemptions: 1
    });

    const deactivatedIds = [];
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.includes(`/promotion_codes/${holdPromoId}`)) {
        if (init && init.method === "POST") {
          deactivatedIds.push(holdPromoId);
          return new Response(JSON.stringify({ id: holdPromoId, active: false }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        return new Response(JSON.stringify({ id: holdPromoId, active: true, times_redeemed: 0 }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return prevFetch(url, init);
    };
    try {
      const rev = await revokeReferralForOrder(env, "cs_test_ref_active_hold", "order_refunded");
      eq(rev.revoked, true, "attribution revoked despite unpaid active hold");
      eq(rev.alreadyRedeemed, false, "unpaid active hold is NOT treated as redeemed");
      eq(rev.promoDeactivated, true, "Stripe reward promo deactivated despite unpaid active hold");
      eq(deactivatedIds.length, 1, "Stripe POST deactivation fired once");
      const lookup = await getReferralAttributionByRewardPromoId(db, holdPromoId);
      eq(lookup && lookup.status, "revoked", "lookup by reward_promo_id reports revoked");
    } finally {
      globalThis.fetch = prevFetch;
    }

    // Committed D1 redemption (e.g. stacked with a gift card where Stripe times_redeemed is 0)
    // is detected via hasCommittedPromoRedemption and transitions the attribution to revoked_redeemed.
    const { commitPromoRedemption } = await import("../workers/state/promo-redemptions.js");
    const committedPromoId = "promo_reward_committed_d1";
    await saveReferralAttribution(db, {
      referredSessionId: "cs_test_ref_committed_d1",
      referrerCanonical: "committed@example.com",
      referrerEmailHash: await hashEmail("committed@example.com"),
      referredCanonicalHash: await hashEmail("friendcommitted@example.com"),
      friendCode: "FRIENDCOMM",
      friendPromoId: "promo_friend_comm",
      rewardPromoId: committedPromoId,
      rewardCode: "REF-COMM-5",
      rewardEmailId: null,
      rewardExpiresAt: Math.floor(Date.now() / 1000) + 86400,
      status: "rewarded"
    });
    await commitPromoRedemption(db, "cs_spent_committed_checkout", {
      promoId: committedPromoId,
      couponId: "coup_ref_5",
      code: "REF-COMM-5"
    });

    const prevFetchCommitted = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.includes(`/promotion_codes/${committedPromoId}`)) {
        if (init && init.method === "POST") {
          return new Response(JSON.stringify({ id: committedPromoId, active: false }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        return new Response(
          JSON.stringify({ id: committedPromoId, active: true, times_redeemed: 0 }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" }
          }
        );
      }
      return prevFetchCommitted(url, init);
    };
    try {
      const rev = await revokeReferralForOrder(env, "cs_test_ref_committed_d1", "order_refunded");
      eq(rev.revoked, true, "committed D1 redemption still revokes attribution");
      eq(
        rev.alreadyRedeemed,
        true,
        "committed D1 redemption is treated as already redeemed even with Stripe times_redeemed=0"
      );
      const lookup = await getReferralAttributionByRewardPromoId(db, committedPromoId);
      eq(
        lookup && lookup.status,
        "revoked_redeemed",
        "committed D1 redemption transitions attribution to revoked_redeemed"
      );
    } finally {
      globalThis.fetch = prevFetchCommitted;
    }
  }

  console.log(
    "9. Shared session promo resolution (extractSessionPromoIds & resolveSessionPromoIds)"
  );
  {
    const { extractSessionPromoIds, resolveSessionPromoIds } =
      await import("../workers/routes/stripe.js");

    // 9a. Pure inline extraction: ordering, trimming, deduplication, string & object shapes
    eq(extractSessionPromoIds(null), [], "null session returns empty array");
    eq(extractSessionPromoIds({}), [], "empty session returns empty array");
    eq(
      extractSessionPromoIds({
        metadata: { promo_id: "  promo_meta_1  " },
        discounts: [
          null,
          { promotion_code: "  " },
          { promotion_code: "promo_disc_2" },
          { discount: { promotion_code: { id: " promo_disc_3 " } } },
          { promotion_code: "promo_meta_1" }
        ],
        total_details: {
          breakdown: {
            discounts: [
              { discount: { promotion_code: "promo_disc_2" } },
              { discount: { promotion_code: { id: "promo_brk_4" } } },
              { discount: { promotion_code: { id: "   " } } }
            ]
          }
        }
      }),
      ["promo_meta_1", "promo_disc_2", "promo_disc_3", "promo_brk_4"],
      "extractSessionPromoIds preserves priority order, trims, and deduplicates"
    );

    // 9b. Inline IDs short-circuit without calling Stripe
    const { env, db, stripeCalls, sessions } = await makeEnv();
    const callsBeforeInline = stripeCalls.length;
    const inlineResolved = await resolveSessionPromoIds(env, {
      id: "cs_test_inline_only",
      discounts: [{ promotion_code: "promo_inline_1" }],
      total_details: { amount_discount: 500 }
    });
    eq(inlineResolved, ["promo_inline_1"], "resolveSessionPromoIds returns inline IDs directly");
    eq(stripeCalls.length, callsBeforeInline, "inline IDs do not trigger Stripe GET expansion");

    // 9c. Skips Stripe expansion when not cs_, amount_discount <= 0, or missing STRIPE_SECRET_KEY
    eq(
      await resolveSessionPromoIds(env, {
        id: "pi_test_express_123",
        metadata: {},
        total_details: { amount_discount: 500 }
      }),
      [],
      "Express PaymentIntent (pi_...) skips Checkout Session expansion"
    );
    eq(
      await resolveSessionPromoIds(env, {
        id: "cs_test_zero_discount",
        metadata: {},
        total_details: { amount_discount: 0 }
      }),
      [],
      "zero amount_discount skips Checkout Session expansion"
    );
    eq(
      await resolveSessionPromoIds(
        { ...env, STRIPE_SECRET_KEY: "" },
        {
          id: "cs_test_no_key",
          metadata: {},
          total_details: { amount_discount: 500 }
        }
      ),
      [],
      "missing STRIPE_SECRET_KEY skips Checkout Session expansion"
    );
    eq(stripeCalls.length, callsBeforeInline, "guarded cases make zero Stripe API requests");

    // 9d. Expansion fallback requests exact expand[]=discounts&expand[]=total_details.breakdown
    sessions.set("cs_test_expand_direct", {
      id: "cs_test_expand_direct",
      discounts: [{ promotion_code: { id: "promo_exp_1" } }],
      total_details: {
        amount_discount: 1000,
        breakdown: {
          discounts: [
            { discount: { promotion_code: "promo_exp_1" } },
            { discount: { promotion_code: "promo_exp_2" } }
          ]
        }
      }
    });
    const expandedIds = await resolveSessionPromoIds(env, {
      id: "cs_test_expand_direct",
      metadata: {},
      total_details: { amount_discount: 1000 }
    });
    eq(
      expandedIds,
      ["promo_exp_1", "promo_exp_2"],
      "resolveSessionPromoIds returns unique IDs from expanded discounts and breakdown"
    );
    const directExpandCall = stripeCalls.find(
      (c) => c.method === "GET" && c.rel.startsWith("/checkout/sessions/cs_test_expand_direct")
    );
    eq(
      directExpandCall && directExpandCall.rel,
      "/checkout/sessions/cs_test_expand_direct?expand[]=discounts&expand[]=total_details.breakdown",
      "resolveSessionPromoIds requests exact expand[]=discounts&expand[]=total_details.breakdown"
    );

    // 9e. Null response (e.g., 404/500) and thrown network error both log warning and return []
    const origWarn = console.warn;
    const warnings = [];
    console.warn = (...args) => warnings.push(args.join(" "));
    try {
      const missingRes = await resolveSessionPromoIds(env, {
        id: "cs_test_missing_404",
        metadata: {},
        total_details: { amount_discount: 500 }
      });
      eq(missingRes, [], "null Stripe expansion response returns []");
      assert(warnings.length >= 1, "null Stripe expansion logs a warning");

      const prevFetch = globalThis.fetch;
      globalThis.fetch = async () => {
        throw new Error("simulated network outage");
      };
      const warnCountBeforeThrow = warnings.length;
      try {
        const thrownRes = await resolveSessionPromoIds(env, {
          id: "cs_test_throw_err",
          metadata: {},
          total_details: { amount_discount: 500 }
        });
        eq(thrownRes, [], "thrown Stripe expansion error returns [] without throwing");
        assert(
          warnings.length > warnCountBeforeThrow,
          "thrown Stripe expansion error logs a warning"
        );
      } finally {
        globalThis.fetch = prevFetch;
      }
    } finally {
      console.warn = origWarn;
    }

    // 9f. End-to-end webhook manual-promo redemption when session lacks inline discounts
    const { processStripeEvent } = await import("../workers/routes/stripe-webhook.js");
    const { saveReferralAttribution, getReferralAttribution } =
      await import("../workers/state/referrals.js");
    const { recordReward, getRewardByPromoId } = await import("../workers/state/loyalty.js");
    const manualRefPromoId = "promo_manual_expand_ref";
    const manualLoyPromoId = "promo_manual_expand_loy";
    const buyerEmail = "manual.expand@example.com";
    const buyerHash = await hashEmail(buyerEmail);
    await saveReferralAttribution(db, {
      referredSessionId: "cs_test_ref_for_expand",
      referrerCanonical: buyerEmail,
      referrerEmailHash: buyerHash,
      referredCanonicalHash: await hashEmail("friend.expand@example.com"),
      friendCode: "FRIENDEXP",
      friendPromoId: "promo_friend_exp",
      rewardPromoId: manualRefPromoId,
      rewardCode: "YALLREWEXP",
      rewardEmailId: null,
      rewardExpiresAt: Math.floor(Date.now() / 1000) + 86400,
      status: "rewarded"
    });
    await recordReward(db, {
      id: "rew_manual_expand_1",
      email: buyerEmail,
      amountCents: 500,
      pointsSpent: 100,
      promoId: manualLoyPromoId,
      code: "YALLLOYEXP",
      expiresAt: Math.floor(Date.now() / 1000) + 86400
    });

    sessions.set("cs_test_webhook_manual_expand", {
      id: "cs_test_webhook_manual_expand",
      discounts: [{ promotion_code: { id: manualRefPromoId } }],
      total_details: {
        amount_discount: 1000,
        breakdown: {
          discounts: [{ discount: { promotion_code: manualLoyPromoId } }]
        }
      }
    });

    const stripeCallsBeforeWebhook = stripeCalls.length;
    await processStripeEvent(
      {
        id: "evt_test_webhook_manual_expand",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_test_webhook_manual_expand",
            payment_status: "paid",
            status: "complete",
            amount_subtotal: 3000,
            amount_total: 2000,
            currency: "usd",
            customer_details: { email: buyerEmail },
            metadata: {},
            total_details: { amount_discount: 1000 }
          }
        }
      },
      env,
      null
    );

    const webhookExpandCalls = stripeCalls
      .slice(stripeCallsBeforeWebhook)
      .filter(
        (c) =>
          c.method === "GET" && c.rel.startsWith("/checkout/sessions/cs_test_webhook_manual_expand")
      );
    assert(webhookExpandCalls.length >= 1, "webhook expands paid manual-promo session via Stripe");
    eq(
      webhookExpandCalls[0] && webhookExpandCalls[0].rel,
      "/checkout/sessions/cs_test_webhook_manual_expand?expand[]=discounts&expand[]=total_details.breakdown",
      "webhook expansion requests exact expand[]=discounts&expand[]=total_details.breakdown"
    );

    const refAfter = await getReferralAttribution(db, "cs_test_ref_for_expand");
    eq(
      refAfter && refAfter.status,
      "redeemed",
      "manual referral reward from expanded discounts transitions to redeemed"
    );
    const loyRow = await getRewardByPromoId(db, manualLoyPromoId);
    eq(
      loyRow && loyRow.status,
      "redeemed",
      "manual loyalty reward from expanded breakdown transitions to redeemed"
    );
  }

  console.log("10. Loyalty-only OTP Bearer sessions unseal check.scope on POST /api/referral");
  {
    const { env, db, resendCalls } = await makeEnv();
    const loyaltyEmail = "loyalty-only-ref@example.com";
    await db
      .prepare(
        `INSERT INTO loyalty_ledger (email, points, order_id, reason, created_at)
         VALUES (?, 150, 'admin_grant_ref_1', 'birthday', ?)`
      )
      .bind(loyaltyEmail, Date.now())
      .run();

    const reqCodeRes = await worker.fetch(
      new Request(`${SITE}/api/orders/request-code`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({ email: loyaltyEmail })
      }),
      env
    );
    eq(reqCodeRes.status, 200, "loyalty-only request-code returns 200");
    eq(resendCalls.length, 1, "loyalty-only request-code sends 1 email");
    const otpMatch = /\b(\d{6})\b/.exec(resendCalls[0].body.text || "");
    assert(otpMatch !== null, "loyalty-only OTP email contains 6-digit code");

    const verifyRes = await worker.fetch(
      new Request(`${SITE}/api/orders/verify-code`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({ email: loyaltyEmail, code: otpMatch[1] })
      }),
      env
    );
    eq(verifyRes.status, 200, "loyalty-only verify-code returns 200");
    const { sessionToken } = await verifyRes.json();
    assert(typeof sessionToken === "string" && sessionToken.length > 20, "returns Bearer token");

    const refRes = await worker.fetch(
      new Request(`${SITE}/api/referral`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionToken}`,
          Origin: SITE,
          "CF-Connecting-IP": freshIp()
        },
        body: "{}"
      }),
      env
    );
    eq(refRes.status, 200, "POST /api/referral returns 200 for loyalty-only OTP Bearer session");
    const refBody = await refRes.json();
    eq(refBody.configured, true, "loyalty-only referral response has configured: true");
    assert(
      typeof refBody.code === "string" && refBody.code.length > 0,
      "loyalty-only referral response returns a referral code"
    );
    assert(
      typeof refBody.shareUrl === "string" && refBody.shareUrl.includes(`?ref=${refBody.code}`),
      "loyalty-only referral response returns a shareUrl with ?ref="
    );

    // Mismatched scope (sealed email hash != token subject emailHash) must still be rejected with 404
    const subjectHash = await hashEmail("subject-only@example.com");
    const mismatchedToken = await signToken(SIGNING_SECRET, {
      subject: await sealSubject(SIGNING_SECRET, subjectHash),
      purpose: "orders-session",
      scope: await sealText(SIGNING_SECRET, "other-user@example.com", "orders-session-email"),
      ttlSeconds: 1800
    });
    const badScopeRes = await worker.fetch(
      new Request(`${SITE}/api/referral`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${mismatchedToken.token}`,
          Origin: SITE,
          "CF-Connecting-IP": freshIp()
        },
        body: "{}"
      }),
      env
    );
    eq(
      badScopeRes.status,
      404,
      "POST /api/referral rejects Bearer token when unsealed scope hash mismatches subject"
    );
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
