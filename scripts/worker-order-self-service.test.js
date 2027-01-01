/**
 * @fileoverview Direct unit test suite for:
 *   - workers/routes/order-self-service.js (runOrderSelfService shared lifecycle)
 *   - workers/routes/order-status.js       (per-email/per-order target rate limits & D1 enrichment resilience)
 *   - workers/schema.sql & migrations.js   (partial unique indexes on active order_claims & order_change_requests)
 *
 * Uses node:sqlite via scripts/lib/d1-emulator.js with zero live assets/data/
 * catalog dependencies.
 *
 * Run: node scripts/worker-order-self-service.test.js
 */

const { DatabaseSync } = require("node:sqlite");
const { makeD1, makeNamespace } = require("./lib/d1-emulator.js");

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

const SIGNING_SECRET = "self-service-suite-signing-secret-0123456789";
const SITE = "https://yallternativeliving.com";

let ipCounter = 1;
function freshIp() {
  ipCounter += 1;
  return `198.51.100.${(ipCounter % 240) + 1}`;
}

async function makeEnv(overrides = {}) {
  const { GiftCardLedger } = await import("../workers/state/gift-card-ledger.js");
  const { RateLimitCounter } = await import("../workers/state/rate-limit.js");
  const { applyMigrations, resetSchemaMemo } = await import("../workers/migrations-runner.js");
  resetSchemaMemo();
  const db = makeD1(new DatabaseSync(":memory:"));
  await applyMigrations(db);
  return {
    SITE_ORIGIN: SITE,
    STRIPE_SECRET_KEY: "sk_test_self_service",
    STRIPE_WEBHOOK_SECRET: "whsec_self_service",
    RESEND_API_KEY: "re_test_self_service",
    MAGIC_LINK_SECRET: SIGNING_SECRET,
    ORDER_NOTIFY_EMAIL: "orders@yallternativeliving.com",
    STATE_DB: db,
    GIFT_CARD_LEDGER: makeNamespace(GiftCardLedger),
    RATE_LIMIT_COUNTER: makeNamespace(RateLimitCounter),
    ...overrides
  };
}

function makeJsonResponse(data, status = 200) {
  return {
    ok: status < 400,
    status,
    clone: () => ({ body: null }),
    json: async () => data,
    text: async () => JSON.stringify(data)
  };
}

async function withMocks(fn, options = {}) {
  const original = global.fetch;
  const calls = { resend: [], stripe: [] };
  global.fetch = async (url, opts) => {
    const u = String(url);
    const body = (opts && opts.body) || "";
    if (u.includes("content.json")) {
      return makeJsonResponse(options.content || { site: { enableOrderHistory: true } });
    }
    if (u.includes("api.resend.com")) {
      const parsedBody = body ? JSON.parse(body) : {};
      calls.resend.push({ message: parsedBody, headers: (opts && opts.headers) || {} });
      if (typeof options.onResend === "function") {
        return options.onResend(parsedBody, calls.resend.length, opts);
      }
      if (options.resendThrows) {
        throw new Error("Simulated Resend network error");
      }
      if (options.resendStatus) {
        return makeJsonResponse({ message: "refused" }, options.resendStatus);
      }
      return makeJsonResponse({ id: `email_${calls.resend.length}` });
    }
    if (u.includes("api.stripe.com")) {
      calls.stripe.push({ url: u, opts });
      if (typeof options.onStripe === "function") {
        return options.onStripe(u, opts);
      }
      return makeJsonResponse({ error: { message: "not found" } }, 404);
    }
    return makeJsonResponse({}, 404);
  };
  try {
    return await fn(calls);
  } finally {
    global.fetch = original;
  }
}

async function seedOrder(
  env,
  {
    sessionId,
    email,
    status = "processing",
    delivery = "ship",
    pickupMarket = null,
    isGiftOrder = false,
    hidePrices = false,
    items = [
      {
        name: "Sleep Salve",
        quantity: 1,
        unitCents: 1800,
        productId: "sleep-salve",
        variant: "2 oz tin",
        kind: "product"
      }
    ]
  }
) {
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const normalized = email.trim().toLowerCase();
  const emailHash = await hashEmail(normalized);
  const now = Date.now();
  await recordOrderRow(env.STATE_DB, {
    sessionId,
    email: normalized,
    paymentIntent: `pi_${sessionId}`,
    created: now - 3600_000,
    amountTotal: 1800,
    currency: "usd",
    status,
    delivery,
    pickupMarket,
    isGiftOrder,
    hidePrices,
    items
  });
  await env.STATE_DB.prepare(
    `INSERT OR IGNORE INTO order_signals
       (order_id, email, email_hash, product_ids, categories, placed_at)
     VALUES (?, ?, ?, '["sleep-salve"]', '["salves"]', ?)`
  )
    .bind(sessionId, normalized, emailHash, now - 3600_000)
    .run();
  return emailHash;
}

async function mintBuyerToken(emailHash, { scope, ttlSeconds = 3600, subjectOverride } = {}) {
  const { sealSubject, signToken } = await import("../workers/state/magic-link.js");
  const { ORDER_CLAIM_TOKEN_PURPOSE } = await import("../workers/routes/order-self-service.js");
  const subject = subjectOverride || (await sealSubject(SIGNING_SECRET, emailHash));
  const payload = {
    subject,
    purpose: ORDER_CLAIM_TOKEN_PURPOSE,
    ttlSeconds,
    ...(scope ? { scope } : {})
  };
  return (await signToken(SIGNING_SECRET, payload)).token;
}

