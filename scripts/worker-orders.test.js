/**
 * @fileoverview Unit tests for the passwordless order history:
 *   - workers/state/orders.js          (D1: the orders table)
 *   - workers/state/magic-link.js      (the opaque `subject` claim)
 *   - workers/routes/orders.js         (POST /api/orders/request-link, GET /api/orders)
 * and the wiring that feeds it -- the per-line metadata workers/checkout.js
 * writes, the webhook step that persists an order, and the ship-notice merge
 * that folds tracking in.
 *
 * Same harness as scripts/worker-retention.test.js: D1 and the Durable Object
 * rate limiter are emulated on node:sqlite (scripts/lib/d1-emulator.js), only
 * Stripe, Resend and the site JSON are mocked, and every route is driven
 * through the REAL entrypoint (workers/checkout.js's default export).
 *
 * Run: node scripts/worker-orders.test.js
 */

const path = require("path");
const fs = require("fs");
const {
  collectingCtx,
  createIpGenerator,
  createStripeWebhookRequest,
  createWorkerEnvFactory,
  withFrozenNow
} = require("./lib/worker-test-env.js");

const ROOT = path.join(__dirname, "..");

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

/* ==========================================================================
   Fixtures and harness
   ========================================================================== */

const WEBHOOK_SECRET = "whsec_orders_suite";
const SIGNING_SECRET = "orders-suite-signing-secret";
const SITE = "https://yallternativeliving.com";

const mockCatalog = {
  products: [
    { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 18, inStock: true },
    {
      id: "tank-top",
      name: "Y'all Tank Top",
      category: "apparel",
      price: 28,
      inStock: true,
      variants: { name: "Size", options: [{ label: "M" }, { label: "L" }] }
    }
  ],
  bundles: [],
  sales: [],
  shop: { freeShippingThreshold: 40 }
};

const freshIp = createIpGenerator("198.51.100");

const makeEnv = createWorkerEnvFactory({
  defaults: {
    SITE_ORIGIN: SITE,
    STRIPE_SECRET_KEY: "sk_test_orders",
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    RESEND_API_KEY: "re_test_orders",
    MAGIC_LINK_SECRET: SIGNING_SECRET,
    STRIPE_BIRTHDAY_COUPON_ID: "coupon_five_off"
  }
});

/** A Stripe line item as the list endpoint returns it with price.product expanded. */
function stripeLine(productId, name, unit, qty, extra = {}) {
  return {
    id: `li_${productId}_${qty}`,
    description: name,
    quantity: qty,
    amount_subtotal: unit * qty,
    amount_total: unit * qty,
    price: {
      unit_amount: unit,
      product: {
        id: `prod_${productId}`,
        metadata: { yl_product_id: productId, yl_kind: "product", ...extra }
      }
    }
  };
}

/**
 * Swap global.fetch for a recorder that answers the site JSON, Stripe and
 * Resend. `options.lineItems` is what the line-items list returns.
 */
async function withMocks(fn, options = {}) {
  const original = global.fetch;
  const calls = { resend: [], lineItemUrls: [], sessionBodies: [], sessionLookups: [] };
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
    if (u.includes("products.json")) return jsonRes(mockCatalog);
    if (u.includes("content.json")) {
      return jsonRes(options.content || { site: { loyaltyPointsPerDollar: 2 } });
    }
    if (u.includes("events.json")) return jsonRes({ events: [] });
    if (/checkout\/sessions\/[^/]+\/line_items/.test(u)) {
      calls.lineItemUrls.push(u);
      if (options.lineItemsDown) return jsonRes({}, 503);
      if (options.lineItemsGone) return jsonRes({ error: { message: "no such session" } }, 404);
      return jsonRes({ data: options.lineItems || [], has_more: false });
    }
    if (u.includes("api.stripe.com/v1/checkout/sessions")) {
      if (u.includes("payment_intent=")) {
        calls.sessionLookups.push(u);
        const found = Object.hasOwn(options, "session")
          ? options.session
          : { id: "cs_test_shipped", customer_details: { email: "parcel@example.com" } };
        return jsonRes({ data: found ? [found] : [] });
      }
      calls.sessionBodies.push(new URLSearchParams(body));
      return jsonRes({ id: "cs_test_orders", url: "https://checkout.stripe.com/pay/x" });
    }
    if (u.includes("api.stripe.com/v1/promotion_codes")) {
      return jsonRes({ id: "promo_1", code: "MINTED1", expires_at: null });
    }
    if (u.includes("api.stripe.com")) return jsonRes({});
    if (u.includes("api.resend.com")) {
      calls.resend.push({ message: JSON.parse(body), headers: (opts && opts.headers) || {} });
      if (typeof options.resendStatus === "number") return jsonRes({}, options.resendStatus);
      if (options.resendFails) return jsonRes({}, 500);
      return jsonRes({ id: "email_1" });
    }
    return jsonRes({}, 404);
  };
  try {
    return await fn(calls);
  } finally {
    global.fetch = original;
  }
}

