/**
 * @fileoverview Unit and end-to-end Worker tests for D1 scheduled gift card
 * delivery and self-serve order resend:
 *   - Date parsing & 9:00 AM America/New_York normalization (EST/EDT)
 *   - POST /api/checkout gift_card_N_deliver_on metadata (future-only + validation)
 *   - POST /api/stripe-webhook immediate vs scheduled issuance + D1 recording
 *   - Hourly cron runScheduledGiftCardDeliveries (idempotency, suppression bypass, retries)
 *   - GET /api/orders per-card giftCardDeliveries metadata (never leaks codes)
 *   - POST /api/orders/gift-card-resend (auth, send-now, resend, cooldown, 5-resend cap)
 *
 * Run: node scripts/worker-gift-card-deliveries.test.js
 */

const {
  createIpGenerator,
  createWorkerEnvFactory,
  jsonResponse,
  signStripeWebhook
} = require("./lib/worker-test-env.js");

async function loadSplitWorker() {
  const checkoutWorker = (await import("../workers/checkout.js")).default;
  const ordersWorker = (await import("../workers/orders.js")).default;
  return {
    fetch(request, env, ctx) {
      const p = new URL(request.url).pathname;
      if (
        /^\/(?:api\/)?(?:orders(?:\/|$)|order-status(?:\/|$)|order-summary(?:\/|$)|gift-receipt(?:\/|$)|subscribe-checkout(?:\/|$))/.test(
          p
        )
      ) {
        return ordersWorker.fetch(request, env, ctx);
      }
      return checkoutWorker.fetch(request, env, ctx);
    },
    scheduled(event, env, ctx) {
      return checkoutWorker.scheduled(event, env, ctx);
    }
  };
}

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

const WEBHOOK_SECRET = "whsec_gift_delivery_suite";
const SIGNING_SECRET = "gift-delivery-signing-secret";
const SITE = "https://yallternativeliving.com";

const mockCatalog = {
  products: [
    {
      id: "yallternative-gift-card",
      name: "Digital Gift Card",
      category: "gift-cards",
      price: 10,
      inStock: true
    }
  ],
  bundles: [],
  sales: [],
  shop: { freeShippingThreshold: 40 }
};

const freshIp = createIpGenerator("203.0.113");

const makeEnv = createWorkerEnvFactory({
  defaults: {
    SITE_ORIGIN: SITE,
    STRIPE_SECRET_KEY: "sk_test_gc",
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    RESEND_API_KEY: "re_test_gc",
    MAGIC_LINK_SECRET: SIGNING_SECRET,
    ORDER_NOTIFY_EMAIL: "owner@yallternativeliving.com"
  }
});

function futureIsoDate(daysAhead) {
  const d = new Date(Date.now() + daysAhead * 86400 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

async function withMockFetch(handlers, fn) {
  const orig = global.fetch;
  const sentEmails = [];
  const stripeSessions = [];
  global.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes("/assets/data/products.json")) {
      return jsonResponse(mockCatalog);
    }
    if (u.includes("/assets/data/content.json")) {
      return jsonResponse({
        site: { enableOrderHistory: true },
        automations: { giftCardRecipientNote: "Enjoy your handmade goods!" }
      });
    }
    if (u.includes("/assets/data/events.json")) {
      return jsonResponse({ upcoming: [] });
    }
    if (u.includes("api.stripe.com/v1/checkout/sessions") && u.includes("/line_items")) {
      return jsonResponse({
        data: [
          {
            id: "li_gc_1",
            description: "Digital Gift Card ($50.00)",
            quantity: 1,
            amount_subtotal: 5000,
            amount_total: 5000,
            price: {
              unit_amount: 5000,
              product: {
                id: "prod_gc",
                metadata: { yl_product_id: "yallternative-gift-card", yl_kind: "gift-card" }
              }
            }
          }
        ]
      });
    }
    if (u.includes("api.stripe.com/v1/checkout/sessions") && init.method === "POST") {
      const params = new URLSearchParams(String(init.body || ""));
      stripeSessions.push(params);
      return jsonResponse({ id: "cs_test_created", url: "https://checkout.stripe.com/c/test" });
    }
    if (u.includes("api.stripe.com/v1/tax/settings")) {
      return jsonResponse({ status: "inactive" }, 404);
    }
    if (u.includes("api.resend.com/emails")) {
      const body = JSON.parse(String(init.body || "{}"));
      const idempotencyKey =
        (init.headers && (init.headers["Idempotency-Key"] || init.headers["idempotency-key"])) ||
        "";
      sentEmails.push({ body, idempotencyKey });
      if (typeof handlers.onResend === "function") {
        return handlers.onResend(body, idempotencyKey, sentEmails.length);
      }
      return jsonResponse({ id: `em_${sentEmails.length}` }, 200);
    }
    return jsonResponse({}, 404);
  };
  try {
    return await fn({ sentEmails, stripeSessions });
  } finally {
    global.fetch = orig;
  }
}

async function testDateParsingAndValidation() {
  console.log("\n1. Date parsing & 9:00 AM America/New_York normalization");
  const { parseGiftCardDeliverOn, validateGiftCardDeliverOn, giftCardUnitsFrom } =
    await import("../workers/routes/gift-cards.js");

  const winter = parseGiftCardDeliverOn("2027-01-15");
  eq(winter.deliverOn, "2027-01-15", "winter date keeps canonical ISO string");
  eq(
    new Date(winter.deliverAtMs).toISOString(),
    "2027-01-15T14:00:00.000Z",
    "winter date (EST, UTC-5) normalizes to 9:00 AM ET = 14:00 UTC"
  );

  const summer = parseGiftCardDeliverOn("2027-07-15");
  eq(
    new Date(summer.deliverAtMs).toISOString(),
    "2027-07-15T13:00:00.000Z",
    "summer date (EDT, UTC-4) normalizes to 9:00 AM ET = 13:00 UTC"
  );

  eq(parseGiftCardDeliverOn(""), null, "blank date returns null");
  eq(parseGiftCardDeliverOn("2027-02-30"), null, "impossible calendar date returns null");
  eq(parseGiftCardDeliverOn("07/15/2027"), null, "non-ISO format returns null");

  const refNow = Date.parse("2027-01-10T16:00:00.000Z"); // 11:00 AM EST on 2027-01-10
  eq(validateGiftCardDeliverOn("", refNow), null, "blank date validates as null (immediate)");
  eq(
    validateGiftCardDeliverOn("2027-01-09", refNow).valid,
    false,
    "yesterday in NY is rejected as past"
  );
  const todayAfterNine = validateGiftCardDeliverOn("2027-01-10", refNow);
  eq(todayAfterNine.valid, true, "today is valid");
  eq(todayAfterNine.isFuture, false, "today after 9:00 AM ET is not future (sends immediately)");

  const okFuture = validateGiftCardDeliverOn("2027-02-14", refNow);
  eq(okFuture.valid, true, "future date within 365 days is valid");
  eq(okFuture.isFuture, true, "future date is marked isFuture=true");

  const at365 = validateGiftCardDeliverOn("2028-01-10", refNow);
  eq(at365.valid, true, "date exactly 365 days ahead is valid");

  const past365 = validateGiftCardDeliverOn("2028-01-11", refNow);
  eq(past365.valid, false, "date 366 days ahead is rejected");

  const units = giftCardUnitsFrom({
    gift_card_1_amount_cents: "5000",
    gift_card_1_recipient: "friend@example.com",
    gift_card_1_sender: "Alex",
    gift_card_1_message: "Happy birthday!",
    gift_card_1_deliver_on: "2027-07-15",
    gift_card_2_amount_cents: "2500",
    gift_card_2_recipient: "now@example.com"
  });
  eq(units.length, 2, "giftCardUnitsFrom parses both lines");
  eq(units[0].deliverOn, "2027-07-15", "scheduled line carries deliverOn");
  eq(
    new Date(units[0].deliverAtMs).toISOString(),
    "2027-07-15T13:00:00.000Z",
    "scheduled line carries 9:00 AM ET deliverAtMs"
  );
  eq(units[1].deliverOn, null, "immediate line has deliverOn=null");
  eq(units[1].deliverAtMs, null, "immediate line has deliverAtMs=null");
}

async function testCheckoutMetadata() {
  console.log("\n2. POST /api/checkout gift_card_N_deliver_on metadata");
  const worker = await loadSplitWorker();
  const env = await makeEnv();
  const ctx = { waitUntil: (p) => Promise.resolve(p) };
  const targetDate = futureIsoDate(30);

  await withMockFetch({}, async ({ stripeSessions }) => {
    const req1 = new Request(`${SITE}/api/checkout`, {
      method: "POST",
      headers: {
        Origin: SITE,
        "Content-Type": "application/json",
        "CF-Connecting-IP": freshIp()
      },
      body: JSON.stringify({
        items: [
          {
            id: "yallternative-gift-card",
            variant: "Preset $50",
            qty: 1,
            giftRecipientEmail: "friend@example.com",
            giftSenderName: "Alex",
            giftDeliverOn: targetDate
          },
          {
            id: "yallternative-gift-card",
            variant: "Preset $25",
            qty: 1,
            giftRecipientEmail: "immediate@example.com",
            giftSenderName: "Alex"
          }
        ]
      })
    });
    const res1 = await worker.fetch(req1, env, ctx);
    eq(res1.status, 200, "checkout accepts scheduled + immediate gift cards");
    eq(
      stripeSessions[0].get("metadata[gift_card_1_deliver_on]"),
      targetDate,
      "future gift card writes gift_card_1_deliver_on metadata"
    );
    eq(
      stripeSessions[0].get("metadata[gift_card_2_deliver_on]"),
      null,
      "immediate gift card omits gift_card_2_deliver_on to save metadata keys"
    );

    const reqPast = new Request(`${SITE}/api/checkout`, {
      method: "POST",
      headers: {
        Origin: SITE,
        "Content-Type": "application/json",
        "CF-Connecting-IP": freshIp()
      },
      body: JSON.stringify({
        items: [
          {
            id: "yallternative-gift-card",
            variant: "Preset $25",
            qty: 1,
            giftRecipientEmail: "friend@example.com",
            giftDeliverOn: "2020-01-01"
          }
        ]
      })
    });
    const resPast = await worker.fetch(reqPast, env, ctx);
    eq(resPast.status, 400, "checkout rejects past gift card send date with 400");

    const reqTooFar = new Request(`${SITE}/api/checkout`, {
      method: "POST",
      headers: {
        Origin: SITE,
        "Content-Type": "application/json",
        "CF-Connecting-IP": freshIp()
      },
      body: JSON.stringify({
        items: [
          {
            id: "yallternative-gift-card",
            variant: "Preset $25",
            qty: 1,
            giftRecipientEmail: "friend@example.com",
            giftDeliverOn: futureIsoDate(400)
          }
        ]
      })
    });
    const resTooFar = await worker.fetch(reqTooFar, env, ctx);
    eq(resTooFar.status, 400, "checkout rejects send date >365 days ahead with 400");
  });
}

