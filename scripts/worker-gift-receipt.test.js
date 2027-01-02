/**
 * @fileoverview Unit tests for price-free gift receipts and recipient-token claims:
 *   - D1 v23 migration upgrade from v22 (`is_gift_order`, `hide_prices`)
 *   - Stripe webhook persistence + GET /api/orders & POST /api/order-status minting
 *   - GET /api/gift-receipt (strict price/PII stripping, token validation, rate limits)
 *   - POST /api/orders/claims with gift_receipt token (exchange/replacement only,
 *     recipient-only confirmation email, owner reply_to, no raw email in D1,
 *     pending review-email suppression, refund rejection, rate limits)
 *   - POST /api/orders/change-request rejects gift_receipt tokens
 *   - GET /api/gift-note packing slip prints short order ref + signed gift-receipt URL
 *
 * Run: node scripts/worker-gift-receipt.test.js
 */

const { DatabaseSync } = require("node:sqlite");
const { makeD1 } = require("./lib/d1-emulator.js");
const { createIpGenerator, createWorkerEnvFactory } = require("./lib/worker-test-env.js");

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

const SIGNING_SECRET = "gift-receipt-suite-secret-0123456789abcdef";
const SITE = "https://yallternativeliving.com";

const freshIp = createIpGenerator("203.0.113");

const makeEnv = createWorkerEnvFactory({
  defaults: {
    SITE_ORIGIN: SITE,
    STRIPE_SECRET_KEY: "sk_test_gift_receipt",
    STRIPE_WEBHOOK_SECRET: "whsec_gift_receipt",
    RESEND_API_KEY: "re_test_gift_receipt",
    MAGIC_LINK_SECRET: SIGNING_SECRET,
    ORDER_NOTIFY_EMAIL: "orders@yallternativeliving.com"
  }
});

async function withMocks(fn, options = {}) {
  const original = global.fetch;
  const calls = { resend: [], stripe: [] };
  global.fetch = async (url, opts) => {
    const u = String(url);
    const body = (opts && opts.body) || "";
    const jsonRes = (data, status = 200) => ({
      ok: status < 400,
      status,
      clone: () => ({ body: null }),
      json: async () => data,
      text: async () => JSON.stringify(data)
    });
    if (u.includes("content.json")) {
      return jsonRes(options.content || { site: { enableOrderHistory: true } });
    }
    if (u.includes("api.resend.com")) {
      calls.resend.push({ message: JSON.parse(body), headers: (opts && opts.headers) || {} });
      return jsonRes({ id: `email_${calls.resend.length}` });
    }
    if (u.includes("api.stripe.com")) {
      calls.stripe.push({ url: u, method: (opts && opts.method) || "GET" });
      if (typeof options.stripeHandler === "function") {
        return options.stripeHandler(u, opts, jsonRes);
      }
      return jsonRes({ data: [] });
    }
    return jsonRes({}, 404);
  };
  try {
    return await fn(calls);
  } finally {
    global.fetch = original;
  }
}

