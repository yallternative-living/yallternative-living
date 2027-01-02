/**
 * @fileoverview Unit tests for the order-scoped self-serve claim flow:
 *   - workers/state/claims.js          (D1: order_claims table)
 *   - workers/routes/orders.js         (GET /api/orders mints order_claim token & returns claims)
 *   - workers/routes/claims.js         (POST /api/orders/claims)
 *
 * Driven through the REAL entrypoint (`workers/checkout.js`) against the
 * node:sqlite D1 and Durable Object emulators.
 *
 * Run: node scripts/worker-claims.test.js
 */

const { makeNamespace } = require("./lib/d1-emulator.js");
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

const SIGNING_SECRET = "claims-suite-signing-secret-0123456789";
const SITE = "https://yallternativeliving.com";

const freshIp = createIpGenerator("198.51.100");

// Valid minimal image byte headers (16 bytes each)
const JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01
]);
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20
]);
const FAKE_BYTES = new Uint8Array([
  0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00
]);

const makeEnv = createWorkerEnvFactory({
  defaults: {
    SITE_ORIGIN: SITE,
    STRIPE_SECRET_KEY: "sk_test_claims",
    STRIPE_WEBHOOK_SECRET: "whsec_claims",
    RESEND_API_KEY: "re_test_claims",
    MAGIC_LINK_SECRET: SIGNING_SECRET,
    ORDER_NOTIFY_EMAIL: "orders@yallternativeliving.com"
  }
});

async function withMocks(fn, options = {}) {
  const original = global.fetch;
  const calls = { resend: [] };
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
    if (u.includes("products.json") && options.products) {
      return jsonRes(options.products);
    }
    if (u.includes("api.resend.com")) {
      calls.resend.push({ message: JSON.parse(body), headers: (opts && opts.headers) || {} });
      if (options.resendFails) return jsonRes({}, 500);
      return jsonRes({ id: "email_claim_1" });
    }
    return jsonRes({}, 404);
  };
  try {
    return await fn(calls);
  } finally {
    global.fetch = original;
  }
}