function makeJsonPost(pathname, body, { ip = freshIp(), bearer } = {}) {
  const headers = {
    "Content-Type": "application/json",
    "X-Forwarded-For": ip
  };
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  return new Request(`${SITE}${pathname}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body)
  });
}

function makeBaseSpec(overrides = {}) {
  let refCounter = 0;
  return {
    unavailableMessage: "Self-service temporarily unavailable.",
    rateLimitPrefix: "test-self-service",
    logPrefix: "test-self-service",
    emailIdempotencyPrefix: "test-self-service",
    ipRateLimit: { limit: 5, period: 60 },
    ipRateLimitMessage: "Too many IP requests.",
    emailRateLimit: { limit: 5, period: 60 },
    emailRateLimitMessage: "Too many target requests.",
    badSessionMessage: "Session expired or invalid.",
    writeFailureMessage: "Could not save request.",
    responseKey: "item",
    successStatus: 200,
    async parsePayload(req) {
      const data = await req.json();
      return { fields: data && typeof data === "object" ? data : {} };
    },
    validateFields(fields, _parsed, auth = {}) {
      return {
        sessionId: fields.session_id || fields.sessionId || (auth && auth.scope) || "",
        actionType: fields.action_type || "default_action",
        recipientEmail: fields.recipient_email || null
      };
    },
    async findOrder(db, sessionId, emailHash) {
      const { findOrderForEmailHash } = await import("../workers/state/orders.js");
      return findOrderForEmailHash(db, sessionId, emailHash);
    },
    async prepareRecord() {
      return {};
    },
    generateReference() {
      refCounter += 1;
      return `YL-TEST-${String(refCounter).padStart(4, "0")}`;
    },
    async writeRecord(_db, { reference, sessionId, validated }) {
      return { id: reference, sessionId, actionType: validated.actionType };
    },
    shouldSuppressEmails() {
      return false;
    },
    buildOwnerEmail({ reference }) {
      return {
        subject: `Owner ${reference}`,
        html: `<p>Owner ${reference}</p>`,
        text: `Owner ${reference}`
      };
    },
    buildBuyerEmail({ reference }) {
      return {
        subject: `Buyer ${reference}`,
        html: `<p>Buyer ${reference}</p>`,
        text: `Buyer ${reference}`
      };
    },
    ...overrides
  };
}

async function main() {
  const { runOrderSelfService } = await import("../workers/routes/order-self-service.js");
  const { handleOrderClaim } = await import("../workers/routes/claims.js");
  const { handleOrderChangeRequest } = await import("../workers/routes/change-requests.js");
  const { handleGiftCardResend, handleGiftCardUpdate } =
    await import("../workers/routes/gift-card-deliveries.js");
  const { handleOrderStatus } = await import("../workers/routes/order-status.js");
  const { signGiftReceiptToken } = await import("../workers/routes/gift-receipt.js");
  const { recordClaim } = await import("../workers/state/claims.js");
  const { recordChangeRequest } = await import("../workers/state/change-requests.js");
  const { recordGiftCardDelivery } = await import("../workers/state/gift-card-deliveries.js");
  const { resetSchemaMemo } = await import("../workers/state/migrations.js");

  const noCtx = {};

  /* ==========================================================================
     1. Prerequisites (503) & Feature Gate (404)
     ========================================================================== */
  console.log("\n1. Prerequisites (503) & feature gate (404)");
  {
    const env = await makeEnv();
    const spec = makeBaseSpec();

    const noDbRes = await runOrderSelfService(
      makeJsonPost("/api/test", {}),
      { ...env, STATE_DB: null },
      SITE,
      noCtx,
      spec
    );
    eq(noDbRes.status, 503, "missing STATE_DB returns 503");
    eq(
      (await noDbRes.json()).error,
      spec.unavailableMessage,
      "503 returns spec.unavailableMessage"
    );

    const noSecretRes = await runOrderSelfService(
      makeJsonPost("/api/test", {}),
      { ...env, MAGIC_LINK_SECRET: "", RETENTION_SIGNING_SECRET: "" },
      SITE,
      noCtx,
      spec
    );
    eq(noSecretRes.status, 503, "missing signing secret returns 503");

    await withMocks(
      async () => {
        const disabledRes = await runOrderSelfService(
          makeJsonPost("/api/test", {}),
          env,
          SITE,
          noCtx,
          spec
        );
        eq(disabledRes.status, 404, "enableOrderHistory === false returns 404");
        eq(
          (await disabledRes.json()).error,
          "Order history is switched off.",
          "404 explains order history is switched off"
        );
      },
      { content: { site: { enableOrderHistory: false } } }
    );
  }

  /* ==========================================================================
     2. Per-IP and Per-Target Rate Limits (429)
     ========================================================================== */
  console.log("\n2. Per-IP and per-target rate limits (429)");
  {
    const env = await makeEnv();
    const aliceHash = await seedOrder(env, {
      sessionId: "cs_test_rl_1",
      email: "rl-alice@example.com",
      isGiftOrder: true,
      hidePrices: true
    });
    const token = await mintBuyerToken(aliceHash);
    const giftToken = (await signGiftReceiptToken(SIGNING_SECRET, "cs_test_rl_1")).token;

    await withMocks(async () => {
      // Per-IP rate limit (limit: 2)
      const ipSpec = makeBaseSpec({
        rateLimitPrefix: "rl-ip-test",
        ipRateLimit: { limit: 2, period: 60 },
        emailRateLimit: { limit: 10, period: 60 }
      });
      const sharedIp = freshIp();
      const r1 = await runOrderSelfService(
        makeJsonPost(
          "/api/test",
          { session_id: "cs_test_rl_1", claim_token: token },
          { ip: sharedIp }
        ),
        env,
        SITE,
        noCtx,
        ipSpec
      );
      const r2 = await runOrderSelfService(
        makeJsonPost(
          "/api/test",
          { session_id: "cs_test_rl_1", claim_token: token },
          { ip: sharedIp }
        ),
        env,
        SITE,
        noCtx,
        ipSpec
      );
      const r3 = await runOrderSelfService(
        makeJsonPost(
          "/api/test",
          { session_id: "cs_test_rl_1", claim_token: token },
          { ip: sharedIp }
        ),
        env,
        SITE,
        noCtx,
        ipSpec
      );
      eq(r1.status, 200, "1st IP request succeeds");
      eq(r2.status, 200, "2nd IP request succeeds");
      eq(r3.status, 429, "3rd IP request hits per-IP 429");
      eq((await r3.json()).error, ipSpec.ipRateLimitMessage, "429 returns ipRateLimitMessage");

      // Per-emailHash target rate limit (limit: 2, distinct IPs)
      const buyerSpec = makeBaseSpec({
        rateLimitPrefix: "rl-buyer-test",
        ipRateLimit: { limit: 10, period: 60 },
        emailRateLimit: { limit: 2, period: 60 }
      });
      const b1 = await runOrderSelfService(
        makeJsonPost("/api/test", { session_id: "cs_test_rl_1", claim_token: token }),
        env,
        SITE,
        noCtx,
        buyerSpec
      );
      const b2 = await runOrderSelfService(
        makeJsonPost("/api/test", { session_id: "cs_test_rl_1", claim_token: token }),
        env,
        SITE,
        noCtx,
        buyerSpec
      );
      const b3 = await runOrderSelfService(
        makeJsonPost("/api/test", { session_id: "cs_test_rl_1", claim_token: token }),
        env,
        SITE,
        noCtx,
        buyerSpec
      );
      eq(b1.status, 200, "1st buyer target request succeeds");
      eq(b2.status, 200, "2nd buyer target request succeeds");
      eq(b3.status, 429, "3rd buyer target request hits per-emailHash 429");
      eq(
        (await b3.json()).error,
        buyerSpec.emailRateLimitMessage,
        "429 returns emailRateLimitMessage"
      );

      // Per-order gift recipient target rate limit (limit: 2, distinct IPs)
      const giftSpec = makeBaseSpec({
        rateLimitPrefix: "rl-gift-test",
        allowGiftReceiptToken: true,
        ipRateLimit: { limit: 10, period: 60 },
        emailRateLimit: { limit: 2, period: 60 }
      });
      const g1 = await runOrderSelfService(
        makeJsonPost("/api/test", {
          gift_receipt_token: giftToken,
          recipient_email: "recipient@example.com"
        }),
        env,
        SITE,
        noCtx,
        giftSpec
      );
      const g2 = await runOrderSelfService(
        makeJsonPost("/api/test", {
          gift_receipt_token: giftToken,
          recipient_email: "recipient@example.com"
        }),
        env,
        SITE,
        noCtx,
        giftSpec
      );
      const g3 = await runOrderSelfService(
        makeJsonPost("/api/test", {
          gift_receipt_token: giftToken,
          recipient_email: "recipient@example.com"
        }),
        env,
        SITE,
        noCtx,
        giftSpec
      );
      eq(g1.status, 200, "1st gift-recipient target request succeeds");
      eq(g2.status, 200, "2nd gift-recipient target request succeeds");
      eq(g3.status, 429, "3rd gift-recipient target request hits per-order 429");
    });
  }

  /* ==========================================================================
     3. Auth Edge Cases: Tampered Tokens, Corrupted Subjects, Scope Replay,
        requireInboxAuth, and Gift Receipt Auth
     ========================================================================== */
  console.log("\n3. Token auth, corrupted subjects, cross-order scope replay, requireInboxAuth");
  {
    const env = await makeEnv();
    const aliceHash = await seedOrder(env, {
      sessionId: "cs_test_auth_1",
      email: "auth-alice@example.com"
    });
    await seedOrder(env, {
      sessionId: "cs_test_auth_2",
      email: "auth-alice@example.com"
    });
    await seedOrder(env, {
      sessionId: "cs_test_auth_gift",
      email: "auth-alice@example.com",
      isGiftOrder: true
    });

    const spec = makeBaseSpec({ rateLimitPrefix: "auth-edge" });
    const scopedToken = await mintBuyerToken(aliceHash, { scope: "cs_test_auth_1" });
    const unscopedToken = await mintBuyerToken(aliceHash);
    const corruptedSubjectToken = await mintBuyerToken(aliceHash, {
      subjectOverride: "deadbeef".repeat(12)
    });
    const nonGiftReceiptToken = (await signGiftReceiptToken(SIGNING_SECRET, "cs_test_auth_1"))
      .token;
    const validGiftReceiptToken = (await signGiftReceiptToken(SIGNING_SECRET, "cs_test_auth_gift"))
      .token;

    await withMocks(async () => {
      // Missing token
      const missingRes = await runOrderSelfService(
        makeJsonPost("/api/test", { session_id: "cs_test_auth_1" }),
        env,
        SITE,
        noCtx,
        spec
      );
      eq(missingRes.status, 403, "missing token returns 403");

      // Tampered token (flip last two chars of signature; flipping only the
      // 43rd Base64url char of a 32-byte HMAC from "A" to "B" only touches
      // the two ignored trailing padding bits and decodes identically)
      const tampered = scopedToken.slice(0, -2) + (scopedToken.endsWith("AA") ? "BB" : "AA");
      const tamperedRes = await runOrderSelfService(
        makeJsonPost("/api/test", { session_id: "cs_test_auth_1", claim_token: tampered }),
        env,
        SITE,
        noCtx,
        spec
      );
      eq(tamperedRes.status, 403, "tampered token returns 403");

      // Corrupted sealed subject
      const corruptedRes = await runOrderSelfService(
        makeJsonPost("/api/test", {
          session_id: "cs_test_auth_1",
          claim_token: corruptedSubjectToken
        }),
        env,
        SITE,
        noCtx,
        spec
      );
      eq(corruptedRes.status, 403, "corrupted sealed subject returns 403");

      // Cross-order scope replay
      const replayRes = await runOrderSelfService(
        makeJsonPost("/api/test", {
          session_id: "cs_test_auth_2",
          claim_token: scopedToken
        }),
        env,
        SITE,
        noCtx,
        spec
      );
      eq(replayRes.status, 403, "cross-order scope replay returns 403");
      eq(
        (await replayRes.json()).error,
        "That session is only valid for the order you looked up.",
        "scope replay returns scope-mismatch message"
      );

      // requireInboxAuth rejects scoped token, accepts unscoped token
      const inboxSpec = makeBaseSpec({
        rateLimitPrefix: "auth-inbox",
        requireInboxAuth: true
      });
      const scopedInboxRes = await runOrderSelfService(
        makeJsonPost("/api/test", { session_id: "cs_test_auth_1", claim_token: scopedToken }),
        env,
        SITE,
        noCtx,
        inboxSpec
      );
      eq(scopedInboxRes.status, 403, "requireInboxAuth rejects scoped order_claim token with 403");
      assert(
        (await scopedInboxRes.json()).error.includes("fresh sign-in link"),
        "requireInboxAuth error asks for a fresh sign-in link"
      );

      const unscopedInboxRes = await runOrderSelfService(
        makeJsonPost("/api/test", { session_id: "cs_test_auth_1", claim_token: unscopedToken }),
        env,
        SITE,
        noCtx,
        inboxSpec
      );
      eq(unscopedInboxRes.status, 200, "requireInboxAuth accepts unscoped inbox token");

      // Gift receipt auth edge cases when allowGiftReceiptToken: true
      const giftSpec = makeBaseSpec({
        rateLimitPrefix: "auth-gift",
        allowGiftReceiptToken: true
      });
      const badGiftRes = await runOrderSelfService(
        makeJsonPost("/api/test", { gift_receipt_token: "bad-gift-token" }),
        env,
        SITE,
        noCtx,
        giftSpec
      );
      eq(badGiftRes.status, 403, "invalid gift_receipt_token returns 403");

      const nonGiftOrderRes = await runOrderSelfService(
        makeJsonPost("/api/test", { gift_receipt_token: nonGiftReceiptToken }),
        env,
        SITE,
        noCtx,
        giftSpec
      );
      eq(nonGiftOrderRes.status, 403, "gift_receipt_token on non-gift order returns 403");

      const validGiftRes = await runOrderSelfService(
        makeJsonPost("/api/test", {
          gift_receipt_token: validGiftReceiptToken,
          recipient_email: "giftee@example.com"
        }),
        env,
        SITE,
        noCtx,
        giftSpec
      );
      eq(validGiftRes.status, 200, "valid gift_receipt_token on gift order succeeds");

      // Order not found for emailHash
      const notFoundRes = await runOrderSelfService(
        makeJsonPost("/api/test", { session_id: "cs_does_not_exist", claim_token: unscopedToken }),
        env,
        SITE,
        noCtx,
        spec
      );
      eq(notFoundRes.status, 403, "unknown order for emailHash returns 403");
    });
  }

  /* ==========================================================================
     4. Bug 1 Regression: Stray gift_receipt_token must not shadow claim_token
        on routes where allowGiftReceiptToken is falsy
     ========================================================================== */
  console.log("\n4. Bug 1: stray gift_receipt_token does not shadow valid claim_token");
  {
    const env = await makeEnv();
    const buyerEmail = "shadow-buyer@example.com";
    const buyerHash = await seedOrder(env, {
      sessionId: "cs_test_shadow_1",
      email: buyerEmail,
      status: "processing",
      delivery: "ship"
    });
    await seedOrder(env, {
      sessionId: "cs_test_shadow_gc",
      email: buyerEmail,
      status: "processing",
      delivery: "digital"
    });
    const futureDeliverAt = Date.now() + 7 * 86400_000;
    const futureDate = new Date(futureDeliverAt).toISOString().slice(0, 10);
    await recordGiftCardDelivery(env.STATE_DB, {
      sessionId: "cs_test_shadow_gc",
      unitKey: "0-0",
      buyerEmailHash: buyerHash,
      amountCents: 2500,
      recipientEmail: "friend@example.com",
      senderName: "Alice",
      personalMessage: "Happy birthday!",
      deliverOn: futureDate,
      deliverAt: futureDeliverAt,
      status: "scheduled"
    });

    const unscopedClaimToken = await mintBuyerToken(buyerHash);
    const scopedClaimToken = await mintBuyerToken(buyerHash, { scope: "cs_test_shadow_1" });
    const strayGiftToken = (await signGiftReceiptToken(SIGNING_SECRET, "cs_test_shadow_1")).token;

    await withMocks(async () => {
      // 4a. Direct runOrderSelfService with allowGiftReceiptToken falsy
      const directRes = await runOrderSelfService(
        makeJsonPost("/api/test", {
          session_id: "cs_test_shadow_1",
          gift_receipt_token: strayGiftToken,
          claim_token: scopedClaimToken
        }),
        env,
        SITE,
        noCtx,
        makeBaseSpec({ rateLimitPrefix: "shadow-direct" })
      );
      eq(
        directRes.status,
        200,
        "runOrderSelfService ignores stray gift_receipt_token when allowGiftReceiptToken is falsy"
      );

      // 4b. handleOrderChangeRequest (allowGiftReceiptToken omitted/falsy)
      const changeRes = await handleOrderChangeRequest(
        makeJsonPost("/api/orders/change-request", {
          session_id: "cs_test_shadow_1",
          request_type: "cancel_order",
          gift_receipt_token: strayGiftToken,
          claim_token: scopedClaimToken
        }),
        env,
        SITE,
        noCtx
      );
      eq(
        changeRes.status,
        201,
        "POST /api/orders/change-request succeeds when stray gift_receipt_token accompanies valid claim_token"
      );

      // 4c. handleGiftCardUpdate (allowGiftReceiptToken omitted/falsy, requireInboxAuth: true)
      const updateRes = await handleGiftCardUpdate(
        makeJsonPost("/api/orders/gift-card-update", {
          session_id: "cs_test_shadow_gc",
          unit_key: "0-0",
          recipient_email: "updated-friend@example.com",
          gift_receipt_token: strayGiftToken,
          claim_token: unscopedClaimToken
        }),
        env,
        SITE,
        noCtx
      );
      eq(
        updateRes.status,
        200,
        "POST /api/orders/gift-card-update succeeds when stray gift_receipt_token accompanies valid claim_token"
      );

      // 4d. handleGiftCardResend (allowGiftReceiptToken omitted/falsy, requireInboxAuth: true)
      const resendRes = await handleGiftCardResend(
        makeJsonPost("/api/orders/gift-card-resend", {
          session_id: "cs_test_shadow_gc",
          unit_key: "0-0",
          confirm_early_send: true,
          gift_receipt_token: strayGiftToken,
          claim_token: unscopedClaimToken
        }),
        env,
        SITE,
        noCtx
      );
      eq(
        resendRes.status,
        200,
        "POST /api/orders/gift-card-resend succeeds when stray gift_receipt_token accompanies valid claim_token"
      );
    });
  }

  /* ==========================================================================
     5. Bug 2 Regression: Partial Unique Indexes + Concurrent Duplicate Writes
        Mapped to 409 Without Duplicate Emails
     ========================================================================== */
  console.log("\n5. Bug 2: partial unique indexes & concurrent duplicate submissions return 409");
  {
    const env = await makeEnv();
    const buyerEmail = "race-buyer@example.com";
    const buyerHash = await seedOrder(env, {
      sessionId: "cs_test_race_claim",
      email: buyerEmail,
      status: "shipped"
    });
    await seedOrder(env, {
      sessionId: "cs_test_race_change",
      email: buyerEmail,
      status: "processing",
      delivery: "ship"
    });
    const claimToken = await mintBuyerToken(buyerHash);

    // 5a. Concurrent claim race: both requests pass prepareRecord before either inserts
    await withMocks(async (calls) => {
      let preparedCount = 0;
      let releaseBarrier;
      const barrier = new Promise((resolve) => {
        releaseBarrier = resolve;
      });
      const claimRaceSpec = makeBaseSpec({
        rateLimitPrefix: "race-claim",
        responseKey: "claim",
        successStatus: 200,
        async prepareRecord() {
          preparedCount += 1;
          if (preparedCount === 2) releaseBarrier();
          await barrier;
          return {};
        },
        writeRecord(db, { reference, sessionId, emailHash, now }) {
          return recordClaim(
            db,
            {
              id: reference,
              sessionId,
              emailHash,
              claimType: "exchange",
              resolution: "exchange",
              items: [{ name: "Sleep Salve", quantity: 1 }],
              notes: "Race test",
              photoCount: 0,
              status: "submitted"
            },
            now
          );
        }
      });

      const [resA, resB] = await Promise.all([
        runOrderSelfService(
          makeJsonPost("/api/orders/claims", {
            session_id: "cs_test_race_claim",
            claim_token: claimToken
          }),
          env,
          SITE,
          noCtx,
          claimRaceSpec
        ),
        runOrderSelfService(
          makeJsonPost("/api/orders/claims", {
            session_id: "cs_test_race_claim",
            claim_token: claimToken
          }),
          env,
          SITE,
          noCtx,
          claimRaceSpec
        )
      ]);

      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      eq(statuses, [200, 409], "concurrent claim inserts return one 200 and one 409");
      const activeClaims = await env.STATE_DB.prepare(
        "SELECT COUNT(*) AS cnt FROM order_claims WHERE session_id = ? AND claim_type = 'exchange'"
      )
        .bind("cs_test_race_claim")
        .first();
      eq(activeClaims.cnt, 1, "exactly one active claim row persisted in order_claims");
      eq(
        calls.resend.length,
        2,
        "only one set of Resend emails (owner + buyer) sent for claim race"
      );
    });

    // 5b. Different claim_type on same order & new claim after closed status are allowed
    await recordClaim(env.STATE_DB, {
      id: "YL-RC-DIFF-0001",
      sessionId: "cs_test_race_claim",
      emailHash: buyerHash,
      claimType: "damaged",
      resolution: "replacement",
      items: [{ name: "Sleep Salve", quantity: 1 }],
      status: "submitted"
    });
    const diffCount = await env.STATE_DB.prepare(
      "SELECT COUNT(*) AS cnt FROM order_claims WHERE session_id = ?"
    )
      .bind("cs_test_race_claim")
      .first();
    eq(diffCount.cnt, 2, "different claim_type on same order is permitted by partial unique index");

    for (const closedStatus of ["resolved", "closed", "rejected"]) {
      await env.STATE_DB.prepare(
        "UPDATE order_claims SET status = ? WHERE session_id = ? AND claim_type = 'damaged'"
      )
        .bind(closedStatus, "cs_test_race_claim")
        .run();
      await recordClaim(env.STATE_DB, {
        id: `YL-RC-${closedStatus.toUpperCase()}`,
        sessionId: "cs_test_race_claim",
        emailHash: buyerHash,
        claimType: "damaged",
        resolution: "replacement",
        items: [{ name: "Sleep Salve", quantity: 1 }],
        status: "submitted"
      });
    }
    const afterClosedClaimCount = await env.STATE_DB.prepare(
      "SELECT COUNT(*) AS cnt FROM order_claims WHERE session_id = ? AND claim_type = 'damaged'"
    )
      .bind("cs_test_race_claim")
      .first();
    eq(
      afterClosedClaimCount.cnt,
      4,
      "order_claims allows new active row after resolved, closed, or rejected status"
    );

    // 5c. Concurrent change-request race: both requests pass prepareRecord before either inserts
    await withMocks(async (calls) => {
      let preparedCount = 0;
      let releaseBarrier;
      const barrier = new Promise((resolve) => {
        releaseBarrier = resolve;
      });
      const changeRaceSpec = makeBaseSpec({
        rateLimitPrefix: "race-change",
        responseKey: "changeRequest",
        successStatus: 201,
        async prepareRecord() {
          preparedCount += 1;
          if (preparedCount === 2) releaseBarrier();
          await barrier;
          return {};
        },
        writeRecord(db, { reference, sessionId, emailHash, now }) {
          return recordChangeRequest(
            db,
            {
              id: reference,
              sessionId,
              emailHash,
              requestType: "cancel_order",
              status: "pending"
            },
            now
          );
        }
      });

      const [resA, resB] = await Promise.all([
        runOrderSelfService(
          makeJsonPost("/api/orders/change-request", {
            session_id: "cs_test_race_change",
            claim_token: claimToken
          }),
          env,
          SITE,
          noCtx,
          changeRaceSpec
        ),
        runOrderSelfService(
          makeJsonPost("/api/orders/change-request", {
            session_id: "cs_test_race_change",
            claim_token: claimToken
          }),
          env,
          SITE,
          noCtx,
          changeRaceSpec
        )
      ]);

      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      eq(statuses, [201, 409], "concurrent change-request inserts return one 201 and one 409");
      const activeChanges = await env.STATE_DB.prepare(
        "SELECT COUNT(*) AS cnt FROM order_change_requests WHERE session_id = ?"
      )
        .bind("cs_test_race_change")
        .first();
      eq(activeChanges.cnt, 1, "exactly one active change-request row persisted in D1");
      eq(
        calls.resend.length,
        2,
        "only one set of Resend emails (owner + buyer) sent for change-request race"
      );
    });

    // 5d. Closed statuses on order_change_requests allow a subsequent active row
    for (const closedStatus of ["resolved", "closed", "rejected", "completed"]) {
      await env.STATE_DB.prepare("UPDATE order_change_requests SET status = ? WHERE session_id = ?")
        .bind(closedStatus, "cs_test_race_change")
        .run();
      await recordChangeRequest(env.STATE_DB, {
        id: `YL-CR-${closedStatus.toUpperCase()}`,
        sessionId: "cs_test_race_change",
        emailHash: buyerHash,
        requestType: "edit_address",
        status: "pending"
      });
    }
    const afterClosedChangeCount = await env.STATE_DB.prepare(
      "SELECT COUNT(*) AS cnt FROM order_change_requests WHERE session_id = ?"
    )
      .bind("cs_test_race_change")
      .first();
    eq(
      afterClosedChangeCount.cnt,
      5,
      "order_change_requests allows new active row after resolved, closed, rejected, or completed status"
    );

    // 5e. End-to-end concurrent handleOrderChangeRequest with DB barrier
    await seedOrder(env, {
      sessionId: "cs_test_e2e_race",
      email: buyerEmail,
      status: "processing",
      delivery: "ship"
    });
    await withMocks(async (calls) => {
      let selectCount = 0;
      let releaseSelect;
      const selectBarrier = new Promise((resolve) => {
        releaseSelect = resolve;
      });
      const baseDb = env.STATE_DB;
      const racingDb = {
        prepare(sql) {
          const stmt = baseDb.prepare(sql);
          if (/FROM order_change_requests/i.test(sql)) {
            return {
              bind(...args) {
                const bound = stmt.bind(...args);
                return {
                  ...bound,
                  async first(...fArgs) {
                    const row = await bound.first(...fArgs);
                    selectCount += 1;
                    if (selectCount === 2) releaseSelect();
                    await selectBarrier;
                    return row;
                  }
                };
              }
            };
          }
          return stmt;
        }
      };
      const racingEnv = { ...env, STATE_DB: racingDb };
      const [r1, r2] = await Promise.all([
        handleOrderChangeRequest(
          makeJsonPost("/api/orders/change-request", {
            session_id: "cs_test_e2e_race",
            request_type: "cancel_order",
            claim_token: claimToken
          }),
          racingEnv,
          SITE,
          noCtx
        ),
        handleOrderChangeRequest(
          makeJsonPost("/api/orders/change-request", {
            session_id: "cs_test_e2e_race",
            request_type: "cancel_order",
            claim_token: claimToken
          }),
          racingEnv,
          SITE,
          noCtx
        )
      ]);
      eq(
        [r1.status, r2.status].sort((a, b) => a - b),
        [201, 409],
        "real handleOrderChangeRequest race returns [201, 409]"
      );
      eq(calls.resend.length, 2, "real handleOrderChangeRequest race sends only one set of emails");
    });

    // 5f. End-to-end concurrent handleOrderClaim with DB barrier
    await seedOrder(env, {
      sessionId: "cs_test_e2e_claim_race",
      email: buyerEmail,
      status: "shipped",
      delivery: "ship"
    });
    await withMocks(async (calls) => {
      let selectCount = 0;
      let releaseSelect;
      const selectBarrier = new Promise((resolve) => {
        releaseSelect = resolve;
      });
      const baseDb = env.STATE_DB;
      const racingDb = {
        prepare(sql) {
          const stmt = baseDb.prepare(sql);
          if (/FROM order_claims/i.test(sql)) {
            return {
              bind(...args) {
                const bound = stmt.bind(...args);
                return {
                  ...bound,
                  async first(...fArgs) {
                    const row = await bound.first(...fArgs);
                    selectCount += 1;
                    if (selectCount === 2) releaseSelect();
                    await selectBarrier;
                    return row;
                  }
                };
              }
            };
          }
          return stmt;
        }
      };
      const racingEnv = { ...env, STATE_DB: racingDb };
      const makeClaimReq = () => {
        const fd = new FormData();
        fd.append("session_id", "cs_test_e2e_claim_race");
        fd.append("claim_type", "exchange");
        fd.append("resolution", "exchange");
        fd.append("items", JSON.stringify([{ index: 0, quantity: 1 }]));
        return new Request(`${SITE}/api/orders/claims`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${claimToken}`,
            "X-Forwarded-For": freshIp()
          },
          body: fd
        });
      };
      const [r1, r2] = await Promise.all([
        handleOrderClaim(makeClaimReq(), racingEnv, SITE, noCtx),
        handleOrderClaim(makeClaimReq(), racingEnv, SITE, noCtx)
      ]);
      eq(
        [r1.status, r2.status].sort((a, b) => a - b),
        [200, 409],
        "real handleOrderClaim race returns [200, 409]"
      );
      eq(calls.resend.length, 2, "real handleOrderClaim race sends only one set of emails");
    });
  }

  /* ==========================================================================
     6. prepareRecord conflict, spec.execute, D1 write failure (503),
        cancelPendingOrderEmails throw tolerance, and Resend error handling
     ========================================================================== */
  console.log("\n6. Lifecycle hooks, D1 write 503, email suppression throw, Resend handling");
  {
    const env = await makeEnv();
    const buyerHash = await seedOrder(env, {
      sessionId: "cs_test_hooks_1",
      email: "hooks-buyer@example.com"
    });
    const token = await mintBuyerToken(buyerHash);

    await withMocks(async (calls) => {
      // 6a. prepareRecord conflict
      const conflictRes = await runOrderSelfService(
        makeJsonPost("/api/test", { session_id: "cs_test_hooks_1", claim_token: token }),
        env,
        SITE,
        noCtx,
        makeBaseSpec({
          rateLimitPrefix: "hooks-conflict",
          async prepareRecord() {
            return { conflict: { status: 409, body: { error: "Already open" } } };
          }
        })
      );
      eq(conflictRes.status, 409, "prepareRecord conflict returns 409");
      eq((await conflictRes.json()).error, "Already open", "prepareRecord conflict body preserved");

      // 6b. spec.execute custom handler
      const execRes = await runOrderSelfService(
        makeJsonPost("/api/test", { session_id: "cs_test_hooks_1", claim_token: token }),
        env,
        SITE,
        noCtx,
        makeBaseSpec({
          rateLimitPrefix: "hooks-exec",
          execute({ order }) {
            return new Response(JSON.stringify({ ok: true, custom: order.sessionId }), {
              status: 202,
              headers: { "Content-Type": "application/json" }
            });
          }
        })
      );
      eq(execRes.status, 202, "spec.execute returns custom response");
      eq((await execRes.json()).custom, "cs_test_hooks_1", "spec.execute receives verified order");

      // 6c. Non-UNIQUE D1 write failure -> 503 and no Resend emails
      const beforeResendCount = calls.resend.length;
      const writeFailRes = await runOrderSelfService(
        makeJsonPost("/api/test", { session_id: "cs_test_hooks_1", claim_token: token }),
        env,
        SITE,
        noCtx,
        makeBaseSpec({
          rateLimitPrefix: "hooks-d1-fail",
          async writeRecord() {
            throw new Error("D1_ERROR: database is locked");
          }
        })
      );
      eq(writeFailRes.status, 503, "non-unique D1 write failure returns 503");
      eq(
        (await writeFailRes.json()).error,
        "Could not save request.",
        "503 returns writeFailureMessage"
      );
      eq(calls.resend.length, beforeResendCount, "failed D1 write sends zero Resend emails");

      // 6d. cancelPendingOrderEmails throw tolerance
      const baseDb = env.STATE_DB;
      const throwingQueueDb = {
        prepare(sql) {
          if (/UPDATE email_queue/i.test(sql)) {
            return {
              bind() {
                return {
                  async run() {
                    throw new Error("Simulated email_queue write error");
                  }
                };
              }
            };
          }
          return baseDb.prepare(sql);
        }
      };
      const suppressRes = await runOrderSelfService(
        makeJsonPost("/api/test", { session_id: "cs_test_hooks_1", claim_token: token }),
        { ...env, STATE_DB: throwingQueueDb },
        SITE,
        noCtx,
        makeBaseSpec({
          rateLimitPrefix: "hooks-suppress",
          shouldSuppressEmails: () => true
        })
      );
      eq(suppressRes.status, 200, "cancelPendingOrderEmails throw is non-fatal and returns 200");
      eq(
        (await suppressRes.json()).emailed,
        true,
        "buyer email still delivered after suppression throw"
      );

      // 6e. RESEND_API_KEY unset -> 200 with emailed: false
      const noResendKeyRes = await runOrderSelfService(
        makeJsonPost("/api/test", { session_id: "cs_test_hooks_1", claim_token: token }),
        { ...env, RESEND_API_KEY: "" },
        SITE,
        noCtx,
        makeBaseSpec({ rateLimitPrefix: "hooks-no-resend" })
      );
      eq(noResendKeyRes.status, 200, "missing RESEND_API_KEY still returns 200 after D1 write");
      eq(
        (await noResendKeyRes.json()).emailed,
        false,
        "missing RESEND_API_KEY sets emailed: false"
      );

      // 6f. Attachments & sanitizeResponseRecord on happy path
      const happySpec = makeBaseSpec({
        rateLimitPrefix: "hooks-happy",
        async prepareRecord() {
          return {
            attachments: [{ filename: "photo.jpg", content: "AAAA" }]
          };
        },
        sanitizeResponseRecord(record) {
          return { id: record.id, sanitized: true };
        }
      });
      const beforeHappy = calls.resend.length;
      const happyRes = await runOrderSelfService(
        makeJsonPost("/api/test", { session_id: "cs_test_hooks_1", claim_token: token }),
        env,
        SITE,
        noCtx,
        happySpec
      );
      eq(happyRes.status, 200, "happy path with attachments & sanitizer returns 200");
      const happyBody = await happyRes.json();
      eq(happyBody.emailed, true, "happy path sets emailed: true");
      eq(happyBody.item.sanitized, true, "sanitizeResponseRecord applied to response body");
      eq(
        calls.resend[beforeHappy].message.attachments.length,
        1,
        "attachments forwarded to owner Resend email"
      );
    });

    // 6g. Resend HTTP 500 refusal on owner + buyer emails -> 200 with emailed: false
    await withMocks(
      async (calls) => {
        const res = await runOrderSelfService(
          makeJsonPost("/api/test", { session_id: "cs_test_hooks_1", claim_token: token }),
          env,
          SITE,
          noCtx,
          makeBaseSpec({ rateLimitPrefix: "hooks-resend-500" })
        );
        eq(res.status, 200, "Resend 500 refusal still returns 200");
        eq((await res.json()).emailed, false, "Resend 500 refusal sets emailed: false");
        eq(calls.resend.length, 2, "both owner and buyer Resend calls were attempted");
      },
      { resendStatus: 500 }
    );

    // 6h. Resend network throw on owner + buyer emails -> 200 with emailed: false
    await withMocks(
      async (calls) => {
        const res = await runOrderSelfService(
          makeJsonPost("/api/test", { session_id: "cs_test_hooks_1", claim_token: token }),
          env,
          SITE,
          noCtx,
          makeBaseSpec({ rateLimitPrefix: "hooks-resend-throw" })
        );
        eq(res.status, 200, "Resend network throw still returns 200");
        eq((await res.json()).emailed, false, "Resend network throw sets emailed: false");
        eq(
          calls.resend.length,
          2,
          "both owner and buyer Resend calls were attempted before catching"
        );
      },
      { resendThrows: true }
    );
  }

  /* ==========================================================================
     7. order-status.js: Per-Email & Per-Order Target Rate Limits (429)
     ========================================================================== */
  console.log("\n7. handleOrderStatus: per-email and per-order target rate limits (429)");
  {
    const env = await makeEnv();

    await withMocks(
      async () => {
        // 7a. Per-email target limit (10/min): vary IP and sessionId so only email limit fires
        const targetEmail = "ratelimit-email@example.com";
        for (let i = 1; i <= 10; i++) {
          const res = await handleOrderStatus(
            makeJsonPost("/api/order-status", {
              sessionId: `cs_test_email_rl_${i}`,
              email: targetEmail
            }),
            env,
            SITE
          );
          eq(res.status, 404, `per-email lookup #${i} passes rate limit (404 not found)`);
        }
        const emailBlocked = await handleOrderStatus(
          makeJsonPost("/api/order-status", {
            sessionId: "cs_test_email_rl_11",
            email: targetEmail
          }),
          env,
          SITE
        );
        eq(emailBlocked.status, 429, "11th lookup for same email returns 429");
        const emailBlockedBody = await emailBlocked.json();
        eq(emailBlockedBody.error, "rate_limited", "per-email 429 returns error: rate_limited");
        eq(emailBlockedBody.found, false, "per-email 429 returns found: false");

        // 7b. Per-order target limit (10/min): vary IP and email so only order-ref limit fires
        const targetOrderRef = "cs_test_order_rl_shared";
        for (let i = 1; i <= 10; i++) {
          const res = await handleOrderStatus(
            makeJsonPost("/api/order-status", {
              sessionId: targetOrderRef,
              email: `order-rl-user-${i}@example.com`
            }),
            env,
            SITE
          );
          eq(res.status, 404, `per-order lookup #${i} passes rate limit (404 not found)`);
        }
        const orderBlocked = await handleOrderStatus(
          makeJsonPost("/api/order-status", {
            sessionId: targetOrderRef,
            email: "order-rl-user-11@example.com"
          }),
          env,
          SITE
        );
        eq(orderBlocked.status, 429, "11th lookup for same order ref returns 429");
        const orderBlockedBody = await orderBlocked.json();
        eq(orderBlockedBody.error, "rate_limited", "per-order 429 returns error: rate_limited");
        eq(orderBlockedBody.found, false, "per-order 429 returns found: false");
      },
      {
        onStripe: () => makeJsonResponse({ error: { message: "No such checkout.session" } }, 404)
      }
    );
  }

  /* ==========================================================================
     8. Bug 3 Regression: Transient D1 Enrichment Failure in handleOrderStatus
        Returns HTTP 200 With Stripe Fields & Safe Empty D1 Defaults
     ========================================================================== */
  console.log("\n8. Bug 3: handleOrderStatus returns 200 with safe defaults when D1 throws");
  {
    const email = "d1-outage@example.com";
    const sessionId = "cs_test_d1_outage_1";
    const stripeSession = {
      id: sessionId,
      status: "complete",
      payment_status: "paid",
      amount_total: 3600,
      currency: "usd",
      created: Math.floor((Date.now() - 86400_000) / 1000),
      customer_details: { email },
      collected_information: {
        shipping_details: {
          address: { city: "Landrum", state: "SC", country: "US" }
        }
      },
      line_items: {
        data: [{ description: "Sleep Salve", quantity: 2 }]
      },
      payment_intent: {
        id: "pi_test_d1_outage_1",
        metadata: {
          fulfillment_status: "processing"
        }
      }
    };

    // 8a. D1 throws immediately on ensureSchema / findOrderForChangeRequest
    const env = await makeEnv();
    resetSchemaMemo();
    const brokenDb = {
      prepare() {
        return {
          bind() {
            return {
              async first() {
                throw new Error("D1_ERROR: transient network timeout");
              },
              async all() {
                throw new Error("D1_ERROR: transient network timeout");
              },
              async run() {
                throw new Error("D1_ERROR: transient network timeout");
              }
            };
          },
          async first() {
            throw new Error("D1_ERROR: transient network timeout");
          },
          async all() {
            throw new Error("D1_ERROR: transient network timeout");
          },
          async run() {
            throw new Error("D1_ERROR: transient network timeout");
          }
        };
      }
    };

    await withMocks(
      async () => {
        const res = await handleOrderStatus(
          makeJsonPost("/api/order-status", { sessionId, email }),
          { ...env, STATE_DB: brokenDb },
          SITE
        );
        eq(res.status, 200, "transient D1 outage during enrichment still returns HTTP 200");
        const body = await res.json();
        eq(body.found, true, "200 response sets found: true");
        eq(body.sessionId, sessionId, "200 response preserves Stripe sessionId");
        eq(body.status, "complete", "200 response preserves Stripe status");
        eq(body.paymentStatus, "paid", "200 response preserves Stripe paymentStatus");
        eq(body.amountTotalCents, 3600, "200 response preserves Stripe amountTotalCents");
        eq(body.items.length, 1, "200 response preserves Stripe line items");
        eq(body.items[0].name, "Sleep Salve", "200 response preserves Stripe item name");
        eq(body.claimToken, null, "200 response falls back to claimToken: null");
        eq(body.claimTokenExpiresAt, null, "200 response falls back to claimTokenExpiresAt: null");
        eq(body.claims, [], "200 response falls back to claims: []");
        eq(body.changeRequests, [], "200 response falls back to changeRequests: []");
        eq(body.allowedChangeActions, [], "200 response falls back to allowedChangeActions: []");
        eq(
          body.changeRequestEligible,
          false,
          "200 response falls back to changeRequestEligible: false"
        );
      },
      {
        onStripe: (url) => {
          if (url.includes(`/checkout/sessions/${sessionId}`)) {
            return makeJsonResponse(stripeSession);
          }
          return makeJsonResponse({}, 404);
        }
      }
    );

    // 8b. D1 throws mid-enrichment (after findOrderForChangeRequest succeeds, during listClaimsForOrders)
    const partialEnv = await makeEnv();
    await seedOrder(partialEnv, { sessionId, email, status: "processing" });
    const baseDb = partialEnv.STATE_DB;
    const midFailDb = {
      prepare(sql) {
        if (/FROM order_claims/i.test(sql)) {
          return {
            bind() {
              return {
                async all() {
                  throw new Error("D1_ERROR: mid-enrichment read failure");
                }
              };
            }
          };
        }
        return baseDb.prepare(sql);
      }
    };

    await withMocks(
      async () => {
        const res = await handleOrderStatus(
          makeJsonPost("/api/order-status", { sessionId, email }),
          { ...partialEnv, STATE_DB: midFailDb },
          SITE
        );
        eq(res.status, 200, "mid-enrichment D1 failure still returns HTTP 200");
        const body = await res.json();
        eq(body.found, true, "mid-enrichment fallback sets found: true");
        eq(body.claimToken, null, "mid-enrichment fallback resets claimToken to null");
        eq(body.claims, [], "mid-enrichment fallback resets claims to []");
        eq(body.changeRequests, [], "mid-enrichment fallback resets changeRequests to []");
        eq(
          body.changeRequestEligible,
          false,
          "mid-enrichment fallback resets changeRequestEligible to false"
        );
      },
      {
        onStripe: (url) => {
          if (url.includes(`/checkout/sessions/${sessionId}`)) {
            return makeJsonResponse(stripeSession);
          }
          return makeJsonResponse({}, 404);
        }
      }
    );
  }

  /* ==========================================================================
     9. v25 -> v26 Upgrade Deduplication: Pre-Existing Duplicate Active Rows
        Do Not Brick ensureSchema() When Creating Partial Unique Indexes
     ========================================================================== */
  console.log(
    "\n9. v25 -> v26 migration deduplicates pre-existing active rows before unique index"
  );
  {
    const { applyMigrations, SCHEMA_VERSION } = await import("../workers/migrations-runner.js");
    const db = makeD1(new DatabaseSync(":memory:"));
    await db
      .prepare(
        "CREATE TABLE schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, applied_at INTEGER NOT NULL)"
      )
      .run();
    await db
      .prepare("INSERT INTO schema_version (id, version, applied_at) VALUES (1, 25, 1000)")
      .run();
    await db
      .prepare(
        `CREATE TABLE order_claims (
           id TEXT PRIMARY KEY, session_id TEXT NOT NULL, email_hash TEXT NOT NULL,
           claim_type TEXT NOT NULL CHECK (claim_type IN ('damaged','wrong_item','exchange')),
           resolution TEXT NOT NULL CHECK (resolution IN ('replacement','refund','exchange')),
           items_json TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
           photo_count INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'submitted',
           created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
         )`
      )
      .run();
    await db
      .prepare(
        `CREATE TABLE order_change_requests (
           id TEXT PRIMARY KEY, session_id TEXT NOT NULL, email_hash TEXT NOT NULL,
           request_type TEXT NOT NULL CHECK (request_type IN ('cancel_order','edit_address','transfer_seat')),
           status TEXT NOT NULL DEFAULT 'pending',
           created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
         )`
      )
      .run();
    // Seed two active claims with identical (session_id, claim_type) and two active change requests
    await db
      .prepare(
        `INSERT INTO order_claims VALUES
           ('YL-RC-OLD', 'cs_dup_1', 'h1', 'damaged', 'replacement', '[]', '', 0, 'submitted', 1000, 1000),
           ('YL-RC-NEW', 'cs_dup_1', 'h1', 'damaged', 'replacement', '[]', '', 0, 'submitted', 2000, 2000)`
      )
      .run();
    await db
      .prepare(
        `INSERT INTO order_change_requests VALUES
           ('YL-CR-OLD', 'cs_dup_2', 'h1', 'cancel_order', 'pending', 1000, 1000),
           ('YL-CR-NEW', 'cs_dup_2', 'h1', 'edit_address', 'pending', 2000, 2000)`
      )
      .run();

    resetSchemaMemo();
    const res = await applyMigrations(db, 5000);
    eq(res.applied, true, "v25 -> v26 upgrade applies cleanly despite pre-existing duplicates");
    eq(res.version, SCHEMA_VERSION, "database reaches SCHEMA_VERSION 26");

    const claimRows = (
      await db
        .prepare("SELECT id, status FROM order_claims WHERE session_id = 'cs_dup_1' ORDER BY id")
        .all()
    ).results;
    eq(
      claimRows,
      [
        { id: "YL-RC-NEW", status: "submitted" },
        { id: "YL-RC-OLD", status: "closed" }
      ],
      "older duplicate active claim is closed while newest remains submitted"
    );

    const changeRows = (
      await db
        .prepare(
          "SELECT id, status FROM order_change_requests WHERE session_id = 'cs_dup_2' ORDER BY id"
        )
        .all()
    ).results;
    eq(
      changeRows,
      [
        { id: "YL-CR-NEW", status: "pending" },
        { id: "YL-CR-OLD", status: "closed" }
      ],
      "older duplicate active change request is closed while newest remains pending"
    );
  }

  /* ---------------------------------------------------------------------- */
  /* 10. Pickup change requests: reschedule_pickup & convert_to_shipping    */
  /* ---------------------------------------------------------------------- */
  console.log("\n10. Pickup change requests (reschedule_pickup & convert_to_shipping)");
  {
    const { getAllowedChangeActions } = await import("../workers/state/change-requests.js");
    const { hashEmail } = await import("../workers/state/retention.js");
    eq(
      getAllowedChangeActions({ delivery: "pickup", status: "processing" }),
      ["reschedule_pickup", "convert_to_shipping", "cancel_order"],
      "pickup order allows reschedule_pickup, convert_to_shipping, and cancel_order"
    );
    eq(
      getAllowedChangeActions({
        delivery: "pickup",
        status: "processing",
        giftCardDeliveries: [{ status: "sent" }]
      }),
      ["reschedule_pickup", "convert_to_shipping"],
      "pickup order with sent gift card omits cancel_order"
    );

    const env = await makeEnv();
    const buyerEmail = "pickup-change@example.com";
    const buyerHash = await hashEmail(buyerEmail);
    const claimToken = await mintBuyerToken(buyerHash);
    const currentMarket = "Landrum Farmers Market — Saturday, May 9, 2099 (Landrum, SC)";
    const targetMarket = "Tryon Market — Saturday, May 16, 2099 (Tryon, NC)";

    await seedOrder(env, {
      sessionId: "cs_test_pickup_move",
      email: buyerEmail,
      status: "processing",
      delivery: "pickup",
      pickupMarket: currentMarket
    });
    await seedOrder(env, {
      sessionId: "cs_test_pickup_ship",
      email: buyerEmail,
      status: "processing",
      delivery: "pickup",
      pickupMarket: currentMarket
    });
    await seedOrder(env, {
      sessionId: "cs_test_non_pickup",
      email: buyerEmail,
      status: "processing",
      delivery: "ship"
    });

    const mockEvents = {
      upcoming: [
        {
          id: "landrum-2099-05-09",
          name: "Landrum Farmers Market",
          date: "2099-05-09",
          dateLabel: "Saturday, May 9, 2099",
          location: "Landrum, SC",
          kind: "market",
          status: "upcoming"
        },
        {
          id: "tryon-2099-05-16",
          name: "Tryon Market",
          date: "2099-05-16",
          dateLabel: "Saturday, May 16, 2099",
          location: "Tryon, NC",
          kind: "market",
          status: "upcoming"
        }
      ]
    };

    const prevFetch = globalThis.fetch;
    await withMocks(async (calls) => {
      const innerFetch = globalThis.fetch;
      globalThis.fetch = async (url, opts) => {
        if (String(url).includes("/assets/data/events.json")) {
          return new Response(JSON.stringify(mockEvents), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        return innerFetch(url, opts);
      };

      // Same market rejected (400)
      const sameRes = await handleOrderChangeRequest(
        makeJsonPost("/api/orders/change-request", {
          session_id: "cs_test_pickup_move",
          request_type: "reschedule_pickup",
          target_pickup_market: currentMarket,
          claim_token: claimToken
        }),
        env,
        SITE,
        noCtx
      );
      eq(sameRes.status, 400, "reschedule_pickup rejects selecting the current market (400)");

      // Unknown market rejected (400)
      const badMarketRes = await handleOrderChangeRequest(
        makeJsonPost("/api/orders/change-request", {
          session_id: "cs_test_pickup_move",
          request_type: "reschedule_pickup",
          target_pickup_market: "Imaginary Market",
          claim_token: claimToken
        }),
        env,
        SITE,
        noCtx
      );
      eq(badMarketRes.status, 400, "reschedule_pickup rejects unknown market (400)");

      // Non-pickup order rejected (409)
      const nonPickupRes = await handleOrderChangeRequest(
        makeJsonPost("/api/orders/change-request", {
          session_id: "cs_test_non_pickup",
          request_type: "reschedule_pickup",
          target_pickup_market: targetMarket,
          claim_token: claimToken
        }),
        env,
        SITE,
        noCtx
      );
      eq(nonPickupRes.status, 409, "reschedule_pickup rejects non-pickup order (409)");

      // Valid reschedule_pickup (201)
      const moveRes = await handleOrderChangeRequest(
        makeJsonPost("/api/orders/change-request", {
          session_id: "cs_test_pickup_move",
          request_type: "reschedule_pickup",
          target_pickup_market: targetMarket,
          notes: "Running late on May 9",
          claim_token: claimToken
        }),
        env,
        SITE,
        noCtx
      );
      eq(moveRes.status, 201, "reschedule_pickup returns 201 for valid upcoming market");
      const moveBody = await moveRes.json();
      assert(/^YL-CR-/.test(moveBody.reference), "reschedule_pickup returns YL-CR reference");
      eq(calls.resend.length, 2, "reschedule_pickup emails owner and buyer");
      assert(
        calls.resend[0].message.text.includes(targetMarket) &&
          calls.resend[1].message.text.includes(targetMarket),
        "owner and buyer emails include requested target market"
      );

      // Zero PII stored in D1 order_change_requests
      const storedMove = await env.STATE_DB.prepare(
        "SELECT * FROM order_change_requests WHERE id = ?"
      )
        .bind(moveBody.reference)
        .first();
      eq(storedMove.request_type, "reschedule_pickup", "D1 stores request_type=reschedule_pickup");
      assert(
        !JSON.stringify(storedMove).includes("Tryon") &&
          !JSON.stringify(storedMove).includes(buyerEmail),
        "D1 order_change_requests stores zero PII or target market text"
      );

      // Duplicate active request rejected (409)
      const dupRes = await handleOrderChangeRequest(
        makeJsonPost("/api/orders/change-request", {
          session_id: "cs_test_pickup_move",
          request_type: "cancel_order",
          claim_token: claimToken
        }),
        env,
        SITE,
        noCtx
      );
      eq(dupRes.status, 409, "duplicate active pickup change request returns 409");

      // convert_to_shipping: incomplete address rejected (400) and valid US address accepted (201)
      const envShip = await makeEnv();
      const shipEmail = "pickup-ship@example.com";
      const shipHash = await hashEmail(shipEmail);
      const shipToken = await mintBuyerToken(shipHash);
      await seedOrder(envShip, {
        sessionId: "cs_test_pickup_ship",
        email: shipEmail,
        status: "processing",
        delivery: "pickup",
        pickupMarket: currentMarket
      });

      let badAddrStatus;
      try {
        const badAddrRes = await handleOrderChangeRequest(
          makeJsonPost("/api/orders/change-request", {
            session_id: "cs_test_pickup_ship",
            request_type: "convert_to_shipping",
            shipping_address: { line1: "123 Oak St", city: "Landrum" },
            claim_token: shipToken
          }),
          envShip,
          SITE,
          noCtx
        );
        badAddrStatus = badAddrRes.status;
      } catch (err) {
        badAddrStatus = err && err.status;
      }
      eq(badAddrStatus, 400, "convert_to_shipping rejects incomplete US address (400)");

      const shipRes = await handleOrderChangeRequest(
        makeJsonPost("/api/orders/change-request", {
          session_id: "cs_test_pickup_ship",
          request_type: "convert_to_shipping",
          shipping_address: {
            name: "Alex River",
            line1: "123 Oak St",
            city: "Landrum",
            state: "SC",
            postal_code: "29356"
          },
          claim_token: shipToken
        }),
        envShip,
        SITE,
        noCtx
      );
      eq(shipRes.status, 201, "convert_to_shipping returns 201 for valid US shipping address");
      const shipBody = await shipRes.json();
      assert(/^YL-CR-/.test(shipBody.reference), "convert_to_shipping returns YL-CR reference");
      const storedShip = await envShip.STATE_DB.prepare(
        "SELECT * FROM order_change_requests WHERE id = ?"
      )
        .bind(shipBody.reference)
        .first();
      eq(
        storedShip.request_type,
        "convert_to_shipping",
        "D1 stores request_type=convert_to_shipping"
      );
      assert(
        !JSON.stringify(storedShip).includes("123 Oak St") &&
          !JSON.stringify(storedShip).includes("Alex River"),
        "D1 order_change_requests stores zero shipping address PII"
      );
    });
    globalThis.fetch = prevFetch;
  }

  console.log(`\nworker-order-self-service.test.js: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