function post(pathname, body, headers = {}) {
  return new Request(`${SITE}${pathname}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: SITE,
      "X-Forwarded-For": freshIp(),
      ...headers
    },
    body: JSON.stringify(body)
  });
}

function get(pathname, headers = {}) {
  return new Request(`${SITE}${pathname}`, {
    method: "GET",
    headers: { Accept: "application/json", "X-Forwarded-For": freshIp(), ...headers }
  });
}

const webhookRequest = createStripeWebhookRequest({ site: SITE, secret: WEBHOOK_SECRET });

const noCtx = { waitUntil: () => {} };

function completedEvent(id, sessionId, email, extra = {}) {
  return {
    id,
    type: "checkout.session.completed",
    data: {
      object: {
        id: sessionId,
        payment_status: "paid",
        status: "complete",
        created: 1_757_400_000,
        currency: "usd",
        amount_subtotal: 4600,
        amount_total: 5100,
        payment_intent: `pi_${sessionId}`,
        customer_details: { email },
        metadata: { retention_product_ids: "sleep-salve,tank-top", retention_categories: "salves" },
        ...extra
      }
    }
  };
}

/* ==========================================================================
   1. magic-link: the opaque subject claim
   ========================================================================== */

async function testMagicLinkSubject() {
  console.log("\n1. magic-link.js: tokens that carry a hash, not an address");
  const mod = await import("../workers/state/magic-link.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const hash = await hashEmail("Buyer@Example.com");

  const minted = await mod.signToken(SIGNING_SECRET, { subject: hash, purpose: "orders" });
  assert(!minted.token.includes("@"), "THE TOKEN CARRIES NO ADDRESS -- no @ anywhere in it");
  const decoded = Buffer.from(
    minted.token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"),
    "base64"
  ).toString("utf8");
  assert(!decoded.includes("buyer") && !decoded.includes("example"), "nor in its decoded payload");
  eq(minted.subject, hash, "signToken echoes the subject");
  eq(minted.email, undefined, "and no email");

  const check = await mod.verifyToken(SIGNING_SECRET, minted.token, { purpose: "orders" });
  eq(check.valid, true, "a subject token verifies");
  eq(check.subject, hash, "and hands the subject back");
  eq(check.email, undefined, "with no email claim invented");

  let threw = false;
  try {
    await mod.signToken(SIGNING_SECRET, { subject: hash, email: "a@b.co", purpose: "orders" });
  } catch {
    threw = true;
  }
  assert(threw, "email and subject together are refused");
  threw = false;
  try {
    await mod.signToken(SIGNING_SECRET, { subject: "not-hex!", purpose: "orders" });
  } catch {
    threw = true;
  }
  assert(threw, "a non-hex subject is refused");

  const emailToken = await mod.signToken(SIGNING_SECRET, { email: "a@b.co", purpose: "points" });
  const emailCheck = await mod.verifyToken(SIGNING_SECRET, emailToken.token);
  eq(emailCheck.valid, true, "an email token still verifies exactly as before");
  eq(emailCheck.email, "a@b.co", "with its email");
  eq(emailCheck.subject, undefined, "and no subject");

  // A hand-built payload carrying BOTH claims must not verify even when signed.
  const both = Buffer.from(
    JSON.stringify({
      e: "a@b.co",
      s: hash,
      p: "orders",
      iat: 1,
      exp: Math.floor(Date.now() / 1000) + 600,
      jti: "ab".repeat(8)
    })
  )
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(SIGNING_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = Buffer.from(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`v1.${both}`))
  )
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const bothCheck = await mod.verifyToken(SIGNING_SECRET, `v1.${both}.${sig}`);
  eq(bothCheck.valid, false, "a payload with both e and s is malformed even when signed");

  // Sealing: the link carries the hash encrypted, so the URL names nobody.
  const sealed = await mod.sealSubject(SIGNING_SECRET, hash);
  assert(/^[a-f0-9]{120}$/.test(sealed), "a sealed SHA-256 is 120 hex characters");
  assert(!sealed.includes(hash.slice(0, 16)), "and does not contain the hash");
  eq(await mod.openSubject(SIGNING_SECRET, sealed), hash, "it opens back to the hash");
  assert(
    (await mod.sealSubject(SIGNING_SECRET, hash)) !== sealed,
    "two seals of one hash differ (fresh IV), so two links never look alike"
  );
  eq(
    await mod.openSubject("a-different-secret-entirely", sealed),
    null,
    "another secret opens nothing"
  );
  eq(
    await mod.openSubject(
      SIGNING_SECRET,
      sealed.slice(0, -2) + (sealed.endsWith("00") ? "01" : "00")
    ),
    null,
    "a tampered byte opens nothing"
  );
  eq(await mod.openSubject(SIGNING_SECRET, hash), null, "a bare hash is not a sealed subject");
  const sealedToken = await mod.signToken(SIGNING_SECRET, { subject: sealed, purpose: "orders" });
  eq(
    (await mod.verifyToken(SIGNING_SECRET, sealedToken.token, { purpose: "orders" })).subject,
    sealed,
    "a sealed subject fits the token's subject rule"
  );
}

/* ==========================================================================
   2. state/orders.js
   ========================================================================== */

async function testOrdersState() {
  console.log("\n2. orders.js (D1: record, list, merge)");
  const mod = await import("../workers/state/orders.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const env = await makeEnv();
  const db = env.STATE_DB;

  const lines = mod.normalizeLineItems([
    stripeLine("tank-top", "Y'all Tank Top (M)", 2800, 1, { yl_variant: "M" }),
    stripeLine("sleep-salve", "Sleep Salve", 1800, 2),
    { description: "Something without a product", quantity: 3, amount_subtotal: 900 },
    { description: "x".repeat(400), quantity: 0 }
  ]);
  eq(
    lines[0],
    {
      name: "Y'all Tank Top (M)",
      quantity: 1,
      unitCents: 2800,
      productId: "tank-top",
      variant: "M",
      kind: "product"
    },
    "a Stripe line with the checkout's metadata normalises to id + variant + kind"
  );
  eq(lines[1].productId, "sleep-salve", "the product id is read off price.product.metadata");
  eq(lines[2].unitCents, 300, "a line with no unit price derives it from the subtotal");
  eq(lines[2].productId, "", "and carries no product id");
  eq(lines[3].quantity, 1, "a zero quantity becomes one");
  eq(lines[3].name.length, 160, "names are capped");

  const first = await mod.recordOrderRow(
    db,
    {
      sessionId: "cs_test_one",
      email: "Buyer@Example.com",
      paymentIntent: "pi_one",
      created: 1000,
      amountTotal: 6400,
      currency: "USD",
      items: lines.slice(0, 2)
    },
    5000
  );
  eq(first.recorded, true, "the first write records");
  eq(first.emailHash, await hashEmail("buyer@example.com"), "under the normalised address hash");
  const again = await mod.recordOrderRow(
    db,
    { sessionId: "cs_test_one", email: "buyer@example.com", amountTotal: 1, items: [] },
    6000
  );
  eq(again.recorded, false, "a second write for the same session is ignored");
  const row = await db.prepare("SELECT * FROM orders WHERE session_id = 'cs_test_one'").first();
  eq(row.amount_total, 6400, "and the first row stands");
  eq(row.currency, "usd", "currency is lower-cased");
  eq(row.status, "processing", "a new order starts as processing");
  assert(!("email" in row), "THE ROW HAS NO EMAIL COLUMN");
  assert(!JSON.stringify(row).includes("@"), "and no address anywhere in it");

  let threw = false;
  try {
    await mod.recordOrderRow(db, { sessionId: "nope", email: "a@b.co", amountTotal: 1 });
  } catch {
    threw = true;
  }
  assert(threw, "a non-session id is refused");

  await mod.recordOrderRow(db, {
    sessionId: "cs_test_two",
    email: "buyer@example.com",
    created: 3000,
    amountTotal: 1800,
    items: [{ name: "Sleep Salve", quantity: 1, unitCents: 1800, productId: "sleep-salve" }]
  });
  await mod.recordOrderRow(db, {
    sessionId: "cs_test_other",
    email: "someone-else@example.com",
    created: 4000,
    amountTotal: 999,
    items: []
  });
  const hash = await hashEmail("buyer@example.com");
  eq(await mod.hasOrders(db, hash), true, "hasOrders sees the buyer's rows");
  eq(await mod.hasOrders(db, "f".repeat(64)), false, "and nothing for an unknown hash");

  const listed = await mod.listOrders(db, hash);
  eq(
    listed.map((o) => o.sessionId),
    ["cs_test_two", "cs_test_one"],
    "listOrders is newest first and holds only this hash's orders"
  );
  eq(listed[1].placedAt, 1, "placedAt is epoch seconds");
  eq(listed[1].amountTotalCents, 6400, "with the total in cents");
  eq(listed[1].items[0].reorderable, true, "a product line is reorderable");
  eq(listed[1].trackingUrl, null, "and no tracking link yet");

  for (let i = 0; i < 30; i++) {
    await mod.recordOrderRow(db, {
      sessionId: `cs_test_many_${String(i).padStart(2, "0")}`,
      email: "buyer@example.com",
      created: 10000 + i,
      amountTotal: 100,
      items: []
    });
  }
  const capped = await mod.listOrders(db, hash);
  eq(capped.length, mod.MAX_ORDERS_LISTED, "the list is capped at MAX_ORDERS_LISTED");
  eq(capped[0].sessionId, "cs_test_many_29", "newest first");
  eq((await mod.listOrders(db, hash, 999)).length, 25, "a bigger limit is clamped to the cap");

  eq(
    await mod.mergeShipment(db, {
      paymentIntent: "pi_one",
      status: "Shipped",
      trackingUrl: "https://tools.usps.com/go/1"
    }),
    true,
    "mergeShipment updates the row behind the PaymentIntent"
  );
  eq(
    await mod.mergeShipment(db, {
      paymentIntent: "pi_one",
      status: "shipped",
      trackingUrl: "https://tools.usps.com/go/1"
    }),
    false,
    "and spends no write when nothing changed"
  );
  // A refund outranks the sweep: the hourly ship-notice pass revisits every
  // shipped intent for 45 days and must not flip "refunded" back.
  await mod.recordOrderRow(db, {
    sessionId: "cs_test_refunded",
    email: "refund@example.com",
    paymentIntent: "pi_refund",
    amountTotal: 1800,
    items: []
  });
  eq(await mod.markRefunded(db, "pi_refund"), true, "markRefunded marks the order");
  eq(
    await mod.mergeShipment(db, {
      paymentIntent: "pi_refund",
      status: "shipped",
      trackingUrl: "https://tools.usps.com/go/9"
    }),
    false,
    "a later sweep does not overwrite Refunded"
  );
  eq(
    (await db.prepare("SELECT status FROM orders WHERE payment_intent = 'pi_refund'").first())
      .status,
    "refunded",
    "...it stays Refunded"
  );
  eq(await mod.markRefunded(db, "pi_refund"), false, "and marking it again is a no-op");
  eq(
    await mod.mergeShipment(db, {
      paymentIntent: "pi_one",
      status: "shipped",
      trackingUrl: "https://tools.usps.com/go/2"
    }),
    true,
    "a corrected tracking link is a change"
  );
  // cs_test_one is older than the 25 filler rows, so read it straight off the table.
  const merged = await db
    .prepare("SELECT status, tracking_url FROM orders WHERE session_id = 'cs_test_one'")
    .first();
  eq(merged.status, "shipped", "status is stored lower-cased");
  eq(merged.tracking_url, "https://tools.usps.com/go/2", "with the latest link");

  // shipped_at and delivery persistence & conditional merge
  await mod.recordOrderRow(db, {
    sessionId: "cs_test_pickup_1",
    email: "pickup@example.com",
    paymentIntent: "pi_pickup_1",
    amountTotal: 2400,
    delivery: "pickup",
    items: []
  });
  const pickupHash = await hashEmail("pickup@example.com");
  let pickupListed = await mod.listOrders(db, pickupHash);
  eq(pickupListed[0].delivery, "pickup", "recordOrderRow persists delivery mode");
  eq(pickupListed[0].shippedAt, null, "shippedAt starts null before fulfillment");

  eq(
    await mod.mergeShipment(db, {
      paymentIntent: "pi_pickup_1",
      status: "shipped",
      trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223847561204",
      shippedAt: "2026-12-21"
    }),
    true,
    "mergeShipment syncs shippedAt into D1"
  );
  eq(
    await mod.mergeShipment(db, {
      paymentIntent: "pi_pickup_1",
      status: "shipped",
      trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223847561204",
      shippedAt: "2026-12-21"
    }),
    false,
    "repeating the same shippedAt spends no write"
  );
  eq(
    await mod.mergeShipment(db, {
      paymentIntent: "pi_pickup_1",
      status: "delivered",
      trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223847561204"
    }),
    true,
    "updating status without shippedAt still updates status"
  );
  pickupListed = await mod.listOrders(db, pickupHash);
  eq(
    pickupListed[0].shippedAt,
    "2026-12-21",
    "and preserves existing shippedAt via COALESCE when a later update omits it"
  );
  eq(
    await mod.mergeShipment(db, { paymentIntent: "pi_none", status: "shipped" }),
    false,
    "unknown intent: no-op"
  );
  eq(await mod.mergeShipment(db, { status: "shipped" }), false, "no intent: no-op");

  // mergeShipmentBySession: accepts both cs_ and in_ no-PI rows, skips refunded/disputed/disputed_lost
  await mod.recordOrderRow(db, {
    sessionId: "in_test_renewal_01",
    email: "renewal@example.com",
    paymentIntent: null,
    amountTotal: 2200,
    delivery: "ship",
    items: []
  });
  await mod.recordOrderRow(db, {
    sessionId: "cs_test_zero_merge_01",
    email: "zeromerge@example.com",
    paymentIntent: null,
    amountTotal: 0,
    delivery: "ship",
    items: []
  });
  eq(
    await mod.mergeShipmentBySession(db, {
      sessionId: "in_test_renewal_01",
      status: "shipped",
      trackingUrl: "https://tools.usps.com/go/in01",
      shippedAt: "2027-01-02"
    }),
    true,
    "mergeShipmentBySession persists status, tracking_url, and shipped_at for in_ invoice rows"
  );
  const invMerged = await db
    .prepare("SELECT status, tracking_url, shipped_at FROM orders WHERE session_id = ?")
    .bind("in_test_renewal_01")
    .first();
  eq(invMerged.status, "shipped", "in_ row status persisted");
  eq(invMerged.tracking_url, "https://tools.usps.com/go/in01", "in_ row tracking_url persisted");
  eq(invMerged.shipped_at, "2027-01-02", "in_ row shipped_at persisted");
  eq(
    await mod.mergeShipmentBySession(db, {
      sessionId: "in_test_renewal_01",
      status: "shipped",
      trackingUrl: "https://tools.usps.com/go/in01",
      shippedAt: "2027-01-02"
    }),
    false,
    "mergeShipmentBySession spends no write when repeating identical in_ values"
  );
  eq(
    await mod.mergeShipmentBySession(db, {
      sessionId: "cs_test_zero_merge_01",
      status: "ready_for_pickup",
      trackingUrl: null,
      shippedAt: "2027-01-02"
    }),
    true,
    "mergeShipmentBySession persists status and shipped_at for cs_ no-PI rows"
  );
  for (const blockedStatus of ["refunded", "disputed", "disputed_lost"]) {
    const blockedId = `in_test_${blockedStatus}_01`;
    await mod.recordOrderRow(db, {
      sessionId: blockedId,
      email: `${blockedStatus}@example.com`,
      paymentIntent: null,
      amountTotal: 1800,
      status: blockedStatus,
      delivery: "ship",
      items: []
    });
    eq(
      await mod.mergeShipmentBySession(db, {
        sessionId: blockedId,
        status: "shipped",
        trackingUrl: "https://tools.usps.com/go/blocked",
        shippedAt: "2027-01-02"
      }),
      false,
      `mergeShipmentBySession leaves ${blockedStatus} in_ row untouched`
    );
    const blockedRow = await db
      .prepare("SELECT status, tracking_url, shipped_at FROM orders WHERE session_id = ?")
      .bind(blockedId)
      .first();
    eq(blockedRow.status, blockedStatus, `${blockedStatus} row keeps its status`);
    eq(blockedRow.tracking_url, null, `${blockedStatus} row keeps null tracking_url`);
  }
  eq(
    await mod.mergeShipmentBySession(db, {
      sessionId: "cs_test_one",
      status: "delivered",
      shippedAt: "2027-01-02"
    }),
    false,
    "mergeShipmentBySession refuses rows with a non-null payment_intent"
  );
  eq(
    await mod.mergeShipmentBySession(db, {
      sessionId: "pi_not_a_session",
      status: "shipped",
      shippedAt: "2027-01-02"
    }),
    false,
    "mergeShipmentBySession rejects non-cs_/in_ prefixes"
  );

  eq(await mod.emailForHash(db, hash), null, "emailForHash has nothing without an order signal");
  const retention = await import("../workers/state/retention.js");
  await retention.recordOrder(db, { orderId: "cs_test_one", email: "buyer@example.com" }, 1);
  eq(await mod.emailForHash(db, hash), "buyer@example.com", "and reads it back from order_signals");
}

/* ==========================================================================
   3. The checkout writes per-line metadata; the webhook persists the order
   ========================================================================== */

async function testCheckoutAndWebhook() {
  console.log("\n3. Checkout metadata and webhook persistence");
  const worker = (await import("../workers/checkout.js")).default;
  const { listOrders } = await import("../workers/state/orders.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const env = await makeEnv();
  const db = env.STATE_DB;

  await withMocks(async (calls) => {
    const res = await worker.fetch(
      post("/api/checkout", {
        items: [
          { id: "sleep-salve", qty: 2 },
          { id: "tank-top", qty: 1, variant: "M" }
        ]
      }),
      env,
      noCtx
    );
    eq(res.status, 200, "the checkout creates a session");
    const params = calls.sessionBodies[0];
    eq(
      params.get("line_items[0][price_data][product_data][metadata][yl_product_id]"),
      "sleep-salve",
      "each Stripe line carries the catalog id"
    );
    eq(
      params.get("line_items[0][price_data][product_data][metadata][yl_kind]"),
      "product",
      "and its kind"
    );
    eq(
      params.get("line_items[0][price_data][product_data][metadata][yl_variant]"),
      null,
      "a line without an option carries no variant key"
    );
    eq(
      params.get("line_items[1][price_data][product_data][metadata][yl_variant]"),
      "M",
      "a line with an option carries the label the Worker matched, not the client string"
    );
  });

  const items = [
    stripeLine("sleep-salve", "Sleep Salve", 1800, 2),
    stripeLine("tank-top", "Y'all Tank Top (M)", 2800, 1, { yl_variant: "M" })
  ];
  await withMocks(
    async (calls) => {
      const res = await worker.fetch(
        webhookRequest(completedEvent("evt_o1", "cs_test_persist", "Hooked@Example.com")),
        env,
        noCtx
      );
      eq(res.status, 200, "the webhook accepts a completed session");
      assert(
        calls.lineItemUrls.some((u) => u.includes("expand%5B%5D=data.price.product")),
        "the line-items read expands price.product so the yl_* metadata comes back"
      );
      eq(calls.lineItemUrls.length, 1, "and reads the lines ONCE per session (memoised)");
    },
    { lineItems: items }
  );

  const hash = await hashEmail("hooked@example.com");
  const orders = await listOrders(db, hash);
  eq(orders.length, 1, "one orders row was written");
  eq(orders[0].sessionId, "cs_test_persist", "for the session");
  eq(orders[0].amountTotalCents, 5100, "with the settled total");
  eq(orders[0].placedAt, 1_757_400_000, "and Stripe's created time");
  eq(
    orders[0].items.map((l) => [l.productId, l.variant, l.quantity, l.unitCents]),
    [
      ["sleep-salve", "", 2, 1800],
      ["tank-top", "M", 1, 2800]
    ],
    "with every line's id, option, quantity and unit price"
  );
  const raw = await db.prepare("SELECT * FROM orders WHERE session_id = 'cs_test_persist'").first();
  eq(raw.payment_intent, "pi_cs_test_persist", "and the PaymentIntent, for the ship notice");
  eq(raw.email_hash, hash, "keyed by the hash of the normalised address");

  await withMocks(
    async () => {
      const again = await worker.fetch(
        webhookRequest(completedEvent("evt_o2", "cs_test_persist", "hooked@example.com")),
        env,
        noCtx
      );
      eq(again.status, 200, "a redelivery is accepted");
    },
    { lineItems: items }
  );
  eq(
    (await db.prepare("SELECT COUNT(*) AS n FROM orders").first()).n,
    1,
    "and writes no second row"
  );

  await withMocks(async () => {
    await worker.fetch(
      webhookRequest(
        completedEvent("evt_o3", "cs_test_unpaid", "hooked@example.com", {
          payment_status: "unpaid"
        })
      ),
      env,
      noCtx
    );
  });
  eq(
    (await db.prepare("SELECT COUNT(*) AS n FROM orders").first()).n,
    1,
    "an unpaid completion writes nothing -- the history holds paid orders only"
  );

  // Red team: Stripe unreachable while the webhook reads the lines. The row
  // is written without them AND the event fails, so Stripe redelivers; the
  // redelivery fills the lines in. Before, the row froze at "[]" for good.
  await withMocks(
    async () => {
      const res = await worker.fetch(
        webhookRequest(completedEvent("evt_o4", "cs_test_blip", "blip@example.com")),
        env,
        noCtx
      );
      eq(res.status, 500, "line items unreadable (Stripe 503): the event is NOT acknowledged");
    },
    { lineItemsDown: true }
  );
  const blip = await db.prepare("SELECT * FROM orders WHERE session_id = 'cs_test_blip'").first();
  assert(blip, "...but the order row exists already");
  eq(blip.line_items_json, "[]", "...with no lines yet");
  await withMocks(
    async () => {
      const res = await worker.fetch(
        webhookRequest(completedEvent("evt_o4", "cs_test_blip", "blip@example.com")),
        env,
        noCtx
      );
      eq(res.status, 200, "the redelivery is acknowledged");
    },
    { lineItems: items }
  );
  const healed = await db
    .prepare("SELECT line_items_json FROM orders WHERE session_id = 'cs_test_blip'")
    .first();
  eq(JSON.parse(healed.line_items_json).length, items.length, "...and fills the lines in");
  // Stripe ANSWERING that there is nothing to read (a 4xx) is not transient:
  // failing the event would fail it identically for three days of retries.
  await withMocks(
    async () => {
      const res = await worker.fetch(
        webhookRequest(completedEvent("evt_o5", "cs_test_gone", "gone@example.com")),
        env,
        noCtx
      );
      eq(res.status, 200, "line items answered 404: the event IS acknowledged");
    },
    { lineItemsGone: true }
  );
  eq(
    (
      await db
        .prepare("SELECT line_items_json FROM orders WHERE session_id = 'cs_test_gone'")
        .first()
    ).line_items_json,
    "[]",
    "...with the row written and no lines"
  );

  // A full refund reaches the page as "Refunded"; a partial one changes nothing.
  const refundEvent = (id, extra) => ({
    id,
    type: "charge.refunded",
    data: {
      object: {
        id: "ch_blip",
        amount: 5100,
        payment_intent: "pi_cs_test_blip",
        ...extra
      }
    }
  });
  const stripeSession = {
    session: {
      id: "cs_test_blip",
      metadata: {},
      customer_details: { email: "blip@example.com" }
    }
  };
  await withMocks(async () => {
    const res = await worker.fetch(
      webhookRequest(refundEvent("evt_r1", { amount_refunded: 500, refunded: false })),
      env,
      noCtx
    );
    eq(res.status, 200, "a partial refund is acknowledged");
  }, stripeSession);
  eq(
    (await db.prepare("SELECT status FROM orders WHERE session_id = 'cs_test_blip'").first())
      .status,
    "processing",
    "...and leaves the status alone"
  );
  await withMocks(async () => {
    const res = await worker.fetch(
      webhookRequest(refundEvent("evt_r2", { amount_refunded: 5100, refunded: true })),
      env,
      noCtx
    );
    eq(res.status, 200, "a full refund is acknowledged");
  }, stripeSession);
  eq(
    (await db.prepare("SELECT status FROM orders WHERE session_id = 'cs_test_blip'").first())
      .status,
    "refunded",
    "...and the order reads Refunded on the customer's page"
  );

  // --- the ship-notice sweep folds status + tracking in --------------------
  const ship = await import("../workers/routes/ship-notice.js");
  await withMocks(
    async () => {
      const out = await ship.emailShipNotice(
        {
          id: "pi_cs_test_persist",
          metadata: {
            fulfillment_status: "shipped",
            tracking_url: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400"
          }
        },
        env,
        noCtx
      );
      assert(out && out.emailed, "the notice went out");
    },
    { session: { id: "cs_test_persist", customer_details: { email: "hooked@example.com" } } }
  );
  let merged = (await listOrders(db, hash))[0];
  eq(merged.status, "shipped", "the order now reads shipped");
  eq(
    merged.trackingUrl,
    "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400",
    "with the tracking link"
  );
  await withMocks(
    async () => {
      const out = await ship.emailShipNotice(
        {
          id: "pi_cs_test_persist",
          metadata: {
            fulfillment_status: "delivered",
            tracking_url: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9401"
          }
        },
        env,
        noCtx
      );
      eq(out.kind, "delivered-notice", "advancing shipped -> delivered sends DELIVERED_NOTICE");
      const repeat = await ship.emailShipNotice(
        {
          id: "pi_cs_test_persist",
          metadata: {
            fulfillment_status: "delivered",
            tracking_url: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9401"
          }
        },
        env,
        noCtx
      );
      eq(repeat.skipped, "already-sent", "a repeat delivered pass sends no second notice");
    },
    { session: { id: "cs_test_persist", customer_details: { email: "hooked@example.com" } } }
  );
  merged = (await listOrders(db, hash))[0];
  eq(merged.status, "delivered", "but still merges the corrected status");
  eq(merged.trackingUrl.endsWith("9401"), true, "and the corrected link");
  await withMocks(
    async () => {
      await ship.emailShipNotice(
        {
          id: "pi_cs_test_persist",
          metadata: { fulfillment_status: "shipped", tracking_url: "javascript:alert(1)" }
        },
        env,
        noCtx
      );
    },
    { session: { id: "cs_test_persist", customer_details: { email: "hooked@example.com" } } }
  );
  merged = (await listOrders(db, hash))[0];
  eq(merged.trackingUrl, null, "a javascript: tracking link is stored as no link at all");
}

/* ==========================================================================
   4. POST /api/orders/request-link
   ========================================================================== */

async function testRequestLink() {
  console.log("\n4. POST /api/orders/request-link");
  const worker = (await import("../workers/checkout.js")).default;
  const routes = await import("../workers/routes/orders.js");
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { suppressEmail } = await import("../workers/state/retention.js");
  const { verifyToken } = await import("../workers/state/magic-link.js");
  const env = await makeEnv();
  const db = env.STATE_DB;
  await recordOrderRow(db, {
    sessionId: "cs_test_known",
    email: "known@example.com",
    amountTotal: 1800,
    items: []
  });
  await recordOrderRow(db, {
    sessionId: "cs_test_quiet",
    email: "quiet@example.com",
    amountTotal: 1800,
    items: []
  });
  await suppressEmail(db, "quiet@example.com", "bounce");
  await recordOrderRow(db, {
    sessionId: "cs_test_unsub",
    email: "unsub@example.com",
    amountTotal: 1800,
    items: []
  });
  await suppressEmail(db, "unsub@example.com", "unsubscribe");

  const bad = await worker.fetch(post("/api/orders/request-link", { email: "nope" }), env, noCtx);
  eq(bad.status, 400, "an unusable address is a 400");

  const bodies = {};
  await withMocks(async (calls) => {
    const ctx = collectingCtx();
    const res = await worker.fetch(
      post("/api/orders/request-link", { email: "Known@Example.com" }),
      env,
      ctx
    );
    await ctx.settle();
    eq(res.status, 200, "a known address gets a 200");
    eq(res.headers.get("Cache-Control"), "no-store", "that is never cached");
    bodies.known = await res.json();
    eq(bodies.known.message, routes.NEUTRAL_MESSAGE, "with the neutral message");
    eq(calls.resend.length, 1, "and ONE email went out");
    const msg = calls.resend[0].message;
    eq(msg.to, "known@example.com", "to the normalised address");
    assert(/orders/i.test(msg.subject), "about their orders");
    const m = /orders\.html\?token=([^"\s<]+)/.exec(msg.text);
    assert(m !== null, "the plain-text part carries the orders.html?token= link");
    assert(msg.html.includes(m[1]), "and the HTML part carries the same token");
    const token = decodeURIComponent(m[1]);
    assert(!token.includes("@") && !/known/i.test(token), "the link holds no address");
    const check = await verifyToken(SIGNING_SECRET, token, {
      purpose: routes.ORDERS_TOKEN_PURPOSE
    });
    eq(check.valid, true, "the token verifies for the orders purpose");
    assert(
      check.expiresAt - Math.floor(Date.now() / 1000) <= routes.ORDERS_TOKEN_TTL_SECONDS,
      "and expires within 24 hours"
    );
    assert(
      check.expiresAt - Math.floor(Date.now() / 1000) > routes.ORDERS_TOKEN_TTL_SECONDS - 120,
      "not sooner"
    );
    assert(
      !/unsubscribe/i.test(msg.html) && !/unsubscribe/i.test(msg.text),
      "it is transactional: no unsubscribe footer"
    );
    assert(calls.resend[0].headers["Idempotency-Key"], "the send carries a Resend idempotency key");
  });

  await withMocks(async (calls) => {
    const ctx = collectingCtx();
    const res = await worker.fetch(
      post("/api/orders/request-link", { email: "stranger@example.com" }),
      env,
      ctx
    );
    await ctx.settle();
    eq(res.status, 200, "an UNKNOWN address gets a 200 too");
    bodies.unknown = await res.json();
    eq(calls.resend.length, 0, "and no email");
  });
  eq(bodies.unknown, bodies.known, "THE TWO BODIES ARE IDENTICAL -- nothing distinguishes them");

  await withMocks(async (calls) => {
    const ctx = collectingCtx();
    const res = await worker.fetch(
      post("/api/orders/request-link", { email: "quiet@example.com" }),
      env,
      ctx
    );
    await ctx.settle();
    eq(res.status, 200, "a BOUNCED address gets the same 200");
    eq(await res.json(), bodies.known, "the same body");
    eq(calls.resend.length, 0, "and no email -- nobody is there to read it");
  });

  await withMocks(async (calls) => {
    const ctx = collectingCtx();
    const res = await worker.fetch(
      post("/api/orders/request-link", { email: "unsub@example.com" }),
      env,
      ctx
    );
    await ctx.settle();
    eq(res.status, 200, "an UNSUBSCRIBED address gets the same 200");
    eq(
      calls.resend.length,
      1,
      "and the link still goes out: it is transactional and was asked for a moment ago"
    );
  });

  // Red team: a third limiter, per address per day. 3 per 10 minutes alone
  // let callers rotating their own addresses send one inbox 432 links a day.
  eq(routes.ORDERS_LINK_DAILY_LIMIT, { limit: 10, period: 86400 }, "10 links per address per day");
  assert(
    [...env.RATE_LIMIT_COUNTER._instances.keys()].some((k) =>
      k.startsWith("86400:10:orders-auth:d:")
    ),
    "the shared daily per-address counter was consulted for the requests above"
  );

  await withMocks(
    async (calls) => {
      const ctx = collectingCtx();
      const res = await worker.fetch(
        post("/api/orders/request-link", { email: "known@example.com" }),
        env,
        ctx
      );
      await ctx.settle();
      eq(res.status, 200, "a refused send is still a 200");
      eq(await res.json(), bodies.known, "with the same body");
      eq(calls.resend.length, 1, "(Resend was asked)");
    },
    { resendFails: true }
  );

  // --- rate limits -------------------------------------------------------
  const ip = "203.0.113.77";
  await withFrozenNow(Date.now(), () =>
    withMocks(async (calls) => {
      const seen = [];
      for (let i = 0; i < 4; i++) {
        const ctx = collectingCtx();
        const res = await worker.fetch(
          post(
            "/api/orders/request-link",
            { email: `fresh${i}@example.com` },
            { "X-Forwarded-For": ip }
          ),
          env,
          ctx
        );
        await ctx.settle();
        seen.push(res.status);
      }
      eq(seen, [200, 200, 200, 429], "3 per client per window; the 4th from one client is a 429");
      eq(calls.resend.length, 0, "(none of those addresses had orders)");
    })
  );
  await withMocks(async (calls) => {
    const seen = [];
    for (let i = 0; i < 4; i++) {
      const ctx = collectingCtx();
      const res = await worker.fetch(
        post("/api/orders/request-link", { email: "Hammered@Example.com" }),
        env,
        ctx
      );
      await ctx.settle();
      seen.push(res.status);
    }
    eq(
      seen,
      [200, 200, 200, 200],
      "per-ADDRESS cap returns neutral 200 (suppressing email without confirming or locking out the address)"
    );
    eq(calls.resend.length, 0, "and still nothing sent for an unknown address");
  });

  // --- the switch and the bindings ---------------------------------------
  await withMocks(
    async () => {
      const res = await worker.fetch(
        post("/api/orders/request-link", { email: "known@example.com" }),
        env,
        noCtx
      );
      eq(res.status, 404, "with enableOrderHistory off in /admin the route answers 404");
    },
    { content: { site: { enableOrderHistory: false } } }
  );
  const noDb = await worker.fetch(
    post("/api/orders/request-link", { email: "known@example.com" }),
    { ...env, STATE_DB: undefined },
    noCtx
  );
  eq(noDb.status, 503, "without STATE_DB it answers 503 rather than pretending");
  const noSecret = await worker.fetch(
    post("/api/orders/request-link", { email: "known@example.com" }),
    { ...env, MAGIC_LINK_SECRET: undefined },
    noCtx
  );
  eq(noSecret.status, 503, "and without MAGIC_LINK_SECRET too");
}

/* ==========================================================================
   5. GET /api/orders?token=
   ========================================================================== */

async function testList() {
  console.log("\n5. GET /api/orders");
  const worker = (await import("../workers/checkout.js")).default;
  const routes = await import("../workers/routes/orders.js");
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { sealSubject, signToken } = await import("../workers/state/magic-link.js");
  const { hashEmail, recordOrder } = await import("../workers/state/retention.js");
  const { credit } = await import("../workers/state/loyalty.js");
  const env = await makeEnv();
  const db = env.STATE_DB;

  const alice = await hashEmail("alice@example.com");
  const bob = await hashEmail("bob@example.com");
  await recordOrderRow(db, {
    sessionId: "cs_test_alice_1",
    email: "alice@example.com",
    paymentIntent: "pi_a1",
    created: 1000,
    amountTotal: 3600,
    items: [
      { name: "Sleep Salve", quantity: 2, unitCents: 1800, productId: "sleep-salve" },
      {
        name: "Gift Card ($25)",
        quantity: 1,
        unitCents: 2500,
        productId: "gift-card",
        kind: "gift-card"
      }
    ]
  });
  await recordOrderRow(db, {
    sessionId: "cs_test_alice_2",
    email: "alice@example.com",
    created: 2000,
    amountTotal: 2800,
    items: [
      {
        name: "Y'all Tank Top (M)",
        quantity: 1,
        unitCents: 2800,
        productId: "tank-top",
        variant: "M"
      }
    ],
    trackingUrl: "https://tools.usps.com/go/x",
    status: "shipped"
  });
  await recordOrderRow(db, {
    sessionId: "cs_test_bob_1",
    email: "bob@example.com",
    created: 3000,
    amountTotal: 999,
    items: [{ name: "Bob's thing", quantity: 1, unitCents: 999, productId: "sleep-salve" }]
  });
  await recordOrder(db, { orderId: "cs_test_alice_1", email: "alice@example.com" }, 1000);
  await credit(db, { email: "alice@example.com", points: 40, orderId: "cs_test_alice_1" });

  // Minted the way the route mints: the hash is sealed before it becomes the
  // subject (magic-link.js sealSubject), so the link never carries it bare.
  const mint = async (subject, extra = {}) =>
    signToken(SIGNING_SECRET, {
      subject: await sealSubject(SIGNING_SECRET, subject),
      purpose: routes.ORDERS_TOKEN_PURPOSE,
      ttlSeconds: routes.ORDERS_TOKEN_TTL_SECONDS,
      ...extra
    });

  const aliceToken = (await mint(alice)).token;
  let data;
  await withMocks(async () => {
    const res = await worker.fetch(
      get(`/api/orders?token=${encodeURIComponent(aliceToken)}`),
      env,
      noCtx
    );
    eq(res.status, 200, "a fresh token opens the list");
    eq(res.headers.get("Cache-Control"), "no-store", "Cache-Control: no-store");
    data = await res.json();
  });
  eq(
    Object.keys(data).sort(),
    [
      "changeRequests",
      "claimToken",
      "claimTokenExpiresAt",
      "claims",
      "emailPreferences",
      "giftCardDeliveries",
      "hasMore",
      "loyalty",
      "nextOffset",
      "orders",
      "receivedGiftCards",
      "referral",
      "restockSignups",
      "sessionToken",
      "statusCounts",
      "totalAllCount",
      "totalCount"
    ],
    "the body holds orders, pagination/filter metadata, loyalty, referral, emailPreferences, restockSignups, claims, changeRequests, giftCardDeliveries, claimToken, claimTokenExpiresAt, and sessionToken"
  );
  assert(
    typeof data.sessionToken === "string" && data.sessionToken.startsWith("v1."),
    "magic-link exchange returns a signed sessionToken"
  );
  assert(
    typeof data.claimToken === "string" && data.claimToken.startsWith("v1."),
    "magic-link exchange returns a signed in-memory claimToken"
  );
  eq(
    data.orders.map((o) => o.sessionId),
    ["cs_test_alice_2", "cs_test_alice_1"],
    "ALICE'S orders, newest first -- and none of Bob's"
  );
  const text = JSON.stringify(data);
  const nonTokenText = JSON.stringify({ ...data, sessionToken: undefined, claimToken: undefined });
  assert(!text.includes("@"), "NO ADDRESS ANYWHERE IN THE ANSWER");
  assert(!nonTokenText.includes("Bob"), "and nothing of another customer's");
  eq(
    Object.keys(data.orders[0]).sort(),
    [
      "allowedChangeActions",
      "amountDiscountCents",
      "amountShippingCents",
      "amountSubtotalCents",
      "amountTaxCents",
      "amountTotalCents",
      "changeRequestEligible",
      "changeRequests",
      "claims",
      "currency",
      "delivery",
      "discountCode",
      "giftCardAppliedCents",
      "giftCardDeliveries",
      "hidePrices",
      "isGiftOrder",
      "items",
      "orderNote",
      "pickupMarket",
      "placedAt",
      "reviewedProductIds",
      "sessionId",
      "shippedAt",
      "status",
      "trackingUrl"
    ],
    "each order: date, items, total, currency, status, tracking, shippedAt, delivery, reference, claims, changeRequests, giftCardDeliveries, allowedChangeActions, changeRequestEligible, itemized totals, orderNote, reviewedProductIds"
  );
  eq(
    data.orders[0].reviewedProductIds,
    [],
    "orders without review markers return empty reviewedProductIds"
  );
  // Record a review marker in order_signals for orders[0] and confirm GET /api/orders surfaces it
  const { shortOrderRef } = await import("../workers/state/orders.js");
  const firstRef = shortOrderRef(data.orders[0].sessionId);
  await db
    .prepare(
      "INSERT OR IGNORE INTO order_signals (order_id, email, email_hash, product_ids, categories, placed_at) VALUES (?, '', ?, ?, ?, 0)"
    )
    .bind(`review:${firstRef}:sleep-salve`, `review:${alice}`, "sleep-salve", firstRef)
    .run();
  await withMocks(async () => {
    const revRes = await worker.fetch(
      get("/api/orders", { Authorization: `Bearer ${data.sessionToken}` }),
      env,
      noCtx
    );
    eq(
      revRes.status,
      200,
      "GET /api/orders with sessionToken succeeds after recording review marker"
    );
    const revData = await revRes.json();
    eq(
      revData.orders[0].reviewedProductIds,
      ["sleep-salve"],
      "GET /api/orders returns reviewedProductIds from order_signals for the matching order"
    );
    eq(
      revData.orders[1].reviewedProductIds,
      [],
      "other orders do not inherit reviewedProductIds from another order ref"
    );
  });
  eq(
    Object.keys(data.orders[0].items[0]).sort(),
    ["kind", "name", "productId", "quantity", "reorderable", "unitCents", "variant"],
    "each line: name, quantity, unit price, id, option, kind, reorderable"
  );
  eq(data.orders[0].trackingUrl, "https://tools.usps.com/go/x", "the tracking link comes through");
  eq(data.orders[0].status, "shipped", "with its status");
  eq(data.orders[1].items[1].reorderable, false, "a gift-card line is not reorderable");
  eq(data.orders[1].items[0].reorderable, true, "a product line is");
  eq(data.loyalty.balance, 40, "the points balance is included when the switch is on");
  eq(data.loyalty.pointsToReward, 60, "with the distance to the next reward");

  await withMocks(async () => {
    const res = await worker.fetch(
      get(`/api/orders?token=${encodeURIComponent(aliceToken)}`),
      env,
      noCtx
    );
    eq(res.status, 403, "THE SAME TOKEN A SECOND TIME IS REFUSED -- it was burned");
    const posted = await worker.fetch(
      post(`/api/orders?token=${encodeURIComponent((await mint(alice)).token)}`, {}),
      env,
      noCtx
    );
    eq(posted.status, 405, "POST /api/orders is not a second door to the same handler");
  });
  const burned = await db.prepare("SELECT COUNT(*) AS n FROM burned_tokens").first();
  eq(burned.n, 1, "one burned_tokens row records the use");

  // --- tab-scoped Bearer sessionToken: replayable, read-only, purpose-bound ---
  const { verifyToken } = await import("../workers/state/magic-link.js");
  const sessionCheck = await verifyToken(SIGNING_SECRET, data.sessionToken, {
    purpose: routes.ORDERS_SESSION_PURPOSE
  });
  eq(sessionCheck.valid, true, "sessionToken verifies for purpose orders-session");
  assert(
    sessionCheck.expiresAt - Math.floor(Date.now() / 1000) <= routes.ORDERS_SESSION_TTL_SECONDS &&
      sessionCheck.expiresAt - Math.floor(Date.now() / 1000) >
        routes.ORDERS_SESSION_TTL_SECONDS - 60,
    "sessionToken expires in 30 minutes"
  );

  // --- 40-order pagination, status filter, LIKE-escaped search, & 400 validation ---
  const { queryOrders } = await import("../workers/state/orders.js");
  const pagedEnv = await makeEnv();
  const pagedDb = pagedEnv.STATE_DB;
  const pagedEmail = "paged@example.com";
  const pagedHash = await hashEmail(pagedEmail);
  const statuses = ["processing", "shipped", "delivered", "cancelled", "refunded"];
  for (let i = 0; i < 40; i++) {
    const suffix = i === 0 ? "OLDREF99" : String(i).padStart(8, "0");
    await recordOrderRow(pagedDb, {
      sessionId: `cs_test_pg_${suffix}`,
      email: pagedEmail,
      created: 10000 + i * 100,
      amountTotal: 1800,
      status: statuses[i % statuses.length],
      items: [
        {
          name: i === 0 ? "Special %_Salve" : `Salve #${i}`,
          quantity: 1,
          unitCents: 1800,
          productId: i === 0 ? "miracle-balm" : "sleep-salve"
        }
      ]
    });
  }
  const pg1 = await queryOrders(pagedDb, pagedHash, { limit: 20, offset: 0 });
  eq(pg1.orders.length, 20, "page 1 returns 20 orders");
  eq(pg1.totalCount, 40, "totalCount reports all 40 orders");
  eq(pg1.hasMore, true, "page 1 hasMore is true");
  eq(pg1.nextOffset, 20, "page 1 nextOffset is 20");
  eq(pg1.statusCounts.all, 40, "statusCounts.all equals 40");
  eq(pg1.statusCounts.cancelled, 16, "cancelled bucket groups cancelled + refunded");

  const pg2 = await queryOrders(pagedDb, pagedHash, { limit: 20, offset: 20 });
  eq(pg2.orders.length, 20, "page 2 returns remaining 20 orders");
  eq(pg2.hasMore, false, "page 2 hasMore is false");
  eq(pg2.nextOffset, null, "page 2 nextOffset is null");

  const byRef = await queryOrders(pagedDb, pagedHash, { q: "#OLDREF99" });
  eq(byRef.totalCount, 1, "short ref search finds order older than newest 25");
  eq(byRef.orders[0].sessionId, "cs_test_pg_OLDREF99", "matched exact old sessionId");

  const byWildcard = await queryOrders(pagedDb, pagedHash, { q: "%_" });
  eq(byWildcard.totalCount, 1, "LIKE wildcards % and _ are escaped literally");

  const byDelivered = await queryOrders(pagedDb, pagedHash, { status: "delivered" });
  eq(byDelivered.totalCount, 8, "status=delivered returns exact bucket count");

  const pagedSession = (
    await signToken(SIGNING_SECRET, {
      subject: await sealSubject(SIGNING_SECRET, pagedHash),
      purpose: routes.ORDERS_SESSION_PURPOSE,
      ttlSeconds: routes.ORDERS_SESSION_TTL_SECONDS
    })
  ).token;
  await withMocks(async () => {
    const badSt = await worker.fetch(
      get("/api/orders?status=bogus", { Authorization: `Bearer ${pagedSession}` }),
      pagedEnv,
      noCtx
    );
    eq(badSt.status, 400, "invalid status returns 400");
    const badLim = await worker.fetch(
      get("/api/orders?limit=0", { Authorization: `Bearer ${pagedSession}` }),
      pagedEnv,
      noCtx
    );
    eq(badLim.status, 400, "limit=0 returns 400");
    const badOff = await worker.fetch(
      get("/api/orders?offset=-1", { Authorization: `Bearer ${pagedSession}` }),
      pagedEnv,
      noCtx
    );
    eq(badOff.status, 400, "negative offset returns 400");
    const magicToken = (await mint(pagedHash)).token;
    const badMagic = await worker.fetch(
      get(`/api/orders?token=${encodeURIComponent(magicToken)}&status=nope`),
      pagedEnv,
      noCtx
    );
    eq(badMagic.status, 400, "invalid params reject before magic-link burn");
    const retryMagic = await worker.fetch(
      get(`/api/orders?token=${encodeURIComponent(magicToken)}&limit=10`),
      pagedEnv,
      noCtx
    );
    eq(retryMagic.status, 200, "magic link remained unburned after 400 and opens cleanly");
    const incRes = await worker.fetch(
      get("/api/orders?offset=20&ordersOnly=1", { Authorization: `Bearer ${pagedSession}` }),
      pagedEnv,
      noCtx
    );
    const incData = await incRes.json();
    eq(incData.orders.length, 20, "ordersOnly=1 returns next 20 orders");
    eq(incData.loyalty, null, "ordersOnly=1 skips loyalty snapshot on incremental calls");
  });
  await withMocks(async () => {
    const firstBearer = await worker.fetch(
      get("/api/orders", { Authorization: `Bearer ${data.sessionToken}` }),
      env,
      noCtx
    );
    eq(firstBearer.status, 200, "Authorization: Bearer <sessionToken> opens the list");
    eq(firstBearer.headers.get("Cache-Control"), "no-store", "Bearer response is no-store");
    const firstBody = await firstBearer.json();
    eq(
      Object.keys(firstBody).sort(),
      [
        "changeRequests",
        "claimToken",
        "claimTokenExpiresAt",
        "claims",
        "emailPreferences",
        "giftCardDeliveries",
        "hasMore",
        "loyalty",
        "nextOffset",
        "orders",
        "receivedGiftCards",
        "referral",
        "restockSignups",
        "statusCounts",
        "totalAllCount",
        "totalCount"
      ],
      "Bearer replay returns orders, pagination/filter metadata, loyalty, referral, emailPreferences, restockSignups, claims, changeRequests, giftCardDeliveries, and a fresh in-memory claimToken without re-minting a sliding sessionToken"
    );
    eq(
      firstBody.orders.map((o) => o.sessionId),
      ["cs_test_alice_2", "cs_test_alice_1"],
      "Bearer replay returns Alice's orders"
    );

    const secondBearer = await worker.fetch(
      get("/api/orders", { Authorization: `Bearer ${data.sessionToken}` }),
      env,
      noCtx
    );
    eq(
      secondBearer.status,
      200,
      "the same Bearer sessionToken works across refreshes (not burned)"
    );

    // Cross-purpose rejection: orders-session cannot be used in ?token=,
    // and an orders magic-link token cannot be used in Authorization: Bearer.
    const sessionAsQuery = await worker.fetch(
      get(`/api/orders?token=${encodeURIComponent(data.sessionToken)}`),
      env,
      noCtx
    );
    eq(sessionAsQuery.status, 403, "an orders-session token is rejected in ?token=");

    const freshMagic = (await mint(alice)).token;
    const magicAsBearer = await worker.fetch(
      get("/api/orders", { Authorization: `Bearer ${freshMagic}` }),
      env,
      noCtx
    );
    eq(
      magicAsBearer.status,
      403,
      "an orders magic-link token is rejected in Authorization: Bearer"
    );

    const pointsAsBearer = await worker.fetch(
      get("/api/orders", {
        Authorization: `Bearer ${
          (await signToken(SIGNING_SECRET, { email: "alice@example.com", purpose: "points" })).token
        }`
      }),
      env,
      noCtx
    );
    eq(pointsAsBearer.status, 403, "a points token is rejected in Authorization: Bearer");

    const expiredSession = (
      await signToken(SIGNING_SECRET, {
        subject: await sealSubject(SIGNING_SECRET, alice),
        purpose: routes.ORDERS_SESSION_PURPOSE,
        ttlSeconds: routes.ORDERS_SESSION_TTL_SECONDS,
        now: Date.now() - 31 * 60 * 1000
      })
    ).token;
    const expiredBearer = await worker.fetch(
      get("/api/orders", { Authorization: `Bearer ${expiredSession}` }),
      env,
      noCtx
    );
    eq(expiredBearer.status, 403, "an expired orders-session token is rejected with 403");
  });
  eq(
    (await db.prepare("SELECT COUNT(*) AS n FROM burned_tokens").first()).n,
    1,
    "Bearer replays and cross-purpose rejections burn no additional tokens"
  );

  // --- loyalty off, or no address on file --------------------------------
  await withMocks(
    async () => {
      const res = await worker.fetch(
        get(`/api/orders?token=${encodeURIComponent((await mint(alice)).token)}`),
        env,
        noCtx
      );
      eq((await res.json()).loyalty, null, "with enableLoyaltyPoints off the balance is omitted");
    },
    { content: { site: { enableLoyaltyPoints: false } } }
  );
  await withMocks(async () => {
    const res = await worker.fetch(
      get(`/api/orders?token=${encodeURIComponent((await mint(bob)).token)}`),
      env,
      noCtx
    );
    const bobData = await res.json();
    eq(
      bobData.orders.map((o) => o.sessionId),
      ["cs_test_bob_1"],
      "Bob's token lists Bob's order only"
    );
    eq(bobData.loyalty, null, "and no balance when no address is on file for the hash");
  });

  // --- every refusal is the same 403 ---------------------------------------
  const refusals = {};
  const tokenA = (await mint(alice)).token;
  const [h, p, s] = tokenA.split(".");
  const tampered = `${h}.${p}.${s.slice(0, -2)}${s.slice(-2) === "AA" ? "BB" : "AA"}`;
  const pointsToken = (
    await signToken(SIGNING_SECRET, { email: "alice@example.com", purpose: "points" })
  ).token;
  const emailOrdersToken = (
    await signToken(SIGNING_SECRET, {
      email: "alice@example.com",
      purpose: routes.ORDERS_TOKEN_PURPOSE
    })
  ).token;
  const expired = (await mint(alice, { now: Date.now() - 2 * 86400 * 1000 })).token;
  const otherSecret = (
    await signToken("a-completely-different-secret", {
      subject: alice,
      purpose: routes.ORDERS_TOKEN_PURPOSE
    })
  ).token;
  await withMocks(async () => {
    for (const [label, token] of [
      ["missing", ""],
      ["garbage", "v1.abc.def"],
      ["tampered", tampered],
      ["points-purpose", pointsToken],
      ["email-bearing orders token", emailOrdersToken],
      ["expired", expired],
      ["other secret", otherSecret]
    ]) {
      const res = await worker.fetch(
        get(`/api/orders?token=${encodeURIComponent(token)}`),
        env,
        noCtx
      );
      refusals[label] = { status: res.status, body: await res.json() };
    }
  });
  for (const label of Object.keys(refusals)) {
    eq(refusals[label].status, 403, `a ${label} token is a 403`);
  }
  eq(
    new Set(Object.values(refusals).map((r) => JSON.stringify(r.body))).size,
    1,
    "and every refusal carries the SAME body -- nothing says which check failed"
  );
  eq(
    (await db.prepare("SELECT COUNT(*) AS n FROM burned_tokens").first()).n,
    3,
    "refused tokens burn nothing (only the three that opened a list did)"
  );

  // --- rate limit, switch, bindings ---------------------------------------
  await withFrozenNow(Date.now(), () =>
    withMocks(async () => {
      const ip = "203.0.113.99";
      const statuses = [];
      for (let i = 0; i < routes.ORDERS_LIST_RATE_LIMIT.limit + 1; i++) {
        const res = await worker.fetch(
          get("/api/orders?token=v1.x.y", { "X-Forwarded-For": ip }),
          env,
          noCtx
        );
        statuses.push(res.status);
      }
      eq(statuses[statuses.length - 1], 429, "the list endpoint is rate-limited per client");
      eq(statuses[0], 403, "(before that, the bad token was a 403)");
    })
  );
  await withMocks(
    async () => {
      const res = await worker.fetch(
        get(`/api/orders?token=${encodeURIComponent((await mint(alice)).token)}`),
        env,
        noCtx
      );
      eq(res.status, 404, "with enableOrderHistory off the list answers 404");
    },
    { content: { site: { enableOrderHistory: false } } }
  );
  const noDb = await worker.fetch(
    get("/api/orders?token=x"),
    { ...env, STATE_DB: undefined },
    noCtx
  );
  eq(noDb.status, 503, "without STATE_DB it answers 503");
  const preflight = await worker.fetch(
    new Request(`${SITE}/api/orders`, { method: "OPTIONS", headers: { Origin: SITE } }),
    env,
    noCtx
  );
  eq(preflight.status, 204, "OPTIONS preflight is answered like every other route");
}

/* ==========================================================================
   5b. POST /api/order-status: claim token, D1 enrichment, and claims
   ========================================================================== */