async function seedOrder(env, { sessionId, email, created = Date.now() - 86400_000, items }) {
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const normalized = email.trim().toLowerCase();
  const emailHash = await hashEmail(normalized);
  await recordOrderRow(env.STATE_DB, {
    sessionId,
    email: normalized,
    paymentIntent: `pi_${sessionId}`,
    created,
    amountTotal: 4600,
    currency: "usd",
    status: "shipped",
    items: items || [
      {
        name: "Sleep Salve",
        quantity: 2,
        unitCents: 1800,
        productId: "sleep-salve",
        variant: "",
        kind: "product"
      },
      {
        name: "Y'all Tank Top (M)",
        quantity: 1,
        unitCents: 2800,
        productId: "tank-top",
        variant: "M",
        kind: "product"
      }
    ]
  });
  await env.STATE_DB.prepare(
    `INSERT OR IGNORE INTO order_signals (order_id, email, email_hash, product_ids, categories, placed_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(sessionId, normalized, emailHash, "sleep-salve,tank-top", "salves,apparel", created)
    .run();
  return emailHash;
}

async function mintOrdersLinkToken(emailHash, opts = {}) {
  const { sealSubject, signToken } = await import("../workers/state/magic-link.js");
  return signToken(SIGNING_SECRET, {
    subject: await sealSubject(SIGNING_SECRET, emailHash),
    purpose: opts.purpose || "orders",
    ttlSeconds: opts.ttlSeconds || 3600,
    now: opts.now
  });
}

function makeClaimFormData({ sessionId, claimType, resolution, items, notes, photos = [] }) {
  const fd = new FormData();
  if (sessionId !== undefined) fd.append("session_id", sessionId);
  if (claimType !== undefined) fd.append("claim_type", claimType);
  if (resolution !== undefined) fd.append("resolution", resolution);
  if (items !== undefined) fd.append("items", JSON.stringify(items));
  if (notes !== undefined) fd.append("notes", notes);
  for (const p of photos) {
    const blob = new Blob([p.bytes], { type: p.type });
    fd.append("photos", blob, p.name || "photo.jpg");
  }
  return fd;
}

function claimPost(formData, token, extraHeaders = {}) {
  const headers = {
    Origin: SITE,
    "X-Forwarded-For": freshIp(),
    ...extraHeaders
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return new Request(`${SITE}/api/orders/claims`, {
    method: "POST",
    headers,
    body: formData
  });
}

async function main() {
  const worker = (await import("../workers/checkout.js")).default;
  const { verifyToken } = await import("../workers/state/magic-link.js");
  const { detectImageMime } = await import("../workers/routes/claims.js");
  const { SCHEMA_VERSION } = await import("../workers/state/migrations.js");
  const noCtx = { waitUntil: () => {} };

  console.log("\n1. Schema version & magic-byte detection");
  assert(SCHEMA_VERSION >= 11, "SCHEMA_VERSION bumped to at least 11 for order_claims");
  eq(detectImageMime(JPEG_BYTES), "image/jpeg", "detects JPEG magic bytes");
  eq(detectImageMime(PNG_BYTES), "image/png", "detects PNG magic bytes");
  eq(detectImageMime(WEBP_BYTES), "image/webp", "detects WebP magic bytes");
  eq(detectImageMime(FAKE_BYTES), null, "rejects non-image magic bytes (PDF)");

  console.log("\n2. GET /api/orders mints order_claim token (60m TTL) and returns claims");
  const env = await makeEnv();
  const aliceHash = await seedOrder(env, {
    sessionId: "cs_test_claim_alice_1",
    email: "alice@example.com"
  });
  const bobHash = await seedOrder(env, {
    sessionId: "cs_test_claim_bob_1",
    email: "bob@example.com"
  });

  // Seed a pending review-request email for Alice's order
  await env.STATE_DB.prepare(
    `INSERT INTO email_queue (id, kind, email, payload, send_after, status, attempts, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', 0, ?)`
  )
    .bind(
      "review-request:cs_test_claim_alice_1",
      "review-request",
      "alice@example.com",
      JSON.stringify({ orderId: "cs_test_claim_alice_1" }),
      Date.now() + 86400_000,
      Date.now()
    )
    .run();

  let claimToken = "";
  await withMocks(async () => {
    const link = await mintOrdersLinkToken(aliceHash);
    const res = await worker.fetch(
      new Request(`${SITE}/api/orders?token=${encodeURIComponent(link.token)}`, {
        method: "GET",
        headers: { Accept: "application/json", "X-Forwarded-For": freshIp() }
      }),
      env,
      noCtx
    );
    eq(res.status, 200, "GET /api/orders succeeds");
    const data = await res.json();
    assert(
      typeof data.claimToken === "string" && data.claimToken.length > 20,
      "returns claimToken"
    );
    const verified = await verifyToken(SIGNING_SECRET, data.claimToken, { purpose: "order_claim" });
    eq(verified.valid, true, "claimToken verifies for purpose 'order_claim'");
    const ttl = verified.expiresAt - Math.floor(Date.now() / 1000);
    assert(ttl > 3500 && ttl <= 3605, `claimToken TTL is ~60 minutes (got ${ttl}s)`);
    eq(data.claims, [], "initial claims list is empty");
    eq(data.orders[0].claims, [], "order card starts with empty claims array");
    claimToken = data.claimToken;
  });

  console.log("\n3. Token & ownership enforcement (403)");
  await withMocks(async () => {
    const fd = makeClaimFormData({
      sessionId: "cs_test_claim_alice_1",
      claimType: "exchange",
      resolution: "exchange",
      items: [{ index: 1, quantity: 1 }]
    });
    const noTok = await worker.fetch(claimPost(fd, ""), env, noCtx);
    eq(noTok.status, 403, "rejects missing token with 403");

    const wrongPurpose = await mintOrdersLinkToken(aliceHash, { purpose: "orders" });
    const badPurpose = await worker.fetch(claimPost(fd, wrongPurpose.token), env, noCtx);
    eq(badPurpose.status, 403, "rejects wrong-purpose token with 403");

    const expired = await mintOrdersLinkToken(aliceHash, {
      purpose: "order_claim",
      ttlSeconds: 60,
      now: Date.now() - 120_000
    });
    const expRes = await worker.fetch(claimPost(fd, expired.token), env, noCtx);
    eq(expRes.status, 403, "rejects expired token with 403");

    const bobFd = makeClaimFormData({
      sessionId: "cs_test_claim_bob_1",
      claimType: "exchange",
      resolution: "exchange",
      items: [{ index: 0, quantity: 1 }]
    });
    const wrongOwner = await worker.fetch(claimPost(bobFd, claimToken), env, noCtx);
    eq(wrongOwner.status, 403, "rejects order belonging to another email_hash with 403");
  });

  console.log("\n4. Item & photo validation (400 / 413)");
  const { RateLimitCounter } = await import("../workers/state/rate-limit.js");
  await withMocks(async () => {
    const valEnv = { ...env, RATE_LIMIT_COUNTER: makeNamespace(RateLimitCounter) };
    // Missing photo for damaged claim
    const noPhoto = await worker.fetch(
      claimPost(
        makeClaimFormData({
          sessionId: "cs_test_claim_alice_1",
          claimType: "damaged",
          resolution: "replacement",
          items: [{ index: 0, quantity: 1 }]
        }),
        claimToken
      ),
      valEnv,
      noCtx
    );
    eq(noPhoto.status, 400, "damaged claim without photo returns 400");

    // Wrong item without photo
    const wrongItemNoPhoto = await worker.fetch(
      claimPost(
        makeClaimFormData({
          sessionId: "cs_test_claim_alice_1",
          claimType: "wrong_item",
          resolution: "refund",
          items: [{ index: 0, quantity: 1 }]
        }),
        claimToken
      ),
      valEnv,
      noCtx
    );
    eq(wrongItemNoPhoto.status, 400, "wrong_item claim without photo returns 400");

    // Spoofed MIME type (PDF bytes labeled image/jpeg)
    const spoofed = await worker.fetch(
      claimPost(
        makeClaimFormData({
          sessionId: "cs_test_claim_alice_1",
          claimType: "damaged",
          resolution: "replacement",
          items: [{ index: 0, quantity: 1 }],
          photos: [{ bytes: FAKE_BYTES, type: "image/jpeg", name: "evil.jpg" }]
        }),
        claimToken
      ),
      valEnv,
      noCtx
    );
    eq(spoofed.status, 400, "rejects spoofed MIME / bad magic bytes with 400");

    // Unsupported MIME type
    const badMime = await worker.fetch(
      claimPost(
        makeClaimFormData({
          sessionId: "cs_test_claim_alice_1",
          claimType: "damaged",
          resolution: "replacement",
          items: [{ index: 0, quantity: 1 }],
          photos: [{ bytes: JPEG_BYTES, type: "image/gif", name: "anim.gif" }]
        }),
        claimToken
      ),
      valEnv,
      noCtx
    );
    eq(badMime.status, 400, "rejects unsupported MIME type with 400");

    // Over 3 photos (fresh counter so per-email-hash limit doesn't mask validation)
    const valEnv2 = { ...env, RATE_LIMIT_COUNTER: makeNamespace(RateLimitCounter) };
    const tooMany = await worker.fetch(
      claimPost(
        makeClaimFormData({
          sessionId: "cs_test_claim_alice_1",
          claimType: "damaged",
          resolution: "replacement",
          items: [{ index: 0, quantity: 1 }],
          photos: [
            { bytes: JPEG_BYTES, type: "image/jpeg", name: "1.jpg" },
            { bytes: PNG_BYTES, type: "image/png", name: "2.png" },
            { bytes: WEBP_BYTES, type: "image/webp", name: "3.webp" },
            { bytes: JPEG_BYTES, type: "image/jpeg", name: "4.jpg" }
          ]
        }),
        claimToken
      ),
      valEnv2,
      noCtx
    );
    eq(tooMany.status, 400, "rejects > 3 photos with 400");

    // Single file > 4 MB
    const over4Mb = new Uint8Array(4 * 1024 * 1024 + 16);
    over4Mb.set(JPEG_BYTES, 0);
    const bigFile = await worker.fetch(
      claimPost(
        makeClaimFormData({
          sessionId: "cs_test_claim_alice_1",
          claimType: "damaged",
          resolution: "replacement",
          items: [{ index: 0, quantity: 1 }],
          photos: [{ bytes: over4Mb, type: "image/jpeg", name: "huge.jpg" }]
        }),
        claimToken
      ),
      valEnv2,
      noCtx
    );
    eq(bigFile.status, 413, "rejects file > 4 MB with 413");

    // Total > 10 MB (3 x 3.6 MB = 10.8 MB)
    const big36 = new Uint8Array(Math.floor(3.6 * 1024 * 1024));
    big36.set(PNG_BYTES, 0);
    const over10Mb = await worker.fetch(
      claimPost(
        makeClaimFormData({
          sessionId: "cs_test_claim_alice_1",
          claimType: "damaged",
          resolution: "replacement",
          items: [{ index: 0, quantity: 1 }],
          photos: [
            { bytes: big36, type: "image/png", name: "a.png" },
            { bytes: big36, type: "image/png", name: "b.png" },
            { bytes: big36, type: "image/png", name: "c.png" }
          ]
        }),
        claimToken
      ),
      valEnv2,
      noCtx
    );
    eq(over10Mb.status, 413, "rejects total photo payload > 10 MB with 413");

    // Quantity exceeding ordered quantity
    const badQty = await worker.fetch(
      claimPost(
        makeClaimFormData({
          sessionId: "cs_test_claim_alice_1",
          claimType: "exchange",
          resolution: "exchange",
          items: [{ index: 1, quantity: 5 }]
        }),
        claimToken
      ),
      valEnv2,
      noCtx
    );
    eq(badQty.status, 400, "rejects quantity exceeding ordered line quantity");

    // Non-existent item
    const badItem = await worker.fetch(
      claimPost(
        makeClaimFormData({
          sessionId: "cs_test_claim_alice_1",
          claimType: "exchange",
          resolution: "exchange",
          items: [{ productId: "not-in-order", quantity: 1 }]
        }),
        claimToken
      ),
      valEnv2,
      noCtx
    );
    eq(badItem.status, 400, "rejects item not in order's line_items_json");

    // 6th request on valEnv2 hits per-email-hash rate limit (429)
    const limited = await worker.fetch(
      claimPost(
        makeClaimFormData({
          sessionId: "cs_test_claim_alice_1",
          claimType: "exchange",
          resolution: "exchange",
          items: [{ index: 1, quantity: 1 }]
        }),
        claimToken
      ),
      valEnv2,
      noCtx
    );
    eq(limited.status, 429, "enforces per-email-hash rate limit with 429");
  });

  // Reset rate limiter for the happy-path suite
  env.RATE_LIMIT_COUNTER = makeNamespace(RateLimitCounter);

  console.log(
    "\n5. Valid damaged claim: D1 insert, Resend emails with attachments, review email skipped"
  );
  let damageRef = "";
  await withMocks(async (calls) => {
    const res = await worker.fetch(
      claimPost(
        makeClaimFormData({
          sessionId: "cs_test_claim_alice_1",
          claimType: "damaged",
          resolution: "replacement",
          items: [{ index: 0, quantity: 1 }],
          notes: "Glass jar arrived cracked inside the box.",
          photos: [
            { bytes: JPEG_BYTES, type: "image/jpeg", name: "jar.jpg" },
            { bytes: WEBP_BYTES, type: "image/webp", name: "box.webp" }
          ]
        }),
        claimToken
      ),
      env,
      noCtx
    );
    eq(res.status, 200, "valid damaged claim returns 200");
    const body = await res.json();
    eq(body.ok, true, "response ok: true");
    assert(
      /^YL-RC-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(body.reference),
      `valid reference format: ${body.reference}`
    );
    eq(body.emailed, true, "buyer confirmation email delivered");
    damageRef = body.reference;

    // Verify D1 row
    const row = await env.STATE_DB.prepare("SELECT * FROM order_claims WHERE id = ?")
      .bind(damageRef)
      .first();
    assert(Boolean(row), "claim row inserted into order_claims");
    eq(row.session_id, "cs_test_claim_alice_1", "row session_id matches");
    eq(row.email_hash, aliceHash, "row email_hash matches");
    eq(row.claim_type, "damaged", "row claim_type matches");
    eq(row.resolution, "replacement", "row resolution matches");
    eq(row.photo_count, 2, "row photo_count recorded (no binary stored)");
    eq(row.status, "submitted", "row status is submitted");

    // Verify Resend emails (owner + buyer)
    eq(calls.resend.length, 2, "sent 2 emails (owner notification + buyer confirmation)");
    const ownerEmail = calls.resend[0].message;
    const buyerEmail = calls.resend[1].message;
    eq(ownerEmail.to, "orders@yallternativeliving.com", "owner email goes to ORDER_NOTIFY_EMAIL");
    eq(ownerEmail.reply_to, "alice@example.com", "owner email reply_to is resolved buyer email");
    assert(
      Array.isArray(ownerEmail.attachments) && ownerEmail.attachments.length === 2,
      "owner email carries 2 attachments"
    );
    eq(
      ownerEmail.attachments[0].content_type,
      "image/jpeg",
      "attachment 1 content_type is image/jpeg"
    );
    eq(
      ownerEmail.attachments[1].content_type,
      "image/webp",
      "attachment 2 content_type is image/webp"
    );
    assert(ownerEmail.text.includes(damageRef), "owner email includes claim reference");
    assert(ownerEmail.text.includes("Sleep Salve"), "owner email includes verified item name");

    eq(buyerEmail.to, "alice@example.com", "buyer confirmation goes to resolved buyer email");
    assert(buyerEmail.text.includes(damageRef), "buyer confirmation includes YL-RC reference");
    assert(
      !buyerEmail.text.includes("Glass jar arrived cracked"),
      "buyer confirmation is fixed-text (does not echo user notes)"
    );

    // Verify pending review-request email was skipped
    const queued = await env.STATE_DB.prepare(
      "SELECT status FROM email_queue WHERE id = 'review-request:cs_test_claim_alice_1'"
    ).first();
    eq(queued.status, "skipped", "pending review-request email marked skipped for damaged claim");
  });

  console.log("\n6. Duplicate active claim rejected (409) & reopening orders.html shows claim");
  await withMocks(async () => {
    const dup = await worker.fetch(
      claimPost(
        makeClaimFormData({
          sessionId: "cs_test_claim_alice_1",
          claimType: "damaged",
          resolution: "refund",
          items: [{ index: 0, quantity: 1 }],
          photos: [{ bytes: PNG_BYTES, type: "image/png", name: "again.png" }]
        }),
        claimToken
      ),
      env,
      noCtx
    );
    eq(dup.status, 409, "duplicate active claim for same order + claim_type returns 409");
    const dupBody = await dup.json();
    eq(dupBody.reference, damageRef, "409 response references existing active claim");

    // Reopen GET /api/orders with a fresh magic link
    const freshLink = await mintOrdersLinkToken(aliceHash);
    const listRes = await worker.fetch(
      new Request(`${SITE}/api/orders?token=${encodeURIComponent(freshLink.token)}`, {
        method: "GET",
        headers: { Accept: "application/json", "X-Forwarded-For": freshIp() }
      }),
      env,
      noCtx
    );
    eq(listRes.status, 200, "fresh magic link opens order history");
    const listData = await listRes.json();
    eq(listData.orders[0].claims.length, 1, "order card includes submitted claim");
    eq(listData.orders[0].claims[0].id, damageRef, "returned claim has matching YL-RC reference");
    eq(listData.orders[0].claims[0].status, "submitted", "returned claim has status submitted");
  });

  console.log("\n7. Exchange claim works without photos and does NOT cancel review emails");
  await withMocks(async (calls) => {
    await env.STATE_DB.prepare(
      `INSERT INTO email_queue (id, kind, email, payload, send_after, status, attempts, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', 0, ?)`
    )
      .bind(
        "review-request:cs_test_claim_bob_1",
        "review-request",
        "bob@example.com",
        JSON.stringify({ orderId: "cs_test_claim_bob_1" }),
        Date.now() + 86400_000,
        Date.now()
      )
      .run();

    const bobClaimToken = (
      await mintOrdersLinkToken(bobHash, { purpose: "order_claim", ttlSeconds: 3600 })
    ).token;
    const res = await worker.fetch(
      claimPost(
        makeClaimFormData({
          sessionId: "cs_test_claim_bob_1",
          claimType: "exchange",
          resolution: "exchange",
          items: [{ index: 1, quantity: 1 }],
          notes: "Need size L instead of M."
        }),
        bobClaimToken
      ),
      env,
      noCtx
    );
    eq(res.status, 200, "exchange claim without photos returns 200");
    eq(calls.resend.length, 2, "exchange claim sends owner + buyer emails");
    assert(!calls.resend[0].message.attachments, "no attachments key when 0 photos uploaded");

    const queued = await env.STATE_DB.prepare(
      "SELECT status FROM email_queue WHERE id = 'review-request:cs_test_claim_bob_1'"
    ).first();
    eq(queued.status, "pending", "exchange claim leaves pending review-request email untouched");
  });

  console.log("\n8. Claim status updates, batched reads, and reopening claims after closure");
  await withMocks(async () => {
    const { updateClaimStatus, listClaimsBySessions, listClaimsForSession, findActiveClaim } =
      await import("../workers/state/claims.js");

    // Batched lookup returns Alice's and Bob's claims in one helper call
    const bySession = await listClaimsBySessions(env.STATE_DB, [
      "cs_test_claim_alice_1",
      "cs_test_claim_bob_1"
    ]);
    eq(
      (bySession.get("cs_test_claim_alice_1") || []).length,
      1,
      "listClaimsBySessions returns Alice's claim"
    );
    eq(
      (bySession.get("cs_test_claim_bob_1") || []).length,
      1,
      "listClaimsBySessions returns Bob's claim"
    );

    // Move Alice's claim submitted -> under_review -> resolved with resolutionNote
    const step1 = await updateClaimStatus(env.STATE_DB, {
      id: damageRef,
      status: "under_review",
      resolutionNote: "Inspecting the photos now."
    });
    eq(step1.ok, true, "submitted -> under_review succeeds");
    eq(step1.claim.status, "under_review", "status updated to under_review");
    eq(step1.claim.resolutionNote, "Inspecting the photos now.", "resolutionNote stored");

    const step2 = await updateClaimStatus(env.STATE_DB, {
      id: damageRef,
      status: "resolved",
      resolutionNote: "Replacement shipped via USPS."
    });
    eq(step2.ok, true, "under_review -> resolved succeeds");
    eq(step2.claim.status, "resolved", "status updated to resolved");
    eq(step2.claim.resolutionNote, "Replacement shipped via USPS.", "resolutionNote updated");

    // Editing a closed claim fails with already_closed
    const blocked = await updateClaimStatus(env.STATE_DB, {
      id: damageRef,
      status: "under_review"
    });
    eq(blocked.ok, false, "closed claim cannot be updated");
    eq(blocked.reason, "already_closed", "closed claim returns already_closed");

    // listClaimsForSession exposes updatedAt and resolutionNote
    const aliceClaims = await listClaimsForSession(env.STATE_DB, "cs_test_claim_alice_1");
    eq(aliceClaims[0].status, "resolved", "listClaimsForSession returns resolved status");
    eq(
      aliceClaims[0].resolutionNote,
      "Replacement shipped via USPS.",
      "listClaimsForSession returns resolutionNote"
    );
    assert(aliceClaims[0].updatedAt >= aliceClaims[0].createdAt, "updatedAt is populated");

    // Active claim lock is released once resolved, so a follow-up claim is allowed
    const activeAfterClose = await findActiveClaim(
      env.STATE_DB,
      "cs_test_claim_alice_1",
      "damaged"
    );
    eq(activeAfterClose, null, "findActiveClaim ignores resolved claim");

    const claimToken = (
      await mintOrdersLinkToken(aliceHash, { purpose: "order_claim", ttlSeconds: 3600 })
    ).token;
    const followUp = await worker.fetch(
      claimPost(
        makeClaimFormData({
          sessionId: "cs_test_claim_alice_1",
          claimType: "damaged",
          resolution: "refund",
          items: [{ index: 0, quantity: 1 }],
          photos: [{ bytes: PNG_BYTES, type: "image/png", name: "followup.png" }]
        }),
        claimToken
      ),
      env,
      noCtx
    );
    eq(followUp.status, 200, "follow-up claim succeeds after prior claim is resolved");
  });

  console.log("\n9. Exchange requestedVariant validation, persistence, and email formatting");
  const staticProductsCatalog = {
    products: [
      {
        id: "tank-top",
        name: "Y'all Tank Top",
        variants: {
          name: "Size",
          options: [{ label: "S" }, { label: "M" }, { label: "L" }, { label: "1X" }]
        }
      },
      {
        id: "sleep-salve",
        name: "Sleep Salve"
      }
    ]
  };
  const claireHash = await seedOrder(env, {
    sessionId: "cs_test_claim_exchange_1",
    email: "claire@example.com"
  });
  await withMocks(
    async (calls) => {
      const claimToken = (
        await mintOrdersLinkToken(claireHash, { purpose: "order_claim", ttlSeconds: 3600 })
      ).token;

      // Missing requestedVariant on multi-variant item -> 400
      const missingRes = await worker.fetch(
        claimPost(
          makeClaimFormData({
            sessionId: "cs_test_claim_exchange_1",
            claimType: "exchange",
            resolution: "exchange",
            items: [{ index: 1, quantity: 1 }]
          }),
          claimToken
        ),
        env,
        noCtx
      );
      eq(
        missingRes.status,
        400,
        "exchange missing requestedVariant for multi-variant item returns 400"
      );

      // Unknown requestedVariant -> 400
      const unknownRes = await worker.fetch(
        claimPost(
          makeClaimFormData({
            sessionId: "cs_test_claim_exchange_1",
            claimType: "exchange",
            resolution: "exchange",
            items: [{ index: 1, quantity: 1, requestedVariant: "XXL" }]
          }),
          claimToken
        ),
        env,
        noCtx
      );
      eq(unknownRes.status, 400, "exchange with unknown requestedVariant returns 400");

      // Identical requestedVariant -> 400
      const sameRes = await worker.fetch(
        claimPost(
          makeClaimFormData({
            sessionId: "cs_test_claim_exchange_1",
            claimType: "exchange",
            resolution: "exchange",
            items: [{ index: 1, quantity: 1, requestedVariant: "M" }]
          }),
          claimToken
        ),
        env,
        noCtx
      );
      eq(sameRes.status, 400, "exchange with identical requestedVariant returns 400");

      // Valid requestedVariant + single-variant item without requestedVariant -> 200
      const secretNote = "PRIVATE-FREE-TEXT-NOTE-NEVER-ECHO-TO-BUYER";
      const okRes = await worker.fetch(
        claimPost(
          makeClaimFormData({
            sessionId: "cs_test_claim_exchange_1",
            claimType: "exchange",
            resolution: "exchange",
            items: [
              { index: 1, quantity: 1, requestedVariant: "l" },
              { index: 0, quantity: 1 }
            ],
            notes: secretNote
          }),
          claimToken
        ),
        env,
        noCtx
      );
      eq(
        okRes.status,
        200,
        "valid exchange with requestedVariant + single-variant item returns 200"
      );
      const okBody = await okRes.json();
      eq(
        okBody.claim.items[0].requestedVariant,
        "L",
        "canonical catalog requestedVariant returned in claim.items"
      );
      eq(
        okBody.claim.items[1].requestedVariant,
        undefined,
        "single-variant item omits requestedVariant"
      );

      // Persisted in D1 order_claims.items_json
      const stored = await env.STATE_DB.prepare(`SELECT items_json FROM order_claims WHERE id = ?`)
        .bind(okBody.reference)
        .first();
      const storedItems = JSON.parse(stored.items_json);
      eq(
        storedItems[0].requestedVariant,
        "L",
        "requestedVariant persisted in order_claims.items_json"
      );

      // Both owner triage email and buyer confirmation email show structured exchange transition
      eq(calls.resend.length, 2, "exchange sends owner triage + buyer confirmation email");
      const ownerMsg = calls.resend[0].message;
      const buyerMsg = calls.resend[1].message;
      assert(
        ownerMsg.html.includes("(M) &rarr; L") && ownerMsg.text.includes("(M) -> L"),
        "owner triage email displays ordered variant -> requestedVariant"
      );
      assert(ownerMsg.text.includes(secretNote), "owner triage email includes buyer notes");
      assert(
        buyerMsg.html.includes("(M) &rarr; L") && buyerMsg.text.includes("(M) -> L"),
        "buyer confirmation email displays structured replacement variant"
      );
      assert(
        !buyerMsg.html.includes(secretNote) && !buyerMsg.text.includes(secretNote),
        "buyer confirmation email NEVER echoes raw free-text notes"
      );
    },
    { products: staticProductsCatalog }
  );

  console.log("\n10. Buyer vs gift-recipient claim isolation");
  {
    const { listClaimsForOrders, listClaimsForSession, recordClaim } =
      await import("../workers/state/claims.js");

    const giftBuyerHash = await seedOrder(env, {
      sessionId: "cs_test_claim_gift_iso_1",
      email: "giftbuyer@example.com"
    });

    await recordClaim(env.STATE_DB, {
      id: "YL-RC-ISO1-BUY1",
      sessionId: "cs_test_claim_gift_iso_1",
      emailHash: giftBuyerHash,
      claimType: "damaged",
      resolution: "replacement",
      items: [
        {
          name: "Sleep Salve",
          quantity: 1,
          unitCents: 1800,
          productId: "sleep-salve",
          variant: ""
        }
      ],
      photoCount: 1,
      isGiftRecipient: false
    });
    await recordClaim(env.STATE_DB, {
      id: "YL-RC-ISO1-GFT1",
      sessionId: "cs_test_claim_gift_iso_1",
      emailHash: giftBuyerHash,
      claimType: "exchange",
      resolution: "exchange",
      items: [
        {
          name: "Y'all Tank Top (M)",
          quantity: 1,
          unitCents: 2800,
          productId: "tank-top",
          variant: "M",
          requestedVariant: "L"
        }
      ],
      photoCount: 0,
      isGiftRecipient: true
    });

    // Buyer listClaimsForOrders excludes is_gift_recipient = 1 in BOTH SQL branches
    const scopedBuyerClaims = await listClaimsForOrders(env.STATE_DB, giftBuyerHash, [
      "cs_test_claim_gift_iso_1"
    ]);
    eq(
      scopedBuyerClaims.map((c) => c.id),
      ["YL-RC-ISO1-BUY1"],
      "listClaimsForOrders with sessionIds excludes is_gift_recipient = 1 claims"
    );

    const unscopedBuyerClaims = await listClaimsForOrders(env.STATE_DB, giftBuyerHash);
    eq(
      unscopedBuyerClaims.map((c) => c.id),
      ["YL-RC-ISO1-BUY1"],
      "listClaimsForOrders without sessionIds excludes is_gift_recipient = 1 claims"
    );

    // Gift-recipient listClaimsForSession(..., { giftRecipientOnly: true }) isolates recipient claims & strips prices
    const recipientOnlyClaims = await listClaimsForSession(
      env.STATE_DB,
      "cs_test_claim_gift_iso_1",
      { giftRecipientOnly: true }
    );
    eq(
      recipientOnlyClaims.map((c) => c.id),
      ["YL-RC-ISO1-GFT1"],
      "listClaimsForSession({ giftRecipientOnly: true }) returns only is_gift_recipient = 1 claims"
    );
    eq(
      recipientOnlyClaims[0].items[0].unitCents,
      undefined,
      "gift-recipient claim items omit unitCents pricing"
    );
    eq(
      recipientOnlyClaims[0].items[0].requestedVariant,
      "L",
      "gift-recipient claim items preserve requestedVariant"
    );

    // Default listClaimsForSession returns both claims for the session
    const allSessionClaims = await listClaimsForSession(env.STATE_DB, "cs_test_claim_gift_iso_1");
    eq(
      allSessionClaims.map((c) => c.id).sort(),
      ["YL-RC-ISO1-BUY1", "YL-RC-ISO1-GFT1"],
      "listClaimsForSession without giftRecipientOnly returns all session claims"
    );

    // End-to-end GET /api/orders hides gift-recipient claims from buyer order history
    await withMocks(async () => {
      const link = await mintOrdersLinkToken(giftBuyerHash);
      const res = await worker.fetch(
        new Request(`${SITE}/api/orders?token=${encodeURIComponent(link.token)}`, {
          method: "GET",
          headers: { Accept: "application/json", "X-Forwarded-For": freshIp() }
        }),
        env,
        noCtx
      );
      eq(res.status, 200, "GET /api/orders succeeds for gift buyer");
      const data = await res.json();
      eq(
        data.claims.map((c) => c.id),
        ["YL-RC-ISO1-BUY1"],
        "GET /api/orders top-level claims exclude gift-recipient claims"
      );
      eq(
        data.orders[0].claims.map((c) => c.id),
        ["YL-RC-ISO1-BUY1"],
        "GET /api/orders card claims exclude gift-recipient claims"
      );
    });
  }

  // ── 12. missing_item & lost_in_transit claims (0 photos + review-email suppression) ──
  console.log("\n12. missing_item & lost_in_transit claims (0 photos + review-email suppression)");
  {
    const nrEnv = await makeEnv();
    const email = "nonreceipt@example.com";
    const missingSid = "cs_test_claim_missing_1";
    const lostSid = "cs_test_claim_lost_1";
    const emailHash = await seedOrder(nrEnv, { sessionId: missingSid, email });
    await seedOrder(nrEnv, { sessionId: lostSid, email });

    // Seed pending post-purchase review emails for both orders
    for (const sid of [missingSid, lostSid]) {
      await nrEnv.STATE_DB.prepare(
        `INSERT INTO email_queue (id, kind, email, payload, send_after, status, attempts, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', 0, ?)`
      )
        .bind(
          `review-request:${sid}`,
          "review-request",
          email,
          JSON.stringify({ orderId: sid }),
          Date.now() + 86400_000,
          Date.now()
        )
        .run();
    }

    await withMocks(async (calls) => {
      const minted = await mintOrdersLinkToken(emailHash, { purpose: "order_claim" });
      const nrToken = minted.token;

      // Submit missing_item with zero photos
      const missingRes = await worker.fetch(
        claimPost(
          makeClaimFormData({
            sessionId: missingSid,
            claimType: "missing_item",
            resolution: "replacement",
            items: [{ index: 0, quantity: 1 }],
            notes: "Packing slip listed 2 jars, box had 1."
          }),
          nrToken
        ),
        nrEnv,
        noCtx
      );
      eq(missingRes.status, 200, "missing_item claim with 0 photos returns 200");
      const missingBody = await missingRes.json();
      assert(
        /^YL-RC-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(missingBody.reference),
        "missing_item returns YL-RC reference"
      );
      eq(missingBody.claim.claimType, "missing_item", "missing_item claimType persisted");
      eq(missingBody.claim.photoCount, 0, "missing_item records photoCount = 0");

      const missingRow = await nrEnv.STATE_DB.prepare("SELECT status FROM email_queue WHERE id = ?")
        .bind(`review-request:${missingSid}`)
        .first();
      eq(
        missingRow && missingRow.status,
        "skipped",
        "missing_item claim suppresses pending review-request email"
      );

      // Duplicate active missing_item claim on same order is rejected with 409
      const dupMissing = await worker.fetch(
        claimPost(
          makeClaimFormData({
            sessionId: missingSid,
            claimType: "missing_item",
            resolution: "refund",
            items: [{ index: 0, quantity: 1 }]
          }),
          nrToken
        ),
        nrEnv,
        noCtx
      );
      eq(dupMissing.status, 409, "duplicate active missing_item claim returns 409");

      // Submit lost_in_transit with zero photos
      const lostRes = await worker.fetch(
        claimPost(
          makeClaimFormData({
            sessionId: lostSid,
            claimType: "lost_in_transit",
            resolution: "replacement",
            items: [{ index: 0, quantity: 2 }],
            notes: "Last USPS scan was 10 days ago."
          }),
          nrToken
        ),
        nrEnv,
        noCtx
      );
      eq(lostRes.status, 200, "lost_in_transit claim with 0 photos returns 200");
      const lostBody = await lostRes.json();
      assert(
        /^YL-RC-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(lostBody.reference),
        "lost_in_transit returns YL-RC reference"
      );
      eq(lostBody.claim.claimType, "lost_in_transit", "lost_in_transit claimType persisted");
      eq(lostBody.claim.photoCount, 0, "lost_in_transit records photoCount = 0");

      const lostRow = await nrEnv.STATE_DB.prepare("SELECT status FROM email_queue WHERE id = ?")
        .bind(`review-request:${lostSid}`)
        .first();
      eq(
        lostRow && lostRow.status,
        "skipped",
        "lost_in_transit claim suppresses pending review-request email"
      );

      assert(
        calls.resend.some((c) => /Missing item/.test(c.message.subject || "")),
        "owner email includes Missing item label"
      );
      assert(
        calls.resend.some((c) => /Lost in transit/.test(c.message.subject || "")),
        "owner email includes Lost in transit label"
      );
    });
  }

  console.log("\n11. Buyer store_credit resolution claim persists and notifies owner/buyer");
  {
    const scEnv = await makeEnv();
    const scSid = "cs_test_store_credit_1";
    const scHash = await seedOrder(scEnv, {
      sessionId: scSid,
      email: "credit-buyer@example.com"
    });
    const scToken = (await mintOrdersLinkToken(scHash, { purpose: "order_claim" })).token;

    await withMocks(async (calls) => {
      const res = await worker.fetch(
        claimPost(
          makeClaimFormData({
            sessionId: scSid,
            claimType: "damaged",
            resolution: "store_credit",
            items: [{ index: 0, quantity: 1 }],
            notes: "Jar arrived cracked; store credit works great.",
            photos: [{ bytes: JPEG_BYTES, type: "image/jpeg", name: "jar.jpg" }]
          }),
          scToken
        ),
        scEnv,
        noCtx
      );
      eq(res.status, 200, "buyer store_credit claim returns 200");
      const body = await res.json();
      eq(body.claim.resolution, "store_credit", "store_credit resolution persisted in response");
      const scRow = await scEnv.STATE_DB.prepare(
        "SELECT resolution, credit_cents, credit_issued_at FROM order_claims WHERE id = ?"
      )
        .bind(body.reference)
        .first();
      eq(scRow && scRow.resolution, "store_credit", "D1 stores store_credit resolution");
      eq(scRow && scRow.credit_cents, null, "credit_cents starts null until staff approves");
      eq(
        scRow && scRow.credit_issued_at,
        null,
        "credit_issued_at starts null until staff approves"
      );
      assert(
        calls.resend.some((c) => /Store credit \(digital gift card\)/.test(c.message.html || "")),
        "claim email includes Store credit (digital gift card) label"
      );
    });
  }

  console.log(`\nworker-claims.test.js: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
