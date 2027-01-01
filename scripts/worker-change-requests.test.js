/**
 * @fileoverview Unit tests for authenticated pre-fulfillment cancel & address edit requests:
 *   - workers/state/change-requests.js  (D1: order_change_requests table, zero-PII)
 *   - workers/routes/change-requests.js (POST /api/orders/change-request)
 *   - workers/routes/orders.js          (GET /api/orders returns active changeRequests)
 *   - workers/routes/fulfillment.js     (GET /api/fulfillment/orders returns fulfillment_hold)
 *
 * Driven through the REAL entrypoint (`workers/checkout.js`) against the
 * node:sqlite D1 and Durable Object emulators.
 *
 * Run: node scripts/worker-change-requests.test.js
 */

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

const SIGNING_SECRET = "change-req-suite-signing-secret-0123456789";
const SITE = "https://yallternativeliving.com";

const freshIp = createIpGenerator("198.51.100");

const makeEnv = createWorkerEnvFactory({
  defaults: {
    SITE_ORIGIN: SITE,
    STRIPE_SECRET_KEY: "sk_test_change",
    STRIPE_WEBHOOK_SECRET: "whsec_change",
    RESEND_API_KEY: "re_test_change",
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
    const jsonRes = (data, status = 200, headers = {}) => ({
      ok: status < 400,
      status,
      headers: {
        get: (k) => headers[String(k || "").toLowerCase()] || null
      },
      clone: () => ({ body: null }),
      json: async () => data,
      text: async () => JSON.stringify(data)
    });
    if (u.includes("api.stripe.com")) {
      calls.stripe.push({ url: u, method: (opts && opts.method) || "GET", body: String(body) });
      return jsonRes({ id: "pi_mock_ok" }, 200);
    }
    if (u.includes("content.json")) {
      return jsonRes(options.content || { site: { enableOrderHistory: true } });
    }
    if (u.includes("api.resend.com")) {
      calls.resend.push({ message: JSON.parse(body), headers: (opts && opts.headers) || {} });
      if (options.resendFails) return jsonRes({}, 500);
      return jsonRes({ id: "email_cr_1" });
    }
    if (u.includes("api.github.com/user")) {
      return new Response(JSON.stringify({ login: "shop-owner" }), {
        status: 200,
        headers: { "Content-Type": "application/json", "X-OAuth-Scopes": "repo" }
      });
    }
    if (u.includes("api.github.com/repos/")) {
      if (opts && opts.method && opts.method !== "GET") {
        return new Response(JSON.stringify({ message: "Validation Failed" }), {
          status: 422,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({ permissions: { push: true } }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    return jsonRes({}, 404);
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
    paymentIntent,
    status = "processing",
    trackingUrl = null,
    delivery = "ship",
    created = Date.now() - 3600_000,
    items
  }
) {
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const normalized = email.trim().toLowerCase();
  const emailHash = await hashEmail(normalized);
  await recordOrderRow(env.STATE_DB, {
    sessionId,
    email: normalized,
    paymentIntent: paymentIntent !== undefined ? paymentIntent : `pi_${sessionId}`,
    created,
    amountTotal: 4200,
    currency: "usd",
    status,
    trackingUrl,
    delivery,
    items: items || [
      {
        name: "Y'all Heal Now Salve",
        quantity: 2,
        unitCents: 1800,
        productId: "yall-heal-now",
        variant: "",
        kind: "product"
      }
    ]
  });
  await env.STATE_DB.prepare(
    `INSERT OR IGNORE INTO order_signals (order_id, email, email_hash, product_ids, categories, placed_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(sessionId, normalized, emailHash, "yall-heal-now", "salves", created)
    .run();
  return emailHash;
}

async function mintClaimToken(emailHash, options = {}) {
  const { sealSubject, signToken } = await import("../workers/state/magic-link.js");
  const { ORDER_CLAIM_TOKEN_PURPOSE } = await import("../workers/routes/claims.js");
  const sealed = await sealSubject(SIGNING_SECRET, emailHash);
  const { token } = await signToken(SIGNING_SECRET, {
    subject: sealed,
    purpose: options.purpose || ORDER_CLAIM_TOKEN_PURPOSE,
    ttlSeconds: options.ttlSeconds !== undefined ? options.ttlSeconds : 3600,
    now: options.now
  });
  return token;
}

async function mintOrdersToken(emailHash) {
  const { sealSubject, signToken } = await import("../workers/state/magic-link.js");
  const { ORDERS_TOKEN_PURPOSE } = await import("../workers/routes/orders.js");
  const sealed = await sealSubject(SIGNING_SECRET, emailHash);
  const { token } = await signToken(SIGNING_SECRET, {
    subject: sealed,
    purpose: ORDERS_TOKEN_PURPOSE,
    ttlSeconds: 3600
  });
  return token;
}

function postChange(body, { token, ip, origin = SITE } = {}) {
  const headers = {
    Origin: origin,
    "CF-Connecting-IP": ip || freshIp(),
    "Content-Type": "application/json"
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return new Request(`${SITE}/api/orders/change-request`, {
    method: "POST",
    headers,
    body: JSON.stringify(body)
  });
}

async function run() {
  const worker = (await import("../workers/checkout.js")).default;
  const noCtx = { waitUntil() {} };

  /* 1. Schema version & table presence */
  console.log("\n1. Schema version v14 & order_change_requests table");
  {
    const { SCHEMA_VERSION } = await import("../workers/state/migrations.js");
    assert(SCHEMA_VERSION >= 14, "SCHEMA_VERSION bumped to at least 14");
    const env = await makeEnv();
    const cols = await env.STATE_DB.prepare("PRAGMA table_info(order_change_requests)").all();
    const colNames = (cols.results || []).map((c) => c.name).sort();
    eq(
      colNames,
      [
        "created_at",
        "email_hash",
        "id",
        "request_type",
        "resolution_note",
        "session_id",
        "status",
        "updated_at"
      ],
      "order_change_requests holds ONLY non-PII columns (no address, name, email, or customer notes)"
    );
  }

  /* 2. Auth & ownership checks (403) */
  console.log("\n2. Authentication & ownership enforcement (403)");
  {
    const env = await makeEnv();
    const aliceHash = await seedOrder(env, {
      sessionId: "cs_test_cr_alice",
      email: "alice@example.com"
    });
    const bobHash = await seedOrder(env, {
      sessionId: "cs_test_cr_bob",
      email: "bob@example.com"
    });

    const expiredToken = await mintClaimToken(aliceHash, {
      ttlSeconds: 60,
      now: Date.now() - 120_000
    });
    const wrongPurposeToken = await mintClaimToken(aliceHash, { purpose: "orders" });
    const bobToken = await mintClaimToken(bobHash);

    await withMocks(async () => {
      const noAuth = await worker.fetch(
        postChange({ session_id: "cs_test_cr_alice", request_type: "cancel_order" }),
        env,
        noCtx
      );
      eq(noAuth.status, 403, "missing token returns 403");

      const expRes = await worker.fetch(
        postChange(
          { session_id: "cs_test_cr_alice", request_type: "cancel_order" },
          { token: expiredToken }
        ),
        env,
        noCtx
      );
      eq(expRes.status, 403, "expired token returns 403");

      const wrongPurpose = await worker.fetch(
        postChange(
          { session_id: "cs_test_cr_alice", request_type: "cancel_order" },
          { token: wrongPurposeToken }
        ),
        env,
        noCtx
      );
      eq(wrongPurpose.status, 403, "wrong-purpose token returns 403");

      const mismatch = await worker.fetch(
        postChange(
          { session_id: "cs_test_cr_alice", request_type: "cancel_order" },
          { token: bobToken }
        ),
        env,
        noCtx
      );
      eq(mismatch.status, 403, "mismatched email_hash returns 403");
    });
  }

  /* 3. Validation (400) for request_type and US shipping address */
  console.log("\n3. Client & server validation (400)");
  {
    const env = await makeEnv();
    const aliceHash = await seedOrder(env, {
      sessionId: "cs_test_cr_val",
      email: "val@example.com"
    });
    const token = await mintClaimToken(aliceHash);

    await withMocks(async () => {
      const badType = await worker.fetch(
        postChange({ session_id: "cs_test_cr_val", request_type: "swap_item" }, { token }),
        env,
        noCtx
      );
      eq(badType.status, 400, "invalid request_type returns 400");

      const missingStreet = await worker.fetch(
        postChange(
          {
            session_id: "cs_test_cr_val",
            request_type: "edit_address",
            shipping_address: { city: "Landrum", state: "SC", postal_code: "29356" }
          },
          { token }
        ),
        env,
        noCtx
      );
      eq(missingStreet.status, 400, "edit_address without street returns 400");

      const missingCity = await worker.fetch(
        postChange(
          {
            session_id: "cs_test_cr_val",
            request_type: "edit_address",
            shipping_address: { line1: "123 Main St", state: "SC", postal_code: "29356" }
          },
          { token }
        ),
        env,
        noCtx
      );
      eq(missingCity.status, 400, "edit_address without city returns 400");

      const badState = await worker.fetch(
        postChange(
          {
            session_id: "cs_test_cr_val",
            request_type: "edit_address",
            shipping_address: {
              line1: "123 Main St",
              city: "Landrum",
              state: "ZZ",
              postal_code: "29356"
            }
          },
          { token }
        ),
        env,
        noCtx
      );
      eq(badState.status, 400, "edit_address with invalid state returns 400");

      const badZip = await worker.fetch(
        postChange(
          {
            session_id: "cs_test_cr_val",
            request_type: "edit_address",
            shipping_address: {
              line1: "123 Main St",
              city: "Landrum",
              state: "SC",
              postal_code: "ABCDE"
            }
          },
          { token }
        ),
        env,
        noCtx
      );
      eq(badZip.status, 400, "edit_address with invalid ZIP returns 400");
    });
  }

  /* 4. Status & tracking guard (409) */
  console.log("\n4. Shipped / non-processing order rejection (409)");
  {
    const env = await makeEnv();
    const emailHash = await seedOrder(env, {
      sessionId: "cs_test_shipped",
      email: "ship@example.com",
      status: "shipped",
      trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400123"
    });
    await seedOrder(env, {
      sessionId: "cs_test_tracking_only",
      email: "ship@example.com",
      status: "processing",
      trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400999"
    });
    await seedOrder(env, {
      sessionId: "cs_test_refunded",
      email: "ship@example.com",
      status: "refunded"
    });
    const token = await mintClaimToken(emailHash);

    await withMocks(async () => {
      for (const sid of ["cs_test_shipped", "cs_test_tracking_only", "cs_test_refunded"]) {
        const res = await worker.fetch(
          postChange({ session_id: sid, request_type: "cancel_order" }, { token }),
          env,
          noCtx
        );
        eq(res.status, 409, `${sid} rejected with 409`);
      }
    });
  }

  /* 5. Valid cancel_order: 201, D1 row, cancels pending retention emails, Resend emails, duplicate 409 */
  console.log("\n5. Valid cancel_order flow + email cancellation + duplicate 409");
  {
    const env = await makeEnv();
    const emailHash = await seedOrder(env, {
      sessionId: "cs_test_cancel_ok",
      email: "buyer@example.com"
    });
    await env.STATE_DB.prepare(
      `INSERT INTO email_queue (id, kind, email, payload, send_after, status, attempts, created_at)
       VALUES (?, 'review-request', ?, ?, ?, 'pending', 0, ?)`
    )
      .bind(
        "review-request:cs_test_cancel_ok",
        "buyer@example.com",
        JSON.stringify({ orderId: "cs_test_cancel_ok" }),
        Date.now() + 86400_000,
        Date.now()
      )
      .run();

    const token = await mintClaimToken(emailHash);

    await withMocks(async (calls) => {
      const res = await worker.fetch(
        postChange(
          {
            session_id: "cs_test_cancel_ok",
            request_type: "cancel_order",
            notes: "Ordered wrong scent by mistake"
          },
          { token }
        ),
        env,
        noCtx
      );
      eq(res.status, 201, "cancel_order returns HTTP 201");
      const data = await res.json();
      assert(data.ok === true, "response ok=true");
      assert(
        /^YL-CR-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(data.reference),
        "reference matches YL-CR-XXXX-XXXX"
      );
      eq(
        data.changeRequest.requestType,
        "cancel_order",
        "changeRequest.requestType is cancel_order"
      );
      eq(data.changeRequest.status, "pending", "changeRequest.status is pending");
      eq(data.emailed, true, "buyer confirmation email reported sent");

      // D1 row check
      const row = await env.STATE_DB.prepare("SELECT * FROM order_change_requests WHERE id = ?")
        .bind(data.reference)
        .first();
      assert(Boolean(row), "row persisted in order_change_requests");
      eq(row.session_id, "cs_test_cancel_ok", "session_id stored");
      eq(row.email_hash, emailHash, "email_hash stored");
      eq(row.request_type, "cancel_order", "request_type stored");

      // Pending email cancelled
      const queueRow = await env.STATE_DB.prepare("SELECT status FROM email_queue WHERE id = ?")
        .bind("review-request:cs_test_cancel_ok")
        .first();
      eq(queueRow.status, "skipped", "pending review-request email marked skipped on cancel_order");

      // Resend emails: owner urgent alert + buyer confirmation
      eq(calls.resend.length, 2, "two Resend emails sent (owner + buyer)");
      const ownerMail = calls.resend[0].message;
      const buyerMail = calls.resend[1].message;
      eq(
        ownerMail.to,
        "orders@yallternativeliving.com",
        "owner email addressed to ORDER_NOTIFY_EMAIL"
      );
      eq(ownerMail.reply_to, "buyer@example.com", "owner email reply_to set to buyer email");
      assert(ownerMail.subject.includes("URGENT"), "owner subject flagged URGENT");
      assert(ownerMail.text.includes(data.reference), "owner email includes reference");
      assert(
        ownerMail.text.includes("Ordered wrong scent by mistake"),
        "owner email includes notes"
      );
      eq(buyerMail.to, "buyer@example.com", "buyer confirmation sent to buyer");
      assert(buyerMail.text.includes(data.reference), "buyer confirmation includes reference");

      // Duplicate open request rejected with 409
      const dup = await worker.fetch(
        postChange({ session_id: "cs_test_cancel_ok", request_type: "cancel_order" }, { token }),
        env,
        noCtx
      );
      eq(dup.status, 409, "duplicate open request rejected with 409");
      const dupBody = await dup.json();
      eq(dupBody.reference, data.reference, "409 response includes existing reference");
    });
  }

  /* 6. Valid edit_address: replacement address ONLY in owner email, NEVER in D1; GET /api/orders & GET /api/fulfillment/orders */
  console.log(
    "\n6. Valid edit_address + zero-PII D1 + GET /api/orders & GET /api/fulfillment/orders"
  );
  {
    const env = await makeEnv();
    const emailHash = await seedOrder(env, {
      sessionId: "cs_test_addr_ok",
      email: "mover@example.com"
    });
    await seedOrder(env, {
      sessionId: "cs_test_no_hold",
      email: "other@example.com"
    });
    const token = await mintClaimToken(emailHash);

    await withMocks(async (calls) => {
      const res = await worker.fetch(
        postChange(
          {
            session_id: "cs_test_addr_ok",
            request_type: "edit_address",
            notes: "Forgot apt number",
            shipping_address: {
              name: "Alex Rivera",
              line1: "742 Evergreen Terrace",
              line2: "Apt 4B",
              city: "Landrum",
              state: "sc",
              postal_code: "29356-1234"
            }
          },
          { token }
        ),
        env,
        noCtx
      );
      eq(res.status, 201, "edit_address returns HTTP 201");
      const data = await res.json();
      eq(data.changeRequest.requestType, "edit_address", "requestType is edit_address");

      // Verify owner email has replacement address
      const ownerMail = calls.resend[0].message;
      assert(ownerMail.text.includes("742 Evergreen Terrace"), "owner email contains street line1");
      assert(ownerMail.text.includes("Apt 4B"), "owner email contains line2");
      assert(
        ownerMail.text.includes("Landrum, SC 29356-1234"),
        "owner email contains city/state/ZIP"
      );
      assert(ownerMail.text.includes("Alex Rivera"), "owner email contains recipient name");

      // Verify ZERO PII in D1 order_change_requests
      const allRows = await env.STATE_DB.prepare("SELECT * FROM order_change_requests").all();
      const dumped = JSON.stringify(allRows.results || []);
      assert(!dumped.includes("742 Evergreen"), "D1 does NOT store street address");
      assert(!dumped.includes("Alex Rivera"), "D1 does NOT store recipient name");
      assert(!dumped.includes("mover@example.com"), "D1 does NOT store raw email");
      assert(!dumped.includes("Forgot apt"), "D1 does NOT store notes");

      // Verify GET /api/orders returns active changeRequests
      const ordersToken = await mintOrdersToken(emailHash);
      const listRes = await worker.fetch(
        new Request(`${SITE}/api/orders?token=${encodeURIComponent(ordersToken)}`, {
          method: "GET",
          headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
        }),
        env,
        noCtx
      );
      eq(listRes.status, 200, "GET /api/orders succeeds");
      const listData = await listRes.json();
      eq(listData.orders[0].changeRequests.length, 1, "order carries active changeRequests");
      eq(listData.orders[0].changeRequests[0].id, data.reference, "changeRequests includes ref");
      eq(
        listData.orders[0].changeRequests[0].requestType,
        "edit_address",
        "changeRequests includes requestType"
      );

      // Verify GET /api/fulfillment/orders includes fulfillment_hold flag
      const fulRes = await worker.fetch(
        new Request(`${SITE}/api/fulfillment/orders`, {
          method: "GET",
          headers: {
            Origin: SITE,
            Authorization: `Bearer gho_${"a".repeat(36)}`,
            "CF-Connecting-IP": freshIp()
          }
        }),
        env,
        noCtx
      );
      eq(fulRes.status, 200, "GET /api/fulfillment/orders returns 200");
      const fulData = await fulRes.json();
      const held = fulData.orders.find((o) => o.session_id === "cs_test_addr_ok");
      const unheld = fulData.orders.find((o) => o.session_id === "cs_test_no_hold");
      assert(held && held.fulfillment_hold === true, "held order has fulfillment_hold=true");
      assert(
        held && held.change_request && held.change_request.id === data.reference,
        "held order exposes change_request reference"
      );
      eq(held.change_request.request_type, "edit_address", "held order exposes request_type");
      assert(
        unheld && unheld.fulfillment_hold === false,
        "unheld order has fulfillment_hold=false"
      );
      eq(unheld.change_request, null, "unheld order has change_request=null");
    });
  }

  /* 7. Rate limits (IP & per-email_hash) return 429 */
  console.log("\n7. Rate limiting (IP and per-email_hash -> 429)");
  {
    const env = await makeEnv();
    const emailHash = await seedOrder(env, {
      sessionId: "cs_test_rl_1",
      email: "rl@example.com"
    });
    const token = await mintClaimToken(emailHash);
    const fixedIp = "198.51.100.250";

    await withMocks(async () => {
      for (let i = 0; i < 5; i++) {
        await worker.fetch(
          postChange(
            { session_id: "cs_test_rl_1", request_type: "swap_item" },
            { token, ip: fixedIp }
          ),
          env,
          noCtx
        );
      }
      const sixth = await worker.fetch(
        postChange(
          { session_id: "cs_test_rl_1", request_type: "cancel_order" },
          { token, ip: fixedIp }
        ),
        env,
        noCtx
      );
      eq(sixth.status, 429, "6th request from same IP within 10m returns 429");
    });
  }

  /* 8. Shared capability helper, GET /api/orders capabilities, and 409 parity */
  console.log("\n8. Shared capability helper, GET /api/orders capabilities, and 409 parity");
  {
    const { getAllowedChangeActions } = await import("../workers/state/change-requests.js");
    const { recordGiftCardDelivery } = await import("../workers/state/gift-card-deliveries.js");

    eq(
      getAllowedChangeActions({ status: "processing", delivery: "ship" }),
      ["cancel_order", "edit_address"],
      "ship processing order allows cancel_order and edit_address"
    );
    eq(
      getAllowedChangeActions({ status: "processing", delivery: null }),
      ["cancel_order", "edit_address"],
      "legacy order with null delivery allows cancel_order and edit_address"
    );
    eq(
      getAllowedChangeActions({ status: "processing", delivery: "pickup" }),
      ["reschedule_pickup", "convert_to_shipping", "cancel_order"],
      "pickup processing order allows reschedule_pickup, convert_to_shipping, and cancel_order"
    );
    eq(
      getAllowedChangeActions({
        status: "processing",
        delivery: "digital",
        giftCardDeliveries: [{ status: "scheduled" }]
      }),
      ["cancel_order"],
      "unsent digital order allows only cancel_order"
    );
    eq(
      getAllowedChangeActions({
        status: "processing",
        delivery: "digital",
        giftCardDeliveries: [{ status: "sent" }, { status: "scheduled" }]
      }),
      [],
      "mixed-schedule digital order with any sent gift card allows no change actions"
    );
    eq(
      getAllowedChangeActions({
        status: "processing",
        delivery: "ship",
        giftCardDeliveries: [{ status: "sent" }]
      }),
      ["edit_address"],
      "mixed physical+gift-card ship order with sent gift card blocks cancel_order but keeps edit_address"
    );
    eq(
      getAllowedChangeActions({
        status: "processing",
        delivery: "ship",
        trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400"
      }),
      [],
      "tracked order allows no change actions"
    );
    eq(
      getAllowedChangeActions({
        status: "processing",
        delivery: "ship",
        changeRequests: [{ id: "YL-CR-1", status: "pending" }]
      }),
      [],
      "order with open change request allows no change actions"
    );
    eq(
      getAllowedChangeActions({
        status: "processing",
        delivery: "ship",
        changeRequests: [{ id: "YL-CR-OLD", status: "resolved" }]
      }),
      ["cancel_order", "edit_address"],
      "order with only closed change request still allows actions"
    );

    const env = await makeEnv();
    const buyer = "cap@example.com";
    const emailHash = await seedOrder(env, {
      sessionId: "cs_test_cap_ship",
      email: buyer,
      delivery: "ship",
      created: Date.now() - 4000
    });
    await seedOrder(env, {
      sessionId: "cs_test_cap_pickup",
      email: buyer,
      delivery: "pickup",
      created: Date.now() - 3000
    });
    await seedOrder(env, {
      sessionId: "cs_test_cap_dig_unsent",
      email: buyer,
      delivery: "digital",
      created: Date.now() - 2000
    });
    await seedOrder(env, {
      sessionId: "cs_test_cap_dig_mixed",
      email: buyer,
      delivery: "digital",
      created: Date.now() - 1000
    });
    const mixedShipEmailHash = await seedOrder(env, {
      sessionId: "cs_test_cap_ship_sent_gc",
      email: "cap-mixed@example.com",
      delivery: "ship",
      created: Date.now() - 500
    });

    await recordGiftCardDelivery(env.STATE_DB, {
      sessionId: "cs_test_cap_ship_sent_gc",
      unitKey: "1-1",
      buyerEmailHash: mixedShipEmailHash,
      amountCents: 2500,
      recipientEmail: "sent-mixed@example.com",
      status: "sent",
      sentAt: Date.now() - 1000
    });

    await recordGiftCardDelivery(env.STATE_DB, {
      sessionId: "cs_test_cap_dig_unsent",
      unitKey: "1-1",
      buyerEmailHash: emailHash,
      amountCents: 2500,
      recipientEmail: "friend@example.com",
      status: "scheduled",
      deliverAt: Date.now() + 86400_000
    });
    await recordGiftCardDelivery(env.STATE_DB, {
      sessionId: "cs_test_cap_dig_mixed",
      unitKey: "1-1",
      buyerEmailHash: emailHash,
      amountCents: 2500,
      recipientEmail: "sent@example.com",
      status: "sent",
      sentAt: Date.now() - 1000
    });
    await recordGiftCardDelivery(env.STATE_DB, {
      sessionId: "cs_test_cap_dig_mixed",
      unitKey: "1-2",
      buyerEmailHash: emailHash,
      amountCents: 2500,
      recipientEmail: "later@example.com",
      status: "scheduled",
      deliverAt: Date.now() + 86400_000
    });

    const ordersToken = await mintOrdersToken(emailHash);
    const claimToken = await mintClaimToken(emailHash);
    const ordersTokenMixed = await mintOrdersToken(mixedShipEmailHash);
    const claimTokenMixed = await mintClaimToken(mixedShipEmailHash);

    await withMocks(async () => {
      const listRes = await worker.fetch(
        new Request(`${SITE}/api/orders?token=${encodeURIComponent(ordersToken)}`, {
          method: "GET",
          headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
        }),
        env,
        noCtx
      );
      eq(listRes.status, 200, "GET /api/orders returns 200 for capability check");
      const listData = await listRes.json();
      const byId = new Map(listData.orders.map((o) => [o.sessionId, o]));

      eq(
        byId.get("cs_test_cap_ship").allowedChangeActions,
        ["cancel_order", "edit_address"],
        "GET /api/orders ship order advertises cancel_order and edit_address"
      );
      eq(byId.get("cs_test_cap_ship").changeRequestEligible, true, "ship order eligible=true");
      eq(
        byId.get("cs_test_cap_pickup").allowedChangeActions,
        ["reschedule_pickup", "convert_to_shipping", "cancel_order"],
        "GET /api/orders pickup order advertises pickup change actions"
      );
      eq(byId.get("cs_test_cap_pickup").changeRequestEligible, true, "pickup order eligible=true");
      eq(
        byId.get("cs_test_cap_dig_unsent").allowedChangeActions,
        ["cancel_order"],
        "GET /api/orders unsent digital order advertises only cancel_order"
      );
      eq(
        byId.get("cs_test_cap_dig_unsent").changeRequestEligible,
        true,
        "unsent digital order eligible=true"
      );
      eq(
        byId.get("cs_test_cap_dig_mixed").allowedChangeActions,
        [],
        "GET /api/orders mixed digital order with sent gift card advertises []"
      );
      eq(
        byId.get("cs_test_cap_dig_mixed").changeRequestEligible,
        false,
        "mixed digital order with sent gift card eligible=false"
      );

      const listResMixed = await worker.fetch(
        new Request(`${SITE}/api/orders?token=${encodeURIComponent(ordersTokenMixed)}`, {
          method: "GET",
          headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
        }),
        env,
        noCtx
      );
      eq(listResMixed.status, 200, "GET /api/orders returns 200 for mixed ship+gift-card check");
      const listDataMixed = await listResMixed.json();
      const mixedShipOrder = listDataMixed.orders.find(
        (o) => o.sessionId === "cs_test_cap_ship_sent_gc"
      );
      eq(
        mixedShipOrder.allowedChangeActions,
        ["edit_address"],
        "GET /api/orders mixed ship+sent-gift-card order advertises only edit_address"
      );
      eq(
        mixedShipOrder.changeRequestEligible,
        true,
        "mixed ship+sent-gift-card order eligible=true (for edit_address)"
      );

      // 409 Conflict parity on POST /api/orders/change-request
      const validAddr = {
        line1: "123 Main St",
        city: "Landrum",
        state: "SC",
        postal_code: "29356"
      };
      const pickupAddrRes = await worker.fetch(
        postChange(
          {
            session_id: "cs_test_cap_pickup",
            request_type: "edit_address",
            shipping_address: validAddr
          },
          { token: claimToken }
        ),
        env,
        noCtx
      );
      eq(pickupAddrRes.status, 409, "pickup edit_address rejected with 409");

      const digitalAddrRes = await worker.fetch(
        postChange(
          {
            session_id: "cs_test_cap_dig_unsent",
            request_type: "edit_address",
            shipping_address: validAddr
          },
          { token: claimToken }
        ),
        env,
        noCtx
      );
      eq(digitalAddrRes.status, 409, "digital edit_address rejected with 409");

      const mixedCancelRes = await worker.fetch(
        postChange(
          { session_id: "cs_test_cap_dig_mixed", request_type: "cancel_order" },
          { token: claimToken }
        ),
        env,
        noCtx
      );
      eq(mixedCancelRes.status, 409, "digital order with sent gift card cancel_order rejected 409");

      const shipSentGcCancelRes = await worker.fetch(
        postChange(
          { session_id: "cs_test_cap_ship_sent_gc", request_type: "cancel_order" },
          { token: claimTokenMixed }
        ),
        env,
        noCtx
      );
      eq(
        shipSentGcCancelRes.status,
        409,
        "mixed ship order with sent gift card cancel_order rejected 409"
      );

      const shipSentGcAddrRes = await worker.fetch(
        postChange(
          {
            session_id: "cs_test_cap_ship_sent_gc",
            request_type: "edit_address",
            shipping_address: validAddr
          },
          { token: claimTokenMixed }
        ),
        env,
        noCtx
      );
      eq(
        shipSentGcAddrRes.status,
        201,
        "mixed ship order with sent gift card still allows edit_address (201)"
      );

      const pickupCancelRes = await worker.fetch(
        postChange(
          { session_id: "cs_test_cap_pickup", request_type: "cancel_order" },
          { token: claimToken }
        ),
        env,
        noCtx
      );
      eq(pickupCancelRes.status, 201, "pickup cancel_order succeeds with 201");

      const unsentCancelRes = await worker.fetch(
        postChange(
          { session_id: "cs_test_cap_dig_unsent", request_type: "cancel_order" },
          { token: claimToken }
        ),
        env,
        noCtx
      );
      eq(unsentCancelRes.status, 201, "unsent digital cancel_order succeeds with 201");
    });
  }

  /* 9. Fulfillment hold blocking (409), admin hold resolution, & gift card unblocking */
  console.log("\n9. Fulfillment hold enforcement (409) & admin hold resolution");
  {
    const env = await makeEnv();
    const { listDueGiftCardDeliveries, recordGiftCardDelivery } =
      await import("../workers/state/gift-card-deliveries.js");
    const { recordChangeRequest } = await import("../workers/state/change-requests.js");
    const { resetAuthMemo } = await import("../workers/routes/fulfillment.js");
    resetAuthMemo();

    const paidEmailHash = await seedOrder(env, {
      sessionId: "cs_test_hold_paid",
      email: "paidhold@example.com",
      paymentIntent: "pi_3HoldPaid0001"
    });
    // Also seed a $0 / no-PaymentIntent order
    await env.STATE_DB.prepare(
      `INSERT INTO orders
         (session_id, email_hash, payment_intent, created, amount_total, currency, status, line_items_json, updated_at)
       VALUES (?, ?, NULL, ?, 0, 'usd', 'processing', '[]', ?)`
    )
      .bind("cs_test_hold_zero", paidEmailHash, Date.now() - 1000, Date.now() - 1000)
      .run();

    // Create pending holds for both orders
    await recordChangeRequest(env.STATE_DB, {
      id: "YL-CR-PAID-0001",
      sessionId: "cs_test_hold_paid",
      emailHash: paidEmailHash,
      requestType: "cancel_order",
      status: "pending"
    });
    await recordChangeRequest(env.STATE_DB, {
      id: "YL-CR-ZERO-0002",
      sessionId: "cs_test_hold_zero",
      emailHash: paidEmailHash,
      requestType: "edit_address",
      status: "pending"
    });

    // Schedule a due gift card delivery on the cancel_order held order
    await recordGiftCardDelivery(env.STATE_DB, {
      sessionId: "cs_test_hold_paid",
      unitKey: "gc_unit_1",
      buyerEmailHash: paidEmailHash,
      amountCents: 2500,
      recipientEmail: "friend@example.com",
      senderName: "Alex",
      personalMessage: "Enjoy!",
      deliverOn: "2026-12-20",
      deliverAt: Date.now() - 60_000,
      status: "scheduled"
    });

    const dueWhileHeld = await listDueGiftCardDeliveries(env.STATE_DB, Date.now());
    eq(
      dueWhileHeld.length,
      0,
      "listDueGiftCardDeliveries suppresses scheduled gift cards while cancel_order hold is pending"
    );

    const adminAuth = `Bearer gho_${"b".repeat(36)}`;
    await withMocks(async (calls) => {
      // 8a. POST /api/fulfill-order blocked with 409 for paid PaymentIntent order
      const paidBlocked = await worker.fetch(
        new Request(`${SITE}/api/fulfill-order`, {
          method: "POST",
          headers: {
            Origin: SITE,
            Authorization: adminAuth,
            "Content-Type": "application/json",
            "CF-Connecting-IP": freshIp()
          },
          body: JSON.stringify({
            payment_intent: "pi_3HoldPaid0001",
            tracking_url: "https://tools.usps.com/go/TrackConfirmAction?tLabels=123",
            status: "shipped"
          })
        }),
        env,
        noCtx
      );
      eq(paidBlocked.status, 409, "POST /api/fulfill-order returns 409 for held PI order");
      const paidBlockedBody = await paidBlocked.json();
      eq(paidBlockedBody.code, "fulfillment_hold", "409 body includes code=fulfillment_hold");
      eq(
        paidBlockedBody.change_request && paidBlockedBody.change_request.id,
        "YL-CR-PAID-0001",
        "409 body includes active change request id"
      );
      eq(
        paidBlockedBody.change_request && paidBlockedBody.change_request.request_type,
        "cancel_order",
        "409 body includes active request_type"
      );
      eq(
        paidBlockedBody.change_request && paidBlockedBody.change_request.status,
        "pending",
        "409 body includes active status"
      );
      eq(calls.stripe.length, 0, "blocked PI fulfillment makes 0 Stripe calls");
      const paidRowAfterBlock = await env.STATE_DB.prepare(
        "SELECT status, tracking_url FROM orders WHERE session_id = 'cs_test_hold_paid'"
      ).first();
      eq(paidRowAfterBlock.status, "processing", "blocked PI order remains processing in D1");

      // 8b. POST /api/fulfill-order blocked with 409 for $0 session-fallback order
      const zeroBlocked = await worker.fetch(
        new Request(`${SITE}/api/fulfill-order`, {
          method: "POST",
          headers: {
            Origin: SITE,
            Authorization: adminAuth,
            "Content-Type": "application/json",
            "CF-Connecting-IP": freshIp()
          },
          body: JSON.stringify({
            session_id: "cs_test_hold_zero",
            status: "shipped"
          })
        }),
        env,
        noCtx
      );
      eq(zeroBlocked.status, 409, "POST /api/fulfill-order returns 409 for held $0 order");
      const zeroBlockedBody = await zeroBlocked.json();
      eq(
        zeroBlockedBody.change_request && zeroBlockedBody.change_request.id,
        "YL-CR-ZERO-0002",
        "409 body for $0 order includes active change request id"
      );
      const zeroRowAfterBlock = await env.STATE_DB.prepare(
        "SELECT status FROM orders WHERE session_id = 'cs_test_hold_zero'"
      ).first();
      eq(zeroRowAfterBlock.status, "processing", "blocked $0 order remains processing in D1");

      // 8c. POST /api/fulfillment/change-request auth & validation
      const unauthResolve = await worker.fetch(
        new Request(`${SITE}/api/fulfillment/change-request`, {
          method: "POST",
          headers: {
            Origin: SITE,
            "Content-Type": "application/json",
            "CF-Connecting-IP": freshIp()
          },
          body: JSON.stringify({ id: "YL-CR-PAID-0001", status: "resolved" })
        }),
        env,
        noCtx
      );
      eq(unauthResolve.status, 401, "POST /api/fulfillment/change-request rejects missing auth");

      const badStatusResolve = await worker.fetch(
        new Request(`${SITE}/api/fulfillment/change-request`, {
          method: "POST",
          headers: {
            Origin: SITE,
            Authorization: adminAuth,
            "Content-Type": "application/json",
            "CF-Connecting-IP": freshIp()
          },
          body: JSON.stringify({ id: "YL-CR-PAID-0001", status: "pending" })
        }),
        env,
        noCtx
      );
      eq(
        badStatusResolve.status,
        400,
        "POST /api/fulfillment/change-request rejects invalid status"
      );

      const missingResolve = await worker.fetch(
        new Request(`${SITE}/api/fulfillment/change-request`, {
          method: "POST",
          headers: {
            Origin: SITE,
            Authorization: adminAuth,
            "Content-Type": "application/json",
            "CF-Connecting-IP": freshIp()
          },
          body: JSON.stringify({ id: "YL-CR-NONE-9999", status: "resolved" })
        }),
        env,
        noCtx
      );
      eq(
        missingResolve.status,
        404,
        "POST /api/fulfillment/change-request returns 404 for unknown id"
      );

      // 8d. Resolve cancel_order hold (rejected) and edit_address hold (resolved) + audit log
      const logged = [];
      const realLog = console.log;
      console.log = (...args) => logged.push(args.join(" "));
      let resolvePaidRes;
      let resolveZeroRes;
      try {
        resolvePaidRes = await worker.fetch(
          new Request(`${SITE}/api/fulfillment/change-request`, {
            method: "POST",
            headers: {
              Origin: SITE,
              Authorization: adminAuth,
              "Content-Type": "application/json",
              "CF-Connecting-IP": freshIp()
            },
            body: JSON.stringify({
              id: "YL-CR-PAID-0001",
              session_id: "cs_test_hold_paid",
              status: "rejected"
            })
          }),
          env,
          noCtx
        );
        resolveZeroRes = await worker.fetch(
          new Request(`${SITE}/api/fulfillment/change-request`, {
            method: "POST",
            headers: {
              Origin: SITE,
              Authorization: adminAuth,
              "Content-Type": "application/json",
              "CF-Connecting-IP": freshIp()
            },
            body: JSON.stringify({
              id: "YL-CR-ZERO-0002",
              session_id: "cs_test_hold_zero",
              status: "resolved"
            })
          }),
          env,
          noCtx
        );
      } finally {
        console.log = realLog;
      }

      eq(resolvePaidRes.status, 200, "POST /api/fulfillment/change-request declines hold with 200");
      eq(resolveZeroRes.status, 200, "POST /api/fulfillment/change-request resolves hold with 200");
      assert(
        logged.some(
          (l) => l.includes("shop-owner") && l.includes("YL-CR-PAID-0001") && l.includes("rejected")
        ),
        "hold resolution logs GitHub login, request id, and new status"
      );

      // Re-resolving an already closed request returns 409 already_closed
      const doubleResolve = await worker.fetch(
        new Request(`${SITE}/api/fulfillment/change-request`, {
          method: "POST",
          headers: {
            Origin: SITE,
            Authorization: adminAuth,
            "Content-Type": "application/json",
            "CF-Connecting-IP": freshIp()
          },
          body: JSON.stringify({ id: "YL-CR-ZERO-0002", status: "resolved" })
        }),
        env,
        noCtx
      );
      eq(doubleResolve.status, 409, "re-closing an already resolved hold returns 409");

      // 8e. Closing cancel_order hold unblocks scheduled gift card deliveries immediately
      const dueAfterClose = await listDueGiftCardDeliveries(env.STATE_DB, Date.now());
      eq(
        dueAfterClose.length,
        1,
        "listDueGiftCardDeliveries returns due gift card once cancel_order hold is closed"
      );

      // 8f. Customer GET /api/orders retains closed change requests with status & updatedAt
      // while re-enabling allowedChangeActions once no open hold exists
      const ordersToken = await mintOrdersToken(paidEmailHash);
      const custRes = await worker.fetch(
        new Request(`${SITE}/api/orders?token=${encodeURIComponent(ordersToken)}`, {
          method: "GET",
          headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
        }),
        env,
        noCtx
      );
      eq(custRes.status, 200, "GET /api/orders returns 200 after hold resolution");
      const custData = await custRes.json();
      const custPaid = custData.orders.find(
        (o) => o.sessionId === "cs_test_hold_paid" || o.id === "cs_test_hold_paid"
      );
      eq(
        custPaid && Array.isArray(custPaid.changeRequests) ? custPaid.changeRequests.length : -1,
        1,
        "customer /orders.html view retains closed change request in history"
      );
      eq(
        custPaid && custPaid.changeRequests[0] && custPaid.changeRequests[0].status,
        "rejected",
        "closed change request carries declined status"
      );
      assert(
        Boolean(custPaid && custPaid.changeRequests[0] && custPaid.changeRequests[0].updatedAt),
        "closed change request carries updatedAt timestamp"
      );
      eq(
        custPaid && custPaid.changeRequestEligible,
        true,
        "closed change request does not lock changeRequestEligible on still-processing order"
      );
      assert(
        Array.isArray(custPaid && custPaid.allowedChangeActions) &&
          custPaid.allowedChangeActions.length > 0,
        "closed change request does not empty allowedChangeActions on still-processing order"
      );

      // 8g. POST /api/fulfill-order now succeeds for BOTH paid PI and $0 orders
      const paidOk = await worker.fetch(
        new Request(`${SITE}/api/fulfill-order`, {
          method: "POST",
          headers: {
            Origin: SITE,
            Authorization: adminAuth,
            "Content-Type": "application/json",
            "CF-Connecting-IP": freshIp()
          },
          body: JSON.stringify({
            payment_intent: "pi_3HoldPaid0001",
            tracking_url: "https://tools.usps.com/go/TrackConfirmAction?tLabels=123",
            status: "shipped"
          })
        }),
        env,
        noCtx
      );
      eq(paidOk.status, 200, "POST /api/fulfill-order succeeds for PI order after hold closed");
      eq(calls.stripe.length, 1, "unblocked PI fulfillment updates Stripe once");

      const zeroOk = await worker.fetch(
        new Request(`${SITE}/api/fulfill-order`, {
          method: "POST",
          headers: {
            Origin: SITE,
            Authorization: adminAuth,
            "Content-Type": "application/json",
            "CF-Connecting-IP": freshIp()
          },
          body: JSON.stringify({
            session_id: "cs_test_hold_zero",
            status: "shipped"
          })
        }),
        env,
        noCtx
      );
      eq(zeroOk.status, 200, "POST /api/fulfill-order succeeds for $0 order after hold closed");

      // 8h. Express Checkout (pi_...) hold resolves with 200 and cancelling via status="resolved"
      //     permanently cancels scheduled gift cards instead of unblocking them
      await seedOrder(env, {
        sessionId: "pi_3ExpressHold0001",
        email: "paidhold@example.com",
        paymentIntent: "pi_3ExpressHold0001"
      });
      await recordChangeRequest(env.STATE_DB, {
        id: "YL-CR-EXP-0003",
        sessionId: "pi_3ExpressHold0001",
        emailHash: paidEmailHash,
        requestType: "cancel_order",
        status: "pending"
      });
      await recordGiftCardDelivery(env.STATE_DB, {
        sessionId: "pi_3ExpressHold0001",
        unitKey: "gc_exp_1",
        buyerEmailHash: paidEmailHash,
        amountCents: 5000,
        recipientEmail: "exp-friend@example.com",
        senderName: "Sam",
        personalMessage: "Hi",
        deliverOn: "2026-12-20",
        deliverAt: Date.now() - 60_000,
        status: "scheduled"
      });

      const expBlocked = await worker.fetch(
        new Request(`${SITE}/api/fulfill-order`, {
          method: "POST",
          headers: {
            Origin: SITE,
            Authorization: adminAuth,
            "Content-Type": "application/json",
            "CF-Connecting-IP": freshIp()
          },
          body: JSON.stringify({
            payment_intent: "pi_3ExpressHold0001",
            status: "shipped"
          })
        }),
        env,
        noCtx
      );
      eq(expBlocked.status, 409, "Express Checkout pi_... order blocked by hold with 409");

      const expResolved = await worker.fetch(
        new Request(`${SITE}/api/fulfillment/change-request`, {
          method: "POST",
          headers: {
            Origin: SITE,
            Authorization: adminAuth,
            "Content-Type": "application/json",
            "CF-Connecting-IP": freshIp()
          },
          body: JSON.stringify({
            id: "YL-CR-EXP-0003",
            session_id: "pi_3ExpressHold0001",
            status: "resolved"
          })
        }),
        env,
        noCtx
      );
      eq(
        expResolved.status,
        200,
        "POST /api/fulfillment/change-request accepts Express Checkout pi_... session_id (200)"
      );

      const expGcRow = await env.STATE_DB.prepare(
        "SELECT status FROM gift_card_deliveries WHERE session_id = 'pi_3ExpressHold0001'"
      ).first();
      eq(
        expGcRow && expGcRow.status,
        "cancelled",
        "resolving cancel_order with status=resolved cancels scheduled gift card delivery"
      );

      const dueAfterCancel = await listDueGiftCardDeliveries(env.STATE_DB, Date.now());
      assert(
        !dueAfterCancel.some((d) => d.session_id === "pi_3ExpressHold0001"),
        "cancelled Express Checkout order gift card is NOT returned as due"
      );
    });
  }

  /* 10. Workshop seat transfers (transfer_seat): validation, 409 non-workshop, 201 zero-PII + emails */
  console.log("\n10. Workshop seat transfer (transfer_seat)");
  {
    const env = await makeEnv();
    const wsHash = await seedOrder(env, {
      sessionId: "cs_test_ws_transfer",
      email: "original-buyer@example.com",
      delivery: "workshop",
      items: [
        {
          name: "Ticket: Sip, Sparkle & Create: A Yuletide Gathering",
          quantity: 1,
          unitCents: 6000,
          productId: "ticket-yuletide-gathering-workshop-2026-12-11",
          kind: "ticket"
        }
      ]
    });
    const shipHash = await seedOrder(env, {
      sessionId: "cs_test_ship_no_transfer",
      email: "shipper-transfer@example.com",
      delivery: "ship"
    });
    const pickupHash = await seedOrder(env, {
      sessionId: "cs_test_pickup_no_transfer",
      email: "pickup-transfer@example.com",
      delivery: "pickup"
    });
    const digitalHash = await seedOrder(env, {
      sessionId: "cs_test_digital_no_transfer",
      email: "digital-transfer@example.com",
      delivery: "digital"
    });

    const wsToken = await mintClaimToken(wsHash);
    const shipToken = await mintClaimToken(shipHash);
    const pickupToken = await mintClaimToken(pickupHash);
    const digitalToken = await mintClaimToken(digitalHash);

    await withMocks(async (calls) => {
      // Missing attendee_name -> 400
      const noName = await worker.fetch(
        postChange(
          {
            session_id: "cs_test_ws_transfer",
            request_type: "transfer_seat",
            attendee_name: "   ",
            attendee_email: "jordan@example.com"
          },
          { token: wsToken }
        ),
        env,
        noCtx
      );
      eq(noName.status, 400, "transfer_seat without attendee_name returns 400");

      // Invalid attendee_email -> 400
      const badEmail = await worker.fetch(
        postChange(
          {
            session_id: "cs_test_ws_transfer",
            request_type: "transfer_seat",
            attendee_name: "Jordan Avery",
            attendee_email: "not-an-email"
          },
          { token: wsToken }
        ),
        env,
        noCtx
      );
      eq(badEmail.status, 400, "transfer_seat with invalid attendee_email returns 400");

      // Non-workshop orders (ship, pickup, digital) -> 409
      for (const [label, sid, tok] of [
        ["ship", "cs_test_ship_no_transfer", shipToken],
        ["pickup", "cs_test_pickup_no_transfer", pickupToken],
        ["digital", "cs_test_digital_no_transfer", digitalToken]
      ]) {
        const res = await worker.fetch(
          postChange(
            {
              session_id: sid,
              request_type: "transfer_seat",
              attendee_name: "Jordan Avery",
              attendee_email: "jordan@example.com"
            },
            { token: tok }
          ),
          env,
          noCtx
        );
        eq(res.status, 409, `transfer_seat on ${label} order returns 409`);
      }

      // Valid workshop transfer_seat -> 201, non-PII D1 row, owner + buyer emails
      const okRes = await worker.fetch(
        postChange(
          {
            session_id: "cs_test_ws_transfer",
            request_type: "transfer_seat",
            attendee_name: "Jordan Avery",
            attendee_email: "Jordan@Example.com",
            notes: "Giving my seat to my friend Jordan!"
          },
          { token: wsToken }
        ),
        env,
        noCtx
      );
      eq(okRes.status, 201, "valid workshop transfer_seat returns 201");
      const okData = await okRes.json();
      assert(okData.ok === true, "response ok is true");
      assert(/^YL-CR-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(okData.reference), "returns YL-CR reference");
      eq(
        okData.changeRequest.requestType,
        "transfer_seat",
        "changeRequest has requestType=transfer_seat"
      );

      // Zero PII in order_change_requests table
      const d1Row = await env.STATE_DB.prepare("SELECT * FROM order_change_requests WHERE id = ?")
        .bind(okData.reference)
        .first();
      assert(Boolean(d1Row), "non-PII row persisted in order_change_requests");
      eq(d1Row.request_type, "transfer_seat", "D1 row records request_type=transfer_seat");
      const serializedRow = JSON.stringify(d1Row);
      assert(
        !serializedRow.includes("Jordan") &&
          !serializedRow.includes("jordan@example.com") &&
          !serializedRow.includes("Giving my seat"),
        "D1 order_change_requests row stores zero transferee PII or notes"
      );

      // Owner alert email + buyer confirmation email both sent
      eq(calls.resend.length, 2, "owner alert and buyer confirmation emails sent");
      const ownerMail = calls.resend.find((c) => c.message.to === "orders@yallternativeliving.com");
      const buyerMail = calls.resend.find((c) => c.message.to === "original-buyer@example.com");
      assert(Boolean(ownerMail), "owner email delivered to ORDER_NOTIFY_EMAIL");
      assert(Boolean(buyerMail), "buyer confirmation delivered to original buyer");
      assert(
        ownerMail.message.text.includes("Jordan Avery") &&
          ownerMail.message.text.includes("jordan@example.com") &&
          ownerMail.message.text.includes("Giving my seat to my friend Jordan!"),
        "owner email contains transferee name, email, and buyer notes"
      );
      assert(
        buyerMail.message.text.includes(okData.reference) &&
          buyerMail.message.text.includes("Jordan Avery") &&
          buyerMail.message.text.includes("jordan@example.com"),
        "buyer confirmation contains reference and transferee details"
      );
    });
  }

  console.log(
    "\n11. POST /api/fulfillment/change-request resolution_note, Resend emails, suppression, and order-status history"
  );
  {
    let resendBehavior = "ok";
    const calls = { resend: [] };
    const env = await makeEnv();
    env.GITHUB_OWNER = "yallternative-living";
    env.GITHUB_REPO = "yallternative-living";
    const adminAuth = `Bearer gho_${"c".repeat(36)}`;
    const origFetch = globalThis.fetch;

    const { recordChangeRequest } = await import("../workers/state/change-requests.js");
    const { suppressEmail } = await import("../workers/state/retention.js");

    const buyerEmail = "buyer-resolution@example.com";
    const bouncedEmail = "bounced-buyer@example.com";
    const failEmail = "fail-email-buyer@example.com";

    const seedBuyer = async (sessionId, email, reqId, requestType) => {
      const emailHash = await seedOrder(env, {
        sessionId,
        email,
        paymentIntent: `pi_${sessionId.slice(-10)}`,
        status: "processing",
        delivery: "shipping"
      });
      await env.STATE_DB.prepare(
        "INSERT OR REPLACE INTO order_signals (order_id, email, email_hash, product_ids, categories, placed_at) VALUES (?, ?, ?, '[]', '[]', ?)"
      )
        .bind(sessionId, email, emailHash, Date.now() - 3600000)
        .run();
      await recordChangeRequest(env.STATE_DB, {
        id: reqId,
        sessionId,
        emailHash,
        requestType
      });
      return emailHash;
    };

    const buyerHash = await seedBuyer(
      "cs_test_res_note_01",
      buyerEmail,
      "YL-CR-NOTE-0001",
      "edit_address"
    );
    await seedBuyer("cs_test_res_bounce_02", bouncedEmail, "YL-CR-BNCE-0002", "cancel_order");
    await seedBuyer("cs_test_res_fail_03", failEmail, "YL-CR-FAIL-0003", "edit_address");
    await suppressEmail(env.STATE_DB, bouncedEmail, "bounce");

    const postFulfillmentResolve = (payload) =>
      new Request(`${SITE}/api/fulfillment/change-request`, {
        method: "POST",
        headers: {
          Origin: SITE,
          Authorization: adminAuth,
          "Content-Type": "application/json",
          "CF-Connecting-IP": freshIp()
        },
        body: JSON.stringify(payload)
      });

    try {
      globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        if (u.startsWith("https://api.github.com/")) {
          if (init && init.method && init.method !== "GET") {
            return new Response(JSON.stringify({ message: "Validation Failed" }), {
              status: 422,
              headers: { "Content-Type": "application/json" }
            });
          }
          if (u.endsWith("/user")) {
            return new Response(JSON.stringify({ login: "shop-owner" }), {
              status: 200,
              headers: { "Content-Type": "application/json", "X-OAuth-Scopes": "public_repo" }
            });
          }
          return new Response(JSON.stringify({ permissions: { push: true } }), {
            status: 200,
            headers: { "Content-Type": "application/json", "X-OAuth-Scopes": "public_repo" }
          });
        }
        if (u.startsWith("https://api.resend.com/emails")) {
          const headers = init.headers || {};
          const idem = headers["Idempotency-Key"] || headers["idempotency-key"] || "";
          const msg = JSON.parse(init.body || "{}");
          calls.resend.push({ url: u, message: msg, idempotencyKey: idem });
          if (resendBehavior === "throw") {
            throw new Error("Simulated Resend network error");
          }
          if (resendBehavior === "refuse") {
            return new Response(JSON.stringify({ message: "rate limited" }), {
              status: 429,
              headers: { "Content-Type": "application/json" }
            });
          }
          return new Response(JSON.stringify({ id: "re_change_status_ok" }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        if (u.startsWith("https://api.stripe.com/v1/checkout/sessions/cs_test_res_note_01")) {
          return new Response(
            JSON.stringify({
              id: "cs_test_res_note_01",
              object: "checkout.session",
              created: Math.floor(Date.now() / 1000) - 3600,
              amount_total: 4800,
              currency: "usd",
              payment_status: "paid",
              customer_details: { email: buyerEmail },
              payment_intent: {
                id: "pi_res_note_01",
                status: "succeeded",
                metadata: {}
              },
              line_items: {
                data: [{ description: "Tallow & Honey Balm", quantity: 1, amount_total: 4800 }]
              }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return origFetch(url, init);
      };

      // Non-string resolution_note -> 400
      const badTypeRes = await worker.fetch(
        postFulfillmentResolve({
          id: "YL-CR-NOTE-0001",
          status: "resolved",
          resolution_note: 12345
        }),
        env,
        noCtx
      );
      eq(badTypeRes.status, 400, "non-string resolution_note returns 400");

      // >500 char resolution_note -> 400
      const longNoteRes = await worker.fetch(
        postFulfillmentResolve({
          id: "YL-CR-NOTE-0001",
          status: "resolved",
          resolution_note: "x".repeat(501)
        }),
        env,
        noCtx
      );
      eq(longNoteRes.status, 400, "resolution_note > 500 chars returns 400");

      // Valid resolve with resolution_note -> 200, stores note, sends Resend email with idempotency key
      const staffNote =
        "Updated your shipping address before packing. Your parcel goes out tomorrow.";
      const okResolve = await worker.fetch(
        postFulfillmentResolve({
          id: "YL-CR-NOTE-0001",
          session_id: "cs_test_res_note_01",
          status: "resolved",
          resolution_note: staffNote
        }),
        env,
        noCtx
      );
      eq(okResolve.status, 200, "valid resolve with resolution_note returns 200");
      const okBody = await okResolve.json();
      eq(okBody.email_sent, true, "email_sent is true when Resend succeeds");
      eq(
        okBody.email_skipped_reason,
        undefined,
        "email_skipped_reason omitted when email succeeds"
      );
      eq(
        okBody.change_request.resolution_note,
        staffNote,
        "response change_request includes persisted resolution_note"
      );
      eq(calls.resend.length, 1, "Resend called once for resolved change request");
      eq(
        calls.resend[0].idempotencyKey,
        "change-request-status-YL-CR-NOTE-0001-resolved",
        "Resend idempotency key matches change-request-status-<id>-<status>"
      );
      eq(calls.resend[0].message.to, buyerEmail, "Resend delivers to resolved buyer email");
      assert(
        calls.resend[0].message.html.includes("Note from the shop") &&
          calls.resend[0].message.html.includes(staffNote) &&
          calls.resend[0].message.text.includes(staffNote) &&
          calls.resend[0].message.subject.includes("YL-CR-NOTE-0001"),
        "Resend email includes reference, status, and staff resolution note"
      );

      // GET /api/orders returns closed change request with resolutionNote & updatedAt
      const tok = await mintOrdersToken(buyerHash);
      const listRes = await worker.fetch(
        new Request(`${SITE}/api/orders?token=${encodeURIComponent(tok)}`, {
          method: "GET",
          headers: { Origin: SITE, "CF-Connecting-IP": freshIp() }
        }),
        env,
        noCtx
      );
      eq(listRes.status, 200, "GET /api/orders returns 200");
      const listBody = await listRes.json();
      const ord = listBody.orders.find((o) => o.sessionId === "cs_test_res_note_01");
      eq(ord.changeRequests.length, 1, "GET /api/orders returns resolved change request");
      eq(ord.changeRequests[0].status, "resolved", "GET /api/orders status is resolved");
      eq(
        ord.changeRequests[0].resolutionNote,
        staffNote,
        "GET /api/orders includes resolutionNote"
      );
      assert(Boolean(ord.changeRequests[0].updatedAt), "GET /api/orders includes updatedAt");
      assert(
        ord.allowedChangeActions.length > 0,
        "GET /api/orders keeps allowedChangeActions non-empty after hold closes"
      );

      // POST /api/order-status returns closed change request with resolutionNote & updatedAt
      const statusRes = await worker.fetch(
        new Request(`${SITE}/api/order-status`, {
          method: "POST",
          headers: {
            Origin: SITE,
            "Content-Type": "application/json",
            "CF-Connecting-IP": freshIp()
          },
          body: JSON.stringify({
            session_id: "cs_test_res_note_01",
            email: buyerEmail
          })
        }),
        env,
        noCtx
      );
      eq(statusRes.status, 200, "POST /api/order-status returns 200");
      const statusBody = await statusRes.json();
      eq(
        statusBody.changeRequests.length,
        1,
        "POST /api/order-status returns closed change request"
      );
      eq(statusBody.changeRequests[0].status, "resolved", "order-status status is resolved");
      eq(
        statusBody.changeRequests[0].resolutionNote,
        staffNote,
        "order-status includes resolutionNote"
      );
      assert(Boolean(statusBody.changeRequests[0].updatedAt), "order-status includes updatedAt");
      assert(
        statusBody.allowedChangeActions.length > 0,
        "order-status keeps allowedChangeActions non-empty after hold closes"
      );

      // Hard-bounced buyer email is skipped via suppressionReason
      const bounceRes = await worker.fetch(
        postFulfillmentResolve({
          id: "YL-CR-BNCE-0002",
          status: "rejected",
          resolution_note: "Order already packed for carrier pickup."
        }),
        env,
        noCtx
      );
      eq(bounceRes.status, 200, "declining hold for bounced buyer still succeeds with 200");
      const bounceBody = await bounceRes.json();
      eq(bounceBody.email_sent, false, "bounced buyer email is not sent");
      eq(
        bounceBody.email_skipped_reason,
        "suppressed",
        "bounced buyer email reports email_skipped_reason=suppressed"
      );
      eq(calls.resend.length, 1, "Resend was not called for suppressed buyer");

      // Resend failure does not roll back D1 status update
      resendBehavior = "throw";
      const failRes = await worker.fetch(
        postFulfillmentResolve({
          id: "YL-CR-FAIL-0003",
          status: "rejected",
          resolution_note: "Label already printed."
        }),
        env,
        noCtx
      );
      eq(failRes.status, 200, "Resend throw still returns 200 after D1 update");
      const failBody = await failRes.json();
      eq(failBody.email_sent, false, "email_sent is false when Resend throws");
      eq(
        failBody.email_skipped_reason,
        "resend_error",
        "email_skipped_reason is resend_error when Resend throws"
      );
      const persistedRow = await env.STATE_DB.prepare(
        "SELECT status, resolution_note FROM order_change_requests WHERE id = ?"
      )
        .bind("YL-CR-FAIL-0003")
        .first();
      eq(persistedRow.status, "rejected", "D1 status remains rejected despite Resend error");
      eq(
        persistedRow.resolution_note,
        "Label already printed.",
        "D1 resolution_note remains persisted despite Resend error"
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  }

  console.log(`\nworker-change-requests.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