async function testOrderStatusClaimTokenAndEnrichment() {
  console.log(
    "\n5b. POST /api/order-status (claim token, D1 item enrichment, claims, changeRequests)"
  );
  const worker = (await import("../workers/checkout.js")).default;
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { recordClaim } = await import("../workers/state/claims.js");
  const { hashEmail } = await import("../workers/state/retention.js");

  const env = await makeEnv();
  const email = "singlelookup@example.com";
  const emailHash = await hashEmail(email);
  const sessionId = "cs_test_status_enriched1";
  const processingSessionId = "cs_test_status_processing1";
  const trackedProcessingSessionId = "cs_test_status_tracked1";
  const noD1SessionId = "cs_test_status_nod1only1";

  await recordOrderRow(env.STATE_DB, {
    sessionId,
    email,
    paymentIntent: "pi_status_enriched1",
    created: Date.now() - 2 * 86400_000,
    amountTotal: 4300,
    currency: "usd",
    status: "shipped",
    items: [
      {
        name: "Sleep Salve",
        quantity: 1,
        unitCents: 1800,
        productId: "sleep-salve",
        variant: "2 oz tin",
        kind: "product"
      },
      {
        name: "Digital Gift Card ($25.00)",
        quantity: 1,
        unitCents: 2500,
        productId: "gift-card",
        variant: "$25",
        kind: "gift-card"
      }
    ]
  });

  await recordOrderRow(env.STATE_DB, {
    sessionId: processingSessionId,
    email,
    paymentIntent: "pi_status_processing1",
    created: Date.now() - 3600_000,
    amountTotal: 4800,
    currency: "usd",
    status: "processing",
    trackingUrl: null,
    items: [
      {
        name: "Backroad Recovery Epsom Salt Soak",
        quantity: 2,
        unitCents: 2400,
        productId: "backroad-recovery-soak",
        variant: "",
        kind: "product"
      }
    ]
  });

  await recordOrderRow(env.STATE_DB, {
    sessionId: trackedProcessingSessionId,
    email,
    paymentIntent: "pi_status_tracked1",
    created: Date.now() - 3600_000,
    amountTotal: 2400,
    currency: "usd",
    status: "processing",
    trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=94001234",
    items: [
      {
        name: "Backroad Recovery Epsom Salt Soak",
        quantity: 1,
        unitCents: 2400,
        productId: "backroad-recovery-soak",
        variant: "",
        kind: "product"
      }
    ]
  });

  await recordClaim(env.STATE_DB, {
    id: "YL-RC-1111-2222",
    sessionId,
    emailHash,
    claimType: "damaged",
    resolution: "replacement",
    items: [{ name: "Sleep Salve", quantity: 1 }],
    notes: "Lid dented",
    photoCount: 1,
    status: "submitted"
  });

  const makeStripeSession = (id, { fulfillmentStatus = "shipped", trackingUrl = null } = {}) => ({
    id,
    status: "complete",
    payment_status: "paid",
    amount_total: 4300,
    currency: "usd",
    created: Math.floor((Date.now() - 2 * 86400_000) / 1000),
    customer_details: { email },
    collected_information: {
      shipping_details: {
        address: { city: "Landrum", state: "SC", country: "US" }
      }
    },
    line_items: {
      data: [
        { description: "Sleep Salve", quantity: 1 },
        { description: "Digital Gift Card ($25.00)", quantity: 1 }
      ]
    },
    payment_intent: {
      id: `pi_${id}`,
      metadata: {
        fulfillment_status: fulfillmentStatus,
        ...(trackingUrl ? { tracking_url: trackingUrl } : {})
      }
    }
  });

  const originalFetch = global.fetch;
  const resendCalls = [];
  global.fetch = async (url, opts) => {
    const u = String(url);
    const jsonRes = (data, status = 200) => ({
      ok: status < 400,
      status,
      clone: () => ({ body: null }),
      json: async () => data,
      text: async () => JSON.stringify(data)
    });
    if (u.includes(`/checkout/sessions/${sessionId}`)) {
      return jsonRes(makeStripeSession(sessionId, { fulfillmentStatus: "shipped" }));
    }
    if (u.includes(`/checkout/sessions/${processingSessionId}`)) {
      return jsonRes(makeStripeSession(processingSessionId, { fulfillmentStatus: "processing" }));
    }
    if (u.includes(`/checkout/sessions/${trackedProcessingSessionId}`)) {
      return jsonRes(
        makeStripeSession(trackedProcessingSessionId, { fulfillmentStatus: "processing" })
      );
    }
    if (u.includes(`/checkout/sessions/${noD1SessionId}`)) {
      return jsonRes(makeStripeSession(noD1SessionId, { fulfillmentStatus: "processing" }));
    }
    if (u.includes("api.resend.com")) {
      resendCalls.push(JSON.parse((opts && opts.body) || "{}"));
      return jsonRes({ id: "email_claim_1" });
    }
    if (u.includes("content.json")) {
      return jsonRes({ site: { enableOrderHistory: true } });
    }
    return jsonRes({}, 404);
  };

  try {
    // 1. Shipped D1 row: mints claimToken, enriches items, returns existing claims, changeRequestEligible: false
    const res = await worker.fetch(post("/api/order-status", { sessionId, email }), env, {});
    eq(res.status, 200, "order-status returns 200 for verified order with D1 row");
    const data = await res.json();
    eq(data.found, true, "found: true");
    assert(
      typeof data.claimToken === "string" && data.claimToken.length > 20,
      "order-status mints a non-empty claimToken when D1 row exists"
    );
    assert(
      typeof data.claimTokenExpiresAt === "number" &&
        data.claimTokenExpiresAt > Math.floor(Date.now() / 1000),
      "order-status returns a future claimTokenExpiresAt timestamp"
    );
    eq(data.claims.length, 1, "order-status returns existing claims for the order");
    eq(data.claims[0].id, "YL-RC-1111-2222", "returned claim id matches recorded claim");
    eq(data.changeRequests, [], "shipped order with no change requests returns empty array");
    eq(data.allowedChangeActions, [], "shipped order has empty allowedChangeActions");
    eq(data.changeRequestEligible, false, "shipped order is not eligible for change request");
    eq(data.items[0].productId, "sleep-salve", "first item enriched with productId");
    eq(data.items[0].variant, "2 oz tin", "first item enriched with variant");
    eq(data.items[0].kind, "product", "first item enriched with kind");
    eq(data.items[0].unitCents, 1800, "first item enriched with unitCents");
    eq(data.items[0].reorderable, true, "product line is marked reorderable");
    eq(data.items[1].productId, "gift-card", "gift card enriched with productId");
    eq(data.items[1].kind, "gift-card", "gift card enriched with kind");
    eq(data.items[1].reorderable, false, "gift card line is marked non-reorderable");

    // 1b. Processing D1 row without trackingUrl: changeRequestEligible: true, submits change request, reloads with metadata only
    const procRes = await worker.fetch(
      post("/api/order-status", { sessionId: processingSessionId, email }),
      env,
      {}
    );
    eq(procRes.status, 200, "order-status returns 200 for processing order");
    const procData = await procRes.json();
    eq(procData.status, "complete", "Stripe checkout session status remains complete");
    eq(
      procData.allowedChangeActions,
      ["cancel_order", "edit_address"],
      "processing ship order without tracking returns both change actions"
    );
    eq(
      procData.changeRequestEligible,
      true,
      "processing D1 order without trackingUrl is eligible for change request"
    );
    eq(procData.changeRequests, [], "processing order starts with empty changeRequests");

    const changeRes = await worker.fetch(
      new Request(`${SITE}/api/orders/change-request`, {
        method: "POST",
        headers: {
          Origin: SITE,
          Authorization: `Bearer ${procData.claimToken}`,
          "Content-Type": "application/json",
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify({
          session_id: processingSessionId,
          request_type: "edit_address",
          shipping_address: {
            name: "Jamie Buyer",
            line1: "456 Trade St",
            city: "Landrum",
            state: "SC",
            postal_code: "29356"
          },
          notes: "Apt 2B"
        })
      }),
      env,
      {}
    );
    eq(
      changeRes.status,
      201,
      "POST /api/orders/change-request accepts the claimToken from /api/order-status"
    );
    const changeData = await changeRes.json();
    assert(
      typeof changeData.reference === "string" && changeData.reference.startsWith("YL-CR-"),
      "change-request submission returned a YL-CR- reference"
    );

    const procReloadRes = await worker.fetch(
      post("/api/order-status", { sessionId: processingSessionId, email }),
      env,
      {}
    );
    eq(procReloadRes.status, 200, "order-status reload returns 200");
    const procReloadData = await procReloadRes.json();
    eq(
      procReloadData.allowedChangeActions,
      [],
      "order with active changeRequest returns empty allowedChangeActions"
    );
    eq(
      procReloadData.changeRequestEligible,
      false,
      "order with active changeRequest returns changeRequestEligible: false"
    );
    eq(
      procReloadData.changeRequests.length,
      1,
      "reloaded order-status includes active changeRequest"
    );
    eq(procReloadData.changeRequests[0].id, changeData.reference, "changeRequest id matches");
    eq(
      procReloadData.changeRequests[0].requestType,
      "edit_address",
      "changeRequest requestType matches"
    );
    eq(procReloadData.changeRequests[0].status, "pending", "changeRequest status is pending");
    const serializedReload = JSON.stringify(procReloadData);
    assert(
      !serializedReload.includes("456 Trade St") &&
        !serializedReload.includes("Jamie Buyer") &&
        !serializedReload.includes(email) &&
        !serializedReload.includes("Apt 2B"),
      "order-status response never leaks street address, name, email, or notes"
    );

    // 1c. Processing D1 row WITH trackingUrl is not eligible
    const trackedRes = await worker.fetch(
      post("/api/order-status", { sessionId: trackedProcessingSessionId, email }),
      env,
      {}
    );
    eq(trackedRes.status, 200, "order-status returns 200 for tracked processing order");
    const trackedData = await trackedRes.json();
    eq(trackedData.allowedChangeActions, [], "tracked order has empty allowedChangeActions");
    eq(
      trackedData.changeRequestEligible,
      false,
      "order with D1 trackingUrl is not eligible for change request"
    );

    // 1d. Pickup, unsent digital, and sent-gift-card digital capability checks
    {
      const { recordGiftCardDelivery } = await import("../workers/state/gift-card-deliveries.js");
      const pickupSid = "cs_test_status_pickup1";
      const unsentDigSid = "cs_test_status_digunsent1";
      const sentDigSid = "cs_test_status_digsent1";
      for (const [sid, delivery] of [
        [pickupSid, "pickup"],
        [unsentDigSid, "digital"],
        [sentDigSid, "digital"]
      ]) {
        await recordOrderRow(env.STATE_DB, {
          sessionId: sid,
          email,
          paymentIntent: `pi_${sid}`,
          created: Date.now() - 3600_000,
          amountTotal: 2500,
          currency: "usd",
          status: "processing",
          delivery,
          items: [
            { name: "Digital Gift Card ($25.00)", quantity: 1, unitCents: 2500, kind: "gift-card" }
          ]
        });
      }
      await recordGiftCardDelivery(env.STATE_DB, {
        sessionId: unsentDigSid,
        unitKey: "1-1",
        buyerEmailHash: emailHash,
        amountCents: 2500,
        recipientEmail: "future@example.com",
        status: "scheduled",
        deliverAt: Date.now() + 86400_000
      });
      await recordGiftCardDelivery(env.STATE_DB, {
        sessionId: sentDigSid,
        unitKey: "1-1",
        buyerEmailHash: emailHash,
        amountCents: 2500,
        recipientEmail: "done@example.com",
        status: "sent",
        sentAt: Date.now() - 1000
      });
      await recordGiftCardDelivery(env.STATE_DB, {
        sessionId: sentDigSid,
        unitKey: "1-2",
        buyerEmailHash: emailHash,
        amountCents: 2500,
        recipientEmail: "later@example.com",
        status: "scheduled",
        deliverAt: Date.now() + 86400_000
      });

      const prevFetch = global.fetch;
      global.fetch = async (url, opts) => {
        const u = String(url);
        const makeRes = (payload) => ({
          ok: true,
          status: 200,
          clone: () => ({ body: null }),
          json: async () => payload,
          text: async () => JSON.stringify(payload)
        });
        if (u.includes(`/checkout/sessions/${pickupSid}`)) {
          return makeRes({
            ...makeStripeSession(pickupSid, { fulfillmentStatus: "processing" }),
            collected_information: null,
            metadata: { pickup_market: "Landrum Farmers Market" }
          });
        }
        if (u.includes(`/checkout/sessions/${unsentDigSid}`)) {
          return makeRes({
            ...makeStripeSession(unsentDigSid, { fulfillmentStatus: "processing" }),
            collected_information: null,
            metadata: {}
          });
        }
        if (u.includes(`/checkout/sessions/${sentDigSid}`)) {
          return makeRes({
            ...makeStripeSession(sentDigSid, { fulfillmentStatus: "processing" }),
            collected_information: null,
            metadata: {}
          });
        }
        return prevFetch(url, opts);
      };
      try {
        const pickupRes = await worker.fetch(
          post("/api/order-status", { sessionId: pickupSid, email }),
          env,
          {}
        );
        const pickupData = await pickupRes.json();
        eq(
          pickupData.allowedChangeActions,
          ["reschedule_pickup", "convert_to_shipping", "cancel_order"],
          "order-status pickup order returns pickup change actions"
        );
        eq(pickupData.changeRequestEligible, true, "order-status pickup order is eligible");

        const unsentRes = await worker.fetch(
          post("/api/order-status", { sessionId: unsentDigSid, email }),
          env,
          {}
        );
        const unsentData = await unsentRes.json();
        eq(
          unsentData.allowedChangeActions,
          ["cancel_order"],
          "order-status unsent digital order returns allowedChangeActions: ['cancel_order']"
        );
        eq(unsentData.changeRequestEligible, true, "order-status unsent digital order is eligible");

        const sentRes = await worker.fetch(
          post("/api/order-status", { sessionId: sentDigSid, email }),
          env,
          {}
        );
        const sentData = await sentRes.json();
        eq(
          sentData.allowedChangeActions,
          [],
          "order-status digital order with sent gift card returns allowedChangeActions: []"
        );
        eq(
          sentData.changeRequestEligible,
          false,
          "order-status digital order with sent gift card returns changeRequestEligible: false"
        );
      } finally {
        global.fetch = prevFetch;
      }
    }

    // 2. End-to-end acceptance by POST /api/orders/claims
    const fd = new FormData();
    fd.append("session_id", sessionId);
    fd.append("claim_type", "exchange");
    fd.append("resolution", "exchange");
    fd.append("items", JSON.stringify([{ name: "Sleep Salve", quantity: 1 }]));
    fd.append("notes", "Would like a different scent");
    const claimRes = await worker.fetch(
      new Request(`${SITE}/api/orders/claims`, {
        method: "POST",
        headers: {
          Origin: SITE,
          Authorization: `Bearer ${data.claimToken}`,
          "X-Forwarded-For": freshIp()
        },
        body: fd
      }),
      env,
      {}
    );
    eq(
      claimRes.status,
      200,
      "POST /api/orders/claims accepts the claimToken from /api/order-status"
    );
    const claimData = await claimRes.json();
    eq(claimData.ok, true, "claim submission succeeded");
    assert(
      typeof claimData.reference === "string" && claimData.reference.startsWith("YL-RC-"),
      "claim submission returned a YL-RC- reference"
    );

    // 3. Missing-D1 fallback (webhook has not yet persisted the order)
    const noD1Res = await worker.fetch(
      post("/api/order-status", { sessionId: noD1SessionId, email }),
      env,
      {}
    );
    eq(noD1Res.status, 200, "order-status still returns 200 when D1 row is absent");
    const noD1Data = await noD1Res.json();
    eq(noD1Data.claimToken, null, "missing D1 row yields claimToken: null");
    eq(noD1Data.claimTokenExpiresAt, null, "missing D1 row yields claimTokenExpiresAt: null");
    eq(noD1Data.claims, [], "missing D1 row yields empty claims array");
    eq(noD1Data.changeRequests, [], "missing D1 row yields empty changeRequests array");
    eq(noD1Data.changeRequestEligible, false, "missing D1 row yields changeRequestEligible: false");
    eq(
      noD1Data.items,
      [
        { name: "Sleep Salve", quantity: 1 },
        { name: "Digital Gift Card ($25.00)", quantity: 1 }
      ],
      "missing D1 row preserves base Stripe items"
    );

    // 4. Missing signingSecret / STATE_DB fallback
    const noSecretEnv = { ...env, MAGIC_LINK_SECRET: "" };
    const noSecretRes = await worker.fetch(
      post("/api/order-status", { sessionId, email }),
      noSecretEnv,
      {}
    );
    eq(noSecretRes.status, 200, "order-status still returns 200 when signingSecret is missing");
    const noSecretData = await noSecretRes.json();
    eq(noSecretData.claimToken, null, "missing signingSecret yields claimToken: null");
    eq(noSecretData.claims, [], "missing signingSecret yields empty claims array");
    eq(noSecretData.changeRequests, [], "missing signingSecret yields empty changeRequests array");
    eq(
      noSecretData.changeRequestEligible,
      false,
      "missing signingSecret yields changeRequestEligible: false"
    );
  } finally {
    global.fetch = originalFetch;
  }
}

/* ==========================================================================
   5c. Express Checkout PaymentIntent (pi_...) post-purchase lookup & ship-notice
   ========================================================================== */

async function testExpressPaymentIntentPostPurchase() {
  console.log("\n5c. Express Checkout pi_... order-status lookup & ship-notice");
  const worker = (await import("../workers/checkout.js")).default;
  const ship = await import("../workers/routes/ship-notice.js");
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { recordOrder } = await import("../workers/state/retention.js");
  const { scheduleOrderSequence } = await import("../workers/routes/retention-emails.js");
  const { orderEmailSent, SHIP_NOTICE, PICKUP_READY } =
    await import("../workers/state/order-emails.js");
  const env = await makeEnv();
  const db = env.STATE_DB;

  const piId = "pi_test_express99887766";
  const nonExpressPiId = "pi_test_nonexpress112233";
  const email = "expressbuyer@example.com";

  await recordOrderRow(db, {
    sessionId: piId,
    paymentIntent: piId,
    email,
    created: 1_756_000_000_000,
    amountTotal: 3400,
    status: "processing",
    items: [
      {
        name: "Sleep Salve",
        quantity: 2,
        unitCents: 1700,
        productId: "sleep-salve",
        variant: "2 oz",
        kind: "product"
      }
    ]
  });

  const expressPi = {
    id: piId,
    status: "succeeded",
    amount: 3400,
    amount_received: 3400,
    currency: "usd",
    created: 1_756_000_000,
    receipt_email: "ExpressBuyer@Example.com",
    customer: "cus_secret_123",
    shipping: {
      name: "Express Buyer",
      phone: "8645550199",
      address: {
        line1: "99 Secret Trail",
        city: "Landrum",
        state: "SC",
        postal_code: "29356",
        country: "US"
      }
    },
    metadata: {
      yl_checkout_flow: "express",
      yl_has_physical: "true",
      yl_items: JSON.stringify([{ id: "sleep-salve", n: "Sleep Salve", q: 2, a: 1700 }]),
      fulfillment_status: "shipped",
      tracking_url: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400EXPRESS",
      shipped_at: "2026-09-12",
      gift_card_redeemed_code: "YALL-SECRET-CODE"
    },
    latest_charge: {
      id: "ch_test_express",
      refunded: false,
      amount_refunded: 500,
      disputed: true,
      billing_details: { email: "billing-fallback@example.com", name: "Express Buyer" }
    }
  };

  const nonExpressPi = {
    id: nonExpressPiId,
    status: "succeeded",
    amount: 2000,
    amount_received: 2000,
    currency: "usd",
    created: 1_756_000_000,
    receipt_email: email,
    metadata: {}
  };

  const fetchedUrls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    fetchedUrls.push(u);
    if (u.includes(`/payment_intents/${piId}`)) {
      return { ok: true, status: 200, json: async () => expressPi };
    }
    if (u.includes(`/payment_intents/${nonExpressPiId}`)) {
      return { ok: true, status: 200, json: async () => nonExpressPi };
    }
    if (u.includes("/payment_intents/pi_test_unknown00000")) {
      return { ok: false, status: 404, json: async () => ({ error: {} }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  try {
    // 1. Direct pi_... lookup
    const res = await worker.fetch(post("/api/order-status", { sessionId: piId, email }), env, {});
    eq(res.status, 200, "POST /api/order-status returns 200 for Express Checkout pi_...");
    const data = await res.json();
    eq(data.found, true, "Express pi_... lookup found === true");
    eq(data.sessionId, piId, "returns pi_... as sessionId");
    eq(data.status, "complete", "succeeded PaymentIntent maps to status complete");
    eq(data.paymentStatus, "paid", "succeeded PaymentIntent maps to paymentStatus paid");
    eq(data.amountTotalCents, 3400, "maps amountTotalCents");
    eq(data.shipping, { city: "Landrum", state: "SC" }, "maps city and state from pi.shipping");
    eq(data.fulfillment.status, "shipped", "maps fulfillment.status from pi.metadata");
    eq(
      data.fulfillment.trackingUrl,
      "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400EXPRESS",
      "maps safe trackingUrl from pi.metadata"
    );
    eq(data.fulfillment.shippedAt, "2026-09-12", "maps shippedAt from pi.metadata");
    eq(data.refund, "partial", "maps partial refund from pi.latest_charge");
    eq(data.disputed, true, "maps disputed state from pi.latest_charge");
    eq(data.delivery, "ship", "maps physical express order delivery to ship");
    eq(data.items[0].name, "Sleep Salve", "hydrates item name");
    eq(data.items[0].productId, "sleep-salve", "merges D1 productId");
    eq(data.items[0].reorderable, true, "merges D1 reorderable flag");
    assert(typeof data.claimToken === "string" && data.claimToken.length > 0, "issues claimToken");
    assert(
      fetchedUrls.some((u) => u.includes(`/payment_intents/${piId}?expand[]=latest_charge`)),
      "fetched /v1/payment_intents/{id}?expand[]=latest_charge"
    );
    const serialized = JSON.stringify(data);
    assert(!serialized.includes("99 Secret Trail"), "never leaks raw street address");
    assert(!serialized.includes("29356"), "never leaks postal code");
    assert(!serialized.includes("8645550199"), "never leaks phone number");
    assert(!serialized.includes("cus_secret_123"), "never leaks customer ID");
    assert(!serialized.includes("YALL-SECRET-CODE"), "never leaks gift-card code");

    // 2. Short #XXXXXXXX ref resolving to D1 pi_... row (suffix of pi_test_express99887766 is 99887766)
    const shortRes = await worker.fetch(
      post("/api/order-status", { sessionId: "#99887766", email }),
      env,
      {}
    );
    eq(shortRes.status, 200, "8-char #XXXXXXXX short ref resolves to Express pi_... order");
    const shortData = await shortRes.json();
    eq(shortData.sessionId, piId, "short ref returns full pi_... id");

    // 3. Billing-details email fallback when receipt_email differs
    const billingRes = await worker.fetch(
      post("/api/order-status", { sessionId: piId, email: "BILLING-FALLBACK@example.com" }),
      env,
      {}
    );
    eq(billingRes.status, 200, "matches latest_charge.billing_details.email case-insensitively");

    // 4. Anti-enumeration: unknown pi_..., non-express pi_..., and wrong email return byte-identical 404
    const [unknownRes, nonExpressRes, wrongEmailRes] = await Promise.all([
      worker.fetch(
        post("/api/order-status", { sessionId: "pi_test_unknown00000", email }),
        env,
        {}
      ),
      worker.fetch(post("/api/order-status", { sessionId: nonExpressPiId, email }), env, {}),
      worker.fetch(
        post("/api/order-status", { sessionId: piId, email: "stranger@example.com" }),
        env,
        {}
      )
    ]);
    eq(unknownRes.status, 404, "unknown pi_... returns 404");
    eq(nonExpressRes.status, 404, "non-express pi_... returns 404");
    eq(wrongEmailRes.status, 404, "wrong email for pi_... returns 404");
    const [unknownTxt, nonExpressTxt, wrongEmailTxt] = await Promise.all([
      unknownRes.text(),
      nonExpressRes.text(),
      wrongEmailRes.text()
    ]);
    eq(nonExpressTxt, unknownTxt, "non-express 404 is byte-identical to unknown pi_... 404");
    eq(wrongEmailTxt, unknownTxt, "wrong-email 404 is byte-identical to unknown pi_... 404");
    eq(JSON.parse(unknownTxt), { found: false, error: "not_found" }, "404 body is not_found");
  } finally {
    global.fetch = originalFetch;
  }

  // 5. emailShipNotice for Express Checkout pi_... (with retention re-anchoring & D1 email fallback)
  const placedAt = 1_756_000_000_000;
  const shippedAt = placedAt + 5 * 86400 * 1000;
  await recordOrder(
    db,
    { orderId: piId, email, productIds: "sleep-salve", categories: "salves" },
    placedAt
  );
  await scheduleOrderSequence(
    db,
    {
      order_id: piId,
      email,
      placed_at: placedAt,
      product_ids: "sleep-salve",
      categories: "salves"
    },
    placedAt
  );
  const beforeQueue = await db
    .prepare("SELECT id, send_after FROM email_queue WHERE id LIKE ? ORDER BY id")
    .bind(`%:${piId}`)
    .all();
  assert(beforeQueue.results.length >= 2, "express order starts with retention emails queued");

  const shipSent = [];
  let stripeSessionLookups = 0;
  let stripeSessionGetLookups = 0;
  let stripeInvoiceGetLookups = 0;
  const stripeSessionsById = new Map();
  const stripeInvoicesById = new Map();
  const origFetch2 = global.fetch;
  global.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes("/checkout/sessions?payment_intent=")) {
      stripeSessionLookups++;
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const sessionMatch = u.match(/\/checkout\/sessions\/([^/?]+)/);
    if (sessionMatch) {
      stripeSessionGetLookups++;
      const sid = decodeURIComponent(sessionMatch[1]);
      if (stripeSessionsById.has(sid)) {
        const handler = stripeSessionsById.get(sid);
        return typeof handler === "function" ? handler() : handler;
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
    const invoiceMatch = u.match(/\/invoices\/([^/?]+)/);
    if (invoiceMatch) {
      stripeInvoiceGetLookups++;
      const invId = decodeURIComponent(invoiceMatch[1]);
      if (stripeInvoicesById.has(invId)) {
        const handler = stripeInvoicesById.get(invId);
        return typeof handler === "function" ? handler() : handler;
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
    if (u.includes("api.resend.com")) {
      shipSent.push({ body: JSON.parse(init.body), headers: init.headers });
      return { ok: true, status: 200, json: async () => ({ id: "email_ship_pi" }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  try {
    // 5a. Express Checkout PI with no receipt_email/latest_charge resolves email from D1 orders + order_signals
    const out = await ship.emailShipNotice(
      {
        id: piId,
        metadata: {
          yl_checkout_flow: "express",
          fulfillment_status: "shipped",
          tracking_url: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400EXP"
        }
      },
      env,
      noCtx,
      shippedAt
    );
    eq(out.emailed, email, "emailShipNotice resolves express buyer email from D1 when bare");
    eq(out.order, piId, "uses pi_... as order reference");
    eq(out.recorded, true, "records SHIP_NOTICE in order_emails");
    assert(
      out.reanchored && out.reanchored.usageGuide === true && out.reanchored.reviewRequest === true,
      "re-anchors retention sequence"
    );
    assert(await orderEmailSent(db, SHIP_NOTICE, piId), "order_emails recorded against pi_...");
    eq(shipSent.length, 1, "sent exactly one shipping email");
    assert(
      shipSent[0].body.html.includes(`order-status.html?session_id=${encodeURIComponent(piId)}`),
      "shipping email links to order-status.html?session_id=pi_..."
    );
    assert(
      shipSent[0].body.html.includes("9400EXP"),
      "shipping email includes the tracking button link"
    );

    const afterQueue = await db
      .prepare("SELECT id, send_after FROM email_queue WHERE id LIKE ? ORDER BY id")
      .bind(`%:${piId}`)
      .all();
    const beforeMap = Object.fromEntries(beforeQueue.results.map((r) => [r.id, r.send_after]));
    const afterMap = Object.fromEntries(afterQueue.results.map((r) => [r.id, r.send_after]));
    assert(
      afterMap[`usage-guide:${piId}`] > beforeMap[`usage-guide:${piId}`],
      "reanchorOrderSequence pushed usage-guide send_after forward for pi_..."
    );

    // 5b. Already-notified express PI returns already-sent with ZERO Stripe calls
    const lookupsBefore = stripeSessionLookups;
    const second = await ship.emailShipNotice(
      {
        id: piId,
        metadata: { yl_checkout_flow: "express", fulfillment_status: "shipped" }
      },
      env,
      noCtx,
      shippedAt + 3600000
    );
    eq(second.skipped, "already-sent", "already-notified express PI is skipped");
    eq(stripeSessionLookups, lookupsBefore, "already-notified express PI spends 0 Stripe calls");

    // 5c. Express Checkout PI with receipt_email or expanded latest_charge.billing_details.email
    const outCharge = await ship.emailShipNotice(
      {
        id: "pi_test_express_charge_email",
        metadata: { yl_checkout_flow: "express", fulfillment_status: "shipped" },
        latest_charge: { billing_details: { email: "chargebuyer@example.com" } }
      },
      env,
      noCtx,
      shippedAt
    );
    eq(
      outCharge.emailed,
      "chargebuyer@example.com",
      "emailShipNotice resolves express buyer email from expanded latest_charge"
    );

    // 5d. Non-express bare PaymentIntent still skips with no-session
    const nonExpressSkip = await ship.emailShipNotice(
      {
        id: "pi_test_dashboard_charge",
        receipt_email: "someone@example.com",
        metadata: { fulfillment_status: "shipped" }
      },
      env,
      noCtx,
      shippedAt
    );
    eq(nonExpressSkip.skipped, "no-session", "non-express bare PI still skips with no-session");

    // 5e. $0 gift-card order via emailSessionFulfillmentNotice (keyed by session_id)
    const zeroSessionId = "cs_test_zero_gc_notice";
    await recordOrderRow(db, {
      sessionId: zeroSessionId,
      email: "giftbuyer@example.com",
      paymentIntent: null,
      amountTotal: 0,
      delivery: "ship",
      items: [
        {
          name: "Sleep Salve",
          quantity: 1,
          unitCents: 1800,
          productId: "sleep-salve",
          kind: "product"
        }
      ]
    });
    await recordOrder(
      db,
      {
        orderId: zeroSessionId,
        email: "giftbuyer@example.com",
        productIds: "sleep-salve",
        categories: "salves"
      },
      placedAt
    );
    const zeroShip = await ship.emailSessionFulfillmentNotice(
      {
        sessionId: zeroSessionId,
        status: "shipped",
        trackingUrl: "https://tools.usps.com/go/gc99"
      },
      env,
      noCtx,
      shippedAt
    );
    eq(
      zeroShip.emailed,
      "giftbuyer@example.com",
      "$0 order resolves email from D1 and sends SHIP_NOTICE"
    );
    eq(zeroShip.kind, "ship-notice", "$0 order records SHIP_NOTICE");
    assert(
      await orderEmailSent(db, SHIP_NOTICE, zeroSessionId),
      "$0 order idempotency is keyed on session_id"
    );
    const zeroShipRepeat = await ship.emailSessionFulfillmentNotice(
      { sessionId: zeroSessionId, status: "shipped" },
      env,
      noCtx,
      shippedAt + 1000
    );
    eq(zeroShipRepeat.skipped, "already-sent", "$0 order skips duplicate SHIP_NOTICE");

    const zeroDeliv = await ship.emailSessionFulfillmentNotice(
      { sessionId: zeroSessionId, status: "delivered" },
      env,
      noCtx,
      shippedAt + 2000
    );
    eq(zeroDeliv.kind, "delivered-notice", "$0 order sends DELIVERED_NOTICE after SHIP_NOTICE");

    // 5e-pickup: $0 pickup order reads pickupMarket from D1 even when Stripe is unset or errors
    const d1Market = "Landrum Farmers Market — June 12, 2027";
    const zeroPickupNoKeyId = "cs_test_zero_pickup_d1_nokey";
    await recordOrderRow(db, {
      sessionId: zeroPickupNoKeyId,
      email: "pickupgc1@example.com",
      paymentIntent: null,
      amountTotal: 0,
      delivery: "pickup",
      pickupMarket: d1Market,
      items: [
        {
          name: "Sleep Salve",
          quantity: 1,
          unitCents: 1800,
          productId: "sleep-salve",
          kind: "product"
        }
      ]
    });
    await recordOrder(
      db,
      {
        orderId: zeroPickupNoKeyId,
        email: "pickupgc1@example.com",
        productIds: "sleep-salve",
        categories: "salves"
      },
      placedAt
    );
    const getLookupsBeforeNoKey = stripeSessionGetLookups;
    const sentBeforeNoKey = shipSent.length;
    const envWithoutStripe = { ...env, STRIPE_SECRET_KEY: "" };
    const zeroPickupNoKey = await ship.emailSessionFulfillmentNotice(
      { sessionId: zeroPickupNoKeyId, status: "ready_for_pickup" },
      envWithoutStripe,
      noCtx,
      shippedAt + 3000
    );
    eq(
      zeroPickupNoKey.emailed,
      "pickupgc1@example.com",
      "$0 pickup order resolves email from D1 when STRIPE_SECRET_KEY is unset"
    );
    eq(zeroPickupNoKey.kind, PICKUP_READY, "$0 pickup order sends PICKUP_READY without Stripe key");
    eq(
      stripeSessionGetLookups,
      getLookupsBeforeNoKey,
      "$0 pickup order with D1 pickupMarket makes 0 Stripe calls when key unset"
    );
    assert(
      await orderEmailSent(db, PICKUP_READY, zeroPickupNoKeyId),
      "$0 pickup order records PICKUP_READY keyed on session_id"
    );
    const noKeyMail = shipSent[sentBeforeNoKey].body;
    assert(
      noKeyMail.subject.includes(d1Market) && noKeyMail.text.includes(d1Market),
      "$0 pickup-ready email includes D1 pickupMarket when STRIPE_SECRET_KEY is unset"
    );

    // $0 pickup order with D1 pickupMarket when Stripe is configured but returns 500
    const zeroPickupStripeErrId = "cs_test_zero_pickup_d1_stripe_err";
    await recordOrderRow(db, {
      sessionId: zeroPickupStripeErrId,
      email: "pickupgc2@example.com",
      paymentIntent: null,
      amountTotal: 0,
      delivery: "pickup",
      pickupMarket: d1Market,
      items: [
        {
          name: "Sleep Salve",
          quantity: 1,
          unitCents: 1800,
          productId: "sleep-salve",
          kind: "product"
        }
      ]
    });
    await recordOrder(
      db,
      {
        orderId: zeroPickupStripeErrId,
        email: "pickupgc2@example.com",
        productIds: "sleep-salve",
        categories: "salves"
      },
      placedAt
    );
    stripeSessionsById.set(zeroPickupStripeErrId, () => ({
      ok: false,
      status: 500,
      json: async () => ({ error: { message: "Stripe unavailable" } })
    }));
    const getLookupsBeforeErr = stripeSessionGetLookups;
    const sentBeforeErr = shipSent.length;
    const zeroPickupErr = await ship.emailSessionFulfillmentNotice(
      { sessionId: zeroPickupStripeErrId, status: "ready_for_pickup" },
      env,
      noCtx,
      shippedAt + 4000
    );
    eq(
      zeroPickupErr.kind,
      PICKUP_READY,
      "$0 pickup order with D1 pickupMarket sends PICKUP_READY even when Stripe errors"
    );
    eq(
      stripeSessionGetLookups,
      getLookupsBeforeErr,
      "$0 pickup order with D1 email, delivery, and pickupMarket skips Stripe lookup"
    );
    assert(
      shipSent[sentBeforeErr].body.subject.includes(d1Market) &&
        shipSent[sentBeforeErr].body.html.includes(d1Market),
      "$0 pickup-ready email keeps D1 pickupMarket without needing Stripe"
    );

    // $0 pickup order with D1 pickupMarket but missing D1 email: Stripe supplies email without clearing D1 pickupMarket
    const zeroPickupEmailOnlyStripeId = "cs_test_zero_pickup_d1_market_stripe_email";
    await recordOrderRow(db, {
      sessionId: zeroPickupEmailOnlyStripeId,
      email: "pickupgc-no-signal@example.com",
      paymentIntent: null,
      amountTotal: 0,
      delivery: "pickup",
      pickupMarket: d1Market,
      items: [
        {
          name: "Sleep Salve",
          quantity: 1,
          unitCents: 1800,
          productId: "sleep-salve",
          kind: "product"
        }
      ]
    });
    stripeSessionsById.set(zeroPickupEmailOnlyStripeId, {
      ok: true,
      status: 200,
      json: async () => ({
        id: zeroPickupEmailOnlyStripeId,
        customer_details: { email: "pickupgc-no-signal@example.com" },
        metadata: {}
      })
    });
    const sentBeforeEmailOnly = shipSent.length;
    const zeroPickupEmailOnly = await ship.emailSessionFulfillmentNotice(
      { sessionId: zeroPickupEmailOnlyStripeId, status: "ready_for_pickup" },
      env,
      noCtx,
      shippedAt + 5000
    );
    eq(
      zeroPickupEmailOnly.emailed,
      "pickupgc-no-signal@example.com",
      "Stripe supplies missing buyer email for $0 pickup order"
    );
    assert(
      shipSent[sentBeforeEmailOnly].body.subject.includes(d1Market),
      "empty Stripe metadata does not overwrite D1 pickupMarket"
    );

    // $0 pickup order lacking D1 pickupMarket falls back to Stripe Checkout Session metadata
    const stripeFallbackMarket = "Tryon Autumn Market — Oct 17, 2027";
    const zeroPickupFallbackId = "cs_test_zero_pickup_stripe_fallback";
    await recordOrderRow(db, {
      sessionId: zeroPickupFallbackId,
      email: "pickupgc-fallback@example.com",
      paymentIntent: null,
      amountTotal: 0,
      delivery: "pickup",
      pickupMarket: "",
      items: [
        {
          name: "Sleep Salve",
          quantity: 1,
          unitCents: 1800,
          productId: "sleep-salve",
          kind: "product"
        }
      ]
    });
    await recordOrder(
      db,
      {
        orderId: zeroPickupFallbackId,
        email: "pickupgc-fallback@example.com",
        productIds: "sleep-salve",
        categories: "salves"
      },
      placedAt
    );
    stripeSessionsById.set(zeroPickupFallbackId, {
      ok: true,
      status: 200,
      json: async () => ({
        id: zeroPickupFallbackId,
        customer_details: { email: "pickupgc-fallback@example.com" },
        metadata: { pickup_market: stripeFallbackMarket }
      })
    });
    const getLookupsBeforeFallback = stripeSessionGetLookups;
    const sentBeforeFallback = shipSent.length;
    const zeroPickupFallback = await ship.emailSessionFulfillmentNotice(
      { sessionId: zeroPickupFallbackId, status: "ready_for_pickup" },
      env,
      noCtx,
      shippedAt + 6000
    );
    eq(
      zeroPickupFallback.kind,
      PICKUP_READY,
      "$0 pickup order without D1 pickupMarket sends PICKUP_READY via Stripe fallback"
    );
    eq(
      stripeSessionGetLookups,
      getLookupsBeforeFallback + 1,
      "$0 pickup order without D1 pickupMarket calls Stripe once"
    );
    assert(
      shipSent[sentBeforeFallback].body.subject.includes(stripeFallbackMarket) &&
        shipSent[sentBeforeFallback].body.text.includes(stripeFallbackMarket),
      "$0 pickup-ready email uses Stripe Checkout Session metadata when D1 lacks pickupMarket"
    );

    // 5e-invoice: in_ renewal order lacking D1 email calls Stripe /invoices/ (never /checkout/sessions/)
    const invoiceShipId = "in_test_renewal_ship_fallback";
    await recordOrderRow(db, {
      sessionId: invoiceShipId,
      email: "renewal-ship@example.com",
      paymentIntent: null,
      amountTotal: 2200,
      delivery: "ship",
      items: [
        {
          name: "Sleep Salve",
          quantity: 1,
          unitCents: 2200,
          productId: "sleep-salve",
          kind: "subscription"
        }
      ]
    });
    stripeInvoicesById.set(invoiceShipId, {
      ok: true,
      status: 200,
      json: async () => ({
        id: invoiceShipId,
        customer_email: "renewal-ship@example.com",
        customer_shipping: { address: { city: "Landrum", state: "SC", country: "US" } },
        metadata: {}
      })
    });
    const sessionLookupsBeforeInvShip = stripeSessionGetLookups;
    const invoiceLookupsBeforeInvShip = stripeInvoiceGetLookups;
    const invShipOut = await ship.emailSessionFulfillmentNotice(
      {
        sessionId: invoiceShipId,
        status: "shipped",
        trackingUrl: "https://tools.usps.com/go/inship1"
      },
      env,
      noCtx,
      shippedAt + 7000
    );
    eq(
      invShipOut.emailed,
      "renewal-ship@example.com",
      "in_ order without D1 email resolves customer_email from Stripe /invoices/"
    );
    eq(invShipOut.kind, SHIP_NOTICE, "in_ order sends SHIP_NOTICE");
    eq(
      stripeInvoiceGetLookups,
      invoiceLookupsBeforeInvShip + 1,
      "in_ fallback calls Stripe /invoices/{id} once"
    );
    eq(
      stripeSessionGetLookups,
      sessionLookupsBeforeInvShip,
      "in_ fallback does not call Stripe /checkout/sessions/"
    );

    // in_ pickup order lacking D1 email & pickupMarket resolves both from Stripe /invoices/ metadata
    const invoicePickupId = "in_test_renewal_pickup_fallback";
    const invoicePickupMarket = "Landrum Autumn Market — Nov 6, 2027";
    await recordOrderRow(db, {
      sessionId: invoicePickupId,
      email: "renewal-pickup@example.com",
      paymentIntent: null,
      amountTotal: 2200,
      delivery: null,
      pickupMarket: "",
      items: []
    });
    stripeInvoicesById.set(invoicePickupId, {
      ok: true,
      status: 200,
      json: async () => ({
        id: invoicePickupId,
        customer_email: "renewal-pickup@example.com",
        metadata: { pickup_market: invoicePickupMarket }
      })
    });
    const sessionLookupsBeforeInvPickup = stripeSessionGetLookups;
    const invoiceLookupsBeforeInvPickup = stripeInvoiceGetLookups;
    const sentBeforeInvPickup = shipSent.length;
    const invPickupOut = await ship.emailSessionFulfillmentNotice(
      { sessionId: invoicePickupId, status: "ready_for_pickup" },
      env,
      noCtx,
      shippedAt + 8000
    );
    eq(
      invPickupOut.emailed,
      "renewal-pickup@example.com",
      "in_ pickup order resolves customer_email from Stripe /invoices/"
    );
    eq(invPickupOut.kind, PICKUP_READY, "in_ pickup order sends PICKUP_READY");
    eq(
      stripeInvoiceGetLookups,
      invoiceLookupsBeforeInvPickup + 1,
      "in_ pickup fallback calls Stripe /invoices/{id} once"
    );
    eq(
      stripeSessionGetLookups,
      sessionLookupsBeforeInvPickup,
      "in_ pickup fallback does not call Stripe /checkout/sessions/"
    );
    assert(
      shipSent[sentBeforeInvPickup].body.subject.includes(invoicePickupMarket) &&
        shipSent[sentBeforeInvPickup].body.text.includes(invoicePickupMarket),
      "in_ pickup-ready email uses pickup_market from Stripe /invoices/ metadata"
    );

    // Stripe Dahlia API shape: invoice.parent.subscription_details.metadata.pickup_market takes precedence over legacy
    const dahliaPickupId = "in_test_dahlia_pickup_fallback";
    const dahliaMarket = "Landrum Dahlia Market — Nov 13, 2027";
    await recordOrderRow(db, {
      sessionId: dahliaPickupId,
      email: "dahlia-pickup@example.com",
      paymentIntent: null,
      amountTotal: 2200,
      delivery: null,
      pickupMarket: "",
      items: []
    });
    stripeInvoicesById.set(dahliaPickupId, {
      ok: true,
      status: 200,
      json: async () => ({
        id: dahliaPickupId,
        customer_email: "dahlia-pickup@example.com",
        metadata: {},
        parent: {
          subscription_details: {
            metadata: { pickup_market: dahliaMarket }
          }
        },
        subscription_details: {
          metadata: { pickup_market: "Legacy Ignored Market" }
        }
      })
    });
    const sentBeforeDahlia = shipSent.length;
    const dahliaOut = await ship.emailSessionFulfillmentNotice(
      { sessionId: dahliaPickupId, status: "ready_for_pickup" },
      env,
      noCtx,
      shippedAt + 9000
    );
    eq(dahliaOut.kind, PICKUP_READY, "Dahlia invoice pickup order sends PICKUP_READY");
    assert(
      shipSent[sentBeforeDahlia].body.subject.includes(dahliaMarket) &&
        shipSent[sentBeforeDahlia].body.text.includes(dahliaMarket),
      "in_ pickup-ready email prefers Dahlia invoice.parent.subscription_details.metadata.pickup_market"
    );
  } finally {
    global.fetch = origFetch2;
  }
}

/* ==========================================================================
   6. The docs and the pages keep up
   ========================================================================== */

function testDocsAndPages() {
  console.log("\n6. schema.sql, README, docs, the page and the service worker");
  const schema = fs.readFileSync(path.join(ROOT, "workers", "schema.sql"), "utf8");
  assert(
    /CREATE TABLE IF NOT EXISTS orders\b/.test(schema),
    "schema.sql documents the orders table"
  );
  assert(!/orders\s*\([^)]*\bemail\s+TEXT/s.test(schema), "and it has no email column");

  const readme = fs.readFileSync(path.join(ROOT, "workers", "README.md"), "utf8");
  for (const route of ["/api/orders/request-link", "/api/orders"]) {
    assert(readme.includes(route), `workers/README.md documents ${route}`);
  }
  const stateLayer = fs.readFileSync(path.join(ROOT, "docs", "STATE-LAYER.md"), "utf8");
  assert(
    stateLayer.includes("/api/orders/request-link"),
    "docs/STATE-LAYER.md documents the link route"
  );
  const dev = fs.readFileSync(path.join(ROOT, "docs", "DEVELOPMENT.md"), "utf8");
  assert(dev.includes("/api/orders"), "docs/DEVELOPMENT.md lists the endpoints");
  const analytics = fs.readFileSync(path.join(ROOT, "docs", "ANALYTICS.md"), "utf8");
  assert(
    /orders\.html/.test(analytics),
    "docs/ANALYTICS.md says what the orders page sends (nothing)"
  );
  const editing = fs.readFileSync(path.join(ROOT, "docs", "EDITING-GUIDE.md"), "utf8");
  assert(/Your Orders/.test(editing), "docs/EDITING-GUIDE.md explains the Your Orders page");
  const setup = fs.readFileSync(path.join(ROOT, "docs", "SETUP-GUIDE.md"), "utf8");
  assert(
    /orders/i.test(setup) && /MAGIC_LINK_SECRET/.test(setup),
    "docs/SETUP-GUIDE.md says nothing new is needed"
  );

  const page = fs.readFileSync(path.join(ROOT, "orders.html"), "utf8");
  assert(/<meta name="robots" content="noindex/.test(page), "orders.html is noindexed");
  assert(
    !/<script>[^]*?token[^]*?<\/script>/i.test(
      page.replace(/application\/ld\+json[^]*?<\/script>/, "")
    ),
    "orders.html has no inline script of its own"
  );
  assert(page.includes('src="assets/js/orders.js"'), "and loads the external orders.js");
  for (const marker of [
    "orders.headline",
    "orders.lede",
    "orders.emailLabel",
    "orders.buttonText",
    "orders.confirmation"
  ]) {
    assert(page.includes(`<!--YL:${marker}-->`), `orders.html carries the ${marker} marker`);
  }
  const content = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8"));
  eq(typeof content.site.enableOrderHistory, "boolean", "content.json carries the switch");
  for (const key of ["headline", "lede", "emailLabel", "buttonText", "confirmation"]) {
    assert(
      typeof content.orders[key] === "string" && content.orders[key],
      `content.json orders.${key} is set`
    );
  }
  const cms = fs.readFileSync(path.join(ROOT, "admin/config.yml"), "utf8");
  assert(/name: enableOrderHistory/.test(cms), "admin/config.yml exposes the switch");
  assert(/name: orders\n\s+label: Your Orders page/.test(cms), "and the page wording");
  const sitemap = fs.readFileSync(path.join(ROOT, "sitemap.xml"), "utf8");
  assert(!sitemap.includes("orders.html"), "sitemap.xml does not list the token page");
  const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  const swAssetsMatch = sw.match(/const ASSETS_TO_CACHE = \[([\s\S]*?)\];/);
  assert(swAssetsMatch, "sw.js defines ASSETS_TO_CACHE");
  assert(
    !swAssetsMatch[1].includes("'/orders.html'") &&
      !swAssetsMatch[1].includes("'/assets/js/orders.js'"),
    "sw.js does not precache the no-store orders page or its page-only script"
  );
  const footer = fs.readFileSync(path.join(ROOT, "assets/data/footer.html"), "utf8");
  assert(/href="\/orders\.html"[^>]*orders-history-link/.test(footer), "the footer links the page");
  for (const file of ["thank-you.html"]) {
    const html = fs.readFileSync(path.join(ROOT, file), "utf8");
    assert(
      /href="orders\.html"/.test(html) && /orders-history-link/.test(html),
      `${file} links the page`
    );
  }
  const ordersJs = fs.readFileSync(path.join(ROOT, "assets/js/orders.js"), "utf8");
  assert(!/\.innerHTML\s*=/.test(ordersJs), "orders.js never assigns innerHTML");
  assert(
    !/plausible\(|umami\.track\(|\btrack\(/.test(ordersJs),
    "orders.js sends no analytics event"
  );
  assert(/replaceState/.test(ordersJs), "orders.js scrubs the token from the URL");
  assert(/enableOrderHistory/.test(ordersJs), "orders.js honours the CMS switch");
}

async function testRound3OrderAndHttpGuards() {
  console.log("\n5b. Round 3 order delivery, change-request echo, body cap & unsubscribe Origin");
  const { recordOrderRow, findOrderForEmailHash } = await import("../workers/state/orders.js");
  const {
    recordGiftCardDelivery,
    markGiftCardDeliverySent,
    fulfillDigitalOrderIfAllGiftCardsSent
  } = await import("../workers/state/gift-card-deliveries.js");
  const { hashEmail, unsubscribeToken } = await import("../workers/state/retention.js");
  const { default: worker } = await import("../workers/checkout.js");

  const env = await makeEnv();
  const db = env.STATE_DB;
  const now = Date.now();
  const buyerEmail = "round3buyer@example.com";
  const emailHash = await hashEmail(buyerEmail);
  const pickupSession = "cs_test_round3_pickup";
  const digitalSession = "cs_test_round3_digital";
  const shipSession = "cs_test_round3_ship";

  await recordOrderRow(db, {
    sessionId: pickupSession,
    email: buyerEmail,
    created: now,
    amountTotal: 1800,
    currency: "usd",
    status: "processing",
    delivery: "pickup",
    items: [{ name: "Sleep Salve", quantity: 1 }]
  });
  await recordOrderRow(db, {
    sessionId: digitalSession,
    email: buyerEmail,
    created: now,
    amountTotal: 2500,
    currency: "usd",
    status: "processing",
    delivery: "digital",
    items: [{ name: "Digital Gift Card", quantity: 1 }]
  });
  await recordOrderRow(db, {
    sessionId: shipSession,
    email: buyerEmail,
    created: now,
    amountTotal: 2800,
    currency: "usd",
    status: "processing",
    delivery: "shipping",
    items: [{ name: "Y'all Tank Top (M)", quantity: 1 }]
  });
  await db
    .prepare(
      "INSERT INTO order_signals (order_id, email, email_hash, placed_at) VALUES (?, ?, ?, ?)"
    )
    .bind(shipSession, buyerEmail, emailHash, now)
    .run();

  const pickupOrder = await findOrderForEmailHash(db, pickupSession, emailHash);
  eq(
    pickupOrder && pickupOrder.delivery,
    "pickup",
    "findOrderForEmailHash returns delivery=pickup"
  );

  const origFetch = global.fetch;
  const resendSent = [];
  global.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes("/assets/data/content.json")) {
      return new Response(JSON.stringify({ site: { enableOrderHistory: true } }), { status: 200 });
    }
    if (u.includes("/v1/checkout/sessions/")) {
      const m = /cs_test_round3_[a-z]+/.exec(u);
      const sid = m ? m[0] : "";
      return new Response(
        JSON.stringify({
          id: sid,
          status: "complete",
          payment_status: "paid",
          created: Math.floor(now / 1000),
          amount_total: sid === digitalSession ? 2500 : sid === pickupSession ? 1800 : 2800,
          currency: "usd",
          customer_details: { email: buyerEmail },
          metadata: {}
        }),
        { status: 200 }
      );
    }
    if (u.includes("api.resend.com")) {
      resendSent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ id: "email_rt3" }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  try {
    const getClaim = async (sessionId) => {
      const res = await worker.fetch(
        new Request(`${SITE}/api/order-status`, {
          method: "POST",
          headers: {
            Origin: SITE,
            "Content-Type": "application/json",
            "X-Forwarded-For": freshIp()
          },
          body: JSON.stringify({ sessionId, email: buyerEmail })
        }),
        env,
        {}
      );
      const data = await res.json();
      return data.claimToken;
    };

    const pickupToken = await getClaim(pickupSession);
    const pickupEditRes = await worker.fetch(
      new Request(`${SITE}/api/orders/change-request`, {
        method: "POST",
        headers: {
          Origin: SITE,
          Authorization: `Bearer ${pickupToken}`,
          "Content-Type": "application/json",
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify({
          session_id: pickupSession,
          request_type: "edit_address",
          shipping_address: {
            name: "Alex Buyer",
            line1: "100 Main St",
            city: "Landrum",
            state: "SC",
            postal_code: "29356"
          }
        })
      }),
      env,
      {}
    );
    eq(pickupEditRes.status, 409, "pickup order rejects edit_address with 409");

    // Digital gift card order fulfills once all delivery rows are sent, then rejects cancel_order with 409
    await recordGiftCardDelivery(db, {
      sessionId: digitalSession,
      unitKey: "gc_0",
      buyerEmailHash: emailHash,
      amountCents: 2500,
      recipientEmail: "friend@example.com",
      deliverAt: now - 1000,
      status: "scheduled"
    });
    await markGiftCardDeliverySent(db, digitalSession, "gc_0", now);
    const fulfillOut = await fulfillDigitalOrderIfAllGiftCardsSent(db, digitalSession, now);
    eq(fulfillOut.fulfilled, true, "digital order transitions to fulfilled when all GCs sent");
    const digitalRow = await db
      .prepare("SELECT status FROM orders WHERE session_id = ?")
      .bind(digitalSession)
      .first();
    eq(digitalRow && digitalRow.status, "fulfilled", "D1 orders.status updated to fulfilled");

    // Reset back to processing with sent GC to verify cancel_order guard independently of status
    await db
      .prepare("UPDATE orders SET status = 'processing' WHERE session_id = ?")
      .bind(digitalSession)
      .run();
    const digitalToken = await getClaim(digitalSession);
    const digitalCancelRes = await worker.fetch(
      new Request(`${SITE}/api/orders/change-request`, {
        method: "POST",
        headers: {
          Origin: SITE,
          Authorization: `Bearer ${digitalToken}`,
          "Content-Type": "application/json",
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify({
          session_id: digitalSession,
          request_type: "cancel_order"
        })
      }),
      env,
      {}
    );
    eq(digitalCancelRes.status, 409, "digital order with sent GC rejects cancel_order with 409");

    // Shipping edit_address echoes destination address + Not you? warning in buyer confirmation email
    const shipToken = await getClaim(shipSession);
    const shipEditRes = await worker.fetch(
      new Request(`${SITE}/api/orders/change-request`, {
        method: "POST",
        headers: {
          Origin: SITE,
          Authorization: `Bearer ${shipToken}`,
          "Content-Type": "application/json",
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify({
          session_id: shipSession,
          request_type: "edit_address",
          shipping_address: {
            name: "Taylor Buyer",
            line1: "789 Oak Ave",
            city: "Landrum",
            state: "SC",
            postal_code: "29356"
          }
        })
      }),
      env,
      {}
    );
    eq(shipEditRes.status, 201, "shipping order edit_address returns 201");
    const buyerEmailPayload = resendSent.find((p) => {
      const to = Array.isArray(p.to) ? p.to : [p.to];
      return to.includes(buyerEmail);
    });
    assert(Boolean(buyerEmailPayload), "buyer confirmation email sent via Resend");
    assert(
      buyerEmailPayload &&
        String(buyerEmailPayload.html || "").includes("789 Oak Ave") &&
        String(buyerEmailPayload.html || "").includes("Not you?"),
      "buyer confirmation email echoes replacement address and Not you? warning"
    );

    // Oversized JSON body returns 413
    const hugeBody = JSON.stringify({ email: "a@example.com", pad: "x".repeat(70 * 1024) });
    const bigRes = await worker.fetch(
      new Request(`${SITE}/api/orders/request-link`, {
        method: "POST",
        headers: { Origin: SITE, "Content-Type": "application/json", "X-Forwarded-For": freshIp() },
        body: hugeBody
      }),
      env,
      {}
    );
    eq(bigRes.status, 413, "oversized POST /api/orders/request-link returns 413");

    // RFC 8058 POST /api/unsubscribe succeeds with Origin: null
    const unsubToken = await unsubscribeToken(SIGNING_SECRET, buyerEmail);
    const unsubRes = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(unsubToken)}`, {
        method: "POST",
        headers: {
          Origin: "null",
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Forwarded-For": freshIp()
        },
        body: "List-Unsubscribe=One-Click"
      }),
      env,
      {}
    );
    eq(unsubRes.status, 200, "RFC 8058 POST /api/unsubscribe succeeds with Origin: null");
  } finally {
    global.fetch = origFetch;
  }
}

async function testKitChoiceMetadataAndReorderability() {
  console.log(
    "\n5d. Kit choice metadata (yl_bundle_variants, yl_box_product_ids) & reorderability"
  );
  const worker = (await import("../workers/checkout.js")).default;
  const { recordOrderRow, listOrders, normalizeLineItems } =
    await import("../workers/state/orders.js");
  const { hashEmail } = await import("../workers/state/retention.js");

  const kitCatalog = {
    products: [
      { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 18, inStock: true },
      { id: "miracle-balm", name: "Miracle Balm", category: "salves", price: 16, inStock: true },
      {
        id: "shimmer-oil",
        name: "Shimmer Body Oil",
        category: "body-care",
        price: 22,
        inStock: true,
        variants: {
          name: "Scent",
          options: [{ label: "Lavender" }, { label: "Peach", priceDelta: 2 }]
        }
      },
      {
        id: "unisex-tshirt",
        name: "Y'all Means All Tee",
        category: "apparel",
        price: 28,
        inStock: true,
        variants: { name: "Size", options: [{ label: "M" }, { label: "L" }] }
      }
    ],
    bundles: [
      {
        id: "pride-set",
        name: "Y'all Means All Pride Set",
        price: 45,
        inStock: true,
        productIds: ["unisex-tshirt", "shimmer-oil"]
      }
    ],
    sales: [],
    shop: {
      freeShippingThreshold: 40,
      customBox: {
        minItems: 3,
        maxItems: 5,
        discountPercent: 10,
        eligibleCategories: ["salves", "body-care"]
      }
    }
  };

  const env = await makeEnv();
  const origFetch = global.fetch;
  const sessionBodies = [];
  let webhookLines = [];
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
    if (u.includes("products.json")) return jsonRes(kitCatalog);
    if (u.includes("content.json")) return jsonRes({ site: { loyaltyPointsPerDollar: 2 } });
    if (u.includes("events.json")) return jsonRes({ events: [] });
    if (/checkout\/sessions\/[^/]+\/line_items/.test(u)) {
      return jsonRes({ data: webhookLines, has_more: false });
    }
    if (u.includes("api.stripe.com/v1/checkout/sessions")) {
      sessionBodies.push(new URLSearchParams(body));
      return jsonRes({ id: "cs_test_kit_meta", url: "https://checkout.stripe.com/pay/kit" });
    }
    if (u.includes("api.stripe.com")) return jsonRes({});
    if (u.includes("api.resend.com")) return jsonRes({ id: "email_kit" });
    return jsonRes({}, 404);
  };

  try {
    const checkoutRes = await worker.fetch(
      post("/api/checkout", {
        items: [
          {
            id: "bundle-pride-set",
            qty: 1,
            bundleVariants: { "unisex-tshirt": "M", "shimmer-oil": "Peach" }
          },
          {
            id: "custom-box",
            qty: 1,
            boxProductIds: ["sleep-salve", "miracle-balm", "shimmer-oil"],
            bundleVariants: { "shimmer-oil": "Lavender" }
          }
        ]
      }),
      env,
      noCtx
    );
    eq(checkoutRes.status, 200, "checkout with variant gift set + custom box succeeds");
    const params = sessionBodies[0];
    assert(Boolean(params), "Stripe Checkout session params recorded");
    eq(
      params.get("line_items[0][price_data][product_data][metadata][yl_kind]"),
      "gift-set",
      "variant bundle is tagged yl_kind=gift-set"
    );
    eq(
      params.get("line_items[0][price_data][product_data][metadata][yl_product_id]"),
      "pride-set",
      "variant bundle stamps bare catalog id in yl_product_id"
    );
    const rawSetMeta = params.get(
      "line_items[0][price_data][product_data][metadata][yl_bundle_variants]"
    );
    eq(
      JSON.parse(rawSetMeta || "{}"),
      { "shimmer-oil": "Peach", "unisex-tshirt": "M" },
      "gift set writes canonical yl_bundle_variants JSON to Stripe line metadata"
    );
    assert(rawSetMeta && rawSetMeta.length <= 500, "yl_bundle_variants stays within 500 chars");

    eq(
      params.get("line_items[1][price_data][product_data][metadata][yl_kind]"),
      "custom-box",
      "custom box is tagged yl_kind=custom-box"
    );
    const rawBoxIds = params.get(
      "line_items[1][price_data][product_data][metadata][yl_box_product_ids]"
    );
    const rawBoxVariants = params.get(
      "line_items[1][price_data][product_data][metadata][yl_bundle_variants]"
    );
    eq(
      JSON.parse(rawBoxIds || "[]"),
      ["sleep-salve", "miracle-balm", "shimmer-oil"],
      "custom box writes yl_box_product_ids JSON to Stripe line metadata"
    );
    eq(
      JSON.parse(rawBoxVariants || "{}"),
      { "shimmer-oil": "Lavender" },
      "custom box writes yl_bundle_variants JSON to Stripe line metadata"
    );

    // Round-trip through webhook -> D1 -> listOrders
    webhookLines = [
      stripeLine("pride-set", "Y'all Means All Pride Set", 4700, 1, {
        yl_kind: "gift-set",
        yl_bundle_variants: rawSetMeta
      }),
      stripeLine("custom-box", "Build-Your-Own Box (3 items)", 5040, 1, {
        yl_kind: "custom-box",
        yl_box_product_ids: rawBoxIds,
        yl_bundle_variants: rawBoxVariants
      })
    ];
    const whRes = await worker.fetch(
      webhookRequest(completedEvent("evt_kit_rt", "cs_test_kit_rt", "kits@example.com")),
      env,
      noCtx
    );
    eq(whRes.status, 200, "webhook persists gift-set and custom-box metadata");

    const emailHash = await hashEmail("kits@example.com");
    const listed = await listOrders(env.STATE_DB, emailHash);
    eq(listed.length, 1, "one kit order persisted in D1");
    eq(listed[0].items[0].kind, "gift-set", "persisted gift-set kind");
    eq(
      listed[0].items[0].bundleVariants,
      { "shimmer-oil": "Peach", "unisex-tshirt": "M" },
      "listOrders returns saved bundleVariants for gift-set"
    );
    eq(listed[0].items[0].reorderable, true, "gift-set with saved bundleVariants is reorderable");
    eq(listed[0].items[1].kind, "custom-box", "persisted custom-box kind");
    eq(
      listed[0].items[1].boxProductIds,
      ["sleep-salve", "miracle-balm", "shimmer-oil"],
      "listOrders returns saved boxProductIds for custom-box"
    );
    eq(
      listed[0].items[1].bundleVariants,
      { "shimmer-oil": "Lavender" },
      "listOrders returns saved bundleVariants for custom-box"
    );
    eq(listed[0].items[1].reorderable, true, "custom-box with saved boxProductIds is reorderable");

    // Legacy D1 rows lacking bundleVariants / boxProductIds stay non-reorderable
    await recordOrderRow(env.STATE_DB, {
      sessionId: "cs_test_legacy_kits",
      email: "legacy-kits@example.com",
      created: 1_750_000_000_000,
      amountTotal: 9500,
      items: [
        {
          name: "Legacy Pride Set",
          quantity: 1,
          unitCents: 4500,
          productId: "pride-set",
          kind: "gift-set"
        },
        {
          name: "Legacy Box",
          quantity: 1,
          unitCents: 5000,
          productId: "custom-box",
          kind: "custom-box"
        }
      ]
    });
    const legacyListed = await listOrders(env.STATE_DB, await hashEmail("legacy-kits@example.com"));
    eq(
      legacyListed[0].items[0].reorderable,
      false,
      "legacy gift-set without bundleVariants remains reorderable: false"
    );
    eq(
      legacyListed[0].items[1].reorderable,
      false,
      "legacy custom-box without boxProductIds remains reorderable: false"
    );

    // Malformed / prototype-polluting metadata is sanitized safely
    const sanitized = normalizeLineItems([
      stripeLine("pride-set", "Bad Meta Set", 4500, 1, {
        yl_kind: "gift-set",
        yl_bundle_variants: "{not-json",
        yl_box_product_ids: "not-an-array"
      })
    ]);
    eq(sanitized[0].bundleVariants, undefined, "invalid yl_bundle_variants JSON is dropped");
    eq(sanitized[0].boxProductIds, undefined, "invalid yl_box_product_ids JSON is dropped");
  } finally {
    global.fetch = origFetch;
  }
}

async function testInlineOrderCodeFlow() {
  console.log("\n3b. POST /api/orders/request-code and POST /api/orders/verify-code");
  const { default: worker } = await import("../workers/checkout.js");
  const routes = await import("../workers/routes/orders.js");
  const { verifyToken } = await import("../workers/state/magic-link.js");
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { hashEmail, recordOrder, suppressEmail, canonicalEmailForDedupe } =
    await import("../workers/state/retention.js");
  const { saveReferralCode } = await import("../workers/state/referrals.js");
  const env = await makeEnv();

  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_code_known",
    email: "coder@example.com",
    created: 1_750_000_000_000,
    amountTotal: 4200,
    items: [{ name: "Sleep Salve", quantity: 1, unitCents: 2000, productId: "sleep-salve" }]
  });
  await recordOrder(env.STATE_DB, { orderId: "cs_code_known", email: "coder@example.com" }, 1);
  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_code_bounced",
    email: "bounced-code@example.com",
    created: 1_750_000_000_000,
    amountTotal: 2000,
    items: []
  });
  await suppressEmail(env.STATE_DB, "bounced-code@example.com", "bounce");

  // Malformed email -> 400
  const badReq = await worker.fetch(
    post("/api/orders/request-code", { email: "not-an-email" }),
    env,
    collectingCtx()
  );
  eq(badReq.status, 400, "request-code: malformed email returns 400");

  // Known email -> neutral 200 + 6-digit code emailed
  const bodies = {};
  let issuedCode = "";
  await withMocks(async (calls) => {
    const ctx = collectingCtx();
    const res = await worker.fetch(
      post("/api/orders/request-code", { email: "  CODER@Example.com " }),
      env,
      ctx
    );
    await ctx.settle();
    eq(res.status, 200, "request-code: known address gets 200");
    eq(res.headers.get("Cache-Control"), "no-store", "request-code: never cached");
    bodies.known = await res.json();
    eq(bodies.known.ok, true, "request-code: ok is true");
    eq(calls.resend.length, 1, "request-code: sends 1 email for known address");
    const msg = calls.resend[0].message;
    eq(msg.to, "coder@example.com", "request-code: normalized recipient");
    const m = /\b(\d{6})\b/.exec(msg.text);
    assert(m !== null, "request-code: plain-text email contains a 6-digit code");
    issuedCode = m[1];
    assert(
      msg.html.includes(issuedCode),
      "request-code: HTML email contains the same 6-digit code"
    );
    assert(
      msg.html.includes("view your Y&#39;allternative Living orders and Alt-Points:") ||
        msg.html.includes("view your Y'allternative Living orders and Alt-Points:"),
      "request-code: HTML email uses neutral orders and Alt-Points copy"
    );
    assert(
      !/cart drawer/i.test(msg.html) && !/cart drawer/i.test(msg.text),
      "request-code: email copy is not hardcoded to cart drawer"
    );
    assert(!/unsubscribe/i.test(msg.html), "request-code: transactional email has no unsubscribe");
  });

  // Unknown email -> identical neutral 200, 0 emails
  await withMocks(async (calls) => {
    const ctx = collectingCtx();
    const res = await worker.fetch(
      post("/api/orders/request-code", { email: "nobody-here@example.com" }),
      env,
      ctx
    );
    await ctx.settle();
    eq(res.status, 200, "request-code: unknown address gets 200");
    bodies.unknown = await res.json();
    eq(calls.resend.length, 0, "request-code: sends 0 emails for unknown address");
  });
  eq(bodies.unknown, bodies.known, "request-code: unknown and known responses are identical");

  // Bounced email -> identical neutral 200, 0 emails
  await withMocks(async (calls) => {
    const ctx = collectingCtx();
    const res = await worker.fetch(
      post("/api/orders/request-code", { email: "bounced-code@example.com" }),
      env,
      ctx
    );
    await ctx.settle();
    eq(res.status, 200, "request-code: bounced address gets 200");
    eq(await res.json(), bodies.known, "request-code: bounced response matches known response");
    eq(calls.resend.length, 0, "request-code: sends 0 emails for bounced address");
  });

  // Verify-code: malformed inputs -> 400
  const badVerify = await worker.fetch(
    post("/api/orders/verify-code", { email: "coder@example.com", code: "abc" }),
    env,
    collectingCtx()
  );
  eq(badVerify.status, 400, "verify-code: non-6-digit code returns 400");

  // Verify-code: valid code (with spaces) -> 200 + 30-min orders-session Bearer token
  const spacedCode = `${issuedCode.slice(0, 3)} ${issuedCode.slice(3)}`;
  const okVerify = await worker.fetch(
    post("/api/orders/verify-code", { email: "coder@example.com", code: spacedCode }),
    env,
    collectingCtx()
  );
  eq(okVerify.status, 200, "verify-code: valid 6-digit code returns 200");
  eq(okVerify.headers.get("Cache-Control"), "no-store", "verify-code: never cached");
  const verifyBody = await okVerify.json();
  eq(verifyBody.ok, true, "verify-code: ok is true");
  assert(typeof verifyBody.expiresAt === "number", "verify-code: returns numeric expiresAt");
  assert(
    typeof verifyBody.sessionToken === "string" && verifyBody.sessionToken.length > 20,
    "verify-code: returns signed sessionToken"
  );
  const sessCheck = await verifyToken(SIGNING_SECRET, verifyBody.sessionToken, {
    purpose: routes.ORDERS_SESSION_PURPOSE
  });
  eq(sessCheck.valid, true, "verify-code: token verifies for orders-session purpose");
  const ttlLeft = sessCheck.expiresAt - Math.floor(Date.now() / 1000);
  assert(ttlLeft <= 1800 && ttlLeft > 1700, "verify-code: token expires in ~30 minutes");

  // Returned sessionToken immediately unlocks POST /api/loyalty-balance
  const balRes = await worker.fetch(
    post("/api/loyalty-balance", {}, { Authorization: `Bearer ${verifyBody.sessionToken}` }),
    env,
    collectingCtx()
  );
  eq(balRes.status, 200, "verify-code: returned sessionToken unlocks /api/loyalty-balance");
  const balJson = await balRes.json();
  assert(
    typeof balJson.balance === "number",
    "verify-code: loyalty-balance returns numeric balance"
  );

  // Replay of already-used code -> 403 (challenge burned atomically)
  const replay = await worker.fetch(
    post("/api/orders/verify-code", { email: "coder@example.com", code: issuedCode }),
    env,
    collectingCtx()
  );
  eq(replay.status, 403, "verify-code: replaying a burned code returns 403");

  // 5-attempt lockout: issue a fresh code, send 5 wrong codes -> ALL return identical neutral 403 & 5th deletes challenge (zero existence oracle)
  let secondCode = "";
  await withMocks(async (calls) => {
    const ctx = collectingCtx();
    await worker.fetch(
      post(
        "/api/orders/request-code",
        { email: "coder@example.com" },
        { "X-Forwarded-For": "198.51.100.21" }
      ),
      env,
      ctx
    );
    await ctx.settle();
    secondCode = /\b(\d{6})\b/.exec(calls.resend[0].message.text)[1];
  });
  const wrongCode = secondCode === "000000" ? "111111" : "000000";
  const attemptStatuses = [];
  const attemptBodies = [];
  for (let i = 0; i < 5; i++) {
    const r = await worker.fetch(
      post(
        "/api/orders/verify-code",
        { email: "coder@example.com", code: wrongCode },
        { "X-Forwarded-For": "198.51.100.21" }
      ),
      env,
      collectingCtx()
    );
    attemptStatuses.push(r.status);
    attemptBodies.push(await r.json());
  }
  eq(
    attemptStatuses,
    [403, 403, 403, 403, 403],
    "verify-code: 5 wrong attempts return identical neutral 403 (zero existence oracle)"
  );
  // Unknown account gets the exact same 403 + body on 5th bad guess
  const unknownBadRes = await worker.fetch(
    post(
      "/api/orders/verify-code",
      { email: "unknown-oracle-check@example.com", code: "123456" },
      { "X-Forwarded-For": "198.51.100.24" }
    ),
    env,
    collectingCtx()
  );
  eq(unknownBadRes.status, 403, "verify-code: unknown address gets 403");
  eq(
    await unknownBadRes.json(),
    attemptBodies[4],
    "verify-code: 5th failed attempt matches unknown-account response identically"
  );
  const afterLock = await worker.fetch(
    post(
      "/api/orders/verify-code",
      { email: "coder@example.com", code: secondCode },
      { "X-Forwarded-For": "198.51.100.21" }
    ),
    env,
    collectingCtx()
  );
  eq(afterLock.status, 403, "verify-code: challenge is deleted after 5th failed attempt");

  // Per-emailHash verify-code rate limit (10 per 10m across distinct IPs)
  const rlVerifyStatuses = [];
  await withFrozenNow(Date.now(), async () => {
    for (let i = 0; i < 11; i++) {
      const r = await worker.fetch(
        post(
          "/api/orders/verify-code",
          { email: "verify-rl-target@example.com", code: "123456" },
          { "X-Forwarded-For": `198.51.100.${40 + i}` }
        ),
        env,
        collectingCtx()
      );
      rlVerifyStatuses.push(r.status);
    }
  });
  eq(
    rlVerifyStatuses[10],
    429,
    "verify-code: per-emailHash rate limit returns 429 on 11th attempt across distinct IPs"
  );

  // Loyalty-only account (no orders / order_signals row) can request-code, verify, and unlock /api/loyalty-balance
  const loyaltyOnlyEmail = "loyalty-only@example.com";
  await env.STATE_DB.prepare(
    `INSERT INTO loyalty_ledger (email, points, order_id, reason, created_at)
     VALUES (?, 120, 'admin_grant_1', 'birthday', ?)`
  )
    .bind(loyaltyOnlyEmail, Date.now())
    .run();
  let loyaltyCode = "";
  await withMocks(async (calls) => {
    const ctx = collectingCtx();
    const r = await worker.fetch(
      post(
        "/api/orders/request-code",
        { email: loyaltyOnlyEmail },
        { "X-Forwarded-For": "198.51.100.70" }
      ),
      env,
      ctx
    );
    await ctx.settle();
    eq(r.status, 200, "request-code: loyalty-only address returns 200");
    eq(calls.resend.length, 1, "request-code: loyalty-only address receives 6-digit code");
    loyaltyCode = /\b(\d{6})\b/.exec(calls.resend[0].message.text)[1];
  });
  const loyaltyVerify = await worker.fetch(
    post(
      "/api/orders/verify-code",
      { email: loyaltyOnlyEmail, code: loyaltyCode },
      { "X-Forwarded-For": "198.51.100.70" }
    ),
    env,
    collectingCtx()
  );
  eq(loyaltyVerify.status, 200, "verify-code: loyalty-only account gets 200 sessionToken");
  const loyaltySess = (await loyaltyVerify.json()).sessionToken;
  const loyaltyBalRes = await worker.fetch(
    post("/api/loyalty-balance", {}, { Authorization: `Bearer ${loyaltySess}` }),
    env,
    collectingCtx()
  );
  eq(loyaltyBalRes.status, 200, "loyalty-only sessionToken unlocks /api/loyalty-balance");
  eq((await loyaltyBalRes.json()).balance, 120, "loyalty-only balance matches 120 points");

  // sweepExpiredOrderAuthCodes cleans expired challenges and preserves active ones
  const { sweepExpiredOrderAuthCodes } = await import("../workers/state/orders.js");
  const nowSec = Math.floor(Date.now() / 1000);
  await env.STATE_DB.prepare(
    "INSERT OR REPLACE INTO order_auth_codes (email_hash, code_hash, attempts, expires_at, created_at) VALUES (?, 'dead', 0, ?, ?)"
  )
    .bind("expired_hash_1", nowSec - 10, nowSec - 610)
    .run();
  await env.STATE_DB.prepare(
    "INSERT OR REPLACE INTO order_auth_codes (email_hash, code_hash, attempts, expires_at, created_at) VALUES (?, 'live', 0, ?, ?)"
  )
    .bind("live_hash_1", nowSec + 300, nowSec)
    .run();
  const swept = await sweepExpiredOrderAuthCodes(env.STATE_DB, nowSec * 1000);
  assert(swept >= 1, "sweepExpiredOrderAuthCodes removes expired challenge rows");
  const stillLive = await env.STATE_DB.prepare(
    "SELECT email_hash FROM order_auth_codes WHERE email_hash = 'live_hash_1'"
  ).first();
  assert(Boolean(stillLive), "sweepExpiredOrderAuthCodes preserves unexpired challenge rows");

  // Expired code -> 403
  let thirdCode = "";
  await withMocks(async (calls) => {
    const ctx = collectingCtx();
    await worker.fetch(
      post(
        "/api/orders/request-code",
        { email: "coder@example.com" },
        { "X-Forwarded-For": "198.51.100.22" }
      ),
      env,
      ctx
    );
    await ctx.settle();
    thirdCode = /\b(\d{6})\b/.exec(calls.resend[0].message.text)[1];
  });
  const coderHash = await hashEmail("coder@example.com");
  await env.STATE_DB.prepare("UPDATE order_auth_codes SET expires_at = ? WHERE email_hash = ?")
    .bind(Math.floor(Date.now() / 1000) - 60, coderHash)
    .run();
  const expiredRes = await worker.fetch(
    post(
      "/api/orders/verify-code",
      { email: "coder@example.com", code: thirdCode },
      { "X-Forwarded-For": "198.51.100.22" }
    ),
    env,
    collectingCtx()
  );
  eq(expiredRes.status, 403, "verify-code: expired code returns 403");

  // IP rate limit on request-code (3 per 10-min window, 4th -> 429)
  await withFrozenNow(Date.now(), () =>
    withMocks(async () => {
      const statuses = [];
      for (let i = 0; i < 4; i++) {
        const ctx = collectingCtx();
        const r = await worker.fetch(
          post(
            "/api/orders/request-code",
            { email: `rl${i}@example.com` },
            { "X-Forwarded-For": "198.51.100.99" }
          ),
          env,
          ctx
        );
        await ctx.settle();
        statuses.push(r.status);
      }
      eq(statuses, [200, 200, 200, 429], "request-code: 3 per client per window, 4th is 429");
    })
  );

  // Shared daily per-address counter is consulted
  assert(
    [...env.RATE_LIMIT_COUNTER._instances.keys()].some((k) =>
      k.startsWith("86400:10:orders-auth:d:")
    ),
    "request-code: shared daily per-address counter was consulted"
  );

  // Referral-only Gmail alias shopper (dots + plus tag) finds referral_codes via canonical_email,
  // sends OTP, verifies into a Bearer session, and can call POST /api/referral
  const gmailAlias = "j.doe+shop@gmail.com";
  const gmailCanonical = canonicalEmailForDedupe(gmailAlias);
  const gmailCanonicalHash = await hashEmail(gmailCanonical);
  const gmailNormalizedHash = await hashEmail(gmailAlias);
  await saveReferralCode(env.STATE_DB, {
    canonicalEmail: gmailCanonical,
    email: gmailAlias,
    emailHash: gmailCanonicalHash,
    code: "YALLGMAIL1",
    promoId: "promo_gmail_alias_1"
  });
  let gmailCode = "";
  await withMocks(async (calls) => {
    const out = await routes.sendOrderCode(env, gmailAlias, gmailNormalizedHash);
    eq(out.sent, true, "sendOrderCode: referral-only Gmail alias returns sent: true");
    eq(calls.resend.length, 1, "sendOrderCode: referral-only Gmail alias sends 1 code email");
    gmailCode = /\b(\d{6})\b/.exec(calls.resend[0].message.text)[1];
  });
  const gmailVerifyRes = await worker.fetch(
    post(
      "/api/orders/verify-code",
      { email: gmailAlias, code: gmailCode },
      { "X-Forwarded-For": "198.51.100.111" }
    ),
    env,
    collectingCtx()
  );
  eq(gmailVerifyRes.status, 200, "verify-code: referral-only Gmail alias verifies with 200");
  const gmailSess = (await gmailVerifyRes.json()).sessionToken;
  assert(
    typeof gmailSess === "string" && gmailSess.length > 20,
    "verify-code: referral-only Gmail alias receives Bearer sessionToken"
  );
  await withMocks(async () => {
    const refRes = await worker.fetch(
      post("/api/referral", {}, { Authorization: `Bearer ${gmailSess}` }),
      env,
      collectingCtx()
    );
    eq(refRes.status, 200, "POST /api/referral: referral-only Gmail alias Bearer returns 200");
    const refJson = await refRes.json();
    eq(refJson.code, "YALLGMAIL1", "POST /api/referral returns existing Gmail alias referral code");
  });

  // Active OTP preservation: Resend 503 or 429 must not overwrite an existing unexpired code_hash
  let preservedCode = "";
  await withMocks(async (calls) => {
    const first = await routes.sendOrderCode(env, "coder@example.com", coderHash);
    eq(first.sent, true, "sendOrderCode: initial code send succeeds");
    preservedCode = /\b(\d{6})\b/.exec(calls.resend[0].message.text)[1];
  });
  const rowBeforeOutage = await env.STATE_DB.prepare(
    "SELECT code_hash FROM order_auth_codes WHERE email_hash = ?"
  )
    .bind(coderHash)
    .first();
  assert(
    Boolean(rowBeforeOutage && rowBeforeOutage.code_hash),
    "order_auth_codes stores code_hash after Resend 200"
  );

  await withMocks(
    async () => {
      const outage503 = await routes.sendOrderCode(env, "coder@example.com", coderHash);
      eq(outage503.sent, false, "sendOrderCode: Resend 503 returns sent: false");
      eq(outage503.reason, "resend-refused", "sendOrderCode: Resend 503 reports resend-refused");
    },
    { resendStatus: 503 }
  );
  const rowAfter503 = await env.STATE_DB.prepare(
    "SELECT code_hash FROM order_auth_codes WHERE email_hash = ?"
  )
    .bind(coderHash)
    .first();
  eq(
    rowAfter503 && rowAfter503.code_hash,
    rowBeforeOutage.code_hash,
    "Resend 503 leaves existing code_hash in order_auth_codes untouched"
  );

  await withMocks(
    async () => {
      const outage429 = await routes.sendOrderCode(env, "coder@example.com", coderHash);
      eq(outage429.sent, false, "sendOrderCode: Resend 429 returns sent: false");
      eq(outage429.reason, "resend-refused", "sendOrderCode: Resend 429 reports resend-refused");
    },
    { resendStatus: 429 }
  );
  const rowAfter429 = await env.STATE_DB.prepare(
    "SELECT code_hash FROM order_auth_codes WHERE email_hash = ?"
  )
    .bind(coderHash)
    .first();
  eq(
    rowAfter429 && rowAfter429.code_hash,
    rowBeforeOutage.code_hash,
    "Resend 429 leaves existing code_hash in order_auth_codes untouched"
  );

  const preservedVerify = await worker.fetch(
    post(
      "/api/orders/verify-code",
      { email: "coder@example.com", code: preservedCode },
      { "X-Forwarded-For": "198.51.100.112" }
    ),
    env,
    collectingCtx()
  );
  eq(
    preservedVerify.status,
    200,
    "verify-code: prior valid OTP remains verifiable after Resend 503 and 429 failures"
  );
}

/* ==========================================================================
   5e. Inline email preferences in GET /api/orders & POST /api/orders/email-preferences
   ========================================================================== */

async function testOrdersEmailPreferences() {
  console.log(
    "\n5e. Orders portal email preferences (GET /api/orders & POST /api/orders/email-preferences)"
  );
  const worker = (await import("../workers/checkout.js")).default;
  const { sealSubject, signToken } = await import("../workers/state/magic-link.js");
  const { hashEmail, isSuppressed, recordOrder, suppressEmail, suppressionReason } =
    await import("../workers/state/retention.js");
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const {
    ORDERS_EMAIL_PREFS_RATE_LIMIT,
    ORDERS_SESSION_PURPOSE,
    ORDERS_TOKEN_PURPOSE,
    sendOrderLink
  } = await import("../workers/routes/orders.js");
  const { ORDER_CLAIM_TOKEN_PURPOSE } = await import("../workers/routes/claims.js");

  const env = await makeEnv();
  const buyerEmail = "prefs-buyer@example.com";
  const buyerHash = await hashEmail(buyerEmail);
  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_prefs_1",
    email: buyerEmail,
    paymentIntent: "pi_prefs_1",
    created: 1757400000000,
    amountTotal: 3200,
    currency: "usd",
    status: "paid",
    items: [{ name: "Sleep Salve", quantity: 1, unitCents: 1800, productId: "sleep-salve" }]
  });
  await recordOrder(env.STATE_DB, { orderId: "cs_prefs_1", email: buyerEmail }, 1757400000000);

  // 1) GET /api/orders returns emailPreferences even when loyalty & promo codes are disabled
  const magic = await signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, buyerHash),
    purpose: ORDERS_TOKEN_PURPOSE,
    ttlSeconds: 3600
  });
  let sessionToken = "";
  await withMocks(
    async () => {
      const res = await worker.fetch(
        get(`/api/orders?token=${encodeURIComponent(magic.token)}`),
        env,
        collectingCtx()
      );
      eq(res.status, 200, "GET /api/orders succeeds with loyalty & promo disabled");
      eq(
        res.headers.get("Cache-Control"),
        "no-store",
        "GET /api/orders sends Cache-Control: no-store"
      );
      const body = await res.json();
      eq(body.loyalty, null, "loyalty omitted when enableLoyaltyPoints is false");
      eq(body.referral, undefined, "referral omitted when enablePromoCodes is false");
      eq(
        body.emailPreferences,
        {
          bounced: false,
          manualSuppressed: false,
          topics: { lifecycle: true, restock: true, market: true, birthday: true }
        },
        "GET /api/orders returns all four default email topics even with loyalty & promo off"
      );
      sessionToken = body.sessionToken;
      assert(typeof sessionToken === "string" && sessionToken.length > 10, "sessionToken minted");
    },
    { content: { site: { enableLoyaltyPoints: false, enablePromoCodes: false } } }
  );

  // 2) Auth guards: missing, expired, tampered, wrong-purpose tokens -> 403 + no-store
  const expiredSession = await signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, buyerHash),
    purpose: ORDERS_SESSION_PURPOSE,
    ttlSeconds: 60,
    now: Date.now() - 120 * 1000
  });
  const wrongPurposeMagic = await signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, buyerHash),
    purpose: ORDERS_TOKEN_PURPOSE,
    ttlSeconds: 3600
  });
  const wrongPurposeClaim = await signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, buyerHash),
    purpose: ORDER_CLAIM_TOKEN_PURPOSE,
    ttlSeconds: 3600
  });

  await withMocks(async () => {
    const authCases = [
      ["missing bearer token", {}],
      ["tampered bearer token", { Authorization: "Bearer v1.not-a-valid-token.sig" }],
      ["expired bearer token", { Authorization: `Bearer ${expiredSession.token}` }],
      ["wrong-purpose magic link token", { Authorization: `Bearer ${wrongPurposeMagic.token}` }],
      ["wrong-purpose claim token", { Authorization: `Bearer ${wrongPurposeClaim.token}` }]
    ];
    for (const [label, headers] of authCases) {
      const r = await worker.fetch(
        post(
          "/api/orders/email-preferences",
          { topics: { lifecycle: true, restock: true, market: false, birthday: true } },
          headers
        ),
        env,
        collectingCtx()
      );
      eq(r.status, 403, `POST /api/orders/email-preferences rejects ${label} with 403`);
      eq(
        r.headers.get("Cache-Control"),
        "no-store",
        `POST /api/orders/email-preferences 403 (${label}) sends Cache-Control: no-store`
      );
    }
  });

  // 3) Unsubscribe from all emails turns all 4 topics off & suppresses marketing while keeping order links working
  await withMocks(async (calls) => {
    const unsubRes = await worker.fetch(
      post(
        "/api/orders/email-preferences",
        { unsubscribeAll: true },
        { Authorization: `Bearer ${sessionToken}` }
      ),
      env,
      collectingCtx()
    );
    eq(unsubRes.status, 200, "POST /api/orders/email-preferences unsubscribeAll returns 200");
    eq(
      unsubRes.headers.get("Cache-Control"),
      "no-store",
      "POST /api/orders/email-preferences sends Cache-Control: no-store"
    );
    const unsubBody = await unsubRes.json();
    eq(unsubBody.ok, true, "unsubscribeAll ok is true");
    eq(
      unsubBody.emailPreferences,
      {
        bounced: false,
        manualSuppressed: false,
        topics: { lifecycle: false, restock: false, market: false, birthday: false }
      },
      "unsubscribeAll turns all four topics off"
    );
    eq(
      await suppressionReason(env.STATE_DB, buyerEmail),
      "unsubscribe",
      "unsubscribeAll writes unsubscribe row to email_suppression"
    );

    const linkResult = await sendOrderLink(env, buyerEmail, buyerHash);
    eq(linkResult.sent, true, "transactional order link still sends for unsubscribed buyer");
    assert(calls.resend.length === 1, "Resend called for transactional order link");

    // 4) Globally unsubscribed buyer re-enables restock + birthday -> clears email_suppression & persists all 4 rows
    const reoptRes = await worker.fetch(
      post(
        "/api/orders/email-preferences",
        {
          topics: { lifecycle: false, restock: true, market: false, birthday: true }
        },
        { Authorization: `Bearer ${sessionToken}` }
      ),
      env,
      collectingCtx()
    );
    eq(reoptRes.status, 200, "re-opt-in returns 200");
    const reoptBody = await reoptRes.json();
    eq(
      reoptBody.emailPreferences,
      {
        bounced: false,
        manualSuppressed: false,
        topics: { lifecycle: false, restock: true, market: false, birthday: true }
      },
      "re-opt-in returns updated topic booleans"
    );
    eq(
      await suppressionReason(env.STATE_DB, buyerEmail),
      null,
      "re-enabling >=1 topic removes unsubscribe row from email_suppression"
    );
    const topicRows = await env.STATE_DB.prepare(
      "SELECT topic, subscribed FROM email_topic_preferences WHERE email = ? ORDER BY topic"
    )
      .bind(buyerEmail)
      .all();
    eq(topicRows.results.length, 4, "all four topic rows persisted in email_topic_preferences");
    eq(await isSuppressed(env.STATE_DB, buyerEmail, "restock"), false, "restock is active");
    eq(await isSuppressed(env.STATE_DB, buyerEmail, "birthday"), false, "birthday is active");
    eq(await isSuppressed(env.STATE_DB, buyerEmail, "lifecycle"), true, "lifecycle stays off");
    eq(await isSuppressed(env.STATE_DB, buyerEmail, "market"), true, "market stays off");

    // Reloading GET /api/orders with sessionToken reflects updated topic states
    const reloadRes = await worker.fetch(
      get("/api/orders", { Authorization: `Bearer ${sessionToken}` }),
      env,
      collectingCtx()
    );
    eq(reloadRes.status, 200, "GET /api/orders with sessionToken succeeds");
    const reloadBody = await reloadRes.json();
    eq(
      reloadBody.emailPreferences.topics,
      { lifecycle: false, restock: true, market: false, birthday: true },
      "reloaded GET /api/orders reflects updated topic states"
    );
  });

  // 5) Hard-bounced and manually suppressed addresses remain protected & read-only
  const bouncedEmail = "bounced-portal@example.com";
  const bouncedHash = await hashEmail(bouncedEmail);
  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_prefs_bounce",
    email: bouncedEmail,
    paymentIntent: "pi_prefs_bounce",
    created: 1757400000000,
    amountTotal: 1800,
    currency: "usd",
    status: "paid",
    items: [{ name: "Sleep Salve", quantity: 1, unitCents: 1800, productId: "sleep-salve" }]
  });
  await recordOrder(
    env.STATE_DB,
    { orderId: "cs_prefs_bounce", email: bouncedEmail },
    1757400000000
  );
  await suppressEmail(env.STATE_DB, bouncedEmail, "bounce");
  const bouncedSession = await signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, bouncedHash),
    purpose: ORDERS_SESSION_PURPOSE,
    ttlSeconds: 1800
  });

  const manualEmail = "manual-portal@example.com";
  const manualHash = await hashEmail(manualEmail);
  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_prefs_manual",
    email: manualEmail,
    paymentIntent: "pi_prefs_manual",
    created: 1757400000000,
    amountTotal: 1800,
    currency: "usd",
    status: "paid",
    items: [{ name: "Sleep Salve", quantity: 1, unitCents: 1800, productId: "sleep-salve" }]
  });
  await recordOrder(
    env.STATE_DB,
    { orderId: "cs_prefs_manual", email: manualEmail },
    1757400000000
  );
  await suppressEmail(env.STATE_DB, manualEmail, "manual");
  const manualSession = await signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, manualHash),
    purpose: ORDERS_SESSION_PURPOSE,
    ttlSeconds: 1800
  });

  await withMocks(async () => {
    const bounceGet = await worker.fetch(
      get("/api/orders", { Authorization: `Bearer ${bouncedSession.token}` }),
      env,
      collectingCtx()
    );
    const bounceGetBody = await bounceGet.json();
    eq(
      bounceGetBody.emailPreferences,
      {
        bounced: true,
        manualSuppressed: false,
        topics: { lifecycle: false, restock: false, market: false, birthday: false }
      },
      "GET /api/orders reports bounced: true for hard-bounced buyer"
    );

    const bouncePost = await worker.fetch(
      post(
        "/api/orders/email-preferences",
        { topics: { lifecycle: true, restock: true, market: true, birthday: true } },
        { Authorization: `Bearer ${bouncedSession.token}` }
      ),
      env,
      collectingCtx()
    );
    const bouncePostBody = await bouncePost.json();
    eq(bouncePost.status, 200, "hard-bounced POST returns 200 with ok: false");
    eq(bouncePostBody.ok, false, "hard-bounced POST does not update");
    eq(bouncePostBody.emailPreferences.bounced, true, "hard-bounced POST reports bounced: true");
    eq(
      await suppressionReason(env.STATE_DB, bouncedEmail),
      "bounce",
      "hard-bounce row preserved in email_suppression"
    );

    const manualGet = await worker.fetch(
      get("/api/orders", { Authorization: `Bearer ${manualSession.token}` }),
      env,
      collectingCtx()
    );
    const manualGetBody = await manualGet.json();
    eq(
      manualGetBody.emailPreferences,
      {
        bounced: false,
        manualSuppressed: true,
        topics: { lifecycle: false, restock: false, market: false, birthday: false }
      },
      "GET /api/orders reports manualSuppressed: true for manually suppressed buyer"
    );

    const manualPost = await worker.fetch(
      post(
        "/api/orders/email-preferences",
        { topics: { lifecycle: true, restock: true, market: true, birthday: true } },
        { Authorization: `Bearer ${manualSession.token}` }
      ),
      env,
      collectingCtx()
    );
    const manualPostBody = await manualPost.json();
    eq(manualPostBody.ok, false, "manual suppression POST does not update");
    eq(
      manualPostBody.emailPreferences.manualSuppressed,
      true,
      "manual suppression POST reports manualSuppressed: true"
    );
    eq(
      await suppressionReason(env.STATE_DB, manualEmail),
      "manual",
      "manual suppression row preserved in email_suppression"
    );
  });

  // 6) Rate limit enforcement (per-IP & per-address -> 429 + no-store)
  const rlEnv = await makeEnv();
  const rlEmail = "rl-prefs@example.com";
  const rlHash = await hashEmail(rlEmail);
  await recordOrderRow(rlEnv.STATE_DB, {
    sessionId: "cs_prefs_rl",
    email: rlEmail,
    paymentIntent: "pi_prefs_rl",
    created: 1757400000000,
    amountTotal: 1800,
    currency: "usd",
    status: "paid",
    items: [{ name: "Sleep Salve", quantity: 1, unitCents: 1800, productId: "sleep-salve" }]
  });
  await recordOrder(rlEnv.STATE_DB, { orderId: "cs_prefs_rl", email: rlEmail }, 1757400000000);
  const rlSession = await signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, rlHash),
    purpose: ORDERS_SESSION_PURPOSE,
    ttlSeconds: 1800
  });
  await withFrozenNow(Date.now(), () =>
    withMocks(async () => {
      let lastRes = null;
      for (let i = 0; i <= ORDERS_EMAIL_PREFS_RATE_LIMIT.limit; i++) {
        lastRes = await worker.fetch(
          post(
            "/api/orders/email-preferences",
            { topics: { lifecycle: true, restock: true, market: true, birthday: true } },
            { Authorization: `Bearer ${rlSession.token}`, "X-Forwarded-For": "198.51.100.210" }
          ),
          rlEnv,
          collectingCtx()
        );
      }
      eq(lastRes.status, 429, "POST /api/orders/email-preferences enforces rate limit with 429");
      eq(
        lastRes.headers.get("Cache-Control"),
        "no-store",
        "POST /api/orders/email-preferences 429 sends Cache-Control: no-store"
      );
      // Changing IP still hits per-address rate limit
      const addrLimited = await worker.fetch(
        post(
          "/api/orders/email-preferences",
          { topics: { lifecycle: true, restock: true, market: true, birthday: true } },
          { Authorization: `Bearer ${rlSession.token}`, "X-Forwarded-For": "198.51.100.211" }
        ),
        rlEnv,
        collectingCtx()
      );
      eq(
        addrLimited.status,
        429,
        "POST /api/orders/email-preferences enforces per-address rate limit"
      );
    })
  );

  // 7) Strict topics validation (rejects empty/partial/unknown/non-boolean) & allowlist suppression guard
  const valEnv = await makeEnv();
  const valEmail = "strict-prefs@example.com";
  const valHash = await hashEmail(valEmail);
  await recordOrderRow(valEnv.STATE_DB, {
    sessionId: "cs_prefs_strict",
    email: valEmail,
    paymentIntent: "pi_prefs_strict",
    created: 1757400000000,
    amountTotal: 1800,
    currency: "usd",
    status: "paid",
    items: [{ name: "Sleep Salve", quantity: 1, unitCents: 1800, productId: "sleep-salve" }]
  });
  await recordOrder(
    valEnv.STATE_DB,
    { orderId: "cs_prefs_strict", email: valEmail },
    1757400000000
  );
  const valSession = await signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, valHash),
    purpose: ORDERS_SESSION_PURPOSE,
    ttlSeconds: 1800
  });
  await withMocks(async () => {
    const badPayloads = [
      { topics: {} },
      { topics: { lifecycle: true } },
      { topics: { lifecycle: true, restock: true, market: true, birthday: true, extra: true } },
      { topics: { lifecycle: "false", restock: false, market: false, birthday: false } },
      { unsubscribeAll: "true" }
    ];
    for (const [idx, payload] of badPayloads.entries()) {
      const r = await worker.fetch(
        post("/api/orders/email-preferences", payload, {
          Authorization: `Bearer ${valSession.token}`,
          "X-Forwarded-For": `198.51.100.${220 + idx}`
        }),
        valEnv,
        collectingCtx()
      );
      eq(
        r.status,
        400,
        `POST /api/orders/email-preferences rejects malformed payload #${idx + 1} with 400`
      );
    }
    // Fail-closed suppression allowlist: non-'unsubscribe' reasons like 'complaint' cannot be self-cleared
    await suppressEmail(valEnv.STATE_DB, valEmail, "complaint", 1757400000000);
    const complaintRes = await worker.fetch(
      post(
        "/api/orders/email-preferences",
        { topics: { lifecycle: true, restock: true, market: true, birthday: true } },
        { Authorization: `Bearer ${valSession.token}`, "X-Forwarded-For": "198.51.100.230" }
      ),
      valEnv,
      collectingCtx()
    );
    eq(complaintRes.status, 200, "complaint-suppressed account returns 200 ok:false");
    const complaintJson = await complaintRes.json();
    eq(complaintJson.ok, false, "complaint-suppressed account cannot self-re-enable");
    eq(
      await suppressionReason(valEnv.STATE_DB, valEmail),
      "complaint",
      "complaint suppression row remains intact"
    );
  });
}

/* ==========================================================================
   5f. Orders portal waitlists (D1 index, GET /api/orders, POST /api/orders/restock-cancel)
   ========================================================================== */

async function testOrdersRestockWaitlists() {
  console.log("\n5f. Orders portal waitlists (D1 index, enrichment, scoped cancel, rate limits)");
  const worker = (await import("../workers/checkout.js")).default;
  const { resetSchemaMemo } = await import("../workers/state/migrations.js");
  const { applyMigrations } = await import("../workers/migrations-runner.js");
  const {
    addRestockSignup,
    deleteRestockSignupForEmail,
    listRestockSignupsForEmail,
    markRestockNotified
  } = await import("../workers/state/restock-signups.js");
  const { getEmailPreferences, hashEmail } = await import("../workers/state/retention.js");
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { sealSubject, signToken } = await import("../workers/state/magic-link.js");
  const { ORDERS_SESSION_PURPOSE } = await import("../workers/routes/orders.js");

  resetSchemaMemo();
  const env = await makeEnv();
  await applyMigrations(env.STATE_DB);

  // 1. Index exists on restock_signups(email, notified_at)
  const idxList = await env.STATE_DB.prepare("PRAGMA index_list(restock_signups)").all();
  const hasEmailIdx = ((idxList && idxList.results) || []).some(
    (r) => r && r.name === "restock_signups_email"
  );
  assert(hasEmailIdx, "restock_signups_email index exists after migration");

  // 2. State helpers: scoped list + scoped delete + case-insensitive normalization
  const alice = "alice.waitlist@example.com";
  const bob = "bob.waitlist@example.com";
  await addRestockSignup(
    env.STATE_DB,
    {
      id: "rs_prod_in",
      productId: "sleep-salve",
      variant: "",
      email: "Alice.Waitlist@Example.com"
    },
    1_760_000_100_000
  );
  await addRestockSignup(
    env.STATE_DB,
    { id: "rs_prod_out", productId: "sold-out-balm", variant: "Large", email: alice },
    1_760_000_200_000
  );
  await addRestockSignup(
    env.STATE_DB,
    { id: "rs_workshop", productId: "ticket-salve-class-2099", variant: "", email: alice },
    1_760_000_300_000
  );
  await addRestockSignup(
    env.STATE_DB,
    { id: "rs_notified", productId: "tank-top", variant: "M", email: alice },
    1_760_000_050_000
  );
  await markRestockNotified(env.STATE_DB, "rs_notified", 1_760_000_060_000);
  await addRestockSignup(
    env.STATE_DB,
    { id: "rs_bob", productId: "sleep-salve", variant: "", email: bob },
    1_760_000_400_000
  );

  const listed = await listRestockSignupsForEmail(env.STATE_DB, "  ALICE.WAITLIST@EXAMPLE.COM ");
  eq(
    listed.map((r) => r.id),
    ["rs_workshop", "rs_prod_out", "rs_prod_in"],
    "listRestockSignupsForEmail returns only un-notified rows for normalized email, newest first"
  );

  const wrongOwnerDel = await deleteRestockSignupForEmail(env.STATE_DB, "rs_bob", alice);
  eq(wrongOwnerDel, { deleted: false }, "deleteRestockSignupForEmail refuses cross-user deletion");
  const notifiedDel = await deleteRestockSignupForEmail(env.STATE_DB, "rs_notified", alice);
  eq(notifiedDel, { deleted: false }, "deleteRestockSignupForEmail ignores already-notified rows");

  // 3. GET /api/orders returns enriched restockSignups + POST /api/orders/restock-cancel
  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_test_wl_alice",
    email: alice,
    amountTotal: 1800,
    items: [{ name: "Sleep Salve", quantity: 1, unitCents: 1800, productId: "sleep-salve" }]
  });
  await env.STATE_DB.prepare(
    "INSERT INTO order_signals (order_id, email, email_hash, placed_at) VALUES (?, ?, ?, ?)"
  )
    .bind("cs_test_wl_alice", alice, await hashEmail(alice), 1_760_000_000_000)
    .run();

  const aliceHash = await hashEmail(alice);
  const aliceSession = await signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, aliceHash),
    purpose: ORDERS_SESSION_PURPOSE
  });

  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    const jsonRes = (data, status = 200) => ({
      ok: status < 400,
      status,
      clone: () => ({ body: null }),
      headers: new Headers(),
      json: async () => data,
      text: async () => JSON.stringify(data)
    });
    if (u.includes("products.json")) {
      return jsonRes({
        products: [
          { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 20, inStock: true },
          {
            id: "sold-out-balm",
            name: "Sold Out Balm",
            category: "salves",
            price: 15,
            inStock: false,
            variants: { name: "Size", options: [{ label: "Large", priceDelta: 5, soldOut: true }] }
          }
        ],
        bundles: []
      });
    }
    if (u.includes("events.json")) {
      return jsonRes({
        events: [],
        workshops: [
          {
            id: "salve-class-2099",
            name: "Salve Making Workshop",
            date: "2099-06-15",
            price: 60,
            spots: 4
          }
        ]
      });
    }
    if (u.includes("content.json")) return jsonRes({ site: { enableOrderHistory: true } });
    if (u.includes("api.resend.com")) return jsonRes({ id: "email_wl_1" });
    return jsonRes({}, 404);
  };

  try {
    const listRes = await worker.fetch(
      get("/api/orders", { Authorization: `Bearer ${aliceSession.token}` }),
      env,
      collectingCtx()
    );
    eq(listRes.status, 200, "GET /api/orders returns 200 with restockSignups");
    const listBody = await listRes.json();
    eq(listBody.restockSignups.length, 3, "GET /api/orders returns all 3 pending signups");

    const wsRow = listBody.restockSignups.find((r) => r.id === "rs_workshop");
    eq(wsRow.kind, "workshop", "ticket-* signup is identified as workshop");
    eq(wsRow.inStock, true, "workshop with open spots reports inStock: true");
    eq(wsRow.price, 60, "workshop signup includes numeric price");
    eq(wsRow.url, "/events.html#salve-class-2099", "workshop signup links to events anchor");

    const inStockRow = listBody.restockSignups.find((r) => r.id === "rs_prod_in");
    eq(inStockRow.kind, "product", "product signup has kind: product");
    eq(inStockRow.inStock, true, "in-stock product reports inStock: true");
    eq(inStockRow.price, 20, "product signup includes numeric price");
    eq(inStockRow.url, "/products/sleep-salve.html", "product signup links to product page");

    const outRow = listBody.restockSignups.find((r) => r.id === "rs_prod_out");
    eq(outRow.inStock, false, "sold-out product reports inStock: false");
    eq(outRow.price, 20, "variant signup adds variant priceDelta to price");
    eq(outRow.url, "/products/sold-out-balm.html?variant=Large", "variant signup encodes variant");

    // Unauthenticated cancel -> 403
    const unauth = await worker.fetch(
      post("/api/orders/restock-cancel", { id: "rs_prod_out" }),
      env,
      collectingCtx()
    );
    eq(unauth.status, 403, "POST /api/orders/restock-cancel rejects unauthenticated caller (403)");

    // Cross-user cancel -> 404, Bob's row untouched
    const cross = await worker.fetch(
      post(
        "/api/orders/restock-cancel",
        { id: "rs_bob" },
        {
          Authorization: `Bearer ${aliceSession.token}`
        }
      ),
      env,
      collectingCtx()
    );
    eq(cross.status, 404, "POST /api/orders/restock-cancel rejects cross-user row with 404");
    const bobStillThere = await listRestockSignupsForEmail(env.STATE_DB, bob);
    eq(bobStillThere.length, 1, "cross-user cancel leaves other shopper's signup intact");

    // Valid cancel -> 200 with updated list, emailPreferences.topics.restock unchanged
    const delRes = await worker.fetch(
      post(
        "/api/orders/restock-cancel",
        { id: "rs_prod_out" },
        {
          Authorization: `Bearer ${aliceSession.token}`
        }
      ),
      env,
      collectingCtx()
    );
    eq(delRes.status, 200, "POST /api/orders/restock-cancel returns 200 for owner's row");
    const delBody = await delRes.json();
    eq(delBody.ok, true, "cancel response sets ok: true");
    eq(
      delBody.restockSignups.map((r) => r.id),
      ["rs_workshop", "rs_prod_in"],
      "cancel response returns updated remaining signups"
    );
    const prefsAfter = await getEmailPreferences(env.STATE_DB, alice);
    eq(
      prefsAfter.topics.restock,
      true,
      "single waitlist cancellation does not disable global restock email topic"
    );

    // Waitlist-only shopper (no past orders) can request magic link, view waitlists, and cancel
    const waitlistOnlyEmail = "waitlist-only@example.com";
    await addRestockSignup(
      env.STATE_DB,
      { id: "rs_only_1", productId: "sleep-salve", variant: "", email: waitlistOnlyEmail },
      1_760_000_500_000
    );
    const { sendOrderLink, sendOrderCode } = await import("../workers/routes/orders.js");
    const capturedLinks = [];
    const capturedCodes = [];
    const savedFetch = global.fetch;
    global.fetch = async (url, opts) => {
      if (String(url).includes("api.resend.com")) {
        const msg = JSON.parse(opts.body);
        const m = /\?token=([^&\s"]+)/.exec(msg.text || "");
        if (m) capturedLinks.push(decodeURIComponent(m[1]));
        const cm = /:\s*(\d{6})\b/.exec(msg.text || "");
        if (cm) capturedCodes.push(cm[1]);
        return { ok: true, status: 200, json: async () => ({ id: "email_wl_only" }) };
      }
      return savedFetch(url, opts);
    };
    const sent = await sendOrderLink(
      env,
      waitlistOnlyEmail,
      await hashEmail(waitlistOnlyEmail),
      Date.now()
    );
    eq(sent.sent, true, "waitlist-only shopper with no orders receives a magic link");
    assert(capturedLinks.length === 1, "magic link token was generated for waitlist-only shopper");

    const codeSent = await sendOrderCode(
      env,
      waitlistOnlyEmail,
      await hashEmail(waitlistOnlyEmail),
      Date.now()
    );
    eq(codeSent.sent, true, "waitlist-only shopper with no orders receives a 6-digit sign-in code");
    assert(capturedCodes.length === 1, "6-digit code was sent for waitlist-only shopper");
    const verifyRes = await worker.fetch(
      post("/api/orders/verify-code", { email: waitlistOnlyEmail, code: capturedCodes[0] }),
      env,
      collectingCtx()
    );
    eq(verifyRes.status, 200, "waitlist-only shopper can verify 6-digit inline code");
    const verifyBody = await verifyRes.json();
    assert(verifyBody.sessionToken, "verify-code returns sessionToken for waitlist-only shopper");
    const wlCodeListRes = await worker.fetch(
      get("/api/orders", { Authorization: `Bearer ${verifyBody.sessionToken}` }),
      env,
      collectingCtx()
    );
    eq(wlCodeListRes.status, 200, "waitlist-only code session can read GET /api/orders");
    const wlCodeListBody = await wlCodeListRes.json();
    eq(
      wlCodeListBody.restockSignups.map((r) => r.id),
      ["rs_only_1"],
      "waitlist-only code session receives pending restockSignups"
    );

    const wlListRes = await worker.fetch(
      get(`/api/orders?token=${encodeURIComponent(capturedLinks[0])}`),
      env,
      collectingCtx()
    );
    eq(wlListRes.status, 200, "waitlist-only shopper magic link opens GET /api/orders");
    const wlListBody = await wlListRes.json();
    eq(wlListBody.orders, [], "waitlist-only shopper gets empty orders array");
    eq(
      wlListBody.restockSignups.map((r) => r.id),
      ["rs_only_1"],
      "waitlist-only shopper receives their pending restockSignups"
    );
    const wlCancelRes = await worker.fetch(
      post(
        "/api/orders/restock-cancel",
        { id: "rs_only_1" },
        {
          Authorization: `Bearer ${wlListBody.sessionToken}`
        }
      ),
      env,
      collectingCtx()
    );
    eq(wlCancelRes.status, 200, "waitlist-only shopper can cancel alert with minted sessionToken");
    const wlCancelBody = await wlCancelRes.json();
    eq(wlCancelBody.restockSignups, [], "waitlist-only shopper list is now empty");

    // Rate limiting on POST /api/orders/restock-cancel (limit 15/min)
    const rlIp = "198.51.100.244";
    let got429 = false;
    for (let i = 0; i < 16; i++) {
      const r = await worker.fetch(
        post(
          "/api/orders/restock-cancel",
          { id: "missing" },
          {
            Authorization: `Bearer ${aliceSession.token}`,
            "X-Forwarded-For": rlIp
          }
        ),
        env,
        collectingCtx()
      );
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    assert(got429, "POST /api/orders/restock-cancel enforces rate limiting with HTTP 429");
  } finally {
    global.fetch = originalFetch;
  }
}

/* ==========================================================================
   5g. POST /api/orders/receipt-totals (lazy D1 totals backfill)
   ========================================================================== */

async function testOrderReceiptTotals() {
  console.log(
    "\n5g. POST /api/orders/receipt-totals (auth, ownership, backfill, errors, rate limits)"
  );
  const worker = (await import("../workers/checkout.js")).default;
  const { resetSchemaMemo } = await import("../workers/state/migrations.js");
  const { applyMigrations } = await import("../workers/migrations-runner.js");
  const { backfillOrderTotals, findOrderForEmailHash, recordOrderRow } =
    await import("../workers/state/orders.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const { sealSubject, signToken } = await import("../workers/state/magic-link.js");
  const { ORDERS_SESSION_PURPOSE, ORDERS_TOKEN_PURPOSE } =
    await import("../workers/routes/orders.js");

  resetSchemaMemo();
  const env = await makeEnv();
  await applyMigrations(env.STATE_DB);

  const alice = "alice.totals@example.com";
  const bob = "bob.totals@example.com";
  const aliceHash = await hashEmail(alice);
  const bobHash = await hashEmail(bob);

  const aliceSession = await signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, aliceHash),
    purpose: ORDERS_SESSION_PURPOSE
  });
  const bobSession = await signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, bobHash),
    purpose: ORDERS_SESSION_PURPOSE
  });
  const wrongPurposeToken = await signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, aliceHash),
    purpose: ORDERS_TOKEN_PURPOSE
  });

  // Seed one cached row (amount_subtotal populated) and three legacy NULL rows for Alice
  const cachedSessionId = "cs_test_totals_cached_01";
  const legacySessionId = "cs_test_totals_legacy_02";
  const notFoundSessionId = "cs_test_totals_missing_03";
  const stripeErrSessionId = "cs_test_totals_err_04";

  await recordOrderRow(env.STATE_DB, {
    sessionId: cachedSessionId,
    email: alice,
    amountSubtotal: 4600,
    amountDiscount: 460,
    discountCode: "SAVE10",
    giftCardApplied: 500,
    amountShipping: 600,
    amountTax: 210,
    amountTotal: 4450,
    items: [{ name: "Sleep Salve", quantity: 2, unitCents: 2300, productId: "sleep-salve" }]
  });
  for (const sid of [legacySessionId, notFoundSessionId, stripeErrSessionId]) {
    await recordOrderRow(env.STATE_DB, {
      sessionId: sid,
      email: alice,
      amountSubtotal: null,
      amountTotal: 4700,
      items: [{ name: "Sleep Salve", quantity: 2, unitCents: 2300, productId: "sleep-salve" }]
    });
  }

  let historyDisabled = false;
  const stripeCalls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    const jsonRes = (data, status = 200) => ({
      ok: status < 400,
      status,
      clone: () => ({ body: null }),
      json: async () => data,
      text: async () => JSON.stringify(data)
    });
    if (u.includes("content.json")) {
      return jsonRes({
        site: { enableOrderHistory: !historyDisabled, loyaltyPointsPerDollar: 2 }
      });
    }
    if (u.includes("api.stripe.com/v1/checkout/sessions/")) {
      stripeCalls.push(u);
      if (u.includes(legacySessionId)) {
        return jsonRes({
          id: legacySessionId,
          object: "checkout.session",
          status: "complete",
          payment_status: "paid",
          currency: "usd",
          amount_subtotal: 4600,
          amount_total: 4700,
          total_details: {
            amount_discount: 500,
            amount_shipping: 400,
            amount_tax: 200
          },
          metadata: {
            discount_code: "SPRING5",
            gift_card_amount_applied_cents: "0"
          }
        });
      }
      if (u.includes(notFoundSessionId)) {
        return jsonRes({ error: { code: "resource_missing", message: "No such session" } }, 404);
      }
      if (u.includes(stripeErrSessionId)) {
        return jsonRes({ error: { type: "api_error", message: "Upstream Stripe outage" } }, 503);
      }
      return jsonRes({ error: { code: "resource_missing" } }, 404);
    }
    return jsonRes({}, 404);
  };

  try {
    // 1. Missing STATE_DB or MAGIC_LINK_SECRET -> 503; disabled order history -> 404
    const noDbRes = await worker.fetch(
      post(
        "/api/orders/receipt-totals",
        { sessionId: cachedSessionId },
        { Authorization: `Bearer ${aliceSession.token}` }
      ),
      { ...env, STATE_DB: undefined },
      noCtx
    );
    eq(noDbRes.status, 503, "receipt-totals without STATE_DB answers 503");

    const noSecretRes = await worker.fetch(
      post(
        "/api/orders/receipt-totals",
        { sessionId: cachedSessionId },
        { Authorization: `Bearer ${aliceSession.token}` }
      ),
      { ...env, MAGIC_LINK_SECRET: "" },
      noCtx
    );
    eq(noSecretRes.status, 503, "receipt-totals without MAGIC_LINK_SECRET answers 503");

    historyDisabled = true;
    const disabledRes = await worker.fetch(
      post(
        "/api/orders/receipt-totals",
        { sessionId: cachedSessionId },
        { Authorization: `Bearer ${aliceSession.token}` }
      ),
      env,
      noCtx
    );
    eq(disabledRes.status, 404, "receipt-totals with enableOrderHistory off answers 404");
    historyDisabled = false;

    // 2. Auth checks: missing, malformed, and wrong-purpose Bearer tokens -> 403
    const noAuthRes = await worker.fetch(
      post("/api/orders/receipt-totals", { sessionId: cachedSessionId }),
      env,
      noCtx
    );
    eq(noAuthRes.status, 403, "receipt-totals without Authorization header answers 403");

    const malformedAuthRes = await worker.fetch(
      post(
        "/api/orders/receipt-totals",
        { sessionId: cachedSessionId },
        { Authorization: "Bearer not-a-valid-token" }
      ),
      env,
      noCtx
    );
    eq(malformedAuthRes.status, 403, "receipt-totals with malformed Bearer token answers 403");

    const wrongPurposeRes = await worker.fetch(
      post(
        "/api/orders/receipt-totals",
        { sessionId: cachedSessionId },
        { Authorization: `Bearer ${wrongPurposeToken.token}` }
      ),
      env,
      noCtx
    );
    eq(wrongPurposeRes.status, 403, "receipt-totals refuses wrong-purpose (orders) token with 403");

    // 3. Invalid sessionId values -> 400
    for (const badId of ["", "not-an-order-id", "cs_short", 12345]) {
      const badRes = await worker.fetch(
        post(
          "/api/orders/receipt-totals",
          { sessionId: badId },
          { Authorization: `Bearer ${aliceSession.token}` }
        ),
        env,
        noCtx
      );
      eq(
        badRes.status,
        400,
        `receipt-totals rejects invalid sessionId (${JSON.stringify(badId)}) with 400`
      );
    }

    // 4. Cross-customer order access and unknown order -> 404
    const crossCustRes = await worker.fetch(
      post(
        "/api/orders/receipt-totals",
        { sessionId: cachedSessionId },
        { Authorization: `Bearer ${bobSession.token}` }
      ),
      env,
      noCtx
    );
    eq(
      crossCustRes.status,
      404,
      "receipt-totals refuses cross-customer order access via findOrderForEmailHash with 404"
    );

    const unknownOrderRes = await worker.fetch(
      post(
        "/api/orders/receipt-totals",
        { sessionId: "cs_test_does_not_exist_99" },
        { Authorization: `Bearer ${aliceSession.token}` }
      ),
      env,
      noCtx
    );
    eq(unknownOrderRes.status, 404, "receipt-totals returns 404 for unknown order id");

    // 5. Cached D1 totals return cached: true with zero Stripe calls
    const cachedRes = await worker.fetch(
      post(
        "/api/orders/receipt-totals",
        { sessionId: cachedSessionId },
        { Authorization: `Bearer ${aliceSession.token}` }
      ),
      env,
      noCtx
    );
    eq(cachedRes.status, 200, "cached D1 totals returns HTTP 200");
    eq(
      cachedRes.headers.get("Cache-Control"),
      "no-store",
      "receipt-totals sets Cache-Control: no-store"
    );
    const cachedBody = await cachedRes.json();
    eq(cachedBody.ok, true, "cached response ok is true");
    eq(cachedBody.cached, true, "cached response sets cached: true");
    eq(cachedBody.amountSubtotalCents, 4600, "cached subtotal matches D1");
    eq(cachedBody.amountDiscountCents, 460, "cached discount matches D1");
    eq(cachedBody.discountCode, "SAVE10", "cached discountCode matches D1");
    eq(cachedBody.giftCardAppliedCents, 500, "cached giftCardAppliedCents matches D1");
    eq(cachedBody.amountShippingCents, 600, "cached shipping matches D1");
    eq(cachedBody.amountTaxCents, 210, "cached tax matches D1");
    eq(cachedBody.amountTotalCents, 4450, "cached total matches D1");
    eq(stripeCalls.length, 0, "cached D1 totals makes zero Stripe API calls");

    // 6. Missing STRIPE_SECRET_KEY on legacy NULL row -> 503
    const noStripeKeyRes = await worker.fetch(
      post(
        "/api/orders/receipt-totals",
        { sessionId: legacySessionId },
        { Authorization: `Bearer ${aliceSession.token}` }
      ),
      { ...env, STRIPE_SECRET_KEY: "" },
      noCtx
    );
    eq(noStripeKeyRes.status, 503, "legacy NULL row without STRIPE_SECRET_KEY answers 503");
    eq(stripeCalls.length, 0, "missing STRIPE_SECRET_KEY does not call Stripe");

    // 7. Legacy NULL row fetches Stripe, runs backfillOrderTotals, and persists to D1
    const legacyRes = await worker.fetch(
      post(
        "/api/orders/receipt-totals",
        { sessionId: legacySessionId },
        { Authorization: `Bearer ${aliceSession.token}` }
      ),
      env,
      noCtx
    );
    eq(legacyRes.status, 200, "legacy NULL row backfill returns HTTP 200");
    eq(
      legacyRes.headers.get("Cache-Control"),
      "no-store",
      "legacy backfill response sets Cache-Control: no-store"
    );
    const legacyBody = await legacyRes.json();
    eq(legacyBody.ok, true, "legacy backfill response ok is true");
    eq(legacyBody.cached, false, "first backfill sets cached: false");
    eq(legacyBody.amountSubtotalCents, 4600, "backfilled subtotal matches Stripe");
    eq(legacyBody.amountDiscountCents, 500, "backfilled discount matches Stripe");
    eq(legacyBody.discountCode, "SPRING5", "backfilled discountCode matches Stripe");
    eq(legacyBody.giftCardAppliedCents, 0, "backfilled giftCardAppliedCents matches Stripe");
    eq(legacyBody.amountShippingCents, 400, "backfilled shipping matches Stripe");
    eq(legacyBody.amountTaxCents, 200, "backfilled tax matches Stripe");
    eq(legacyBody.amountTotalCents, 4700, "backfilled total preserves D1 amountTotalCents");
    eq(stripeCalls.length, 1, "legacy NULL row fetches Stripe once");

    const persisted = await findOrderForEmailHash(env.STATE_DB, legacySessionId, aliceHash);
    eq(persisted.amountSubtotalCents, 4600, "backfillOrderTotals persisted amount_subtotal in D1");
    eq(persisted.discountCode, "SPRING5", "backfillOrderTotals persisted discount_code in D1");

    // Subsequent request returns cached: true with no additional Stripe call
    const secondLegacyRes = await worker.fetch(
      post(
        "/api/orders/receipt-totals",
        { sessionId: legacySessionId },
        { Authorization: `Bearer ${aliceSession.token}` }
      ),
      env,
      noCtx
    );
    const secondLegacyBody = await secondLegacyRes.json();
    eq(secondLegacyBody.cached, true, "second request after backfill returns cached: true");
    eq(stripeCalls.length, 1, "second request after backfill makes no extra Stripe call");

    // Direct idempotency check: backfillOrderTotals refuses to overwrite non-NULL rows
    const repeatBackfill = await backfillOrderTotals(env.STATE_DB, legacySessionId, aliceHash, {
      amountSubtotalCents: 9999,
      amountDiscountCents: 0,
      discountCode: "OVERWRITE",
      giftCardAppliedCents: 0,
      amountShippingCents: 0,
      amountTaxCents: 0
    });
    eq(repeatBackfill, { updated: false }, "backfillOrderTotals is idempotent once populated");
    const afterRepeat = await findOrderForEmailHash(env.STATE_DB, legacySessionId, aliceHash);
    eq(afterRepeat.amountSubtotalCents, 4600, "repeat backfillOrderTotals does not overwrite D1");

    // 8. Stripe not_found (404) and upstream Stripe error (503)
    const stripe404Res = await worker.fetch(
      post(
        "/api/orders/receipt-totals",
        { sessionId: notFoundSessionId },
        { Authorization: `Bearer ${aliceSession.token}` }
      ),
      env,
      noCtx
    );
    eq(stripe404Res.status, 404, "Stripe not_found maps to HTTP 404");

    const stripe503Res = await worker.fetch(
      post(
        "/api/orders/receipt-totals",
        { sessionId: stripeErrSessionId },
        { Authorization: `Bearer ${aliceSession.token}` }
      ),
      env,
      noCtx
    );
    eq(stripe503Res.status, 503, "upstream Stripe error maps to HTTP 503");

    // 9. Per-IP and per-address rate limits (20 requests / 60s -> 21st returns 429)
    await withFrozenNow(1_760_000_000_000, async () => {
      const rlEnv = await makeEnv();
      await applyMigrations(rlEnv.STATE_DB);

      const ipUser = "ratelimit.ip@example.com";
      const ipUserHash = await hashEmail(ipUser);
      const ipUserToken = await signToken(SIGNING_SECRET, {
        subject: await sealSubject(SIGNING_SECRET, ipUserHash),
        purpose: ORDERS_SESSION_PURPOSE
      });
      await recordOrderRow(rlEnv.STATE_DB, {
        sessionId: "cs_test_rl_ip_0001",
        email: ipUser,
        amountSubtotal: 1800,
        amountTotal: 1800,
        items: [{ name: "Sleep Salve", quantity: 1, unitCents: 1800, productId: "sleep-salve" }]
      });

      const fixedIp = "198.51.100.241";
      let ipOkCount = 0;
      for (let i = 0; i < 20; i++) {
        // Use invalid tokens so only the per-IP counter increments (checked before auth)
        const r = await worker.fetch(
          post(
            "/api/orders/receipt-totals",
            { sessionId: "cs_test_rl_ip_0001" },
            { Authorization: "Bearer invalid-token", "X-Forwarded-For": fixedIp }
          ),
          rlEnv,
          noCtx
        );
        if (r.status === 403) ipOkCount++;
      }
      eq(ipOkCount, 20, "first 20 requests from one IP pass the per-IP rate limiter");
      const ipBlocked = await worker.fetch(
        post(
          "/api/orders/receipt-totals",
          { sessionId: "cs_test_rl_ip_0001" },
          { Authorization: `Bearer ${ipUserToken.token}`, "X-Forwarded-For": fixedIp }
        ),
        rlEnv,
        noCtx
      );
      eq(ipBlocked.status, 429, "21st request from same IP returns HTTP 429");

      // Per-address limit: 20 requests from distinct IPs for the same emailHash -> 21st returns 429
      const addrUser = "ratelimit.addr@example.com";
      const addrUserHash = await hashEmail(addrUser);
      const addrUserToken = await signToken(SIGNING_SECRET, {
        subject: await sealSubject(SIGNING_SECRET, addrUserHash),
        purpose: ORDERS_SESSION_PURPOSE
      });
      await recordOrderRow(rlEnv.STATE_DB, {
        sessionId: "cs_test_rl_addr_01",
        email: addrUser,
        amountSubtotal: 1800,
        amountTotal: 1800,
        items: [{ name: "Sleep Salve", quantity: 1, unitCents: 1800, productId: "sleep-salve" }]
      });

      let addrOkCount = 0;
      for (let i = 0; i < 20; i++) {
        const r = await worker.fetch(
          post(
            "/api/orders/receipt-totals",
            { sessionId: "cs_test_rl_addr_01" },
            {
              Authorization: `Bearer ${addrUserToken.token}`,
              "X-Forwarded-For": `203.0.113.${i + 1}`
            }
          ),
          rlEnv,
          noCtx
        );
        if (r.status === 200) addrOkCount++;
      }
      eq(addrOkCount, 20, "first 20 requests across distinct IPs for one address return 200");
      const addrBlocked = await worker.fetch(
        post(
          "/api/orders/receipt-totals",
          { sessionId: "cs_test_rl_addr_01" },
          { Authorization: `Bearer ${addrUserToken.token}`, "X-Forwarded-For": "203.0.113.99" }
        ),
        rlEnv,
        noCtx
      );
      eq(
        addrBlocked.status,
        429,
        "21st request for same address across fresh IPs returns HTTP 429"
      );
    });
  } finally {
    global.fetch = originalFetch;
  }
}

async function testOrdersSessionHelper() {
  console.log("— workers/routes/orders-session.js shared auth helper");
  const sessionHelper = await import("../workers/routes/orders-session.js");
  const ordersRoute = await import("../workers/routes/orders.js");
  const { sealSubject, sealText, signToken } = await import("../workers/state/magic-link.js");
  const { hashEmail, recordOrder } = await import("../workers/state/retention.js");
  const { ensureSchema } = await import("../workers/state/migrations.js");

  eq(
    ordersRoute.ORDERS_SESSION_PURPOSE,
    sessionHelper.ORDERS_SESSION_PURPOSE,
    "orders.js re-exports ORDERS_SESSION_PURPOSE from orders-session.js"
  );
  eq(
    ordersRoute.ORDERS_SESSION_EMAIL_DOMAIN,
    sessionHelper.ORDERS_SESSION_EMAIL_DOMAIN,
    "orders.js re-exports ORDERS_SESSION_EMAIL_DOMAIN from orders-session.js"
  );

  const secret = "test-orders-session-helper-signing-secret-32-chars";
  const email = "helper-test@example.com";
  const otherEmail = "other-shopper@example.com";
  const emailHash = await hashEmail(email);
  const sealedScope = await sealText(secret, email, sessionHelper.ORDERS_SESSION_EMAIL_DOMAIN);
  const mismatchedScope = await sealText(
    secret,
    otherEmail,
    sessionHelper.ORDERS_SESSION_EMAIL_DOMAIN
  );

  const sessionTok = await signToken(secret, {
    subject: await sealSubject(secret, emailHash),
    purpose: sessionHelper.ORDERS_SESSION_PURPOSE,
    scope: sealedScope,
    ttlSeconds: 600
  });
  const verified = await sessionHelper.verifyOrdersSession(secret, sessionTok.token);
  assert(Boolean(verified), "verifyOrdersSession accepts a valid orders-session token");
  eq(verified.emailHash, emailHash, "verifyOrdersSession unseals emailHash");
  eq(verified.scope, sealedScope, "verifyOrdersSession preserves scope");
  eq(verified.purpose, sessionHelper.ORDERS_SESSION_PURPOSE, "verifyOrdersSession returns purpose");

  // Default purpose rejects a magic-link `orders` token, while explicit purpose accepts it.
  const magicTok = await signToken(secret, {
    subject: await sealSubject(secret, emailHash),
    purpose: ordersRoute.ORDERS_TOKEN_PURPOSE,
    ttlSeconds: 600
  });
  eq(
    await sessionHelper.verifyOrdersSession(secret, magicTok.token),
    null,
    "verifyOrdersSession rejects orders magic-link token under default purpose"
  );
  const verifiedMagic = await sessionHelper.verifyOrdersSession(secret, magicTok.token, {
    purpose: ordersRoute.ORDERS_TOKEN_PURPOSE
  });
  assert(
    Boolean(verifiedMagic),
    "verifyOrdersSession accepts magic-link token with custom purpose"
  );
  eq(verifiedMagic.emailHash, emailHash, "verifyOrdersSession unseals magic-link emailHash");
  eq(verifiedMagic.tokenId, magicTok.tokenId, "verifyOrdersSession returns tokenId for burning");

  // Missing / invalid inputs return null.
  eq(
    await sessionHelper.verifyOrdersSession(secret, ""),
    null,
    "verifyOrdersSession returns null on empty token"
  );
  eq(
    await sessionHelper.verifyOrdersSession("", sessionTok.token),
    null,
    "verifyOrdersSession returns null on missing signing secret"
  );

  // resolveEmailForOrdersSession: sealed-scope fallback + mismatch rejection + D1 priority.
  const db = (await makeEnv()).STATE_DB;
  await ensureSchema(db);
  eq(
    await sessionHelper.resolveEmailForOrdersSession(db, secret, emailHash, sealedScope),
    email,
    "resolveEmailForOrdersSession falls back to verified sealed scope when D1 has no row"
  );
  eq(
    await sessionHelper.resolveEmailForOrdersSession(db, secret, emailHash, mismatchedScope),
    null,
    "resolveEmailForOrdersSession rejects sealed scope whose hash does not match emailHash"
  );
  eq(
    await sessionHelper.resolveEmailForOrdersSession(db, secret, emailHash, null),
    null,
    "resolveEmailForOrdersSession returns null when neither D1 nor scope yields an email"
  );

  await recordOrder(db, {
    orderId: "cs_orders_session_helper_1",
    email,
    totalCents: 1500
  });
  eq(
    await sessionHelper.resolveEmailForOrdersSession(db, secret, emailHash, null),
    email,
    "resolveEmailForOrdersSession resolves email from D1 without needing scope"
  );

  // resolveOrdersSessionEmail: fails before ensureSchema on invalid token, resolves on valid token.
  let schemaTouched = false;
  const untouchedDb = {
    prepare() {
      schemaTouched = true;
      throw new Error("ensureSchema should not run for invalid token");
    },
    exec() {
      schemaTouched = true;
      throw new Error("ensureSchema should not run for invalid token");
    }
  };
  eq(
    await sessionHelper.resolveOrdersSessionEmail(
      { STATE_DB: untouchedDb },
      { signingSecret: secret },
      "v1.bad.token"
    ),
    null,
    "resolveOrdersSessionEmail returns null on invalid token"
  );
  eq(
    schemaTouched,
    false,
    "resolveOrdersSessionEmail does not touch D1/ensureSchema when token verification fails"
  );

  const freshDb = (await makeEnv()).STATE_DB;
  eq(
    await sessionHelper.resolveOrdersSessionEmail(
      { STATE_DB: freshDb },
      { signingSecret: secret },
      sessionTok.token
    ),
    email,
    "resolveOrdersSessionEmail verifies token, ensures schema, and unseals scope email"
  );
}

async function testPickupRemindersCron() {
  console.log("\n15. pickup_market persistence & 24h transactional pickup reminders");
  const { runPickupReminders, pickupReminderEmail, PICKUP_REMINDER_BATCH, PICKUP_REMINDER_JOB } =
    await import("../workers/routes/pickup-reminders.js");
  const { getJobState } = await import("../workers/state/job-state.js");
  const { recordOrderRow, listOrders } = await import("../workers/state/orders.js");
  const { hashEmail, suppressEmail, setEmailPreferences } =
    await import("../workers/state/retention.js");
  const { recordChangeRequest } = await import("../workers/state/change-requests.js");
  const { PICKUP_REMINDER, pickupReminderSendId, orderEmailSent } =
    await import("../workers/state/order-emails.js");
  const { applyMigrations } = await import("../workers/migrations-runner.js");

  const env = await makeEnv();
  await applyMigrations(env.STATE_DB);

  const tomorrowMarket = {
    id: "landrum-farmers-2027-06-12",
    name: "Landrum Farmers Market",
    date: "2027-06-12",
    dateLabel: "Saturday, June 12, 2027",
    time: "8am–12pm",
    venue: "Depot Pavilion",
    address: "221 W Rutherford St",
    location: "Landrum, SC",
    zip: "29356",
    kind: "market",
    status: "upcoming"
  };
  const marketLabel = "Landrum Farmers Market — Saturday, June 12, 2027 (Landrum, SC)";

  const buyerEmail = "pickup-buyer@example.com";
  const bouncedEmail = "bounced-pickup@example.com";
  const cancelledEmail = "cancelled-pickup@example.com";
  const shippedEmail = "shipped-buyer@example.com";

  // Seed pickup orders
  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_pickup_tomorrow_1",
    email: buyerEmail,
    placedAt: 1780000000,
    amountTotalCents: 3200,
    currency: "usd",
    items: [{ name: "Cedar Soap", quantity: 2, unitCents: 1600 }],
    delivery: "pickup",
    pickupMarket: marketLabel
  });
  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_pickup_bounced_1",
    email: bouncedEmail,
    placedAt: 1780000000,
    amountTotalCents: 1600,
    currency: "usd",
    items: [{ name: "Pine Salve", quantity: 1, unitCents: 1600 }],
    delivery: "pickup",
    pickupMarket: marketLabel
  });
  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_pickup_switched_1",
    email: cancelledEmail,
    placedAt: 1780000000,
    amountTotalCents: 1600,
    currency: "usd",
    items: [{ name: "Pine Salve", quantity: 1, unitCents: 1600 }],
    delivery: "pickup",
    pickupMarket: marketLabel
  });
  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_ship_order_1",
    email: shippedEmail,
    placedAt: 1780000000,
    amountTotalCents: 2400,
    currency: "usd",
    items: [{ name: "Cedar Soap", quantity: 1, unitCents: 2400 }],
    delivery: "ship"
  });

  // Verify pickupMarket is persisted and returned by listOrders
  const buyerHash = await hashEmail(buyerEmail);
  const listed = await listOrders(env.STATE_DB, buyerHash);
  eq(listed[0]?.pickupMarket, marketLabel, "listOrders returns persisted pickupMarket");

  // Buyer opted out of marketing emails — transactional reminder MUST still send
  await env.STATE_DB.prepare(
    "INSERT INTO order_signals (order_id, email_hash, email, placed_at) VALUES (?, ?, ?, ?)"
  )
    .bind("cs_pickup_tomorrow_1", buyerHash, buyerEmail, 1780000000000)
    .run();
  await setEmailPreferences(env.STATE_DB, buyerEmail, {
    marketingOptedOut: true,
    topics: { markets: false, restock: false, offers: false }
  });

  // Hard-bounced buyer — MUST be skipped
  const bouncedHash = await hashEmail(bouncedEmail);
  await env.STATE_DB.prepare(
    "INSERT INTO order_signals (order_id, email_hash, email, placed_at) VALUES (?, ?, ?, ?)"
  )
    .bind("cs_pickup_bounced_1", bouncedHash, bouncedEmail, 1780000000000)
    .run();
  await suppressEmail(env.STATE_DB, bouncedEmail, "bounce");

  // Order with active convert_to_shipping hold — MUST be skipped
  const cancelledHash = await hashEmail(cancelledEmail);
  await env.STATE_DB.prepare(
    "INSERT INTO order_signals (order_id, email_hash, email, placed_at) VALUES (?, ?, ?, ?)"
  )
    .bind("cs_pickup_switched_1", cancelledHash, cancelledEmail, 1780000000000)
    .run();
  await recordChangeRequest(env.STATE_DB, {
    id: "YL-CR-PICK-0001",
    sessionId: "cs_pickup_switched_1",
    emailHash: cancelledHash,
    requestType: "convert_to_shipping"
  });

  const sentEmails = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const s = String(url);
    if (s.includes("/assets/data/events.json")) {
      return new Response(JSON.stringify({ upcoming: [tomorrowMarket] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    if (s.includes("/assets/data/content.json")) {
      return new Response(JSON.stringify({ site: { automations: {} } }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    if (s.startsWith("https://api.resend.com/emails")) {
      sentEmails.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({ id: "re_pickup_1" }), { status: 200 });
    }
    return prevFetch(url, opts);
  };

  try {
    // Friday June 11, 2027 at 10:00am EDT (14:00 UTC) -> tomorrow is 2027-06-12
    const nowMs = Date.parse("2027-06-11T14:00:00Z");
    const first = await runPickupReminders(env, {}, nowMs);
    eq(first.sent, 1, "runPickupReminders sends exactly 1 reminder to eligible pickup buyer");
    eq(sentEmails.length, 1, "Resend called once");
    const recipient = Array.isArray(sentEmails[0].to) ? sentEmails[0].to[0] : sentEmails[0].to;
    eq(recipient, buyerEmail, "sent to marketing-opted-out pickup buyer");
    assert(
      sentEmails[0].subject.includes("Landrum Farmers Market"),
      "reminder subject names tomorrow's market"
    );
    assert(
      sentEmails[0].text.includes("Depot Pavilion") && sentEmails[0].text.includes("8am–12pm"),
      "reminder body includes venue and market hours"
    );
    assert(
      !sentEmails[0].text.includes("unsubscribe"),
      "transactional pickup reminder omits marketing unsubscribe footer"
    );

    const sendId = pickupReminderSendId("cs_pickup_tomorrow_1", tomorrowMarket.id);
    assert(
      await orderEmailSent(env.STATE_DB, PICKUP_REMINDER, sendId),
      "records pickup-reminder idempotency marker in order_emails"
    );

    // Second run same day is skipped by job_state; even if job_state cleared, order_emails prevents duplicates
    const alreadyRan = await runPickupReminders(env, {}, nowMs);
    eq(alreadyRan.reason, "already-ran", "second run same day returns already-ran via job_state");
    eq(alreadyRan.day, "2027-06-11", "already-ran reports NY day");

    await env.STATE_DB.prepare("DELETE FROM job_state WHERE job = 'pickup-reminders'").run();
    const second = await runPickupReminders(env, {}, nowMs);
    eq(second.sent, 0, "second run skips already-reminded order via order_emails");
    eq(sentEmails.length, 1, "no duplicate reminder sent");

    // Gate checks: no-database, disabled, too-early, unconfigured, no-market-tomorrow
    const noDbRes = await runPickupReminders({}, {}, nowMs);
    eq(noDbRes.reason, "no-database", "runPickupReminders returns no-database without STATE_DB");

    let siteSettingsPayload = { site: { enablePickupReminders: false, automations: {} } };
    let eventsPayload = { upcoming: [tomorrowMarket] };
    let resendHandler = async (_url, opts) => {
      sentEmails.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({ id: "re_pickup_gate" }), { status: 200 });
    };
    globalThis.fetch = async (url, opts) => {
      const s = String(url);
      if (s.includes("/assets/data/events.json")) {
        return new Response(JSON.stringify(eventsPayload), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (s.includes("/assets/data/content.json")) {
        return new Response(JSON.stringify(siteSettingsPayload), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (s.startsWith("https://api.resend.com/emails")) {
        return resendHandler(url, opts);
      }
      return prevFetch(url, opts);
    };

    const gateEnv = await makeEnv();
    await applyMigrations(gateEnv.STATE_DB);

    const disabledRes = await runPickupReminders(gateEnv, {}, nowMs);
    eq(
      disabledRes.reason,
      "disabled",
      "runPickupReminders returns disabled when enablePickupReminders is false"
    );

    siteSettingsPayload = { site: { automations: { pickupReminderHour: 11 } } };
    const tooEarlyRes = await runPickupReminders(gateEnv, {}, nowMs); // 10:00 AM EDT < 11
    eq(tooEarlyRes.reason, "too-early", "runPickupReminders returns too-early before NY hour");
    eq(tooEarlyRes.day, "2027-06-11", "too-early reports NY day");

    siteSettingsPayload = { site: { automations: {} } };
    const unconfiguredRes = await runPickupReminders({ ...gateEnv, RESEND_API_KEY: "" }, {}, nowMs);
    eq(
      unconfiguredRes.reason,
      "unconfigured",
      "runPickupReminders returns unconfigured without RESEND_API_KEY"
    );

    eventsPayload = { upcoming: [] };
    const noMarketRes = await runPickupReminders(gateEnv, {}, nowMs);
    eq(
      noMarketRes.reason,
      "no-market-tomorrow",
      "runPickupReminders returns no-market-tomorrow when no upcoming market starts tomorrow"
    );
    eq(noMarketRes.markets, 0, "no-market-tomorrow reports 0 markets");

    // HTML escaping in pickupReminderEmail
    const xssMail = pickupReminderEmail(
      {
        ...tomorrowMarket,
        name: "Landrum <script>alert(1)</script> & Co",
        note: 'Look for "rainbow" <img src=x onerror=alert(1)>'
      },
      "ABCD1234",
      "https://yallternativeliving.com",
      "Bring <b onmouseover=alert(1)>your bag</b> & smile!"
    );
    assert(
      !xssMail.html.includes("<script>") &&
        !xssMail.html.includes("<img src=x") &&
        !xssMail.html.includes("<b onmouseover="),
      "pickupReminderEmail HTML escapes unsafe tags in market name, note, and intro"
    );
    assert(
      xssMail.html.includes("&lt;script&gt;alert(1)&lt;/script&gt;") &&
        xssMail.html.includes("&amp; Co") &&
        xssMail.html.includes("&lt;b onmouseover=alert(1)&gt;"),
      "pickupReminderEmail preserves escaped entities in HTML output"
    );

    // Eligibility edge cases: emailForHash fallback, cancel_order hold, rejected change request, market.id matching
    const edgeEnv = await makeEnv();
    await applyMigrations(edgeEnv.STATE_DB);
    eventsPayload = { upcoming: [tomorrowMarket] };

    const hashFallbackEmail = "hash-fallback@example.com";
    const hashFallbackHash = await hashEmail(hashFallbackEmail);
    await recordOrderRow(edgeEnv.STATE_DB, {
      sessionId: "cs_pickup_hash_fallback",
      email: hashFallbackEmail,
      placedAt: 1780000000,
      amountTotalCents: 2000,
      currency: "usd",
      items: [{ name: "Cedar Soap", quantity: 1, unitCents: 2000 }],
      delivery: "pickup",
      pickupMarket: tomorrowMarket.id // matches via market.id
    });
    // No order_signals row for cs_pickup_hash_fallback; only an older order for the same email_hash
    await edgeEnv.STATE_DB.prepare(
      "INSERT INTO order_signals (order_id, email_hash, email, placed_at) VALUES (?, ?, ?, ?)"
    )
      .bind("cs_older_order_same_buyer", hashFallbackHash, hashFallbackEmail, 1770000000000)
      .run();

    const cancelHoldEmail = "cancel-hold@example.com";
    const cancelHoldHash = await hashEmail(cancelHoldEmail);
    await recordOrderRow(edgeEnv.STATE_DB, {
      sessionId: "cs_pickup_cancel_hold",
      email: cancelHoldEmail,
      placedAt: 1780000001,
      amountTotalCents: 2000,
      currency: "usd",
      items: [{ name: "Cedar Soap", quantity: 1, unitCents: 2000 }],
      delivery: "pickup",
      pickupMarket: marketLabel
    });
    await edgeEnv.STATE_DB.prepare(
      "INSERT INTO order_signals (order_id, email_hash, email, placed_at) VALUES (?, ?, ?, ?)"
    )
      .bind("cs_pickup_cancel_hold", cancelHoldHash, cancelHoldEmail, 1780000001000)
      .run();
    await recordChangeRequest(edgeEnv.STATE_DB, {
      id: "YL-CR-PICK-0002",
      sessionId: "cs_pickup_cancel_hold",
      emailHash: cancelHoldHash,
      requestType: "cancel_order",
      status: "pending"
    });

    const rejectedReqEmail = "rejected-req@example.com";
    const rejectedReqHash = await hashEmail(rejectedReqEmail);
    await recordOrderRow(edgeEnv.STATE_DB, {
      sessionId: "cs_pickup_rejected_req",
      email: rejectedReqEmail,
      placedAt: 1780000002,
      amountTotalCents: 2000,
      currency: "usd",
      items: [{ name: "Cedar Soap", quantity: 1, unitCents: 2000 }],
      delivery: "pickup",
      pickupMarket: marketLabel
    });
    await edgeEnv.STATE_DB.prepare(
      "INSERT INTO order_signals (order_id, email_hash, email, placed_at) VALUES (?, ?, ?, ?)"
    )
      .bind("cs_pickup_rejected_req", rejectedReqHash, rejectedReqEmail, 1780000002000)
      .run();
    await recordChangeRequest(edgeEnv.STATE_DB, {
      id: "YL-CR-PICK-0003",
      sessionId: "cs_pickup_rejected_req",
      emailHash: rejectedReqHash,
      requestType: "cancel_order",
      status: "rejected"
    });

    const edgeSent = [];
    resendHandler = async (_url, opts) => {
      edgeSent.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({ id: `re_edge_${edgeSent.length}` }), { status: 200 });
    };
    const edgeRes = await runPickupReminders(edgeEnv, {}, nowMs);
    eq(
      edgeRes.sent,
      2,
      "sends to emailForHash+market.id order and rejected-change-request order, skipping cancel_order hold"
    );
    const edgeRecipients = edgeSent.map((m) => (Array.isArray(m.to) ? m.to[0] : m.to)).sort();
    eq(
      edgeRecipients,
      [hashFallbackEmail, rejectedReqEmail].sort(),
      "emailForHash fallback, market.id match, and rejected change request all receive reminders; cancel_order hold excluded"
    );

    // Partial-run retry: Resend 500 failure + thrown fetch error -> :partial -> next tick retries only unsent
    const retryEnv = await makeEnv();
    await applyMigrations(retryEnv.STATE_DB);
    const retryBuyers = [
      { sid: "cs_retry_1", email: "retry1@example.com" },
      { sid: "cs_retry_2", email: "retry2@example.com" },
      { sid: "cs_retry_3", email: "retry3@example.com" }
    ];
    for (let i = 0; i < retryBuyers.length; i++) {
      const b = retryBuyers[i];
      const h = await hashEmail(b.email);
      await recordOrderRow(retryEnv.STATE_DB, {
        sessionId: b.sid,
        email: b.email,
        placedAt: 1780000100 + i,
        amountTotalCents: 1800,
        currency: "usd",
        items: [{ name: "Sleep Salve", quantity: 1, unitCents: 1800 }],
        delivery: "pickup",
        pickupMarket: marketLabel
      });
      await retryEnv.STATE_DB.prepare(
        "INSERT INTO order_signals (order_id, email_hash, email, placed_at) VALUES (?, ?, ?, ?)"
      )
        .bind(b.sid, h, b.email, (1780000100 + i) * 1000)
        .run();
    }

    const retrySentLog = [];
    let retryTick = 1;
    resendHandler = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      const to = Array.isArray(body.to) ? body.to[0] : body.to;
      if (retryTick === 1 && to === "retry2@example.com") {
        return new Response(JSON.stringify({ message: "upstream 500" }), { status: 500 });
      }
      if (retryTick === 1 && to === "retry3@example.com") {
        throw new Error("simulated network reset");
      }
      retrySentLog.push(to);
      return new Response(JSON.stringify({ id: `re_retry_${retrySentLog.length}` }), {
        status: 200
      });
    };

    const retryFirst = await runPickupReminders(retryEnv, {}, nowMs);
    eq(retryFirst.sent, 1, "partial failure tick sends 1 successful reminder");
    eq(retryFirst.failed, 2, "partial failure tick counts both HTTP 500 and thrown error");
    eq(
      await getJobState(retryEnv.STATE_DB, PICKUP_REMINDER_JOB),
      "2027-06-11:partial",
      "failures write :partial marker to job_state so claimDaily allows retry"
    );

    retryTick = 2;
    const retrySecond = await runPickupReminders(retryEnv, {}, nowMs + 3600_000);
    eq(
      retrySecond.sent,
      2,
      "next tick re-claims :partial and sends the 2 previously failed orders"
    );
    eq(retrySecond.failed, 0, "retry tick finishes with 0 failures");
    eq(
      retrySentLog.slice().sort(),
      ["retry1@example.com", "retry2@example.com", "retry3@example.com"],
      "each buyer receives exactly one reminder across partial-run recovery"
    );
    eq(
      await getJobState(retryEnv.STATE_DB, PICKUP_REMINDER_JOB),
      "2027-06-11",
      "completed retry tick leaves job_state at full NY day"
    );
    const retryThird = await runPickupReminders(retryEnv, {}, nowMs + 7200_000);
    eq(retryThird.reason, "already-ran", "tick after full recovery returns already-ran");

    // Outer catch rollback: unexpected throw inside try block rolls job_state back to :partial
    const throwEnv = await makeEnv();
    await applyMigrations(throwEnv.STATE_DB);
    const prevPrepare = throwEnv.STATE_DB.prepare.bind(throwEnv.STATE_DB);
    let failOrdersSelect = true;
    throwEnv.STATE_DB.prepare = (sql) => {
      if (failOrdersSelect && String(sql).includes("FROM orders o")) {
        return {
          all: async () => {
            throw new Error("simulated D1 read failure");
          }
        };
      }
      return prevPrepare(sql);
    };
    let caughtErr = null;
    try {
      await runPickupReminders(throwEnv, {}, nowMs);
    } catch (err) {
      caughtErr = err;
    }
    assert(
      caughtErr && /simulated D1 read failure/.test(caughtErr.message),
      "unexpected D1 error inside runPickupReminders is rethrown"
    );
    eq(
      await getJobState(throwEnv.STATE_DB, PICKUP_REMINDER_JOB),
      "2027-06-11:partial",
      "unexpected throw rolls job_state back to :partial for next tick retry"
    );
    failOrdersSelect = false;
    const afterRollback = await runPickupReminders(throwEnv, {}, nowMs + 3600_000);
    eq(afterRollback.reason, "ran", "next tick re-claims :partial after rollback and completes");
    eq(
      await getJobState(throwEnv.STATE_DB, PICKUP_REMINDER_JOB),
      "2027-06-11",
      "successful retry after rollback restores full NY day marker"
    );

    // Batch truncation: PICKUP_REMINDER_BATCH + 2 orders -> 2 ticks, zero duplicates
    const batchEnv = await makeEnv();
    await applyMigrations(batchEnv.STATE_DB);
    const totalBatchOrders = PICKUP_REMINDER_BATCH + 2;
    for (let i = 0; i < totalBatchOrders; i++) {
      const sid = `cs_batch_${String(i).padStart(3, "0")}`;
      const bEmail = `batch-${i}@example.com`;
      const h = await hashEmail(bEmail);
      await recordOrderRow(batchEnv.STATE_DB, {
        sessionId: sid,
        email: bEmail,
        placedAt: 1780001000 + i,
        amountTotalCents: 1600,
        currency: "usd",
        items: [{ name: "Pine Salve", quantity: 1, unitCents: 1600 }],
        delivery: "pickup",
        pickupMarket: marketLabel
      });
      await batchEnv.STATE_DB.prepare(
        "INSERT INTO order_signals (order_id, email_hash, email, placed_at) VALUES (?, ?, ?, ?)"
      )
        .bind(sid, h, bEmail, (1780001000 + i) * 1000)
        .run();
    }

    const batchSentRecipients = [];
    resendHandler = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      const to = Array.isArray(body.to) ? body.to[0] : body.to;
      batchSentRecipients.push(to);
      return new Response(JSON.stringify({ id: `re_batch_${batchSentRecipients.length}` }), {
        status: 200
      });
    };

    const batchFirst = await runPickupReminders(batchEnv, {}, nowMs);
    eq(
      batchFirst.sent,
      PICKUP_REMINDER_BATCH,
      "first batch tick caps sends at PICKUP_REMINDER_BATCH"
    );
    eq(batchFirst.truncated, true, "first batch tick marks truncated: true");
    eq(
      await getJobState(batchEnv.STATE_DB, PICKUP_REMINDER_JOB),
      "2027-06-11:partial",
      "truncated batch writes :partial marker to job_state"
    );

    const batchSecond = await runPickupReminders(batchEnv, {}, nowMs + 3600_000);
    eq(batchSecond.sent, 2, "second batch tick sends the remaining 2 orders");
    eq(batchSecond.truncated, false, "second batch tick clears truncated flag");
    eq(
      batchSentRecipients.length,
      totalBatchOrders,
      "total sends across truncated ticks equals total eligible orders"
    );
    eq(
      new Set(batchSentRecipients).size,
      totalBatchOrders,
      "no duplicate reminders sent across truncated batch ticks"
    );
    const batchThird = await runPickupReminders(batchEnv, {}, nowMs + 7200_000);
    eq(batchThird.reason, "already-ran", "third tick after batch completion returns already-ran");
  } finally {
    globalThis.fetch = prevFetch;
  }
}

async function testGiftCardBalancesAndRecipientSignIn() {
  console.log("\n5h. Orders portal live gift card balances, history & recipient sign-in");
  const worker = (await import("../workers/checkout.js")).default;
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { recordGiftCardDelivery } = await import("../workers/state/gift-card-deliveries.js");
  const { deriveGiftCardCode } = await import("../workers/routes/gift-cards.js");
  const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
  const { hashEmail } = await import("../workers/state/retention.js");

  const env = await makeEnv();
  const buyerEmail = "buyer@example.com";
  const recipientEmail = "recipient@example.com";
  const scheduledOnlyEmail = "surprise@example.com";
  const buyerHash = await hashEmail(buyerEmail);

  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_gc_buyer_order_1",
    email: buyerEmail,
    created: 1764300000,
    amountTotalCents: 10000,
    currency: "usd",
    status: "fulfilled",
    items: [{ name: "Digital Gift Card", quantity: 3, unitCents: 2500, kind: "gift-card" }]
  });

  // 1) Sent active card with partial redemption, refund restore, and active hold
  await recordGiftCardDelivery(env.STATE_DB, {
    sessionId: "cs_gc_buyer_order_1",
    unitKey: "0-0",
    buyerEmailHash: buyerHash,
    amountCents: 5000,
    recipientEmail: "Recipient@Example.com",
    senderName: "Jordan M.",
    personalMessage: "Enjoy!",
    status: "sent",
    sentAt: 1764500000000
  });
  const activeCode = await deriveGiftCardCode(
    "cs_gc_buyer_order_1",
    "0-0",
    env.STRIPE_WEBHOOK_SECRET
  );
  const activeLedger = giftCardLedger(env, activeCode);
  await activeLedger.issue({
    code: activeCode,
    initialCents: 5000,
    recipientEmail: recipientEmail,
    source: "stripe_checkout",
    stripePromoId: "promo_gc_active"
  });
  await activeLedger.reserve({ sessionId: "cs_spend_order_B7E49210", cents: 2000 });
  await activeLedger.commit({ sessionId: "cs_spend_order_B7E49210", cents: 1750 });
  await activeLedger.restore({
    chargeId: "ch_refund_01",
    cents: 500,
    sessionId: "cs_spend_order_B7E49210"
  });
  await activeLedger.reserve({ sessionId: "cs_pending_hold_1", cents: 500 });

  // 2) Sent fully depleted card ($0 remaining -> cardStatus "used")
  await recordGiftCardDelivery(env.STATE_DB, {
    sessionId: "cs_gc_buyer_order_1",
    unitKey: "0-1",
    buyerEmailHash: buyerHash,
    amountCents: 2500,
    recipientEmail: recipientEmail,
    senderName: "Jordan M.",
    status: "sent",
    sentAt: 1764400000000
  });
  const usedCode = await deriveGiftCardCode(
    "cs_gc_buyer_order_1",
    "0-1",
    env.STRIPE_WEBHOOK_SECRET
  );
  const usedLedger = giftCardLedger(env, usedCode);
  await usedLedger.issue({
    code: usedCode,
    initialCents: 2500,
    recipientEmail: recipientEmail,
    source: "stripe_checkout",
    stripePromoId: "promo_gc_used"
  });
  await usedLedger.reserve({ sessionId: "cs_spend_full_1", cents: 2500 });
  await usedLedger.commit({ sessionId: "cs_spend_full_1", cents: 2500 });

  // 3) Scheduled (unsent) card for a different recipient -> must NOT unlock recipient sign-in
  await recordGiftCardDelivery(env.STATE_DB, {
    sessionId: "cs_gc_buyer_order_1",
    unitKey: "0-2",
    buyerEmailHash: buyerHash,
    amountCents: 2500,
    recipientEmail: scheduledOnlyEmail,
    senderName: "Jordan M.",
    deliverOn: "2027-06-01",
    deliverAt: 1811851200000,
    status: "scheduled"
  });

  await withMocks(async (calls) => {
    // Scheduled-only recipient gets NO link and NO code
    const schedLinkRes = await worker.fetch(
      new Request("https://yallternativeliving.com/api/orders/request-link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": freshIp(),
          Origin: SITE
        },
        body: JSON.stringify({ email: scheduledOnlyEmail })
      }),
      env,
      collectingCtx().ctx
    );
    eq(schedLinkRes.status, 200, "scheduled-only recipient request-link returns neutral 200");
    eq(calls.resend.length, 0, "scheduled-only recipient receives no sign-in link");

    // Sent gift card recipient with 0 prior orders receives a magic link
    const linkRes = await worker.fetch(
      new Request("https://yallternativeliving.com/api/orders/request-link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": freshIp(),
          Origin: SITE
        },
        body: JSON.stringify({ email: recipientEmail })
      }),
      env,
      {}
    );
    eq(linkRes.status, 200, "gift-card-only recipient request-link returns 200");
    eq(calls.resend.length, 1, "gift-card-only recipient receives magic-link email");
    const linkHtml = (calls.resend[0].message && calls.resend[0].message.html) || "";
    const tokenMatch = /orders\.html\?token=([^"&]+)/.exec(linkHtml);
    assert(Boolean(tokenMatch), "magic-link email contains orders.html?token=...");
    const magicToken = decodeURIComponent(tokenMatch[1]);

    // Sent gift card recipient with 0 prior orders also receives a 6-digit code
    const codeRes = await worker.fetch(
      new Request("https://yallternativeliving.com/api/orders/request-code", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": freshIp(),
          Origin: SITE
        },
        body: JSON.stringify({ email: recipientEmail })
      }),
      env,
      {}
    );
    eq(codeRes.status, 200, "gift-card-only recipient request-code returns 200");
    eq(calls.resend.length, 2, "gift-card-only recipient receives 6-digit code email");

    // Recipient opens GET /api/orders with magic link
    const recipListRes = await worker.fetch(
      new Request(
        `https://yallternativeliving.com/api/orders?token=${encodeURIComponent(magicToken)}`,
        {
          headers: { "CF-Connecting-IP": freshIp(), Origin: SITE }
        }
      ),
      env,
      collectingCtx().ctx
    );
    eq(recipListRes.status, 200, "recipient GET /api/orders returns 200");
    const recipText = await recipListRes.text();
    assert(!recipText.includes(activeCode), "recipient response never leaks active plaintext code");
    assert(!recipText.includes(usedCode), "recipient response never leaks used plaintext code");
    assert(
      !recipText.includes("cs_gc_buyer_order_1"),
      "recipient response never leaks buyer sessionId"
    );
    assert(!recipText.includes("promo_gc_"), "recipient response never leaks Stripe promo ID");
    assert(!recipText.includes("ch_refund_01"), "recipient response never leaks Stripe charge ID");

    const recipData = JSON.parse(recipText);
    eq(recipData.orders.length, 0, "recipient with zero orders gets empty orders array");
    eq(recipData.receivedGiftCards.length, 2, "recipient sees both sent gift cards");
    const rActive = recipData.receivedGiftCards[0];
    eq(rActive.amountCents, 5000, "active received card original amount is 5000");
    eq(rActive.balanceCents, 3250, "active received card live balance is 3250");
    eq(rActive.pendingCents, 500, "active received card pending hold is 500");
    eq(rActive.spentCents, 1750, "active received card spent total is 1750");
    eq(rActive.cardStatus, "active", "active received card status is active");
    eq(rActive.senderName, "Jordan M.", "active received card carries senderName");
    eq(
      rActive.history.map((e) => [e.kind, e.deltaCents, e.balanceAfterCents]),
      [
        ["restore", 500, 3750],
        ["commit", -1750, 3250],
        ["issue", 5000, 5000]
      ],
      "active received card history includes restore, commit (actual spent delta), and issue newest-first"
    );
    assert(
      typeof rActive.history[1].orderRef === "string" && rActive.history[1].orderRef.length === 8,
      "recipient commit entry includes 8-char short orderRef"
    );

    const rUsed = recipData.receivedGiftCards[1];
    eq(rUsed.balanceCents, 0, "depleted received card balance is 0");
    eq(rUsed.cardStatus, "used", "depleted received card status is used");
    eq(
      rUsed.history.map((e) => [e.kind, e.deltaCents, e.balanceAfterCents]),
      [
        ["commit", -2500, 0],
        ["issue", 2500, 2500]
      ],
      "depleted received card keeps dated redemption history"
    );

    // Buyer opens GET /api/orders -> purchased giftCardDeliveries enriched without recipient orderRef or codes
    await worker.fetch(
      new Request("https://yallternativeliving.com/api/orders/request-link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": freshIp(),
          Origin: SITE
        },
        body: JSON.stringify({ email: buyerEmail })
      }),
      env,
      {}
    );
    const buyerTokenMatch = /orders\.html\?token=([^"&]+)/.exec(
      (calls.resend[2].message && calls.resend[2].message.html) || ""
    );
    const buyerToken = decodeURIComponent(buyerTokenMatch[1]);
    const buyerListRes = await worker.fetch(
      new Request(
        `https://yallternativeliving.com/api/orders?token=${encodeURIComponent(buyerToken)}`,
        {
          headers: { "CF-Connecting-IP": freshIp(), Origin: SITE }
        }
      ),
      env,
      collectingCtx().ctx
    );
    eq(buyerListRes.status, 200, "buyer GET /api/orders returns 200");
    const buyerText = await buyerListRes.text();
    assert(!buyerText.includes(activeCode), "buyer response never leaks active plaintext code");
    assert(!buyerText.includes(usedCode), "buyer response never leaks used plaintext code");
    const buyerData = JSON.parse(buyerText);
    const deliveries = buyerData.orders[0].giftCardDeliveries;
    eq(deliveries.length, 3, "buyer sees all 3 purchased gift cards");
    eq(deliveries[0].balanceCents, 3250, "buyer active card has live balance 3250");
    eq(deliveries[0].pendingCents, 500, "buyer active card has pending hold 500");
    eq(deliveries[0].cardStatus, "active", "buyer active card status is active");
    eq(
      deliveries[0].history.some((e) => "orderRef" in e),
      false,
      "buyer gift card history omits recipient orderRef"
    );
    eq(deliveries[1].balanceCents, 0, "buyer depleted card has balance 0");
    eq(deliveries[1].cardStatus, "used", "buyer depleted card status is used");
    eq(deliveries[2].balanceCents, 2500, "buyer scheduled card has full balance 2500");
    eq(deliveries[2].cardStatus, "scheduled", "buyer scheduled card status is scheduled");
  });
}