async function seedGiftOrder(
  env,
  {
    sessionId,
    email = "buyer@example.com",
    created = Date.now() - 86400_000,
    isGiftOrder = true,
    hidePrices = true,
    items,
    trackingUrl = "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223197428490"
  }
) {
  const { recordOrderRow, mergeShipment } = await import("../workers/state/orders.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const normalized = email.trim().toLowerCase();
  const emailHash = await hashEmail(normalized);
  const paymentIntent = `pi_${sessionId}`;
  await recordOrderRow(env.STATE_DB, {
    sessionId,
    email: normalized,
    paymentIntent,
    created,
    amountTotal: 6800,
    currency: "usd",
    isGiftOrder,
    hidePrices,
    items: items || [
      {
        productId: "p-salve",
        name: "Tallow Balm — Lavender",
        variant: "4 oz jar",
        quantity: 1,
        unitCents: 3800
      },
      {
        productId: "p-tea",
        name: "Porch Swing Herbal Tea",
        variant: "Loose leaf tin",
        quantity: 2,
        unitCents: 1500
      }
    ]
  });
  if (trackingUrl) {
    await mergeShipment(env.STATE_DB, {
      paymentIntent,
      trackingUrl,
      shippedAt: new Date(created + 3600_000).toISOString()
    });
  }
  return { emailHash, email: normalized };
}

async function main() {
  const worker = (await import("../workers/checkout.js")).default;
  const { applyMigrations, resetSchemaMemo, SCHEMA_VERSION } =
    await import("../workers/migrations-runner.js");
  const { signGiftReceiptToken, verifyGiftReceiptToken, giftReceiptLink } =
    await import("../workers/routes/gift-receipt.js");
  const { signToken, sealSubject } = await import("../workers/state/magic-link.js");
  const { giftNoteLink, handleGiftNote } = await import("../workers/routes/gift-note.js");

  console.log("\n1. D1 v23 additive migration from v22 preserves existing orders");
  {
    resetSchemaMemo();
    const rawDb = new DatabaseSync(":memory:");
    const db = makeD1(rawDb);
    await applyMigrations(db);
    assert(SCHEMA_VERSION >= 23, `SCHEMA_VERSION (${SCHEMA_VERSION}) is at least 23`);

    // Simulate a v22 database without is_gift_order / hide_prices columns
    const v22Raw = new DatabaseSync(":memory:");
    v22Raw.exec(`
      CREATE TABLE schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, applied_at INTEGER NOT NULL);
      INSERT INTO schema_version (id, version, applied_at) VALUES (1, 22, 1700000000000);
      CREATE TABLE orders (
        session_id TEXT PRIMARY KEY,
        email_hash TEXT NOT NULL,
        payment_intent TEXT,
        created INTEGER NOT NULL,
        amount_total INTEGER NOT NULL,
        currency TEXT NOT NULL,
        status TEXT NOT NULL,
        line_items_json TEXT NOT NULL,
        tracking_url TEXT,
        shipped_at TEXT,
        delivery TEXT,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO orders (session_id, email_hash, created, amount_total, currency, status, line_items_json, updated_at)
      VALUES ('cs_v22_legacy', 'hash_v22', 1700000000000, 4200, 'usd', 'paid', '[]', 1700000000000);
    `);
    const v22Db = makeD1(v22Raw);
    resetSchemaMemo();
    await applyMigrations(v22Db);

    const row = await v22Db
      .prepare("SELECT session_id, is_gift_order, hide_prices FROM orders WHERE session_id = ?")
      .bind("cs_v22_legacy")
      .first();
    eq(row.session_id, "cs_v22_legacy", "legacy v22 row preserved after v23 migration");
    eq(row.is_gift_order, 0, "legacy row defaults is_gift_order to 0");
    eq(row.hide_prices, 0, "legacy row defaults hide_prices to 0");
  }

  console.log("\n2. GET /api/orders and POST /api/order-status mint giftReceiptToken & URL");
  {
    const env = await makeEnv();
    const sid = "cs_test_gift_order_0001";
    const { emailHash, email } = await seedGiftOrder(env, {
      sessionId: sid,
      isGiftOrder: true,
      hidePrices: true
    });
    const nonGiftSid = "cs_test_normal_order_0002";
    await seedGiftOrder(env, {
      sessionId: nonGiftSid,
      email,
      isGiftOrder: false,
      hidePrices: false
    });

    const { token: magicToken } = await signToken(SIGNING_SECRET, {
      subject: await sealSubject(SIGNING_SECRET, emailHash),
      purpose: "orders"
    });

    await withMocks(
      async () => {
        const ordersReq = new Request(
          `${SITE}/api/orders?token=${encodeURIComponent(magicToken)}`,
          {
            method: "GET",
            headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
          }
        );
        const ordersRes = await worker.fetch(ordersReq, env);
        eq(ordersRes.status, 200, "GET /api/orders returns 200");
        const data = await ordersRes.json();
        const giftOrder = data.orders.find((o) => o.sessionId === sid);
        const normalOrder = data.orders.find((o) => o.sessionId === nonGiftSid);

        assert(
          giftOrder && giftOrder.isGiftOrder === true,
          "GET /api/orders returns isGiftOrder=true"
        );
        assert(
          giftOrder && giftOrder.hidePrices === true,
          "GET /api/orders returns hidePrices=true"
        );
        assert(
          typeof giftOrder.giftReceiptToken === "string" && giftOrder.giftReceiptToken.length > 20,
          "GET /api/orders mints giftReceiptToken on gift order"
        );
        assert(
          typeof giftOrder.giftReceiptUrl === "string" &&
            giftOrder.giftReceiptUrl.includes("/orders.html?gift_receipt="),
          "GET /api/orders returns giftReceiptUrl pointing to /orders.html?gift_receipt="
        );
        assert(
          normalOrder && normalOrder.isGiftOrder === false && normalOrder.hidePrices === false,
          "normal order has isGiftOrder=false, hidePrices=false"
        );
        eq(normalOrder.giftReceiptToken, undefined, "normal order has no giftReceiptToken");

        // Also verify POST /api/order-status returns gift fields & link
        const statusReq = new Request(`${SITE}/api/order-status`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: SITE,
            "CF-Connecting-IP": freshIp()
          },
          body: JSON.stringify({ sessionId: sid, email })
        });
        const statusRes = await worker.fetch(statusReq, env);
        eq(statusRes.status, 200, "POST /api/order-status returns 200");
        const statusData = await statusRes.json();
        eq(statusData.isGiftOrder, true, "POST /api/order-status returns isGiftOrder=true");
        eq(statusData.hidePrices, true, "POST /api/order-status returns hidePrices=true");
        assert(
          typeof statusData.giftReceiptUrl === "string" &&
            statusData.giftReceiptUrl.includes("gift_receipt="),
          "POST /api/order-status returns giftReceiptUrl"
        );
      },
      {
        stripeHandler: (u, _opts, jsonRes) => {
          if (u.includes(`/checkout/sessions/${sid}`)) {
            return jsonRes({
              id: sid,
              payment_status: "paid",
              status: "complete",
              amount_total: 6800,
              currency: "usd",
              created: Math.floor(Date.now() / 1000) - 3600,
              customer_details: { email },
              metadata: { is_gift_order: "true", hide_prices: "true" },
              line_items: {
                data: [
                  {
                    description: "Tallow Balm — Lavender",
                    quantity: 1,
                    amount_total: 3800
                  }
                ]
              }
            });
          }
          return jsonRes({ data: [] });
        }
      }
    );
  }

  console.log("\n3. GET /api/gift-receipt strips prices & PII, rejects bad/wrong-purpose tokens");
  {
    const env = await makeEnv();
    const sid = "cs_test_gift_strip_9999";
    await seedGiftOrder(env, { sessionId: sid, email: "secret-buyer@example.com" });

    const signed = await signGiftReceiptToken(SIGNING_SECRET, sid);
    assert(signed && signed.token, "signGiftReceiptToken returns a token");
    assert(
      !signed.token.includes(sid) && !/\b(cs|pi)_/.test(signed.token),
      "sealed gift_receipt token never contains plaintext Stripe sessionId"
    );
    const verified = await verifyGiftReceiptToken(SIGNING_SECRET, signed.token);
    eq(verified.valid, true, "verifyGiftReceiptToken accepts valid token");
    eq(verified.sessionId, sid, "verifyGiftReceiptToken recovers sessionId");

    await withMocks(async () => {
      // POST /api/gift-receipt -> 405 (GET-only route)
      const postRes = await worker.fetch(
        new Request(`${SITE}/api/gift-receipt`, {
          method: "POST",
          headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
        }),
        env
      );
      eq(postRes.status, 405, "POST /api/gift-receipt returns 405");

      // Valid request
      const res = await worker.fetch(
        new Request(`${SITE}/api/gift-receipt?token=${encodeURIComponent(signed.token)}`, {
          method: "GET",
          headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
        }),
        env
      );
      eq(res.status, 200, "GET /api/gift-receipt returns 200 for valid token");
      const body = await res.json();
      const rawJson = JSON.stringify(body);

      assert(body.ok === true && body.order, "response contains ok=true and order");
      assert(!("sessionId" in body.order), "order omits raw Stripe sessionId");
      assert(!rawJson.includes(sid), "raw JSON never leaks Stripe sessionId");
      eq(body.order.orderNumber, "TRIP9999", "order.orderNumber is last 8 alnum chars uppercased");
      eq(body.order.status, "shipped", "fulfillment status included");
      assert(
        typeof body.order.trackingUrl === "string" && body.order.trackingUrl.includes("usps.com"),
        "trackingUrl included"
      );
      eq(body.order.items.length, 2, "items array included");
      eq(body.order.items[0].name, "Tallow Balm — Lavender", "item name included");
      eq(body.order.items[0].variant, "4 oz jar", "item variant included");
      eq(body.order.items[0].quantity, 1, "item quantity included");

      // Strict price & PII omission checks
      assert(!("unitCents" in body.order.items[0]), "item omits unitCents");
      assert(!("amountTotal" in body.order), "order omits amountTotal");
      assert(!("amountTotalCents" in body.order), "order omits amountTotalCents");
      assert(!("currency" in body.order), "order omits currency");
      assert(!("email" in body.order), "order omits buyer email");
      assert(!("emailHash" in body.order), "order omits buyer emailHash");
      assert(!("shipping" in body.order), "order omits street shipping address");
      assert(!("paymentIntent" in body.order), "order omits paymentIntent");
      assert(!rawJson.includes("secret-buyer@example.com"), "raw JSON never contains buyer email");
      assert(!rawJson.includes("412 Cedar Hollow"), "raw JSON never contains street address");
      assert(
        !rawJson.includes("3800") && !rawJson.includes("6800"),
        "raw JSON never contains prices"
      );

      // Missing token -> 403
      const missingRes = await worker.fetch(
        new Request(`${SITE}/api/gift-receipt`, {
          method: "GET",
          headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
        }),
        env
      );
      eq(missingRes.status, 403, "missing token returns 403");

      // Tampered token -> 403
      const badRes = await worker.fetch(
        new Request(`${SITE}/api/gift-receipt?token=${encodeURIComponent(signed.token + "x")}`, {
          method: "GET",
          headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
        }),
        env
      );
      eq(badRes.status, 403, "tampered token returns 403");

      // Expired token -> 403
      const expired = await signGiftReceiptToken(SIGNING_SECRET, sid, {
        now: Date.now() - 200 * 86400_000,
        ttlSeconds: 60
      });
      const expRes = await worker.fetch(
        new Request(`${SITE}/api/gift-receipt?token=${encodeURIComponent(expired.token)}`, {
          method: "GET",
          headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
        }),
        env
      );
      eq(expRes.status, 403, "expired token returns 403");

      // Wrong-purpose token (order_claim) -> 403
      const wrongSubject = await sealSubject(SIGNING_SECRET, "0123456789abcdef0123456789abcdef");
      const wrongPurpose = await signToken(SIGNING_SECRET, {
        subject: wrongSubject,
        purpose: "order_claim"
      });
      const wpRes = await worker.fetch(
        new Request(`${SITE}/api/gift-receipt?token=${encodeURIComponent(wrongPurpose.token)}`, {
          method: "GET",
          headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
        }),
        env
      );
      eq(wpRes.status, 403, "wrong-purpose token returns 403");

      // Unknown session -> 404
      const ghost = await signGiftReceiptToken(SIGNING_SECRET, "cs_test_does_not_exist");
      const ghostRes = await worker.fetch(
        new Request(`${SITE}/api/gift-receipt?token=${encodeURIComponent(ghost.token)}`, {
          method: "GET",
          headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
        }),
        env
      );
      eq(ghostRes.status, 404, "unknown session returns 404");

      // Non-gift order (isGiftOrder=false, hidePrices=false) -> 404
      const nonGiftSid = "cs_test_non_gift_0001";
      await seedGiftOrder(env, {
        sessionId: nonGiftSid,
        isGiftOrder: false,
        hidePrices: false
      });
      const nonGiftToken = (await signGiftReceiptToken(SIGNING_SECRET, nonGiftSid)).token;
      const nonGiftRes = await worker.fetch(
        new Request(`${SITE}/api/gift-receipt?token=${encodeURIComponent(nonGiftToken)}`, {
          method: "GET",
          headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
        }),
        env
      );
      eq(nonGiftRes.status, 404, "non-gift order cannot be viewed via /api/gift-receipt (404)");

      // Per-IP rate limit (5/min) -> 6th returns 429
      const sameIp = freshIp();
      let lastStatus = 0;
      for (let i = 0; i < 6; i++) {
        const r = await worker.fetch(
          new Request(`${SITE}/api/gift-receipt?token=${encodeURIComponent(signed.token)}`, {
            method: "GET",
            headers: { Origin: SITE, "CF-Connecting-IP": sameIp }
          }),
          env
        );
        lastStatus = r.status;
      }
      eq(lastStatus, 429, "GET /api/gift-receipt enforces per-IP rate limit (429)");

      // Per-order rate limit (10/min across distinct IPs)
      const orderRlSid = "cs_test_gift_order_rl_01";
      await seedGiftOrder(env, { sessionId: orderRlSid });
      const rlToken = (await signGiftReceiptToken(SIGNING_SECRET, orderRlSid)).token;
      let orderRlStatus = 0;
      for (let i = 0; i < 11; i++) {
        const r = await worker.fetch(
          new Request(`${SITE}/api/gift-receipt?token=${encodeURIComponent(rlToken)}`, {
            method: "GET",
            headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
          }),
          env
        );
        orderRlStatus = r.status;
      }
      eq(orderRlStatus, 429, "GET /api/gift-receipt enforces per-order rate limit (429)");
    });
  }

  console.log(
    "\n4. POST /api/orders/claims with gift_receipt token (privacy, validation, email suppression)"
  );
  {
    const env = await makeEnv();
    const sidA = "cs_test_gift_claim_aaaa";
    const sidB = "cs_test_gift_claim_bbbb";
    await seedGiftOrder(env, { sessionId: sidA, email: "gift-buyer@example.com" });
    await seedGiftOrder(env, { sessionId: sidB, email: "other-buyer@example.com" });

    // Seed a pending post-purchase review email for sidA to confirm suppression on damaged/wrong_item
    await env.STATE_DB.prepare(
      `INSERT INTO email_queue (id, kind, email, send_after, payload, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?)`
    )
      .bind(
        `review-request:${sidA}`,
        "review-request",
        "gift-buyer@example.com",
        Date.now() + 86400_000,
        JSON.stringify({ orderId: sidA }),
        Date.now()
      )
      .run();

    const tokenA = (await signGiftReceiptToken(SIGNING_SECRET, sidA)).token;
    const recipientEmail = "happy-recipient@example.com";

    const JPEG_BYTES = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01
    ]);

    function makeClaimForm(fields, withPhoto = false) {
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) {
        if (v !== undefined && v !== null) {
          fd.append(k, typeof v === "string" ? v : JSON.stringify(v));
        }
      }
      if (withPhoto) {
        fd.append("photos", new File([JPEG_BYTES], "cracked-jar.jpg", { type: "image/jpeg" }));
      }
      return fd;
    }

    await withMocks(async (calls) => {
      // 4a. Reject refund resolution with 400
      const refundRes = await worker.fetch(
        new Request(`${SITE}/api/orders/claims`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${tokenA}`,
            Origin: SITE,
            "CF-Connecting-IP": freshIp()
          },
          body: makeClaimForm(
            {
              session_id: sidA,
              claim_type: "damaged",
              resolution: "refund",
              recipient_email: recipientEmail,
              notes: "Jar lid arrived cracked.",
              items: [{ productId: "p-salve", name: "Tallow Balm — Lavender", quantity: 1 }]
            },
            true
          )
        }),
        env
      );
      eq(refundRes.status, 400, "gift recipient claim rejects resolution='refund' with 400");

      // 4b. Reject missing recipient_email with 400
      const noEmailRes = await worker.fetch(
        new Request(`${SITE}/api/orders/claims`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${tokenA}`,
            Origin: SITE,
            "CF-Connecting-IP": freshIp()
          },
          body: makeClaimForm(
            {
              session_id: sidA,
              claim_type: "damaged",
              resolution: "replacement",
              notes: "Jar lid arrived cracked.",
              items: [{ productId: "p-salve", name: "Tallow Balm — Lavender", quantity: 1 }]
            },
            true
          )
        }),
        env
      );
      eq(noEmailRes.status, 400, "gift recipient claim rejects missing recipient_email with 400");

      // 4c. Reject mismatched session_id (tokenA used against sidB) with 403
      const mismatchRes = await worker.fetch(
        new Request(`${SITE}/api/orders/claims`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${tokenA}`,
            Origin: SITE,
            "CF-Connecting-IP": freshIp()
          },
          body: makeClaimForm(
            {
              session_id: sidB,
              claim_type: "damaged",
              resolution: "replacement",
              recipient_email: recipientEmail,
              notes: "Trying another order.",
              items: [{ productId: "p-salve", name: "Tallow Balm — Lavender", quantity: 1 }]
            },
            true
          )
        }),
        env
      );
      eq(mismatchRes.status, 403, "gift recipient claim rejects mismatched session_id with 403");

      // 4d. Valid damaged + replacement claim succeeds WITHOUT passing raw session_id (with photo)
      const okRes = await worker.fetch(
        new Request(`${SITE}/api/orders/claims`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${tokenA}`,
            Origin: SITE,
            "CF-Connecting-IP": freshIp()
          },
          body: makeClaimForm(
            {
              claim_type: "damaged",
              resolution: "replacement",
              recipient_email: recipientEmail,
              notes: "The lavender balm jar cracked in transit.",
              items: [{ productId: "p-salve", name: "Tallow Balm — Lavender", quantity: 1 }]
            },
            true
          )
        }),
        env
      );
      eq(
        okRes.status,
        200,
        "valid gift recipient replacement claim returns 200 without session_id"
      );
      const claimData = await okRes.json();
      assert(claimData.ok === true && claimData.claim, "returns claim record");
      assert(
        !("sessionId" in claimData.claim),
        "claim response omits sessionId for gift recipient"
      );
      eq(claimData.claim.resolution, "replacement", "claim resolution is replacement");
      assert(
        !("unitCents" in claimData.claim.items[0]),
        "claim response strips unitCents for gift recipient"
      );

      // Verify email routing: owner gets reply_to = recipient, confirmation goes ONLY to recipient, NEVER buyer
      eq(calls.resend.length, 2, "sends exactly 2 emails (owner + recipient)");
      const ownerMail = calls.resend.find((c) => c.message.to === "orders@yallternativeliving.com");
      const recipMail = calls.resend.find((c) => c.message.to === recipientEmail);
      const buyerMail = calls.resend.find((c) => c.message.to === "gift-buyer@example.com");
      assert(Boolean(ownerMail), "owner receives claim notification");
      eq(ownerMail.message.reply_to, recipientEmail, "owner email reply_to is recipient_email");
      assert(
        ownerMail.message.subject.toLowerCase().includes("gift"),
        "owner email subject notes gift recipient claim"
      );
      assert(Boolean(recipMail), "recipient receives confirmation email");
      assert(!buyerMail, "buyer is NEVER emailed on gift recipient claim");

      // Verify NO raw recipient email stored in D1 order_claims
      const claimRows = await env.STATE_DB.prepare("SELECT * FROM order_claims").all();
      const dumpedRows = JSON.stringify(claimRows.results || []);
      assert(
        !dumpedRows.includes(recipientEmail),
        "raw recipient email is NEVER stored in D1 order_claims"
      );

      // Verify pending review-request email was suppressed
      const qRow = await env.STATE_DB.prepare("SELECT status FROM email_queue WHERE id = ?")
        .bind(`review-request:${sidA}`)
        .first();
      eq(qRow.status, "skipped", "pending review-request email suppressed on damaged gift claim");

      // 4d-dup. Submitting a second damaged claim for the same gift order returns 409
      const dupRes = await worker.fetch(
        new Request(`${SITE}/api/orders/claims`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${tokenA}`,
            Origin: SITE,
            "CF-Connecting-IP": freshIp()
          },
          body: makeClaimForm(
            {
              claim_type: "damaged",
              resolution: "replacement",
              recipient_email: recipientEmail,
              notes: "Duplicate damaged claim submission.",
              items: [{ productId: "p-salve", name: "Tallow Balm — Lavender", quantity: 1 }]
            },
            true
          )
        }),
        env
      );
      eq(dupRes.status, 409, "duplicate gift recipient claim for same claim_type returns 409");
      const dupBody = await dupRes.json();
      eq(
        dupBody.reference,
        claimData.reference,
        "409 duplicate claim response returns existing claim reference"
      );
      assert(
        typeof dupBody.error === "string" && dupBody.error.includes(claimData.reference),
        "409 duplicate claim error cites existing claim reference"
      );

      // Verify GET /api/gift-receipt now returns the active claim without prices or sessionId
      const afterReceiptRes = await worker.fetch(
        new Request(`${SITE}/api/gift-receipt?token=${encodeURIComponent(tokenA)}`, {
          method: "GET",
          headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
        }),
        env
      );
      const afterReceipt = await afterReceiptRes.json();
      eq(afterReceipt.order.claims.length, 1, "GET /api/gift-receipt includes active claim");
      assert(
        !("sessionId" in afterReceipt.order.claims[0]),
        "GET /api/gift-receipt omits sessionId on claim rows"
      );
      assert(
        !("unitCents" in afterReceipt.order.claims[0].items[0]),
        "GET /api/gift-receipt strips unitCents from claim items"
      );

      // 4e. Refunded gift order rejects claims with 409
      const refundedSid = "cs_test_gift_refunded_01";
      await seedGiftOrder(env, { sessionId: refundedSid, email: "refunded@example.com" });
      await env.STATE_DB.prepare("UPDATE orders SET status = 'refunded' WHERE session_id = ?")
        .bind(refundedSid)
        .run();
      const refundedToken = (await signGiftReceiptToken(SIGNING_SECRET, refundedSid)).token;
      const refundedRes = await worker.fetch(
        new Request(`${SITE}/api/orders/claims`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${refundedToken}`,
            Origin: SITE,
            "CF-Connecting-IP": freshIp()
          },
          body: makeClaimForm({
            claim_type: "exchange",
            resolution: "exchange",
            recipient_email: recipientEmail,
            items: [{ productId: "p-salve", name: "Tallow Balm — Lavender", quantity: 1 }]
          })
        }),
        env
      );
      eq(refundedRes.status, 409, "refunded order rejects gift recipient claim with 409");

      // 4f. Non-gift order rejects gift_receipt claim with 403
      const regularSid = "cs_test_regular_order_01";
      await seedGiftOrder(env, {
        sessionId: regularSid,
        isGiftOrder: false,
        hidePrices: false
      });
      const regularToken = (await signGiftReceiptToken(SIGNING_SECRET, regularSid)).token;
      const regularRes = await worker.fetch(
        new Request(`${SITE}/api/orders/claims`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${regularToken}`,
            Origin: SITE,
            "CF-Connecting-IP": freshIp()
          },
          body: makeClaimForm({
            claim_type: "exchange",
            resolution: "exchange",
            recipient_email: recipientEmail,
            items: [{ productId: "p-salve", name: "Tallow Balm — Lavender", quantity: 1 }]
          })
        }),
        env
      );
      eq(regularRes.status, 403, "non-gift order rejects gift_receipt claim with 403");
    });
  }

  console.log("\n5. POST /api/orders/change-request rejects gift_receipt tokens");
  {
    const env = await makeEnv();
    const sid = "cs_test_gift_no_change_1";
    await seedGiftOrder(env, { sessionId: sid, trackingUrl: "" });
    const giftToken = (await signGiftReceiptToken(SIGNING_SECRET, sid)).token;

    await withMocks(async () => {
      const res = await worker.fetch(
        new Request(`${SITE}/api/orders/change-request`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${giftToken}`,
            Origin: SITE,
            "CF-Connecting-IP": freshIp()
          },
          body: JSON.stringify({
            session_id: sid,
            kind: "cancel",
            details: "Trying to cancel with gift receipt token"
          })
        }),
        env
      );
      eq(res.status, 403, "POST /api/orders/change-request rejects gift_receipt token with 403");
    });
  }

  console.log(
    "\n6. GET /api/gift-note packing slip prints short order ref + signed gift-receipt URL"
  );
  {
    const sid = "cs_test_slipRef12345678";
    const env = await makeEnv({
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          id: sid,
          payment_status: "paid",
          status: "complete",
          customer_details: { name: "Savanna Buyer", email: "buyer@example.com" },
          metadata: {
            is_gift_order: "true",
            hide_prices: "true",
            gift_message: "Enjoy this care package!"
          }
        })
      })
    });

    const noteUrl = await giftNoteLink(SIGNING_SECRET, sid, SITE);
    assert(Boolean(noteUrl), "giftNoteLink generates signed owner gift-note URL");
    const receiptLink = await giftReceiptLink(SIGNING_SECRET, sid, SITE);
    assert(
      Boolean(receiptLink && receiptLink.url),
      "giftReceiptLink generates signed recipient URL"
    );

    const res = await handleGiftNote(new Request(noteUrl, { method: "GET" }), env);
    eq(res.status, 200, "GET /api/gift-note returns 200");
    const html = await res.text();
    assert(html.includes("Order #12345678"), "packing slip includes short order reference");
    assert(
      html.includes("/orders.html?gift_receipt="),
      "packing slip includes signed gift-receipt URL when hide_prices is active"
    );
    assert(html.includes("Enjoy this care package!"), "packing slip preserves gift message");
  }

  console.log(
    "\n7. GET /api/gift-receipt supports Bearer header auth, pi_ PaymentIntent IDs, and enableOrderHistory=false"
  );
  {
    const env = await makeEnv();
    const piOrderId = "pi_3GiftReceiptTestIntent9988";
    await seedGiftOrder(env, {
      sessionId: piOrderId,
      email: "express-buyer@example.com",
      isGiftOrder: true,
      hidePrices: true
    });

    const piSigned = await signGiftReceiptToken(SIGNING_SECRET, piOrderId);
    assert(Boolean(piSigned && piSigned.token), "signGiftReceiptToken accepts pi_ prefix IDs");
    assert(
      !piSigned.token.includes(piOrderId) && !/\bpi_/.test(piSigned.token),
      "sealed pi_ gift_receipt token never leaks plaintext PaymentIntent ID"
    );
    const piVerified = await verifyGiftReceiptToken(SIGNING_SECRET, piSigned.token);
    eq(piVerified.valid, true, "verifyGiftReceiptToken validates pi_ token");
    eq(piVerified.sessionId, piOrderId, "verifyGiftReceiptToken recovers pi_ PaymentIntent ID");

    // 7a. Bearer Authorization header (no ?token= query param) resolves pi_ gift order
    await withMocks(async () => {
      const bearerRes = await worker.fetch(
        new Request(`${SITE}/api/gift-receipt`, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${piSigned.token}`,
            Origin: SITE,
            "CF-Connecting-IP": freshIp()
          }
        }),
        env
      );
      eq(bearerRes.status, 200, "GET /api/gift-receipt accepts Authorization: Bearer token");
      const bearerBody = await bearerRes.json();
      const rawBearer = JSON.stringify(bearerBody);
      eq(bearerBody.ok, true, "Bearer lookup returns ok=true");
      eq(bearerBody.giftReceipt, true, "Bearer lookup returns giftReceipt=true");
      eq(
        bearerBody.order.orderNumber,
        "TENT9988",
        "pi_ gift order formats short orderNumber from last 8 alnum chars"
      );
      assert(!rawBearer.includes(piOrderId), "Bearer lookup never leaks raw pi_ PaymentIntent ID");
      assert(
        !rawBearer.includes("express-buyer@example.com"),
        "Bearer lookup never leaks buyer email"
      );
      assert(!("unitCents" in bearerBody.order.items[0]), "Bearer lookup strips item unitCents");
    });

    // 7b. Disabled enableOrderHistory flag returns 404
    await withMocks(
      async () => {
        const disabledRes = await worker.fetch(
          new Request(`${SITE}/api/gift-receipt?token=${encodeURIComponent(piSigned.token)}`, {
            method: "GET",
            headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
          }),
          env
        );
        eq(
          disabledRes.status,
          404,
          "GET /api/gift-receipt returns 404 when enableOrderHistory is false"
        );
        const disabledBody = await disabledRes.json();
        assert(
          typeof disabledBody.error === "string" &&
            disabledBody.error.toLowerCase().includes("switched off"),
          "404 response explains order history is switched off"
        );
      },
      { content: { site: { enableOrderHistory: false } } }
    );
  }

  console.log(
    "\n8. Gift recipient claim accepts store_credit without leaking prices or buyer email"
  );
  {
    const env = await makeEnv();
    const sid = "cs_test_gift_store_credit_1";
    await seedGiftOrder(env, {
      sessionId: sid,
      email: "secret-gift-buyer@example.com",
      isGiftOrder: true,
      hidePrices: true
    });
    const token = (await signGiftReceiptToken(SIGNING_SECRET, sid)).token;
    const recipientEmail = "gift-credit-recipient@example.com";

    await withMocks(async (calls) => {
      const fd = new FormData();
      fd.append("claim_type", "exchange");
      fd.append("resolution", "store_credit");
      fd.append("recipient_email", recipientEmail);
      fd.append("notes", "Would love store credit to pick a different scent.");
      fd.append(
        "items",
        JSON.stringify([{ productId: "p-salve", name: "Tallow Balm — Lavender", quantity: 1 }])
      );

      const res = await worker.fetch(
        new Request(`${SITE}/api/orders/claims`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            Origin: SITE,
            "CF-Connecting-IP": freshIp()
          },
          body: fd
        }),
        env
      );
      eq(res.status, 200, "gift recipient store_credit claim returns 200");
      const body = await res.json();
      const rawJson = JSON.stringify(body);
      eq(body.claim.resolution, "store_credit", "gift claim persists store_credit resolution");
      assert(!("unitCents" in body.claim.items[0]), "gift store_credit claim omits item prices");
      assert(!rawJson.includes("secret-gift-buyer@example.com"), "never leaks gift buyer email");
      assert(!rawJson.includes("3800") && !rawJson.includes("6800"), "never leaks order prices");

      eq(calls.resend.length, 2, "sends owner and recipient emails only");
      const buyerMail = calls.resend.find((c) => c.message.to === "secret-gift-buyer@example.com");
      assert(!buyerMail, "gift buyer is NEVER emailed on recipient store_credit claim");
      const recipMail = calls.resend.find((c) => c.message.to === recipientEmail);
      assert(Boolean(recipMail), "gift recipient receives confirmation email");

      const dbRow = await env.STATE_DB.prepare(
        "SELECT resolution, is_gift_recipient, email_hash FROM order_claims WHERE session_id = ?"
      )
        .bind(sid)
        .first();
      eq(dbRow && dbRow.resolution, "store_credit", "D1 stores store_credit resolution");
      eq(dbRow && dbRow.is_gift_recipient, 1, "D1 flags is_gift_recipient = 1");
      assert(
        dbRow && !String(dbRow.email_hash || "").includes("@"),
        "D1 never stores raw recipient email in order_claims"
      );
    });
  }

  console.log(`\nworker-gift-receipt.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