async function testWebhookCronOrdersAndResend() {
  console.log("\n3. Webhook issuance, hourly cron, suppression bypass, GET /api/orders & Resend");
  const worker = await loadSplitWorker();
  const { deriveGiftCardCode, parseGiftCardDeliverOn } =
    await import("../workers/routes/gift-cards.js");
  const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
  const { runScheduledGiftCardDeliveries } =
    await import("../workers/routes/gift-card-deliveries.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const { sealSubject, signToken } = await import("../workers/state/magic-link.js");
  const { ORDERS_TOKEN_PURPOSE } = await import("../workers/routes/orders.js");

  const env = await makeEnv();
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(Promise.resolve(p)) };
  const buyerEmail = "buyer@example.com";
  const recipientScheduled = "suppressed-recipient@example.com";
  const recipientImmediate = "immediate-recipient@example.com";
  const futureDate = futureIsoDate(14);
  const futureDeliverAt = parseGiftCardDeliverOn(futureDate).deliverAtMs;

  // Put the scheduled recipient on marketing email_suppression to prove paid
  // scheduled gift cards bypass marketing suppression!
  await env.STATE_DB.prepare(
    "INSERT INTO email_suppression (email, reason, created_at) VALUES (?, 'unsubscribe', ?)"
  )
    .bind(recipientScheduled, Date.now())
    .run();

  const sessionId = "cs_test_gcsched1";
  const webhookEvent = {
    id: "evt_gc_sched_1",
    type: "checkout.session.completed",
    data: {
      object: {
        id: sessionId,
        payment_status: "paid",
        status: "complete",
        amount_total: 7500,
        currency: "usd",
        created: Math.floor(Date.now() / 1000),
        payment_intent: "pi_gc_sched_1",
        customer_details: { email: buyerEmail },
        metadata: {
          gift_card_1_amount_cents: "5000",
          gift_card_1_recipient: recipientScheduled,
          gift_card_1_sender: "Taylor",
          gift_card_1_message: "Happy early birthday!",
          gift_card_1_deliver_on: futureDate,
          gift_card_2_amount_cents: "2500",
          gift_card_2_recipient: recipientImmediate,
          gift_card_2_sender: "Taylor"
        }
      }
    }
  };
  const payloadStr = JSON.stringify(webhookEvent);

  await withMockFetch({}, async ({ sentEmails }) => {
    const req = new Request(`${SITE}/api/stripe-webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Stripe-Signature": signStripeWebhook(payloadStr, WEBHOOK_SECRET)
      },
      body: payloadStr
    });
    const res = await worker.fetch(req, env, ctx);
    await Promise.all(pending.splice(0));
    eq(res.status, 200, "stripe-webhook processes mixed scheduled + immediate gift card order");

    const toScheduled = sentEmails.filter((e) => e.body.to === recipientScheduled);
    eq(toScheduled.length, 0, "scheduled recipient does NOT receive an email at checkout");

    const toImmediate = sentEmails.filter((e) => e.body.to === recipientImmediate);
    eq(toImmediate.length, 1, "immediate recipient receives email right away");

    const buyerGiftEmails = sentEmails.filter(
      (e) => e.body.to === buyerEmail && e.idempotencyKey.startsWith("gift-buyer-email-")
    );
    eq(buyerGiftEmails.length, 2, "buyer receives backup confirmations for both cards");
    const scheduledBuyerEmail = buyerGiftEmails.find((e) =>
      e.idempotencyKey.endsWith(`${sessionId}-1-1`)
    );
    assert(
      scheduledBuyerEmail && scheduledBuyerEmail.body.subject.includes(futureDate),
      "buyer confirmation subject for scheduled card states the scheduled date"
    );
    assert(
      scheduledBuyerEmail && scheduledBuyerEmail.body.text.includes("9:00 AM ET"),
      "buyer confirmation text mentions 9:00 AM ET scheduled delivery"
    );

    // Verify D1 rows never store plaintext gift card codes.
    const expectedCode1 = await deriveGiftCardCode(sessionId, "1-1", WEBHOOK_SECRET);
    const expectedCode2 = await deriveGiftCardCode(sessionId, "2-1", WEBHOOK_SECRET);
    const rows = (
      await env.STATE_DB.prepare(
        "SELECT * FROM gift_card_deliveries WHERE session_id = ? ORDER BY unit_key ASC"
      )
        .bind(sessionId)
        .all()
    ).results;
    eq(rows.length, 2, "two rows inserted into gift_card_deliveries");
    eq(rows[0].status, "scheduled", "unit 1-1 is queued as scheduled");
    eq(rows[0].deliver_on, futureDate, "unit 1-1 stores deliver_on date");
    eq(rows[0].deliver_at, futureDeliverAt, "unit 1-1 stores 9:00 AM ET deliver_at");
    eq(rows[1].status, "sent", "unit 2-1 is recorded as sent");
    const rawDump = JSON.stringify(rows);
    assert(!rawDump.includes(expectedCode1), "D1 row NEVER contains plaintext code 1");
    assert(!rawDump.includes(expectedCode2), "D1 row NEVER contains plaintext code 2");

    // Verify card 1 is ALREADY issued on GiftCardLedger at payment time.
    const bal = await giftCardLedger(env, expectedCode1).getBalance();
    eq(bal.balanceCents, 5000, "scheduled card balance is issued on GiftCardLedger at payment");

    // Hourly cron BEFORE due time sends nothing.
    const earlyCron = await runScheduledGiftCardDeliveries(env, ctx, futureDeliverAt - 60_000);
    eq(earlyCron.processed, 0, "cron before deliver_at sends nothing");

    // Hourly cron AT due time delivers scheduled card even though recipient is on email_suppression!
    const beforeCount = sentEmails.length;
    const dueCron = await runScheduledGiftCardDeliveries(env, ctx, futureDeliverAt);
    eq(dueCron.sent, 1, "cron at deliver_at sends the due scheduled card");
    const cronEmail = sentEmails[beforeCount];
    eq(cronEmail.body.to, recipientScheduled, "cron delivers to suppressed recipient address");
    eq(
      cronEmail.idempotencyKey,
      `gift-email-${sessionId}-1-1`,
      "cron uses stable gift-email idempotency key"
    );
    assert(
      cronEmail.body.text.includes(expectedCode1),
      "cron re-derives exact gift card code via deriveGiftCardCode"
    );
    assert(
      !(cronEmail.body.headers && cronEmail.body.headers["List-Unsubscribe"]),
      "transactional gift card email has no marketing List-Unsubscribe header"
    );

    // Subsequent cron tick does not resend.
    const secondTick = await runScheduledGiftCardDeliveries(env, ctx, futureDeliverAt + 3600_000);
    eq(secondTick.processed, 0, "later cron tick does not resend already-sent card");
  });

  // Now test GET /api/orders and POST /api/orders/gift-card-resend (including Send Now!)
  // Insert a second scheduled card on the same order to test Send Now.
  const buyerHash = await hashEmail(buyerEmail);
  await env.STATE_DB.prepare(
    `INSERT INTO gift_card_deliveries
       (session_id, unit_key, buyer_email_hash, amount_cents, recipient_email,
        sender_name, personal_message, deliver_on, deliver_at, status,
        attempts, sent_at, resend_count, last_resent_at, created_at, updated_at)
     VALUES (?, '3-1', ?, 3000, 'early@example.com', 'Taylor', '', ?, ?, 'scheduled', 0, NULL, 0, NULL, ?, ?)`
  )
    .bind(sessionId, buyerHash, futureDate, futureDeliverAt, Date.now(), Date.now())
    .run();

  const magic = await signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, buyerHash),
    purpose: ORDERS_TOKEN_PURPOSE,
    ttlSeconds: 3600
  });

  await withMockFetch({}, async ({ sentEmails }) => {
    const listRes = await worker.fetch(
      new Request(`${SITE}/api/orders?token=${encodeURIComponent(magic.token)}`, {
        method: "GET",
        headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
      }),
      env,
      ctx
    );
    eq(listRes.status, 200, "GET /api/orders succeeds");
    const listData = await listRes.json();
    const order = listData.orders.find((o) => o.sessionId === sessionId);
    assert(order && order.giftCardDeliveries.length === 3, "order includes 3 giftCardDeliveries");
    assert(
      !JSON.stringify(listData).includes("YALL-"),
      "GET /api/orders NEVER leaks any gift card code"
    );
    const schedMeta = order.giftCardDeliveries.find((d) => d.unitKey === "3-1");
    eq(schedMeta.canAct, true, "scheduled card on active order reports canAct=true");
    eq(schedMeta.blockedReason, null, "scheduled card on active order has blockedReason=null");
    eq(
      schedMeta.requiresConfirmation,
      true,
      "scheduled card on active order reports requiresConfirmation=true"
    );
    const sentMeta = order.giftCardDeliveries.find((d) => d.unitKey === "2-1");
    eq(sentMeta.canAct, true, "sent card under limit reports canAct=true");
    eq(sentMeta.requiresConfirmation, false, "sent card reports requiresConfirmation=false");
    const claimToken = listData.claimToken;

    // 1a. Send-now on scheduled card 3-1 WITHOUT confirm_early_send is rejected with 400
    const unconfirmedRes = await worker.fetch(
      new Request(`${SITE}/api/orders/gift-card-resend`, {
        method: "POST",
        headers: {
          Origin: SITE,
          "Content-Type": "application/json",
          Authorization: `Bearer ${claimToken}`,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({ session_id: sessionId, unit_key: "3-1" })
      }),
      env,
      ctx
    );
    eq(
      unconfirmedRes.status,
      400,
      "POST /api/orders/gift-card-resend rejects scheduled card without confirm_early_send (400)"
    );
    const unconfirmedBody = await unconfirmedRes.json();
    eq(
      unconfirmedBody.code,
      "confirm_early_send_required",
      "unconfirmed scheduled send returns code=confirm_early_send_required"
    );
    eq(sentEmails.length, 0, "unconfirmed scheduled send emits zero emails");
    assert(
      !JSON.stringify(unconfirmedBody).includes("YALL-"),
      "400 unconfirmed response never leaks code"
    );

    // 1b. Send-now on scheduled card 3-1 WITH confirm_early_send: true succeeds
    const sendNowRes = await worker.fetch(
      new Request(`${SITE}/api/orders/gift-card-resend`, {
        method: "POST",
        headers: {
          Origin: SITE,
          "Content-Type": "application/json",
          Authorization: `Bearer ${claimToken}`,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({
          session_id: sessionId,
          unit_key: "3-1",
          confirm_early_send: true
        })
      }),
      env,
      ctx
    );
    eq(sendNowRes.status, 200, "POST /api/orders/gift-card-resend sends scheduled card early");
    const sendNowBody = await sendNowRes.json();
    eq(sendNowBody.action, "sent_now", "response reports action=sent_now");
    eq(sendNowBody.delivery.status, "sent", "delivery status transitions to sent");
    eq(sendNowBody.delivery.canAct, true, "sent delivery reports canAct=true");
    eq(sendNowBody.delivery.blockedReason, null, "sent delivery reports blockedReason=null");
    eq(
      sendNowBody.delivery.requiresConfirmation,
      false,
      "sent delivery reports requiresConfirmation=false"
    );
    eq(sendNowBody.delivery.resendCount, 0, "early send-now does not consume resend count");
    assert(!JSON.stringify(sendNowBody).includes("YALL-"), "send-now response never leaks code");
    eq(
      sentEmails[0].idempotencyKey,
      `gift-email-${sessionId}-3-1`,
      "send-now uses initial gift-email idempotency key so cron cannot duplicate"
    );

    // Cron tick afterwards must not send 3-1 again.
    const cronAfterSendNow = await runScheduledGiftCardDeliveries(
      env,
      ctx,
      futureDeliverAt + 7200_000
    );
    eq(cronAfterSendNow.processed, 0, "cron skips card already delivered via send-now");

    // 2. Resend on already-sent card 2-1
    const resend1 = await worker.fetch(
      new Request(`${SITE}/api/orders/gift-card-resend`, {
        method: "POST",
        headers: {
          Origin: SITE,
          "Content-Type": "application/json",
          Authorization: `Bearer ${claimToken}`,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({ session_id: sessionId, unit_key: "2-1" })
      }),
      env,
      ctx
    );
    eq(resend1.status, 200, "first resend of sent card succeeds");
    const resend1Body = await resend1.json();
    eq(resend1Body.action, "resent", "response reports action=resent");
    eq(resend1Body.delivery.resendCount, 1, "resendCount increments to 1");
    assert(resend1Body.delivery.lastResentAt > 0, "lastResentAt is populated");
    eq(
      sentEmails[1].idempotencyKey,
      `gift-resend-${sessionId}-2-1-1`,
      "resend uses resend-specific idempotency key"
    );

    // 3. Immediate second resend hits 5-minute cooldown (429)
    const cooldownRes = await worker.fetch(
      new Request(`${SITE}/api/orders/gift-card-resend`, {
        method: "POST",
        headers: {
          Origin: SITE,
          "Content-Type": "application/json",
          Authorization: `Bearer ${claimToken}`,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({ session_id: sessionId, unit_key: "2-1" })
      }),
      env,
      ctx
    );
    eq(cooldownRes.status, 429, "second resend within 5 minutes is blocked with 429");
    const cooldownBody = await cooldownRes.json();
    eq(cooldownBody.code, "resend_cooldown", "cooldown response sets code=resend_cooldown");

    // 4. Simulate 5 resends already used (outside cooldown) -> 429 resend_limit_reached
    await env.STATE_DB.prepare(
      "UPDATE gift_card_deliveries SET resend_count = 5, last_resent_at = ? WHERE session_id = ? AND unit_key = '2-1'"
    )
      .bind(Date.now() - 3600_000, sessionId)
      .run();
    const capRes = await worker.fetch(
      new Request(`${SITE}/api/orders/gift-card-resend`, {
        method: "POST",
        headers: {
          Origin: SITE,
          "Content-Type": "application/json",
          Authorization: `Bearer ${claimToken}`,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({ session_id: sessionId, unit_key: "2-1" })
      }),
      env,
      ctx
    );
    eq(capRes.status, 429, "6th resend is blocked by 5-resend cap");
    eq(
      (await capRes.json()).code,
      "resend_limit_reached",
      "cap response sets resend_limit_reached"
    );

    // 5. Wrong buyer cannot resend another buyer's gift card
    const otherHash = await hashEmail("other@example.com");
    const otherToken = await signToken(SIGNING_SECRET, {
      subject: await sealSubject(SIGNING_SECRET, otherHash),
      purpose: "order_claim",
      ttlSeconds: 3600
    });
    const wrongOwnerRes = await worker.fetch(
      new Request(`${SITE}/api/orders/gift-card-resend`, {
        method: "POST",
        headers: {
          Origin: SITE,
          "Content-Type": "application/json",
          Authorization: `Bearer ${otherToken.token}`,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({ session_id: sessionId, unit_key: "1-1" })
      }),
      env,
      ctx
    );
    eq(wrongOwnerRes.status, 403, "non-owner buyer is refused with 403");
  });
}

async function testCronFailureAlert() {
  console.log("\n4. Hourly cron repeated failure -> marks failed and alerts owner");
  const { runScheduledGiftCardDeliveries } =
    await import("../workers/routes/gift-card-deliveries.js");
  const { MAX_DELIVERY_ATTEMPTS } = await import("../workers/state/gift-card-deliveries.js");
  const env = await makeEnv();
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(Promise.resolve(p)) };
  const now = Date.now();

  await env.STATE_DB.prepare(
    `INSERT INTO gift_card_deliveries
       (session_id, unit_key, buyer_email_hash, amount_cents, recipient_email,
        sender_name, personal_message, deliver_on, deliver_at, status,
        attempts, sent_at, resend_count, last_resent_at, created_at, updated_at)
     VALUES ('cs_fail_1', '1-1', 'abc123', 2500, 'fail@example.com', 'Alex', '', '2026-12-25', ?, 'scheduled', 0, NULL, 0, NULL, ?, ?)`
  )
    .bind(now - 1000, now - 2000, now - 2000)
    .run();

  await withMockFetch(
    {
      onResend: (body) => {
        if (body.to === "owner@yallternativeliving.com") {
          return jsonResponse({ id: "em_alert" }, 200);
        }
        return jsonResponse({ error: "temporary_error" }, 500);
      }
    },
    async ({ sentEmails }) => {
      for (let i = 1; i <= MAX_DELIVERY_ATTEMPTS; i++) {
        await runScheduledGiftCardDeliveries(env, ctx, now + i * 1000);
      }
      await Promise.all(pending.splice(0));
      const row = await env.STATE_DB.prepare(
        "SELECT status, attempts FROM gift_card_deliveries WHERE session_id = 'cs_fail_1' AND unit_key = '1-1'"
      ).first();
      eq(row.status, "failed", "row flips to failed after MAX_DELIVERY_ATTEMPTS");
      eq(row.attempts, MAX_DELIVERY_ATTEMPTS, "attempt counter matches MAX_DELIVERY_ATTEMPTS");
      const ownerAlerts = sentEmails.filter((e) => e.body.to === "owner@yallternativeliving.com");
      eq(ownerAlerts.length, 1, "owner is alerted once when scheduled delivery fails permanently");
      assert(
        !JSON.stringify(ownerAlerts[0].body).includes("YALL-"),
        "owner alert never leaks plaintext gift card code"
      );
    }
  );
}

async function testRedTeamRefundAndPiResend() {
  console.log(
    "\n5. Red-team: void RPC, cancelled deliveries, pi_* resend, scope & sentAt cooldown"
  );
  const { GiftCardLedger, giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
  const { cancelScheduledGiftCardDeliveries, listDueGiftCardDeliveries } =
    await import("../workers/state/gift-card-deliveries.js");
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const { sealSubject, signToken } = await import("../workers/state/magic-link.js");
  const worker = await loadSplitWorker();

  const env = await makeEnv();
  const ctx = { waitUntil: () => {} };
  const now = Date.now();

  // Ledger void preserves audit invariant and is idempotent
  const code = "YALL-VOID-TEST-0001";
  await giftCardLedger(env, code).issue({ initialCents: 5000, recipientEmail: "r@example.com" });
  const v1 = await giftCardLedger(env, code).void({
    reason: "order_refunded",
    externalId: "ch_void_1:1-1"
  });
  eq(v1.voided, true, "void zeroes unspent card balance");
  eq(v1.voidedCents, 5000, "void reports voided cents");
  eq(v1.balanceCents, 0, "voided card balance is 0");
  const v2 = await giftCardLedger(env, code).void({
    reason: "order_refunded",
    externalId: "ch_void_1:1-1"
  });
  eq(v2.alreadyVoided, true, "repeated void with same externalId is idempotent");
  eq((await giftCardLedger(env, code).audit()).ok, true, "void preserves ledger audit invariant");

  // Adversarial: voided card with active holds never regains balance on release, partial commit, restore, or reserve
  const heldCode = "YALL-VOID-HOLD-0002";
  const heldLedger = giftCardLedger(env, heldCode);
  await heldLedger.issue({ initialCents: 5000, recipientEmail: "held@example.com" });
  await heldLedger.reserve({ sessionId: "cs_redteam_rel", cents: 2000 });
  await heldLedger.reserve({ sessionId: "cs_redteam_part", cents: 1500 });
  const vHeld = await heldLedger.void({
    reason: "order_refunded",
    externalId: "ch_void_hold:1-1"
  });
  eq(vHeld.balanceCents, 0, "void with active holds zeroes spendable balance");
  eq(vHeld.spentOrPendingCents, 3500, "void preserves spentOrPendingCents for owner alerts");

  await heldLedger.release({ sessionId: "cs_redteam_rel", reason: "session_expired" });
  eq(
    (await heldLedger.getBalance()).balanceCents,
    0,
    "releasing an active hold on a voided card does not restore spendable balance"
  );
  await heldLedger.commit({ sessionId: "cs_redteam_part", cents: 500 });
  const afterPartial = await heldLedger.getBalance();
  eq(
    afterPartial.balanceCents,
    0,
    "partial commit on a voided card does not return unspent cents to balance"
  );
  eq(
    afterPartial.voidedCents,
    4500,
    "voidedCents includes initial void plus absorbed unspent holds"
  );
  eq((await heldLedger.audit()).ok, true, "audit holds after void + release + partial commit");

  const restoredAfterVoid = await heldLedger.restore({
    chargeId: "ch_redteam_restore",
    cents: 500
  });
  eq(restoredAfterVoid.restored, false, "restore() after void does not credit balance");
  eq(restoredAfterVoid.reason, "already_voided", "restore() after void reports already_voided");
  eq(
    (await heldLedger.getBalance()).balanceCents,
    0,
    "balance stays 0 after restore() on voided card"
  );

  let reserveAfterVoidErr = null;
  try {
    await heldLedger.reserve({ sessionId: "cs_redteam_new", cents: 100 });
  } catch (err) {
    reserveAfterVoidErr = err;
  }
  eq(
    reserveAfterVoidErr && reserveAfterVoidErr.code,
    "already_voided",
    "reserve() after void rejects with already_voided"
  );
  eq(
    reserveAfterVoidErr && reserveAfterVoidErr.status,
    409,
    "reserve() after void carries HTTP status 409"
  );

  // Adversarial: updateRecipientEmail() via DO fetch() returns HTTP 400 on invalid_recipient
  const stub = env.GIFT_CARD_LEDGER.get(env.GIFT_CARD_LEDGER.idFromName(heldCode));
  const invalidEmailRes = await stub.fetch("https://gift-card-ledger/updateRecipientEmail", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recipientEmail: "bad-email" })
  });
  eq(invalidEmailRes.status, 400, "DO updateRecipientEmail() returns HTTP 400 for invalid email");
  eq(
    (await invalidEmailRes.json()).error,
    "invalid_recipient",
    "DO updateRecipientEmail() returns invalid_recipient error code"
  );
  void GiftCardLedger;

  // Refunded order excluded from listDueGiftCardDeliveries and cancelled cleanly
  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_refunded_gc",
    email: "buyer@example.com",
    paymentIntent: "pi_refunded_gc",
    created: now - 10000,
    amountTotal: 2500,
    currency: "usd",
    status: "refunded",
    delivery: "digital",
    items: []
  });
  await env.STATE_DB.prepare(
    `INSERT INTO gift_card_deliveries
       (session_id, unit_key, buyer_email_hash, amount_cents, recipient_email,
        sender_name, personal_message, deliver_on, deliver_at, status,
        attempts, sent_at, resend_count, last_resent_at, created_at, updated_at)
     VALUES ('cs_refunded_gc', '1-1', ?, 2500, 'rec@example.com', 'Alex', '', '2026-12-25', ?, 'scheduled', 0, NULL, 0, NULL, ?, ?)`
  )
    .bind(await hashEmail("buyer@example.com"), now - 1000, now - 2000, now - 2000)
    .run();
  eq(
    (await listDueGiftCardDeliveries(env.STATE_DB, now, 10)).some(
      (r) => r.sessionId === "cs_refunded_gc"
    ),
    false,
    "listDueGiftCardDeliveries excludes refunded orders"
  );
  const cancelled = await cancelScheduledGiftCardDeliveries(env.STATE_DB, "cs_refunded_gc", now);
  eq(cancelled.cancelled, 1, "cancelScheduledGiftCardDeliveries marks row cancelled");
  const cRow = await env.STATE_DB.prepare(
    "SELECT status FROM gift_card_deliveries WHERE session_id = 'cs_refunded_gc' AND unit_key = '1-1'"
  ).first();
  eq(cRow.status, "cancelled", "cancelled status persisted in D1 v18 schema");

  // pi_* order resend is accepted, scoped order_status token is blocked (403), and sentAt cooldown enforced
  const buyerEmail = "express@example.com";
  const buyerHash = await hashEmail(buyerEmail);
  await recordOrderRow(env.STATE_DB, {
    sessionId: "pi_express_gc_1",
    email: buyerEmail,
    paymentIntent: "pi_express_gc_1",
    created: now - 10000,
    amountTotal: 2500,
    currency: "usd",
    status: "fulfilled",
    delivery: "digital",
    items: []
  });
  await env.STATE_DB.prepare(
    `INSERT INTO gift_card_deliveries
       (session_id, unit_key, buyer_email_hash, amount_cents, recipient_email,
        sender_name, personal_message, deliver_on, deliver_at, status,
        attempts, sent_at, resend_count, last_resent_at, created_at, updated_at)
     VALUES ('pi_express_gc_1', '1-1', ?, 2500, 'rec2@example.com', 'Alex', '', NULL, ?, 'sent', 0, ?, 1, ?, ?, ?)`
  )
    .bind(buyerHash, now - 5000, now - 10000, now - 1000, now - 5000, now - 5000)
    .run();

  const scopedToken = await signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, buyerHash),
    purpose: "order_claim",
    scope: "pi_express_gc_1",
    ttlSeconds: 3600
  });
  const scopedRes = await worker.fetch(
    new Request(`${SITE}/api/orders/gift-card-resend`, {
      method: "POST",
      headers: {
        Origin: SITE,
        "Content-Type": "application/json",
        Authorization: `Bearer ${scopedToken.token}`,
        "CF-Connecting-IP": freshIp()
      },
      body: JSON.stringify({ session_id: "pi_express_gc_1", unit_key: "1-1" })
    }),
    env,
    ctx
  );
  eq(scopedRes.status, 403, "scoped order-status claim token cannot trigger gift-card-resend");

  const inboxToken = await signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, buyerHash),
    purpose: "order_claim",
    ttlSeconds: 3600
  });
  const cooldownRes = await worker.fetch(
    new Request(`${SITE}/api/orders/gift-card-resend`, {
      method: "POST",
      headers: {
        Origin: SITE,
        "Content-Type": "application/json",
        Authorization: `Bearer ${inboxToken.token}`,
        "CF-Connecting-IP": freshIp()
      },
      body: JSON.stringify({ session_id: "pi_express_gc_1", unit_key: "1-1" })
    }),
    env,
    ctx
  );
  eq(
    cooldownRes.status,
    429,
    "pi_* gift card resend passes session regex and enforces cooldown against lastResentAt"
  );
  eq((await cooldownRes.json()).code, "resend_cooldown", "cooldown response sets resend_cooldown");
}

async function testEligibilityHelperAndConflictStates() {
  console.log(
    "\n6. Shared eligibility helper, GET /api/orders metadata & 409 conflict delivery state"
  );
  const { evaluateGiftCardDeliveryEligibility } =
    await import("../workers/state/gift-card-deliveries.js");
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const { sealSubject, signToken } = await import("../workers/state/magic-link.js");
  const { ORDERS_TOKEN_PURPOSE } = await import("../workers/routes/orders.js");
  const worker = await loadSplitWorker();

  // Direct unit checks of shared helper
  eq(
    evaluateGiftCardDeliveryEligibility(
      { status: "scheduled", resendCount: 0 },
      { orderStatus: "processing" }
    ),
    { canAct: true, blockedReason: null, requiresConfirmation: true },
    "helper: scheduled card on processing order requiresConfirmation=true"
  );
  eq(
    evaluateGiftCardDeliveryEligibility(
      { status: "sent", resendCount: 2 },
      { orderStatus: "fulfilled" }
    ),
    { canAct: true, blockedReason: null, requiresConfirmation: false },
    "helper: sent card under limit is actionable without confirmation"
  );
  eq(
    evaluateGiftCardDeliveryEligibility(
      { status: "failed", resendCount: 0 },
      { orderStatus: "processing" }
    ),
    { canAct: true, blockedReason: null, requiresConfirmation: false },
    "helper: failed card is actionable without confirmation"
  );
  eq(
    evaluateGiftCardDeliveryEligibility(
      { status: "cancelled", resendCount: 0 },
      { orderStatus: "processing" }
    ),
    { canAct: false, blockedReason: "cancelled", requiresConfirmation: false },
    "helper: cancelled delivery is blocked with reason=cancelled"
  );
  eq(
    evaluateGiftCardDeliveryEligibility(
      { status: "sent", resendCount: 0 },
      { orderStatus: "refunded" }
    ),
    { canAct: false, blockedReason: "order_refunded", requiresConfirmation: false },
    "helper: refunded order blocks delivery with reason=order_refunded"
  );
  eq(
    evaluateGiftCardDeliveryEligibility(
      { status: "sent", resendCount: 0 },
      { orderStatus: "disputed" }
    ),
    { canAct: false, blockedReason: "order_disputed", requiresConfirmation: false },
    "helper: disputed order blocks delivery with reason=order_disputed"
  );
  eq(
    evaluateGiftCardDeliveryEligibility(
      { status: "sent", resendCount: 0 },
      { orderStatus: "disputed_lost" }
    ),
    { canAct: false, blockedReason: "order_disputed", requiresConfirmation: false },
    "helper: disputed_lost order blocks delivery with reason=order_disputed"
  );
  eq(
    evaluateGiftCardDeliveryEligibility(
      { status: "scheduled", resendCount: 0 },
      { orderStatus: "processing", hasPendingCancel: true }
    ),
    { canAct: false, blockedReason: "pending_cancel", requiresConfirmation: false },
    "helper: pending cancel_order blocks scheduled card with reason=pending_cancel"
  );
  eq(
    evaluateGiftCardDeliveryEligibility(
      { status: "sent", resendCount: 5 },
      { orderStatus: "fulfilled" }
    ),
    { canAct: false, blockedReason: "resend_limit_reached", requiresConfirmation: false },
    "helper: sent card at max resends blocks with reason=resend_limit_reached"
  );

  // End-to-end GET /api/orders and POST /api/orders/gift-card-resend 409 conflict checks
  const env = await makeEnv();
  const ctx = { waitUntil: () => {} };
  const now = Date.now();
  const buyerEmail = "blocked-buyer@example.com";
  const buyerHash = await hashEmail(buyerEmail);
  const futureDate = futureIsoDate(20);

  const cases = [
    {
      sessionId: "cs_elig_cancelled",
      orderStatus: "processing",
      cardStatus: "cancelled",
      expectedReason: "cancelled"
    },
    {
      sessionId: "cs_elig_refunded",
      orderStatus: "refunded",
      cardStatus: "sent",
      expectedReason: "order_refunded"
    },
    {
      sessionId: "cs_elig_disputed",
      orderStatus: "disputed",
      cardStatus: "sent",
      expectedReason: "order_disputed"
    },
    {
      sessionId: "cs_elig_disputed_lost",
      orderStatus: "disputed_lost",
      cardStatus: "sent",
      expectedReason: "order_disputed"
    },
    {
      sessionId: "cs_elig_pending_cancel",
      orderStatus: "processing",
      cardStatus: "scheduled",
      pendingCancel: true,
      expectedReason: "pending_cancel"
    }
  ];

  for (const c of cases) {
    await recordOrderRow(env.STATE_DB, {
      sessionId: c.sessionId,
      email: buyerEmail,
      paymentIntent: `pi_${c.sessionId}`,
      created: now - 5000,
      amountTotal: 2500,
      currency: "usd",
      status: c.orderStatus,
      delivery: "digital",
      items: []
    });
    await env.STATE_DB.prepare(
      `INSERT INTO gift_card_deliveries
         (session_id, unit_key, buyer_email_hash, amount_cents, recipient_email,
          sender_name, personal_message, deliver_on, deliver_at, status,
          attempts, sent_at, resend_count, last_resent_at, created_at, updated_at)
       VALUES (?, '1-1', ?, 2500, 'rec@example.com', 'Alex', '', ?, ?, ?, 0, ?, 0, NULL, ?, ?)`
    )
      .bind(
        c.sessionId,
        buyerHash,
        c.cardStatus === "scheduled" ? futureDate : null,
        now + 86400_000,
        c.cardStatus,
        c.cardStatus === "sent" ? now - 4000 : null,
        now - 5000,
        now - 5000
      )
      .run();
    if (c.pendingCancel) {
      await env.STATE_DB.prepare(
        `INSERT INTO order_change_requests
           (id, session_id, email_hash, request_type, status, created_at, updated_at)
         VALUES ('YL-CR-HOLD-1', ?, ?, 'cancel_order', 'pending', ?, ?)`
      )
        .bind(c.sessionId, buyerHash, now - 1000, now - 1000)
        .run();
    }
  }

  const magic = await signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, buyerHash),
    purpose: ORDERS_TOKEN_PURPOSE,
    ttlSeconds: 3600
  });

  await withMockFetch({}, async ({ sentEmails }) => {
    const listRes = await worker.fetch(
      new Request(`${SITE}/api/orders?token=${encodeURIComponent(magic.token)}`, {
        method: "GET",
        headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
      }),
      env,
      ctx
    );
    eq(listRes.status, 200, "GET /api/orders returns blocked orders");
    const listData = await listRes.json();
    assert(
      !JSON.stringify(listData).includes("YALL-"),
      "blocked GET /api/orders never leaks codes"
    );

    for (const c of cases) {
      const ord = listData.orders.find((o) => o.sessionId === c.sessionId);
      const card = ord && ord.giftCardDeliveries[0];
      eq(card && card.canAct, false, `GET /api/orders ${c.sessionId}: canAct=false`);
      eq(
        card && card.blockedReason,
        c.expectedReason,
        `GET /api/orders ${c.sessionId}: blockedReason=${c.expectedReason}`
      );
      eq(
        card && card.requiresConfirmation,
        false,
        `GET /api/orders ${c.sessionId}: requiresConfirmation=false`
      );

      const topCard = listData.giftCardDeliveries.find((d) => d.sessionId === c.sessionId);
      eq(
        topCard && topCard.blockedReason,
        c.expectedReason,
        `top-level giftCardDeliveries ${c.sessionId}: blockedReason=${c.expectedReason}`
      );

      const conflictRes = await worker.fetch(
        new Request(`${SITE}/api/orders/gift-card-resend`, {
          method: "POST",
          headers: {
            Origin: SITE,
            "Content-Type": "application/json",
            Authorization: `Bearer ${listData.claimToken}`,
            "CF-Connecting-IP": freshIp()
          },
          body: JSON.stringify({
            session_id: c.sessionId,
            unit_key: "1-1",
            confirm_early_send: true
          })
        }),
        env,
        ctx
      );
      eq(conflictRes.status, 409, `POST gift-card-resend ${c.sessionId} returns 409`);
      const conflictBody = await conflictRes.json();
      assert(
        conflictBody.delivery &&
          conflictBody.delivery.canAct === false &&
          conflictBody.delivery.blockedReason === c.expectedReason,
        `409 response for ${c.sessionId} includes updated serialized delivery with blockedReason=${c.expectedReason}`
      );
      assert(
        !JSON.stringify(conflictBody).includes("YALL-"),
        `409 response for ${c.sessionId} never leaks code`
      );
    }
    eq(sentEmails.length, 0, "zero emails sent for blocked/cancelled 409 requests");
  });
}

async function testSelfServeGiftCardUpdate() {
  console.log("\n7. Self-serve gift card recipient, schedule, and message editor");
  const worker = await loadSplitWorker();
  const { deriveGiftCardCode, parseGiftCardDeliverOn } =
    await import("../workers/routes/gift-cards.js");
  const { ORDERS_TOKEN_PURPOSE } = await import("../workers/routes/orders.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { signToken, sealSubject } = await import("../workers/state/magic-link.js");
  const { giftCardDeliveryIdempotencyKey } =
    await import("../workers/routes/gift-card-deliveries.js");

  const env = await makeEnv();
  const ctx = { waitUntil: () => {} };
  const buyerEmail = "editor-buyer@example.com";
  const otherEmail = "other-buyer@example.com";
  const buyerHash = await hashEmail(buyerEmail);
  const otherHash = await hashEmail(otherEmail);
  const now = Date.now();
  const futureDate1 = futureIsoDate(5);
  const futureDate2 = futureIsoDate(12);
  const deliverAt1 = parseGiftCardDeliverOn(futureDate1).deliverAtMs;

  const insertOrder = async (sid, status, email = buyerEmail) => {
    await recordOrderRow(env.STATE_DB, {
      sessionId: sid,
      email,
      paymentIntent: `pi_${sid}`,
      created: now - 5000,
      amountTotal: 5000,
      currency: "usd",
      status,
      delivery: "digital",
      items: []
    });
  };

  await insertOrder("cs_edit_active", "processing");
  await insertOrder("cs_edit_refunded", "refunded");
  await insertOrder("cs_edit_disputed", "disputed");
  await insertOrder("cs_edit_disputed_lost", "disputed_lost");
  await insertOrder("cs_edit_pending_cancel", "processing");
  await insertOrder("cs_edit_other", "processing", otherEmail);

  await env.STATE_DB.prepare(
    `INSERT INTO order_change_requests
       (id, session_id, email_hash, request_type, status, created_at, updated_at)
     VALUES ('CHG-EDIT-1', 'cs_edit_pending_cancel', ?, 'cancel_order', 'pending', ?, ?)`
  )
    .bind(buyerHash, now, now)
    .run();

  const insertCard = async (sid, unitKey, status, opts = {}) => {
    await env.STATE_DB.prepare(
      `INSERT INTO gift_card_deliveries
         (session_id, unit_key, buyer_email_hash, amount_cents, recipient_email,
          sender_name, personal_message, deliver_on, deliver_at, status,
          attempts, sent_at, resend_count, last_resent_at, created_at, updated_at)
       VALUES (?, ?, ?, 5000, ?, 'Savanna', ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`
    )
      .bind(
        sid,
        unitKey,
        opts.hash || buyerHash,
        opts.email || "typo@exmaple.com",
        opts.message != null ? opts.message : "Happy early birthday!",
        opts.deliverOn !== undefined ? opts.deliverOn : futureDate1,
        opts.deliverAt || deliverAt1,
        status,
        opts.attempts || 0,
        status === "sent" ? now - 60_000 : null,
        now,
        now
      )
      .run();
  };

  await insertCard("cs_edit_active", "1-1", "scheduled");
  await insertCard("cs_edit_active", "1-2", "failed", {
    email: "alex@bad-domain.test",
    message: "Original note",
    deliverOn: null,
    deliverAt: now - 3600_000,
    attempts: 5
  });
  await insertCard("cs_edit_active", "1-3", "sent", { email: "sent@example.com" });
  await insertCard("cs_edit_active", "1-4", "cancelled", { email: "cancelled@example.com" });
  await insertCard("cs_edit_refunded", "1-1", "scheduled");
  await insertCard("cs_edit_disputed", "1-1", "scheduled");
  await insertCard("cs_edit_disputed_lost", "1-1", "scheduled");
  await insertCard("cs_edit_pending_cancel", "1-1", "scheduled");
  await insertCard("cs_edit_other", "1-1", "scheduled", { hash: otherHash });

  const magic = await signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, buyerHash),
    purpose: ORDERS_TOKEN_PURPOSE,
    ttlSeconds: 3600
  });

  await withMockFetch({}, async ({ sentEmails }) => {
    const listRes = await worker.fetch(
      new Request(`${SITE}/api/orders?token=${encodeURIComponent(magic.token)}`, {
        method: "GET",
        headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
      }),
      env,
      ctx
    );
    eq(listRes.status, 200, "GET /api/orders returns gift cards with personalMessage");
    const listData = await listRes.json();
    const activeOrder = listData.orders.find((o) => o.sessionId === "cs_edit_active");
    const schedCard = activeOrder.giftCardDeliveries.find((c) => c.unitKey === "1-1");
    eq(
      schedCard.personalMessage,
      "Happy early birthday!",
      "serializeGiftCardDelivery exposes personalMessage for prefill"
    );
    assert(
      !JSON.stringify(listData).includes("YALL-"),
      "GET /api/orders with personalMessage never leaks gift card codes"
    );

    const claimToken = listData.claimToken;
    const postUpdate = (body, auth = claimToken) =>
      worker.fetch(
        new Request(`${SITE}/api/orders/gift-card-update`, {
          method: "POST",
          headers: {
            Origin: SITE,
            "Content-Type": "application/json",
            ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
            "CF-Connecting-IP": freshIp()
          },
          body: JSON.stringify(body)
        }),
        env,
        ctx
      );

    // 7a. Scheduled card edit succeeds and preserves derived code
    const codeBefore = await deriveGiftCardCode("cs_edit_active", "1-1", WEBHOOK_SECRET);
    const okRes = await postUpdate({
      session_id: "cs_edit_active",
      unit_key: "1-1",
      recipient_email: "sam@example.com",
      deliver_on: futureDate2,
      personal_message: "Updated birthday note!"
    });
    eq(okRes.status, 200, "POST /api/orders/gift-card-update updates scheduled card (200)");
    const okBody = await okRes.json();
    eq(okBody.ok, true, "update response ok=true");
    eq(okBody.delivery.recipientEmail, "sam@example.com", "recipient email updated");
    eq(okBody.delivery.deliverOn, futureDate2, "deliverOn updated");
    eq(okBody.delivery.personalMessage, "Updated birthday note!", "personalMessage updated");
    eq(okBody.delivery.status, "scheduled", "status stays scheduled");
    assert(!JSON.stringify(okBody).includes("YALL-"), "update response never leaks gift code");
    const codeAfter = await deriveGiftCardCode("cs_edit_active", "1-1", WEBHOOK_SECRET);
    eq(codeAfter, codeBefore, "deriveGiftCardCode returns identical code after edit");

    // 7b. Failed card edit resets attempts to 0, sets status to scheduled, and Send now uses fresh idempotency key
    const failFixRes = await postUpdate({
      session_id: "cs_edit_active",
      unit_key: "1-2",
      recipient_email: "alex@example.com",
      deliver_on: "",
      personal_message: "Fixed address note"
    });
    eq(failFixRes.status, 200, "POST /api/orders/gift-card-update recovers failed card (200)");
    const failFixBody = await failFixRes.json();
    eq(failFixBody.delivery.status, "scheduled", "failed card transitions to scheduled");
    eq(failFixBody.delivery.recipientEmail, "alex@example.com", "failed card email updated");
    eq(failFixBody.delivery.personalMessage, "Fixed address note", "failed card message updated");

    const dbRow = await env.STATE_DB.prepare(
      `SELECT attempts, status, edit_version, created_at, updated_at FROM gift_card_deliveries
        WHERE session_id = 'cs_edit_active' AND unit_key = '1-2'`
    ).first();
    eq(Number(dbRow.attempts), 0, "failed card attempts reset to 0 in D1");
    eq(dbRow.status, "scheduled", "failed card status is scheduled in D1");
    assert(
      Number(dbRow.updated_at) > Number(dbRow.created_at),
      "updated_at strictly advances past created_at on edit"
    );

    const sendAfterFixRes = await worker.fetch(
      new Request(`${SITE}/api/orders/gift-card-resend`, {
        method: "POST",
        headers: {
          Origin: SITE,
          "Content-Type": "application/json",
          Authorization: `Bearer ${claimToken}`,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({
          session_id: "cs_edit_active",
          unit_key: "1-2",
          confirm_early_send: true
        })
      }),
      env,
      ctx
    );
    eq(sendAfterFixRes.status, 200, "Send now after failed-card edit succeeds (200)");
    eq(sentEmails.length, 1, "one email dispatched to corrected address");
    eq(sentEmails[0].body.to, "alex@example.com", "delivered to updated recipient email");
    assert(
      sentEmails[0].body.text.includes("Fixed address note"),
      "delivered email includes updated personal message"
    );
    const expectedKey = giftCardDeliveryIdempotencyKey({
      sessionId: "cs_edit_active",
      unitKey: "1-2",
      editVersion: dbRow.edit_version
    });
    eq(
      sentEmails[0].idempotencyKey,
      expectedKey,
      "edited retry uses edit_version-based Resend idempotency key"
    );
    assert(
      expectedKey !== "gift-email-cs_edit_active-1-2",
      "edited retry idempotency key differs from original failed attempt key"
    );

    // Failed cron retry mutates updated_at but must NOT change edit_version or idempotency key
    const {
      claimGiftCardDeliveryForSend,
      recordGiftCardDeliveryAttemptFailure,
      releaseGiftCardDeliveryLease
    } = await import("../workers/state/gift-card-deliveries.js");
    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    const { suppressEmail } = await import("../workers/state/retention.js");

    const preFailRow = await env.STATE_DB.prepare(
      "SELECT edit_version, updated_at FROM gift_card_deliveries WHERE session_id = ? AND unit_key = ?"
    )
      .bind("cs_edit_active", "1-1")
      .first();
    const keyBeforeRetry = giftCardDeliveryIdempotencyKey({
      sessionId: "cs_edit_active",
      unitKey: "1-1",
      editVersion: preFailRow.edit_version
    });
    const retryClaim = await claimGiftCardDeliveryForSend(
      env.STATE_DB,
      "cs_edit_active",
      "1-1",
      now + 1000
    );
    eq(retryClaim.claimed, true, "claimGiftCardDeliveryForSend acquires atomic lease");
    // While send lease is active, concurrent edit must fail with 409
    const leasedEditRes = await postUpdate({
      session_id: "cs_edit_active",
      unit_key: "1-1",
      recipient_email: "race@example.com"
    });
    eq(leasedEditRes.status, 409, "concurrent edit while send lease is active returns 409");
    await recordGiftCardDeliveryAttemptFailure(
      env.STATE_DB,
      "cs_edit_active",
      "1-1",
      now + 2000,
      5,
      retryClaim.leaseAt
    );
    const postFailRow = await env.STATE_DB.prepare(
      "SELECT edit_version, sending_at FROM gift_card_deliveries WHERE session_id = ? AND unit_key = ?"
    )
      .bind("cs_edit_active", "1-1")
      .first();
    eq(
      postFailRow.edit_version,
      preFailRow.edit_version,
      "cron retry failure preserves edit_version so Resend deduplicates retries"
    );
    eq(postFailRow.sending_at, null, "cron retry failure releases send lease");
    eq(
      giftCardDeliveryIdempotencyKey({
        sessionId: "cs_edit_active",
        unitKey: "1-1",
        editVersion: postFailRow.edit_version
      }),
      keyBeforeRetry,
      "idempotency key stays identical across cron retry failures"
    );

    // Editing recipient_email MUST synchronize GiftCardLedger DO recipient_email
    // so later spend/refund emails never leak the live bearer code to the old address.
    const cardCode = await deriveGiftCardCode("cs_edit_active", "1-1", env.STRIPE_WEBHOOK_SECRET);
    await giftCardLedger(env, cardCode).issue({
      initialCents: 5000,
      recipientEmail: "old-typo@example.com",
      source: "checkout"
    });
    const syncRes = await postUpdate({
      session_id: "cs_edit_active",
      unit_key: "1-1",
      recipient_email: "synced-friend@example.com"
    });
    eq(syncRes.status, 200, "recipient update with issued GiftCardLedger returns 200");
    const ledgerSnap = await giftCardLedger(env, cardCode).getBalance();
    eq(
      ledgerSnap.recipientEmail,
      "synced-friend@example.com",
      "GiftCardLedger DO recipientEmail synchronized on gift-card-update"
    );

    // Reject whitespace inside recipient email, non-string payloads, and hard-bounced addresses
    const spaceEmailRes = await postUpdate({
      session_id: "cs_edit_active",
      unit_key: "1-1",
      recipient_email: "friend@example.com extra"
    });
    eq(spaceEmailRes.status, 400, "recipient email with embedded whitespace returns 400");
    const nonStrDateRes = await postUpdate({
      session_id: "cs_edit_active",
      unit_key: "1-1",
      recipient_email: "sam@example.com",
      deliver_on: []
    });
    eq(nonStrDateRes.status, 400, "non-string deliver_on returns 400");
    const nonStrMsgRes = await postUpdate({
      session_id: "cs_edit_active",
      unit_key: "1-1",
      recipient_email: "sam@example.com",
      personal_message: { text: "hi" }
    });
    eq(nonStrMsgRes.status, 400, "non-string personal_message returns 400");
    await suppressEmail(env.STATE_DB, "bounced-recipient@example.com", "bounce", now);
    const bouncedRecipRes = await postUpdate({
      session_id: "cs_edit_active",
      unit_key: "1-1",
      recipient_email: "bounced-recipient@example.com"
    });
    eq(bouncedRecipRes.status, 400, "hard-bounced recipient email returns 400");

    // Direct unit assertions for releaseGiftCardDeliveryLease (matching vs mismatched leaseAt)
    {
      const leaseClaim = await claimGiftCardDeliveryForSend(
        env.STATE_DB,
        "cs_edit_active",
        "1-1",
        now + 5000
      );
      eq(leaseClaim.claimed, true, "lease claimed for releaseGiftCardDeliveryLease unit test");

      // Falsy db / leaseAt guards are safe no-ops
      await releaseGiftCardDeliveryLease(null, "cs_edit_active", "1-1", leaseClaim.leaseAt);
      await releaseGiftCardDeliveryLease(env.STATE_DB, "cs_edit_active", "1-1", 0);

      // Mismatched leaseAt must NOT clear another worker's active lease
      await releaseGiftCardDeliveryLease(
        env.STATE_DB,
        "cs_edit_active",
        "1-1",
        leaseClaim.leaseAt + 1
      );
      const stillLeased = await env.STATE_DB.prepare(
        "SELECT sending_at FROM gift_card_deliveries WHERE session_id = ? AND unit_key = ?"
      )
        .bind("cs_edit_active", "1-1")
        .first();
      eq(
        stillLeased.sending_at,
        leaseClaim.leaseAt,
        "releaseGiftCardDeliveryLease ignores mismatched leaseAt"
      );

      // Matching leaseAt clears sending_at to NULL
      await releaseGiftCardDeliveryLease(env.STATE_DB, "cs_edit_active", "1-1", leaseClaim.leaseAt);
      const releasedRow = await env.STATE_DB.prepare(
        "SELECT sending_at FROM gift_card_deliveries WHERE session_id = ? AND unit_key = ?"
      )
        .bind("cs_edit_active", "1-1")
        .first();
      eq(
        releasedRow.sending_at,
        null,
        "releaseGiftCardDeliveryLease clears sending_at for matching leaseAt"
      );
    }

    // Route tests: POST /api/orders/gift-card-resend releases send lease on Resend throw & non-2xx
    {
      let mode = "throw";
      await withMockFetch(
        {
          onResend: () => {
            if (mode === "throw") throw new Error("resend socket reset");
            if (mode === "non-ok") return jsonResponse({ error: "resend_503" }, 503);
            return jsonResponse({ id: "em_recovered" }, 200);
          }
        },
        async () => {
          const sendEarly = () =>
            worker.fetch(
              new Request(`${SITE}/api/orders/gift-card-resend`, {
                method: "POST",
                headers: {
                  Origin: SITE,
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${claimToken}`,
                  "CF-Connecting-IP": freshIp()
                },
                body: JSON.stringify({
                  session_id: "cs_edit_active",
                  unit_key: "1-1",
                  confirm_early_send: true
                })
              }),
              env,
              ctx
            );

          // 1) Resend throws -> 502 and lease released immediately
          mode = "throw";
          const throwRes = await sendEarly();
          eq(throwRes.status, 502, "gift-card-resend returns 502 when Resend throws");
          const afterThrowRow = await env.STATE_DB.prepare(
            "SELECT sending_at, status FROM gift_card_deliveries WHERE session_id = 'cs_edit_active' AND unit_key = '1-1'"
          ).first();
          eq(afterThrowRow.sending_at, null, "Resend throw releases send lease immediately");
          eq(afterThrowRow.status, "scheduled", "Resend throw leaves delivery status scheduled");

          // 2) Resend returns non-OK (503) -> 502 and lease released immediately
          mode = "non-ok";
          const nonOkRes = await sendEarly();
          eq(nonOkRes.status, 502, "gift-card-resend returns 502 when Resend returns non-OK");
          const afterNonOkRow = await env.STATE_DB.prepare(
            "SELECT sending_at, status FROM gift_card_deliveries WHERE session_id = 'cs_edit_active' AND unit_key = '1-1'"
          ).first();
          eq(afterNonOkRow.sending_at, null, "Resend non-OK releases send lease immediately");
          eq(afterNonOkRow.status, "scheduled", "Resend non-OK leaves delivery status scheduled");

          // 3) Because the lease was released, an immediate edit still succeeds (not 409)
          const postReleaseEdit = await postUpdate({
            session_id: "cs_edit_active",
            unit_key: "1-1",
            recipient_email: "synced-friend@example.com",
            personal_message: "Retry ready"
          });
          eq(
            postReleaseEdit.status,
            200,
            "released lease allows immediate follow-up edit without waiting for lease expiry"
          );
        }
      );
    }

    // 7c. Blocked statuses & parent order states return 409
    const blockedTargets = [
      ["cs_edit_active", "1-3", "sent card"],
      ["cs_edit_active", "1-4", "cancelled card"],
      ["cs_edit_refunded", "1-1", "refunded order"],
      ["cs_edit_disputed", "1-1", "disputed order"],
      ["cs_edit_disputed_lost", "1-1", "disputed_lost order"],
      ["cs_edit_pending_cancel", "1-1", "pending cancel order"]
    ];
    for (const [sid, ukey, label] of blockedTargets) {
      const r = await postUpdate({
        session_id: sid,
        unit_key: ukey,
        recipient_email: "ok@example.com"
      });
      eq(r.status, 409, `edit rejected with 409 for ${label}`);
      const b = await r.json();
      assert(typeof b.error === "string" && b.error.length > 0, `409 for ${label} includes error`);
    }

    // 7d. Validation errors return 400
    const badEmailRes = await postUpdate({
      session_id: "cs_edit_active",
      unit_key: "1-1",
      recipient_email: "not-an-email"
    });
    eq(badEmailRes.status, 400, "invalid recipient email returns 400");

    const pastDateRes = await postUpdate({
      session_id: "cs_edit_active",
      unit_key: "1-1",
      recipient_email: "sam@example.com",
      deliver_on: "2020-01-01"
    });
    eq(pastDateRes.status, 400, "past delivery date returns 400");

    const farDateRes = await postUpdate({
      session_id: "cs_edit_active",
      unit_key: "1-1",
      recipient_email: "sam@example.com",
      deliver_on: futureIsoDate(400)
    });
    eq(farDateRes.status, 400, ">365 day delivery date returns 400");

    const longMsgRes = await postUpdate({
      session_id: "cs_edit_active",
      unit_key: "1-1",
      recipient_email: "sam@example.com",
      personal_message: "x".repeat(501)
    });
    eq(longMsgRes.status, 400, ">500 char personal message returns 400");

    // 7e. Auth / ownership checks return 403
    const noAuthRes = await postUpdate(
      { session_id: "cs_edit_active", unit_key: "1-1", recipient_email: "sam@example.com" },
      ""
    );
    eq(noAuthRes.status, 403, "unauthenticated update returns 403");

    const wrongOwnerRes = await postUpdate({
      session_id: "cs_edit_other",
      unit_key: "1-1",
      recipient_email: "sam@example.com"
    });
    eq(wrongOwnerRes.status, 403, "wrong-buyer order update returns 403");
  });
}