async function testGiftCardVoidedAndLedgerFailure() {
  console.log("\n5i. Orders portal voided gift cards & Durable Object ledger failure fallback");
  const worker = (await import("../workers/checkout.js")).default;
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { recordGiftCardDelivery } = await import("../workers/state/gift-card-deliveries.js");
  const { deriveGiftCardCode } = await import("../workers/routes/gift-cards.js");
  const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
  const { hashEmail } = await import("../workers/state/retention.js");

  const env = await makeEnv();
  const buyerEmail = "void-buyer@example.com";
  const recipientEmail = "void-recipient@example.com";
  const buyerHash = await hashEmail(buyerEmail);

  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_gc_void_order_1",
    email: buyerEmail,
    created: 1764300000,
    amountTotalCents: 12500,
    currency: "usd",
    status: "fulfilled",
    items: [{ name: "Digital Gift Card", quantity: 3, unitCents: 5000, kind: "gift-card" }]
  });

  // 1) Partially spent then voided card ($50 issued, $15 spent, $35 voided -> cardStatus "voided")
  await recordGiftCardDelivery(env.STATE_DB, {
    sessionId: "cs_gc_void_order_1",
    unitKey: "0-0",
    buyerEmailHash: buyerHash,
    amountCents: 5000,
    recipientEmail,
    senderName: "Taylor K.",
    status: "sent",
    sentAt: 1764500000000
  });
  const voidedCode = await deriveGiftCardCode(
    "cs_gc_void_order_1",
    "0-0",
    env.STRIPE_WEBHOOK_SECRET
  );
  const voidedLedger = giftCardLedger(env, voidedCode);
  await voidedLedger.issue({
    code: voidedCode,
    initialCents: 5000,
    recipientEmail,
    source: "stripe_checkout",
    stripePromoId: "promo_gc_voided"
  });
  await voidedLedger.reserve({ sessionId: "cs_spend_partial_void", cents: 1500 });
  await voidedLedger.commit({ sessionId: "cs_spend_partial_void", cents: 1500 });
  await voidedLedger.void({ reason: "order_refunded", externalId: "re_void_01" });

  // 2) Already fully spent ($25 of $25) then void() called -> voidedCents === 0, stays "used"
  await recordGiftCardDelivery(env.STATE_DB, {
    sessionId: "cs_gc_void_order_1",
    unitKey: "0-1",
    buyerEmailHash: buyerHash,
    amountCents: 2500,
    recipientEmail,
    senderName: "Taylor K.",
    status: "sent",
    sentAt: 1764400000000
  });
  const depletedThenVoidedCode = await deriveGiftCardCode(
    "cs_gc_void_order_1",
    "0-1",
    env.STRIPE_WEBHOOK_SECRET
  );
  const depletedLedger = giftCardLedger(env, depletedThenVoidedCode);
  await depletedLedger.issue({
    code: depletedThenVoidedCode,
    initialCents: 2500,
    recipientEmail,
    source: "stripe_checkout",
    stripePromoId: "promo_gc_depleted_void"
  });
  await depletedLedger.reserve({ sessionId: "cs_spend_all_before_void", cents: 2500 });
  await depletedLedger.commit({ sessionId: "cs_spend_all_before_void", cents: 2500 });
  await depletedLedger.void({ reason: "order_refunded", externalId: "re_void_02" });

  // 3) Sent card whose DO ledger lookup fails (unissued / DO error)
  await recordGiftCardDelivery(env.STATE_DB, {
    sessionId: "cs_gc_void_order_1",
    unitKey: "0-2",
    buyerEmailHash: buyerHash,
    amountCents: 5000,
    recipientEmail,
    senderName: "Morgan P.",
    status: "sent",
    sentAt: 1764350000000
  });
  const failingCode = await deriveGiftCardCode(
    "cs_gc_void_order_1",
    "0-2",
    env.STRIPE_WEBHOOK_SECRET
  );

  // Wrap GIFT_CARD_LEDGER so lookups for failingCode throw a DO error
  const realLedgerNs = env.GIFT_CARD_LEDGER;
  const failingId = realLedgerNs.idFromName(failingCode);
  const envWithFailingDo = {
    ...env,
    GIFT_CARD_LEDGER: {
      idFromName: (name) => realLedgerNs.idFromName(name),
      get: (id) => {
        if (String(id) === String(failingId)) {
          return {
            fetch: async () => {
              throw new Error("simulated Durable Object outage");
            }
          };
        }
        return realLedgerNs.get(id);
      }
    }
  };

  await withMocks(async (calls) => {
    // Recipient magic link + GET /api/orders
    await worker.fetch(
      new Request("https://yallternativeliving.com/api/orders/request-link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": freshIp(),
          Origin: SITE
        },
        body: JSON.stringify({ email: recipientEmail })
      }),
      envWithFailingDo,
      {}
    );
    const recipTokenMatch = /orders\.html\?token=([^"&]+)/.exec(
      (calls.resend[0].message && calls.resend[0].message.html) || ""
    );
    const recipToken = decodeURIComponent(recipTokenMatch[1]);
    const recipRes = await worker.fetch(
      new Request(
        `https://yallternativeliving.com/api/orders?token=${encodeURIComponent(recipToken)}`,
        { headers: { "CF-Connecting-IP": freshIp(), Origin: SITE } }
      ),
      envWithFailingDo,
      collectingCtx().ctx
    );
    eq(recipRes.status, 200, "recipient GET /api/orders returns 200 even with DO failure");
    const recipData = await recipRes.json();
    eq(recipData.receivedGiftCards.length, 3, "recipient sees all 3 sent gift cards");

    // Newest sentAt first: 0-0 (voided), 0-1 (depleted then voided -> used), 0-2 (DO failure)
    const rVoided = recipData.receivedGiftCards[0];
    eq(rVoided.balanceCents, 0, "voided received card has balanceCents 0");
    eq(rVoided.spentCents, 1500, "voided received card preserves spentCents 1500");
    eq(rVoided.voidedCents, 3500, "voided received card exposes voidedCents 3500");
    eq(rVoided.cardStatus, "voided", "voided received card reports cardStatus voided");
    eq(
      rVoided.history.map((e) => [e.kind, e.deltaCents, e.balanceAfterCents]),
      [
        ["void", -3500, 0],
        ["commit", -1500, 3500],
        ["issue", 5000, 5000]
      ],
      "voided received card history includes void, commit, and issue"
    );

    const rDepleted = recipData.receivedGiftCards[1];
    eq(rDepleted.balanceCents, 0, "depleted-then-voided received card has balanceCents 0");
    eq(rDepleted.voidedCents, 0, "depleted-then-voided received card has voidedCents 0");
    eq(rDepleted.cardStatus, "used", "depleted-then-voided received card stays used");

    const rFailed = recipData.receivedGiftCards[2];
    eq(rFailed.amountCents, 5000, "DO-failure received card keeps original amountCents");
    eq(rFailed.senderName, "Morgan P.", "DO-failure received card keeps senderName");
    eq("balanceCents" in rFailed, false, "DO-failure received card omits balanceCents");
    eq("cardStatus" in rFailed, false, "DO-failure received card omits cardStatus");
    eq("voidedCents" in rFailed, false, "DO-failure received card omits voidedCents");
    eq("history" in rFailed, false, "DO-failure received card omits history");

    // Buyer magic link + GET /api/orders
    await worker.fetch(
      new Request("https://yallternativeliving.com/api/orders/request-link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": freshIp(),
          Origin: SITE
        },
        body: JSON.stringify({ email: buyerEmail })
      }),
      envWithFailingDo,
      {}
    );
    const buyerTokenMatch = /orders\.html\?token=([^"&]+)/.exec(
      (calls.resend[1].message && calls.resend[1].message.html) || ""
    );
    const buyerToken = decodeURIComponent(buyerTokenMatch[1]);
    const buyerRes = await worker.fetch(
      new Request(
        `https://yallternativeliving.com/api/orders?token=${encodeURIComponent(buyerToken)}`,
        { headers: { "CF-Connecting-IP": freshIp(), Origin: SITE } }
      ),
      envWithFailingDo,
      collectingCtx().ctx
    );
    eq(buyerRes.status, 200, "buyer GET /api/orders returns 200 even with DO failure");
    const buyerData = await buyerRes.json();
    const deliveries = buyerData.orders[0].giftCardDeliveries;
    eq(deliveries.length, 3, "buyer sees all 3 purchased gift cards");
    eq(deliveries[0].balanceCents, 0, "buyer voided card has balanceCents 0");
    eq(deliveries[0].voidedCents, 3500, "buyer voided card exposes voidedCents 3500");
    eq(deliveries[0].cardStatus, "voided", "buyer voided card reports cardStatus voided");
    eq(deliveries[1].balanceCents, 0, "buyer depleted-then-voided card has balanceCents 0");
    eq(deliveries[1].voidedCents, 0, "buyer depleted-then-voided card has voidedCents 0");
    eq(deliveries[1].cardStatus, "used", "buyer depleted-then-voided card stays used");
    eq("balanceCents" in deliveries[2], false, "buyer DO-failure card omits balanceCents");
    eq("cardStatus" in deliveries[2], false, "buyer DO-failure card omits cardStatus");
  });
}

/* ==========================================================================
   Runner
   ========================================================================== */

(async () => {
  await testOrdersSessionHelper();
  await testMagicLinkSubject();
  await testOrdersState();
  await testCheckoutAndWebhook();
  await testRequestLink();
  await testInlineOrderCodeFlow();
  await testList();
  await testOrderStatusClaimTokenAndEnrichment();
  await testExpressPaymentIntentPostPurchase();
  await testRound3OrderAndHttpGuards();
  await testKitChoiceMetadataAndReorderability();
  await testOrdersEmailPreferences();
  await testOrdersRestockWaitlists();
  await testOrderReceiptTotals();
  await testGiftCardBalancesAndRecipientSignIn();
  await testGiftCardVoidedAndLedgerFailure();
  await testPickupRemindersCron();
  testDocsAndPages();

  const { resetSchemaMemo } = await import("../workers/state/migrations.js");
  resetSchemaMemo();

  if (passed === 0) {
    console.error("\nworker-orders.test.js: NO assertions ran -- that is a failure, not a pass.");
    process.exit(1);
  }
  console.log(`\nworker-orders.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})().catch((err) => {
  console.error("worker-orders.test.js crashed:", err);
  process.exit(1);
});