async function testSqlGuardsAndRouteLookupResponses() {
  console.log("\n8. SQL mutation guards (stale lock, lease, blocked orders) & 400/404/503 routes");
  const worker = await loadSplitWorker();
  const {
    claimGiftCardDeliveryForSend,
    GIFT_CARD_SEND_LEASE_MS,
    listDueGiftCardDeliveries,
    updateGiftCardDelivery
  } = await import("../workers/state/gift-card-deliveries.js");
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const { sealSubject, signToken } = await import("../workers/state/magic-link.js");

  const env = await makeEnv();
  const ctx = { waitUntil: () => {} };
  const now = Date.now();
  const buyerEmail = "guard-buyer@example.com";
  const buyerHash = await hashEmail(buyerEmail);
  const baseUpdatedAt = now - 10_000;

  const insertOrderAndCard = async (sid, orderStatus, opts = {}) => {
    await recordOrderRow(env.STATE_DB, {
      sessionId: sid,
      email: buyerEmail,
      paymentIntent: `pi_${sid}`,
      created: baseUpdatedAt,
      amountTotal: 2500,
      currency: "usd",
      status: orderStatus,
      delivery: "digital",
      items: []
    });
    if (opts.withCard !== false) {
      await env.STATE_DB.prepare(
        `INSERT INTO gift_card_deliveries
           (session_id, unit_key, buyer_email_hash, amount_cents, recipient_email,
            sender_name, personal_message, deliver_on, deliver_at, status,
            attempts, sent_at, sending_at, resend_count, last_resent_at, created_at, updated_at)
         VALUES (?, '1-1', ?, 2500, 'rec@example.com', 'Alex', 'Hi', NULL, ?, 'scheduled', 0, NULL, ?, 0, NULL, ?, ?)`
      )
        .bind(
          sid,
          buyerHash,
          now - 5000,
          opts.sendingAt != null ? opts.sendingAt : null,
          baseUpdatedAt,
          baseUpdatedAt
        )
        .run();
    }
    if (opts.pendingCancel) {
      await env.STATE_DB.prepare(
        `INSERT INTO order_change_requests
           (id, session_id, email_hash, request_type, status, created_at, updated_at)
         VALUES (?, ?, ?, 'cancel_order', 'pending', ?, ?)`
      )
        .bind(`CHG-${sid}`, sid, buyerHash, now - 1000, now - 1000)
        .run();
    }
  };

  // 8a. Stale expectedUpdatedAt rejected by both claim and update
  await insertOrderAndCard("cs_guard_active", "processing");
  const staleClaim = await claimGiftCardDeliveryForSend(
    env.STATE_DB,
    "cs_guard_active",
    "1-1",
    now,
    { expectedUpdatedAt: baseUpdatedAt - 1 }
  );
  eq(staleClaim.claimed, false, "claimGiftCardDeliveryForSend rejects stale expectedUpdatedAt");
  const staleUpdate = await updateGiftCardDelivery(
    env.STATE_DB,
    "cs_guard_active",
    "1-1",
    buyerHash,
    {
      recipientEmail: "new@example.com",
      personalMessage: "Updated",
      deliverOn: null,
      deliverAt: now
    },
    now,
    {},
    { expectedUpdatedAt: baseUpdatedAt - 1 }
  );
  eq(staleUpdate, null, "updateGiftCardDelivery rejects stale expectedUpdatedAt");

  // 8b. Active lease blocks both claim and update; expired lease allows mutation
  await insertOrderAndCard("cs_guard_leased", "processing", {
    sendingAt: now - GIFT_CARD_SEND_LEASE_MS + 10_000
  });
  const activeLeaseClaim = await claimGiftCardDeliveryForSend(
    env.STATE_DB,
    "cs_guard_leased",
    "1-1",
    now,
    { expectedUpdatedAt: baseUpdatedAt }
  );
  eq(activeLeaseClaim.claimed, false, "claimGiftCardDeliveryForSend rejects active send lease");
  const activeLeaseUpdate = await updateGiftCardDelivery(
    env.STATE_DB,
    "cs_guard_leased",
    "1-1",
    buyerHash,
    {
      recipientEmail: "new@example.com",
      personalMessage: "Updated",
      deliverOn: null,
      deliverAt: now
    },
    now,
    {},
    { expectedUpdatedAt: baseUpdatedAt }
  );
  eq(activeLeaseUpdate, null, "updateGiftCardDelivery rejects active send lease");

  const expiredLeaseTime = now + GIFT_CARD_SEND_LEASE_MS + 20_000;
  const expiredLeaseUpdate = await updateGiftCardDelivery(
    env.STATE_DB,
    "cs_guard_leased",
    "1-1",
    buyerHash,
    {
      recipientEmail: "after-lease@example.com",
      personalMessage: "Updated",
      deliverOn: null,
      deliverAt: expiredLeaseTime
    },
    expiredLeaseTime,
    {},
    { expectedUpdatedAt: baseUpdatedAt }
  );
  eq(
    expiredLeaseUpdate && expiredLeaseUpdate.recipientEmail,
    "after-lease@example.com",
    "updateGiftCardDelivery succeeds once send lease expires"
  );

  // 8c. Blocked order statuses and pending cancel_order block listDue, claim, and update
  const blockedOrderCases = [
    ["cs_guard_refunded", "refunded", false],
    ["cs_guard_disputed", "disputed", false],
    ["cs_guard_disputed_lost", "disputed_lost", false],
    ["cs_guard_cancelled", "cancelled", false],
    ["cs_guard_canceled", "canceled", false],
    ["cs_guard_pending_cancel", "processing", true]
  ];
  for (const [sid, status, pendingCancel] of blockedOrderCases) {
    await insertOrderAndCard(sid, status, { pendingCancel });
    const label = pendingCancel ? "pending cancel_order" : `order status=${status}`;
    const due = await listDueGiftCardDeliveries(env.STATE_DB, now, 50);
    eq(
      due.some((r) => r.sessionId === sid),
      false,
      `listDueGiftCardDeliveries excludes ${label}`
    );
    const claimRes = await claimGiftCardDeliveryForSend(env.STATE_DB, sid, "1-1", now, {
      expectedUpdatedAt: baseUpdatedAt
    });
    eq(claimRes.claimed, false, `claimGiftCardDeliveryForSend blocks ${label}`);
    const updRes = await updateGiftCardDelivery(
      env.STATE_DB,
      sid,
      "1-1",
      buyerHash,
      {
        recipientEmail: "blocked@example.com",
        personalMessage: "Blocked",
        deliverOn: null,
        deliverAt: now
      },
      now,
      {},
      { expectedUpdatedAt: baseUpdatedAt }
    );
    eq(updRes, null, `updateGiftCardDelivery blocks ${label}`);
  }

  // 8d. Route 400 (invalid session_id / unit_key), 404 (missing card), and 503 precedence
  await insertOrderAndCard("cs_guard_no_card", "processing", { withCard: false });
  const claimToken = (
    await signToken(SIGNING_SECRET, {
      subject: await sealSubject(SIGNING_SECRET, buyerHash),
      purpose: "order_claim",
      ttlSeconds: 3600
    })
  ).token;

  const postRoute = (path, body, customEnv = env) =>
    worker.fetch(
      new Request(`${SITE}${path}`, {
        method: "POST",
        headers: {
          Origin: SITE,
          "Content-Type": "application/json",
          Authorization: `Bearer ${claimToken}`,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify(body)
      }),
      customEnv,
      ctx
    );

  await withMockFetch({}, async () => {
    for (const [path, extra] of [
      ["/api/orders/gift-card-resend", {}],
      ["/api/orders/gift-card-update", { recipient_email: "ok@example.com" }]
    ]) {
      const badSidRes = await postRoute(path, {
        session_id: "invalid_ref",
        unit_key: "1-1",
        ...extra
      });
      eq(badSidRes.status, 400, `${path} rejects invalid session_id with 400`);
      eq(
        (await badSidRes.json()).error,
        "A valid order reference is required.",
        `${path} returns expected error message for invalid session_id`
      );

      const badUnitRes = await postRoute(path, {
        session_id: "cs_guard_active",
        unit_key: "bad-unit",
        ...extra
      });
      eq(badUnitRes.status, 400, `${path} rejects invalid unit_key with 400`);
      eq(
        (await badUnitRes.json()).error,
        "A valid gift card unit identifier is required.",
        `${path} returns expected error message for invalid unit_key`
      );

      const notFoundRes = await postRoute(path, {
        session_id: "cs_guard_no_card",
        unit_key: "9-9",
        ...extra
      });
      eq(notFoundRes.status, 404, `${path} returns 404 when gift card delivery is missing`);
      eq(
        (await notFoundRes.json()).error,
        "That gift card could not be found on this order.",
        `${path} returns expected 404 message`
      );
    }

    // 503 precedence on gift-card-resend stays ahead of 404 lookup when RESEND_API_KEY is missing
    const envNoResend = { ...env, RESEND_API_KEY: "" };
    const unavailableRes = await postRoute(
      "/api/orders/gift-card-resend",
      { session_id: "cs_guard_no_card", unit_key: "9-9" },
      envNoResend
    );
    eq(
      unavailableRes.status,
      503,
      "gift-card-resend returns 503 before 404 lookup when RESEND_API_KEY is unset"
    );
  });
}

async function testGiftCardThemesEndToEnd() {
  console.log("\n9. Occasion themes: checkout metadata, D1 persistence, cron & resend emails");
  const worker = await loadSplitWorker();
  const { parseGiftCardDeliverOn } = await import("../workers/routes/gift-cards.js");
  const { runScheduledGiftCardDeliveries } =
    await import("../workers/routes/gift-card-deliveries.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const { sealSubject, signToken } = await import("../workers/state/magic-link.js");

  const env = await makeEnv();
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(Promise.resolve(p)) };

  // 1. Checkout: non-classic writes metadata[gift_card_1_theme]; classic omits metadata[gift_card_2_theme]; invalid returns 400
  await withMockFetch({}, async ({ stripeSessions }) => {
    const okRes = await worker.fetch(
      new Request(`${SITE}/api/checkout`, {
        method: "POST",
        headers: {
          Origin: SITE,
          "Content-Type": "application/json",
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({
          items: [
            {
              id: "yallternative-gift-card",
              variant: "Preset $50",
              qty: 1,
              giftRecipientEmail: "bday@example.com",
              giftSenderName: "Alex",
              giftTheme: "birthday"
            },
            {
              id: "yallternative-gift-card",
              variant: "Preset $25",
              qty: 1,
              giftRecipientEmail: "classic@example.com",
              giftSenderName: "Alex",
              giftTheme: "classic"
            }
          ]
        })
      }),
      env,
      ctx
    );
    eq(okRes.status, 200, "checkout accepts valid occasion themes");
    eq(
      stripeSessions[0].get("metadata[gift_card_1_theme]"),
      "birthday",
      "non-classic gift card writes metadata[gift_card_1_theme]"
    );
    eq(
      stripeSessions[0].get("metadata[gift_card_2_theme]"),
      null,
      "classic gift card omits metadata[gift_card_2_theme] to save Stripe metadata keys"
    );

    const badRes = await worker.fetch(
      new Request(`${SITE}/api/checkout`, {
        method: "POST",
        headers: {
          Origin: SITE,
          "Content-Type": "application/json",
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({
          items: [
            {
              id: "yallternative-gift-card",
              variant: "Preset $25",
              qty: 1,
              giftRecipientEmail: "bad@example.com",
              giftTheme: "not-a-real-theme"
            }
          ]
        })
      }),
      env,
      ctx
    );
    eq(badRes.status, 400, "checkout rejects invalid giftTheme slug with HTTP 400");
  });

  // 2. Webhook -> D1 theme persistence -> immediate Holiday email -> cron Birthday email -> resend Birthday email
  const futureDate = futureIsoDate(10);
  const futureDeliverAt = parseGiftCardDeliverOn(futureDate).deliverAtMs;
  const sessionId = "cs_test_gctheme1";
  const buyerEmail = "theme-buyer@example.com";
  const webhookEvent = {
    id: "evt_gc_theme_1",
    type: "checkout.session.completed",
    data: {
      object: {
        id: sessionId,
        payment_status: "paid",
        amount_total: 7500,
        currency: "usd",
        customer_details: { email: buyerEmail, name: "Alex" },
        metadata: {
          gift_card_1_amount_cents: "5000",
          gift_card_1_recipient: "bday-sched@example.com",
          gift_card_1_sender: "Alex",
          gift_card_1_message: "Happy birthday!",
          gift_card_1_deliver_on: futureDate,
          gift_card_1_theme: "birthday",
          gift_card_2_amount_cents: "2500",
          gift_card_2_recipient: "holiday-now@example.com",
          gift_card_2_sender: "Alex",
          gift_card_2_message: "Warm wishes!",
          gift_card_2_theme: "holiday"
        }
      }
    }
  };

  const payloadStr = JSON.stringify(webhookEvent);
  await withMockFetch({}, async ({ sentEmails }) => {
    const whRes = await worker.fetch(
      new Request(`${SITE}/api/stripe-webhook`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Stripe-Signature": signStripeWebhook(payloadStr, WEBHOOK_SECRET)
        },
        body: payloadStr
      }),
      env,
      ctx
    );
    eq(whRes.status, 200, "themed gift card webhook succeeds");
    await Promise.all(pending.splice(0));

    // Verify D1 stored both themes
    const row1 = await env.STATE_DB.prepare(
      "SELECT theme, status FROM gift_card_deliveries WHERE session_id = ? AND unit_key = '1-1'"
    )
      .bind(sessionId)
      .first();
    const row2 = await env.STATE_DB.prepare(
      "SELECT theme, status FROM gift_card_deliveries WHERE session_id = ? AND unit_key = '2-1'"
    )
      .bind(sessionId)
      .first();
    eq(row1.theme, "birthday", "D1 persists theme='birthday' for scheduled gift card");
    eq(row1.status, "scheduled", "scheduled birthday gift card starts as scheduled");
    eq(row2.theme, "holiday", "D1 persists theme='holiday' for immediate gift card");
    eq(row2.status, "sent", "immediate holiday gift card is sent right away");

    // Verify immediate email used Holiday subject & heading
    const holidayMail = sentEmails.find((e) => e.body.to === "holiday-now@example.com");
    assert(Boolean(holidayMail), "immediate holiday gift card email was sent");
    eq(
      holidayMail.body.subject,
      "Happy Holidays! You received a $25.00 Y'allternative Living gift card!",
      "immediate email uses holiday occasion subject"
    );
    assert(
      holidayMail.body.html.includes("Warm holiday wishes and a gift for you"),
      "immediate email HTML includes holiday heading"
    );

    // Run cron at due time -> scheduled Birthday email
    await runScheduledGiftCardDeliveries(env, ctx, futureDeliverAt + 1000);
    await Promise.all(pending.splice(0));
    const bdayMail = sentEmails.find((e) => e.body.to === "bday-sched@example.com");
    assert(Boolean(bdayMail), "cron sent scheduled birthday gift card email");
    eq(
      bdayMail.body.subject,
      "Happy Birthday! You received a $50.00 Y'allternative Living gift card!",
      "cron email uses birthday occasion subject"
    );
    assert(
      bdayMail.body.html.includes("Happy Birthday!"),
      "cron email HTML includes birthday heading"
    );

    // Resend preserves birthday theme
    const buyerHash = await hashEmail(buyerEmail);
    const token = await signToken(SIGNING_SECRET, {
      subject: await sealSubject(SIGNING_SECRET, buyerHash),
      purpose: "order_claim",
      ttlSeconds: 3600
    });
    // Clear sent_at cooldown so resend is allowed immediately
    await env.STATE_DB.prepare(
      "UPDATE gift_card_deliveries SET sent_at = ? WHERE session_id = ? AND unit_key = '1-1'"
    )
      .bind(Date.now() - 2 * 60 * 60 * 1000, sessionId)
      .run();
    const resendRes = await worker.fetch(
      new Request(`${SITE}/api/orders/gift-card-resend`, {
        method: "POST",
        headers: {
          Origin: SITE,
          "Content-Type": "application/json",
          Authorization: `Bearer ${token.token}`,
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify({ session_id: sessionId, unit_key: "1-1" })
      }),
      env,
      ctx
    );
    eq(resendRes.status, 200, "buyer resend of themed gift card succeeds");
    const bdayEmails = sentEmails.filter((e) => e.body.to === "bday-sched@example.com");
    eq(bdayEmails.length, 2, "resend dispatched second email to birthday recipient");
    eq(
      bdayEmails[1].body.subject,
      "Happy Birthday! You received a $50.00 Y'allternative Living gift card!",
      "resent email preserves birthday occasion subject"
    );
  });
}

(async () => {
  await testDateParsingAndValidation();
  await testCheckoutMetadata();
  await testWebhookCronOrdersAndResend();
  await testCronFailureAlert();
  await testRedTeamRefundAndPiResend();
  await testEligibilityHelperAndConflictStates();
  await testSelfServeGiftCardUpdate();
  await testSqlGuardsAndRouteLookupResponses();
  await testGiftCardThemesEndToEnd();
  console.log(`\nworker-gift-card-deliveries.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
