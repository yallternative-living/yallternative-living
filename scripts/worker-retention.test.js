/**
 * @fileoverview Unit tests for the retention layer:
 *   - workers/state/retention.js        (D1: order signals, queue, suppression,
 *                                        birthdays, welcome codes, unsub tokens)
 *   - workers/routes/retention-emails.js (templates, the marketing sender, the
 *                                        queue drain, birthdays, loyalty payout)
 *   - workers/routes/retention.js       (the four HTTP routes)
 *   - workers/routes/stripe.js          (createPromotionCode)
 * and the wiring in workers/checkout.js and workers/routes/stripe-webhook.js
 * that drives them -- the Checkout Session params, the webhook side effects and
 * the `scheduled` cron handler.
 *
 * Same harness as scripts/worker-state.test.js: no network, no wrangler. D1 and
 * Durable Object SQLite are emulated on `node:sqlite` (scripts/lib/d1-emulator.js)
 * and only Stripe and Resend are mocked, so every route here is driven through
 * the REAL entrypoint (workers/checkout.js's default export). A test that stubbed
 * the handlers would be testing nothing -- the wiring is the thing that was
 * missing.
 *
 * Run: node scripts/worker-retention.test.js
 */

const path = require("path");
const fs = require("fs");
const vm = require("vm");
const { DatabaseSync } = require("node:sqlite");
const { makeD1 } = require("./lib/d1-emulator.js");
const {
  createIpGenerator,
  createStripeWebhookRequest,
  createWorkerEnvFactory
} = require("./lib/worker-test-env.js");
const { createMockElement } = require("./lib/mock-dom.js");

const ROOT = path.join(__dirname, "..");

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

async function throwsAsync(fn, expected, label) {
  try {
    await fn();
    failed++;
    console.error(`  ✗ ${label} (expected a throw, but it resolved)`);
  } catch (err) {
    const message = String((err && err.message) || err);
    if (!expected || message.includes(expected)) {
      passed++;
    } else {
      failed++;
      console.error(`  ✗ ${label}\n      expected "${expected}"\n      got "${message}"`);
    }
  }
}

/* ==========================================================================
   Fixtures and harness
   ========================================================================== */

const WEBHOOK_SECRET = "whsec_retention_suite";
const SIGNING_SECRET = "retention-suite-signing-secret";
const SITE = "https://yallternativeliving.com";

/** A catalogue small enough to read, shaped exactly like products.json. */
const mockCatalog = {
  products: [
    {
      id: "sleep-salve",
      name: "Sleep Salve",
      category: "salves",
      price: 18,
      inStock: true,
      usageGuide: {
        howToApply: "Rub a little on your wrists and temples before bed.",
        storage: "Keep it cool and out of the sun.",
        patchTest: "Patch test on your inner arm first."
      }
    },
    {
      id: "tank-top",
      name: "Y'all Tank Top",
      category: "apparel",
      price: 28,
      inStock: true,
      variants: { label: "Size", options: [{ label: "M" }, { label: "L" }] },
      usageGuide: { howToApply: "Wear it proudly.", storage: "Machine wash cold." }
    }
  ],
  bundles: [],
  sales: [],
  shop: { freeShippingThreshold: 40 }
};

const mockContent = {
  site: { loyaltyPointsPerDollar: 2, welcomeCode: "YALL10", enableWinbackEmails: true }
};
const mockPreferenceCopy = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/email-preference-copy.json"), "utf8")
);

/** A unique client IP per request, so one test's rate limit is not another's. */
const freshIp = createIpGenerator("203.0.113");

const makeEnv = createWorkerEnvFactory({
  defaults: {
    SITE_ORIGIN: SITE,
    STRIPE_SECRET_KEY: "sk_test_retention",
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    RESEND_API_KEY: "re_test_retention",
    MAGIC_LINK_SECRET: SIGNING_SECRET,
    STRIPE_WELCOME_COUPON_ID: "coupon_welcome_10",
    STRIPE_BIRTHDAY_COUPON_ID: "coupon_five_off"
  }
});

/**
 * Swap global.fetch for a recorder that answers products.json, content.json,
 * Stripe and Resend. Everything sent is captured for assertions.
 */
async function withMocks(fn, options = {}) {
  const original = global.fetch;
  const calls = {
    stripe: [],
    resend: [],
    promoBodies: [],
    sessionBodies: [],
    sessionLookups: [],
    kit: [],
    kitForm: [],
    preferenceCopy: 0
  };
  let promoSeq = 0;
  global.fetch = async (url, opts) => {
    const u = String(url);
    const body = (opts && opts.body) || "";
    if (u.includes("products.json")) {
      return {
        ok: true,
        clone: () => ({ body: null }),
        json: async () => options.catalog || mockCatalog
      };
    }
    if (u.includes("content.json")) {
      if (options.contentStatus && options.contentStatus >= 400) {
        return {
          ok: false,
          status: options.contentStatus,
          clone: () => ({ body: null }),
          json: async () => ({})
        };
      }
      if (options.contentMalformed) {
        return {
          ok: true,
          status: 200,
          clone: () => ({ body: null }),
          json: async () => {
            throw new SyntaxError("Unexpected token < in JSON");
          }
        };
      }
      return {
        ok: true,
        clone: () => ({ body: null }),
        json: async () => options.content || mockContent
      };
    }
    if (u.includes("events.json")) {
      return {
        ok: true,
        clone: () => ({ body: null }),
        json: async () => options.events || { events: [] }
      };
    }
    if (u.includes("email-preference-copy.json")) {
      calls.preferenceCopy += 1;
      if (options.preferenceCopyThrows) {
        throw new Error("simulated preference copy network failure");
      }
      if (options.preferenceCopyFails) {
        return { ok: false, status: 503, clone: () => ({ body: null }), json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        clone: () => ({ body: null }),
        json: async () => options.preferenceCopy || mockPreferenceCopy
      };
    }
    if (u.includes("api.stripe.com/v1/promotion_codes")) {
      const getMatch =
        (!opts || !opts.method || opts.method === "GET") &&
        /\/v1\/promotion_codes\/([^/?]+)/.exec(u);
      if (getMatch) {
        const promoId = decodeURIComponent(getMatch[1]);
        calls.stripe.push({ method: "GET", url: u, promoId });
        if (typeof options.promoGet === "function") {
          const custom = options.promoGet(promoId);
          if (custom === null) {
            return {
              ok: false,
              status: 404,
              json: async () => ({ error: { message: "not found" } })
            };
          }
          if (custom && custom.__response) {
            return custom.__response;
          }
          return { ok: true, status: 200, json: async () => custom };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: promoId, active: true, times_redeemed: 0 })
        };
      }
      const params = new URLSearchParams(body);
      calls.promoBodies.push({ params, headers: (opts && opts.headers) || {} });
      if (
        typeof options.promoFails === "function"
          ? options.promoFails(calls.promoBodies.length, params)
          : options.promoFails
      ) {
        return { ok: false, status: 400, json: async () => ({ error: { message: "no" } }) };
      }
      promoSeq += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: `promo_${promoSeq}`,
          code: `MINTED${promoSeq}`,
          expires_at: Number(params.get("expires_at")) || null
        })
      };
    }
    if (u.includes("api.stripe.com/v1/checkout/sessions")) {
      // The session LOOKUP (findSessionByPaymentIntent) and the session CREATE
      // share a path and answer different shapes -- a list versus one object.
      if (u.includes("payment_intent=")) {
        calls.sessionLookups.push(u);
        const found = Object.hasOwn(options, "session")
          ? options.session
          : { id: "cs_test_shipped", customer_details: { email: "Parcel@Example.com" } };
        return { ok: true, status: 200, json: async () => ({ data: found ? [found] : [] }) };
      }
      calls.sessionBodies.push(new URLSearchParams(body));
      return {
        ok: true,
        json: async () => ({ id: "cs_test_retention", url: "https://checkout.stripe.com/pay/x" })
      };
    }
    if (u.includes("api.stripe.com/v1/coupons/")) {
      calls.stripe.push(u);
      const coupon = Object.hasOwn(options, "coupon")
        ? options.coupon
        : { id: "coupon_winback_15", percent_off: 15 };
      return { ok: true, status: 200, json: async () => coupon };
    }
    if (u.includes("api.stripe.com/v1/payment_intents")) {
      calls.stripe.push(u);
      return {
        ok: true,
        status: 200,
        json: async () => options.intents || { data: [], has_more: false }
      };
    }
    if (u.includes("api.stripe.com")) {
      calls.stripe.push(u);
      return { ok: true, status: 200, json: async () => ({}) };
    }
    if (u.includes("api.kit.com")) {
      // `options.kit`: {address: state} Kit knows. Absent from the map = not
      // on the list at all. `options.kitDown`: Kit answers 500.
      const method = (opts && opts.method) || "GET";
      calls.kit.push({
        url: u,
        method,
        body: body ? JSON.parse(body) : null,
        headers: (opts && opts.headers) || {}
      });
      if (options.kitDown) return { ok: false, status: 500, json: async () => ({}) };
      if (method === "POST") {
        const parsed = body ? JSON.parse(body) : {};
        const addr = String(parsed.email_address || "").toLowerCase();
        const state = options.kitSubscribeState || "active";
        return {
          ok: true,
          status: 201,
          json: async () => ({ subscriber: { id: 42, email_address: addr, state } })
        };
      }
      const wanted = new URL(u).searchParams.get("email_address");
      const known = options.kit || {};
      const subscribers = Object.hasOwn(known, wanted)
        ? [{ id: 1, email_address: wanted, state: known[wanted] }]
        : [];
      return { ok: true, status: 200, json: async () => ({ subscribers, pagination: {} }) };
    }
    if (u.includes("app.kit.com/forms/")) {
      const method = (opts && opts.method) || "POST";
      const params = new URLSearchParams(body);
      calls.kitForm.push({
        url: u,
        method,
        email: params.get("email_address"),
        headers: (opts && opts.headers) || {}
      });
      if (options.kitDown) return { ok: false, status: 500, json: async () => ({}) };
      if (options.kitFormError) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: "error", errors: ["Invalid email"] })
        };
      }
      return { ok: true, status: 200, json: async () => ({ status: "success" }) };
    }
    if (u.includes("api.resend.com")) {
      calls.resend.push({ message: JSON.parse(body), headers: (opts && opts.headers) || {} });
      if (options.resendFails) return { ok: false, status: 500, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ id: "email_1" }) };
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
  };
  try {
    return await fn(calls);
  } finally {
    global.fetch = original;
  }
}

function post(pathname, body, headers = {}) {
  const isString = typeof body === "string";
  return new Request(`${SITE}${pathname}`, {
    method: "POST",
    headers: {
      "Content-Type": isString ? "application/x-www-form-urlencoded" : "application/json",
      Origin: SITE,
      "X-Forwarded-For": freshIp(),
      ...headers
    },
    body: isString ? body : JSON.stringify(body)
  });
}

const webhookRequest = createStripeWebhookRequest({ site: SITE, secret: WEBHOOK_SECRET });

const noCtx = { waitUntil: () => {} };

/* ==========================================================================
   1. workers/state/retention.js
   ========================================================================== */

async function testRetentionState() {
  console.log("\n1. retention.js (D1: signals, queue, suppression, birthdays)");
  const mod = await import("../workers/state/retention.js");
  const { applyMigrations, resetSchemaMemo } = await import("../workers/migrations-runner.js");
  resetSchemaMemo();
  const db = makeD1(new DatabaseSync(":memory:"));
  await applyMigrations(db);

  // --- hashing and unsubscribe tokens -----------------------------------
  const hash = await mod.hashEmail(" Buyer@Example.COM ");
  assert(/^[a-f0-9]{64}$/.test(hash), "hashEmail returns a 64-char hex digest");
  eq(
    hash,
    await mod.hashEmail("buyer@example.com"),
    "hashEmail normalises before hashing, so one customer is one hash"
  );

  const token = await mod.unsubscribeToken(SIGNING_SECRET, "buyer@example.com");
  assert(/^[a-f0-9]{32}\.[a-f0-9]{32}$/.test(token), "the unsubscribe token is id.signature");
  assert(
    !token.includes("@") && !token.includes("buyer") && !token.includes("example"),
    "THE UNSUBSCRIBE TOKEN CARRIES NO PII -- no address, no local part, no domain"
  );
  const verified = await mod.verifyUnsubscribeToken(SIGNING_SECRET, token);
  eq(verified.valid, true, "a token this secret signed verifies");
  eq(
    (await mod.verifyUnsubscribeToken("a-completely-different-secret", token)).valid,
    false,
    "a token signed by another secret does not verify"
  );
  const [id, sig] = token.split(".");
  eq(
    (await mod.verifyUnsubscribeToken(SIGNING_SECRET, `${id}.${sig.replace(/.$/, "0")}`)).valid,
    false,
    "a tampered signature does not verify"
  );
  eq(
    (await mod.verifyUnsubscribeToken(SIGNING_SECRET, `${"f".repeat(32)}.${sig}`)).valid,
    false,
    "an id that was not signed does not verify -- no enumeration of email_contacts"
  );

  // --- MM/DD only --------------------------------------------------------
  eq(mod.normalizeMonthDay("06/14"), "06-14", "MM/DD normalises to MM-DD");
  eq(mod.normalizeMonthDay("06-14"), "06-14", "MM-DD is accepted too");
  for (const bad of ["1990-06-14", "06/14/1990", "13/01", "02/30", "6/4", "", "abc"]) {
    let threw = false;
    try {
      mod.normalizeMonthDay(bad);
    } catch {
      threw = true;
    }
    assert(threw, `normalizeMonthDay rejects "${bad}" -- a year is never accepted`);
  }

  // --- order signals -----------------------------------------------------
  const first = await mod.recordOrder(
    db,
    {
      orderId: "cs_test_a",
      email: "Buyer@Example.com",
      productIds: ["sleep-salve", "sleep-salve", "tank-top"],
      categories: ["salves", "apparel"]
    },
    1000
  );
  eq(first.recorded, true, "recordOrder writes the first time");
  const repeat = await mod.recordOrder(
    db,
    { orderId: "cs_test_a", email: "buyer@example.com", productIds: ["x"] },
    2000
  );
  eq(repeat.recorded, false, "a redelivered order records nothing -- INSERT OR IGNORE");
  const row = await mod.getOrderSignal(db, "cs_test_a");
  assert(row !== null, "the order signal row exists");
  eq(row.email, "buyer@example.com", "the stored address is normalised");
  eq(row.product_ids, "sleep-salve,tank-top", "duplicate product ids are collapsed");
  eq(row.email_hash, await mod.hashEmail("buyer@example.com"), "the row carries the email hash");

  // --- the queue ---------------------------------------------------------
  await throwsAsync(
    () => mod.enqueueEmail(db, { id: "x", kind: "not-a-kind", email: "a@b.co", sendAfter: 1 }),
    "unknown email kind",
    "enqueueEmail refuses a kind the drain cannot render"
  );
  eq(
    (
      await mod.enqueueEmail(
        db,
        {
          id: "usage-guide:cs_test_a",
          kind: "usage-guide",
          email: "buyer@example.com",
          sendAfter: 5000
        },
        1000
      )
    ).queued,
    true,
    "enqueueEmail queues the first time"
  );
  eq(
    (
      await mod.enqueueEmail(
        db,
        {
          id: "usage-guide:cs_test_a",
          kind: "usage-guide",
          email: "buyer@example.com",
          sendAfter: 9999
        },
        1000
      )
    ).queued,
    false,
    "the same queue id is never queued twice"
  );
  await mod.enqueueEmail(
    db,
    {
      id: "review-request:cs_test_a",
      kind: "review-request",
      email: "buyer@example.com",
      sendAfter: 20000
    },
    1000
  );

  eq((await mod.dueEmails(db, 4999)).length, 0, "nothing is due before send_after");
  const due = await mod.dueEmails(db, 30000);
  eq(due.length, 2, "both rows are due later on");
  eq(due[0].id, "usage-guide:cs_test_a", "due rows come back oldest-first");

  await mod.markEmailSent(db, "usage-guide:cs_test_a", 6000);
  eq(
    (await mod.dueEmails(db, 30000)).length,
    1,
    "a sent row is not due again -- the drain cannot double-send"
  );

  let state = { exhausted: false };
  for (let i = 0; i < mod.MAX_SEND_ATTEMPTS; i++) {
    state = await mod.markEmailFailed(db, "review-request:cs_test_a", 21000 + i);
    if (i < mod.MAX_SEND_ATTEMPTS - 1) {
      eq(state.exhausted, false, `attempt ${i + 1} leaves the row pending for another try`);
    }
  }
  eq(state.exhausted, true, "a row stops retrying after MAX_SEND_ATTEMPTS");
  eq(state.attempts, mod.MAX_SEND_ATTEMPTS, "the attempt count is what stopped it");
  eq(
    (await mod.dueEmails(db, 30000)).length,
    0,
    "an exhausted row is no longer picked up by the drain"
  );

  eq(
    await mod.sweepEmailQueue(db, 90, 6000 + 91 * 86400000),
    1,
    "the sweeper drops settled rows and keeps the failed one as evidence"
  );

  // --- suppression -------------------------------------------------------
  eq(await mod.isSuppressed(db, "buyer@example.com"), false, "a new address is not suppressed");
  eq(
    (await mod.suppressEmail(db, "Buyer@Example.com")).alreadySuppressed,
    false,
    "the first unsubscribe is recorded"
  );
  eq(
    (await mod.suppressEmail(db, "buyer@example.com")).alreadySuppressed,
    true,
    "a second unsubscribe is idempotent"
  );
  // A bounce outranks an unsubscribe (nobody is there to read even a
  // transactional send); an unsubscribe never downgrades a bounce.
  await mod.suppressEmail(db, "flip@example.com", "unsubscribe");
  eq(
    (await mod.suppressEmail(db, "flip@example.com", "bounce")).alreadySuppressed,
    false,
    "a bounce after an unsubscribe is a new fact"
  );
  eq(await mod.suppressionReason(db, "flip@example.com"), "bounce", "and the row now reads bounce");
  await mod.suppressEmail(db, "flip@example.com", "unsubscribe");
  eq(
    await mod.suppressionReason(db, "flip@example.com"),
    "bounce",
    "a later unsubscribe leaves the bounce in place"
  );
  eq(await mod.suppressionReason(db, "nobody@example.com"), null, "an unlisted address reads null");
  eq(await mod.isSuppressed(db, "BUYER@example.com"), true, "suppression is case-insensitive");
  eq(
    await mod.isSuppressed(db, "not an address"),
    true,
    "an address that will not normalise is treated as suppressed, never mailed"
  );

  // --- contacts ----------------------------------------------------------
  await mod.rememberContact(db, id, "buyer@example.com");
  eq(await mod.contactForUnsubId(db, id), "buyer@example.com", "the unsub id resolves back");
  eq(await mod.contactForUnsubId(db, "f".repeat(32)), null, "an unknown id resolves to nothing");
  eq(
    await mod.contactForUnsubId(db, "not-hex"),
    null,
    "a malformed id is rejected before the read"
  );

  // --- birthdays ---------------------------------------------------------
  const saved = await mod.saveBirthday(db, { email: "party@example.com", monthDay: "06/14" }, 100);
  eq(saved, { saved: true, updated: false, monthDay: "06-14" }, "a birthday is stored as MM-DD");
  const again = await mod.saveBirthday(db, { email: "party@example.com", monthDay: "07/04" }, 200);
  eq(
    again.updated,
    false,
    "a second submission cannot overwrite an existing birthday (prevents unauthorized birthday changes)"
  );
  eq((await mod.birthdaysOn(db, "06-14")).length, 1, "the original date still matches");
  eq((await mod.birthdaysOn(db, "06-14"))[0].email, "party@example.com", "original email kept");
  eq((await mod.birthdaysOn(db, "07/04")).length, 0, "the overwritten date is ignored");
  const bdayRow = await db
    .prepare("SELECT * FROM birthday_club WHERE email = ?")
    .bind("party@example.com")
    .first();
  assert(
    Object.keys(bdayRow).every((k) => !/year|dob|birth_date/.test(k)),
    "the birthday_club row has no column that could hold a year"
  );
  eq(bdayRow.consent_at, 100, "the original consent timestamp is preserved");

  // --- welcome codes -----------------------------------------------------
  const expiresAt = Math.floor(5000 / 1000) + 45 * 86400;
  eq(
    (await mod.saveWelcomeCode(db, { email: "new@example.com", code: "ABC", expiresAt }, 5000))
      .stored,
    true,
    "the first welcome code for an address is stored"
  );
  eq(
    (await mod.saveWelcomeCode(db, { email: "new@example.com", code: "XYZ", expiresAt }, 6000))
      .stored,
    false,
    "a second mint for the same address is ignored -- one code per subscriber"
  );
  eq(
    (await mod.getWelcomeCode(db, "new@example.com", 6000)).code,
    "ABC",
    "the stored code is the first one, not the second"
  );
  eq(
    await mod.getWelcomeCode(db, "new@example.com", (expiresAt + 1) * 1000),
    null,
    "an expired welcome code is not handed back"
  );
}

/* ==========================================================================
   2. createPromotionCode
   ========================================================================== */

async function testCreatePromotionCode() {
  console.log("\n2. stripe.js createPromotionCode");
  const { createPromotionCode } = await import("../workers/routes/stripe.js");
  const env = { STRIPE_SECRET_KEY: "sk_test" };

  await withMocks(async (calls) => {
    const promo = await createPromotionCode(
      env,
      {
        couponId: "coupon_welcome_10",
        maxRedemptions: 1,
        expiresAt: 1800000000,
        firstTimeTransaction: true,
        metadata: { purpose: "welcome", email_hash: "abc" }
      },
      "welcome-abc"
    );
    assert(promo !== null, "a promotion code comes back");
    eq(promo.code, "MINTED1", "the code Stripe generated is returned");
    const sent = calls.promoBodies[0];
    assert(sent !== undefined, "a request actually reached Stripe");
    /* Stripe 2026-06-24.dahlia: the coupon is nested under `promotion`. */
    eq(sent.params.get("promotion[type]"), "coupon", "the promotion is a coupon promotion");
    eq(
      sent.params.get("promotion[coupon]"),
      "coupon_welcome_10",
      "it is minted against the shared coupon"
    );
    eq(sent.params.get("coupon"), null, "the retired flat coupon parameter is not sent");
    eq(
      sent.params.get("max_redemptions"),
      "1",
      "max_redemptions is 1 -- the code is not shareable"
    );
    eq(
      sent.params.get("restrictions[first_time_transaction]"),
      "true",
      "the welcome code is first-order only"
    );
    eq(sent.params.get("expires_at"), "1800000000", "expires_at is passed through in seconds");
    eq(sent.params.get("metadata[email_hash]"), "abc", "metadata carries the hash");
    assert(
      !Array.from(sent.params.keys()).some((k) => /email\]$/.test(k)),
      "no raw email address is written into Stripe metadata"
    );
    eq(
      sent.headers["Idempotency-Key"],
      "welcome-abc",
      "the idempotency key is sent, so a retry re-uses the same code"
    );
    assert(
      sent.params.get("code") === null,
      "the code string is Stripe's, so two mints cannot collide"
    );
  });

  await withMocks(
    async () => {
      const refused = await createPromotionCode(env, { couponId: "coupon_x" }, "k");
      eq(refused, null, "a Stripe refusal returns null rather than a fake code");
    },
    { promoFails: true }
  );

  eq(
    await createPromotionCode(env, { couponId: "" }, "k"),
    null,
    "no coupon id configured means no request and no code"
  );
}

/* ==========================================================================
   3. Templates
   ========================================================================== */

async function testTemplates() {
  console.log("\n3. Email templates");
  const mod = await import("../workers/routes/retention-emails.js");

  const usage = mod.usageGuideEmail(
    [{ id: "sleep-salve", name: "Sleep Salve", usageGuide: mockCatalog.products[0].usageGuide }],
    SITE,
    `${SITE}/thank-you.html#points=tok`
  );
  assert(usage.subject.includes("Sleep Salve"), "the usage email names the product");
  assert(
    usage.html.includes("Rub a little on your wrists"),
    "the usage copy comes from products.json usageGuide, not from a copy in the Worker"
  );
  assert(usage.text.includes("Patch test"), "the plain-text part carries the guide too");
  assert(usage.html.includes("points=tok"), "the points link is included when a token was minted");
  eq(
    mod
      .usageGuideEmail([{ id: "x", name: "X", usageGuide: null }], SITE, "")
      .html.includes("Check your balance"),
    false,
    "no token means no points link at all, rather than a dead one"
  );

  const review = mod.reviewRequestEmail({ id: "sleep-salve", name: "Sleep Salve" }, SITE);
  assert(
    review.html.includes(`${SITE}/products/sleep-salve.html#pdpReviews`),
    "the review ask links straight to that product's own review block"
  );
  const reviewBody = `${review.subject} ${review.html} ${review.text}`.toLowerCase();
  const bannedInReviewCopy = [
    "% off",
    "discount",
    "coupon",
    "promo code",
    "five star",
    "5-star",
    "positive review"
  ];
  for (const word of bannedInReviewCopy) {
    assert(!reviewBody.includes(word), `the review ask never says "${word}" -- no incentive, ever`);
  }
  assert(
    reviewBody.includes("good, bad") || reviewBody.includes("truth"),
    "the review ask explicitly invites a negative review"
  );

  // Multi-item review request lists every deduplicated item with order ref & zero incentives
  const multiReview = mod.reviewRequestEmail(
    [
      { id: "sleep-salve", name: "Sleep Salve", variant: "2 oz" },
      { id: "backroad-soak", name: "Backroad Soak" },
      { id: "sleep-salve", name: "Sleep Salve", variant: "2 oz" }
    ],
    SITE,
    "",
    "cs_test_1234567890ab"
  );
  assert(
    multiReview.html.includes(
      `${SITE}/products/sleep-salve.html?variant=2%20oz&order=567890AB#pdpReviews`
    ) ||
      multiReview.html.includes(
        `${SITE}/products/sleep-salve.html?variant=2%20oz&amp;order=567890AB#pdpReviews`
      ),
    "multi-item review email links first item with variant and short order ref"
  );
  assert(
    multiReview.text.includes(`${SITE}/products/backroad-soak.html?order=567890AB#pdpReviews`),
    "multi-item review plain text includes second item link with order ref"
  );
  eq(
    (multiReview.text.match(/sleep-salve\.html/g) || []).length,
    1,
    "multi-item review email deduplicates repeated product IDs"
  );
  assert(
    multiReview.html.includes(`href="${SITE}/orders.html"`),
    "multi-item review email HTML includes primary link to /orders.html with zero query params or PII"
  );
  assert(
    multiReview.text.includes(`${SITE}/orders.html`),
    "multi-item review email plain text includes /orders.html link"
  );
  assert(
    !multiReview.html.includes("/orders.html?") && !multiReview.text.includes("/orders.html?"),
    "multi-item review email /orders.html link carries zero query parameters, tokens, or PII"
  );
  const multiLower = `${multiReview.subject} ${multiReview.html} ${multiReview.text}`.toLowerCase();
  for (const word of bannedInReviewCopy) {
    assert(!multiLower.includes(word), `multi-item review email never says "${word}"`);
  }

  const birthday = mod.birthdayEmail("BDAY1", 500, SITE);
  assert(birthday.html.includes("BDAY1"), "the birthday email shows the code");
  assert(
    birthday.html.includes(`${SITE}/shop.html?promo=BDAY1`),
    "the birthday HTML CTA links to /shop.html?promo=<code>"
  );
  assert(
    birthday.text.includes(`${SITE}/shop.html?promo=BDAY1`),
    "the birthday text link includes ?promo=<code>"
  );
  assert(
    /apply it automatically/i.test(birthday.html) && /apply it automatically/i.test(birthday.text),
    "the birthday email explains the button/link applies the code automatically"
  );
  assert(birthday.subject.includes("5.00"), "the birthday subject names the amount");
  assert(birthday.html.includes("$20+"), "the birthday HTML states the $20 minimum");
  assert(birthday.text.includes("$20+"), "the birthday text states the $20 minimum");

  const welcome = mod.welcomeCodeEmail("WELC 10", SITE);
  assert(welcome.html.includes("WELC 10"), "the welcome email shows the code as fallback");
  assert(
    welcome.html.includes(`${SITE}/shop.html?promo=WELC%2010`),
    "the welcome HTML CTA encodes and appends ?promo=<code>"
  );
  assert(
    welcome.text.includes(`${SITE}/shop.html?promo=WELC%2010`),
    "the welcome text link encodes and appends ?promo=<code>"
  );
  assert(
    /apply it automatically/i.test(welcome.html) && /apply it automatically/i.test(welcome.text),
    "the welcome email explains the button/link applies the code automatically"
  );

  const reward = mod.loyaltyRewardEmail("LOYAL1", 500, 100, SITE, "");
  assert(reward.html.includes("LOYAL1"), "the loyalty email shows the code");
  assert(
    reward.html.includes(`${SITE}/shop.html?promo=LOYAL1`),
    "the loyalty HTML CTA links to /shop.html?promo=<code>"
  );
  assert(
    reward.text.includes(`${SITE}/shop.html?promo=LOYAL1`),
    "the loyalty text link includes ?promo=<code>"
  );
  assert(
    /apply it automatically/i.test(reward.html) && /apply it automatically/i.test(reward.text),
    "the loyalty email explains the button/link applies the code automatically"
  );
  assert(reward.text.includes("100 Alt-Points"), "it says what was spent");

  // Shared loyalty config normalization + custom/disabled/XSS retention email copy
  const siteDataMod = await import("../workers/state/site-data.js");
  const defaultCfg = siteDataMod.normalizeLoyaltyConfig({});
  eq(defaultCfg.enabled, true, "site-data normalizeLoyaltyConfig defaults enabled to true");
  eq(defaultCfg.name, "Alt-Points", "site-data normalizeLoyaltyConfig defaults name");
  eq(defaultCfg.singular, "Alt-Point", "site-data normalizeLoyaltyConfig defaults singular");
  eq(defaultCfg.rate, 1, "site-data normalizeLoyaltyConfig defaults rate to 1");
  const blankCfg = siteDataMod.normalizeLoyaltyConfig({
    enableLoyaltyPoints: false,
    loyaltyPointsName: "   ",
    loyaltyPointsSingular: "",
    loyaltyPointsPerDollar: -2
  });
  eq(
    blankCfg.enabled,
    false,
    "site-data normalizeLoyaltyConfig respects enableLoyaltyPoints: false"
  );
  eq(blankCfg.name, "Alt-Points", "blank loyaltyPointsName falls back to Alt-Points");
  eq(blankCfg.singular, "Alt-Point", "blank loyaltyPointsSingular falls back to Alt-Point");
  eq(blankCfg.rate, 1, "negative loyaltyPointsPerDollar falls back to 1");

  const customLoyalty = {
    enableLoyaltyPoints: true,
    loyaltyPointsName: "Porch Points",
    loyaltyPointsSingular: "Porch Point",
    loyaltyPointsPerDollar: 2
  };
  const customUsage = mod.usageGuideEmail(
    [{ id: "sleep-salve", name: "Sleep Salve", usageGuide: mockCatalog.products[0].usageGuide }],
    SITE,
    `${SITE}/thank-you.html#points=tok`,
    "",
    customLoyalty
  );
  assert(
    customUsage.html.includes("Curious what your Porch Points are up to?") &&
      customUsage.text.includes("Check your Porch Points balance:") &&
      !customUsage.html.includes("Alt-Points") &&
      !customUsage.text.includes("Alt-Points"),
    "usageGuideEmail interpolates custom loyalty points name in HTML and text"
  );

  const disabledUsage = mod.usageGuideEmail(
    [{ id: "sleep-salve", name: "Sleep Salve", usageGuide: mockCatalog.products[0].usageGuide }],
    SITE,
    `${SITE}/thank-you.html#points=tok`,
    "",
    { enableLoyaltyPoints: false, loyaltyPointsName: "Porch Points" }
  );
  assert(
    !disabledUsage.html.includes("Check your balance") && !disabledUsage.text.includes("balance:"),
    "usageGuideEmail omits points balance link when enableLoyaltyPoints is false"
  );

  const customReward = mod.loyaltyRewardEmail(
    "LOYAL2",
    500,
    100,
    SITE,
    `${SITE}/thank-you.html#points=tok2`,
    customLoyalty
  );
  assert(
    customReward.subject === "Your Porch Points just turned into $5.00 off" &&
      customReward.html.includes("Your 100 Porch Points turned into $5.00 off.") &&
      customReward.html.includes("100 Porch Points cashed in.") &&
      customReward.html.includes("Curious what your Porch Points are up to?") &&
      customReward.text.includes("100 Porch Points cashed in.") &&
      customReward.text.includes("Check your Porch Points balance:") &&
      !customReward.html.includes("Alt-Points") &&
      !customReward.text.includes("Alt-Points"),
    "loyaltyRewardEmail interpolates custom points name in subject, preheader, HTML, and text"
  );

  const singularReward = mod.loyaltyRewardEmail("LOYAL3", 500, 1, SITE, "", customLoyalty);
  assert(
    singularReward.html.includes("1 Porch Point cashed in.") &&
      singularReward.text.includes("1 Porch Point cashed in."),
    "loyaltyRewardEmail uses singular points name when pointsSpent is 1"
  );

  const xssReward = mod.loyaltyRewardEmail(
    "LOYAL4",
    500,
    100,
    SITE,
    `${SITE}/thank-you.html#points=tok4`,
    { loyaltyPointsName: '<img src=x onerror="alert(1)"> & Points' }
  );
  assert(
    !xssReward.html.includes("<img src=x") &&
      xssReward.html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; Points"),
    "loyaltyRewardEmail escapes custom points name in HTML body, preheader, and pointsLine"
  );

  const recovery = mod.recoveryEmail("https://checkout.stripe.com/c/pay/recover_1");
  assert(
    recovery.html.includes("recover_1"),
    "the recovery email links the Stripe-issued recovery URL"
  );
  assert(
    recovery.html.includes("30 days"),
    "Stripe hosted recovery email retains its 30-day notice"
  );

  const storefrontRecovery = mod.recoveryEmail(`${SITE}/shop.html?cart=sleep-salve%3A2&recovery=1`);
  assert(
    storefrontRecovery.html.includes(`${SITE}/shop.html?cart=sleep-salve%3A2&amp;recovery=1`) ||
      storefrontRecovery.html.includes(`${SITE}/shop.html?cart=sleep-salve%3A2&recovery=1`),
    "storefront recovery email links the /shop.html recovery URL"
  );
  assert(
    !/30 days/i.test(storefrontRecovery.html) && !/30 days/i.test(storefrontRecovery.text),
    "storefront recovery email does not claim a 30-day hold"
  );
  assert(
    /availability is checked again/i.test(storefrontRecovery.html) &&
      /availability is checked again/i.test(storefrontRecovery.text),
    "storefront recovery email explains live availability is re-checked at checkout"
  );

  // Delay policy. Every one of these is measured from DISPATCH, not payment.
  eq(mod.REVIEW_DELAY_DAYS.fast, 7, "apparel and gift cards are asked 7 days after dispatch");
  assert(
    mod.REVIEW_DELAY_DAYS.slow >= 10 && mod.REVIEW_DELAY_DAYS.slow <= 14,
    "salves, soaks and butter are asked between day 10 and day 14 after dispatch"
  );
  assert(
    mod.USAGE_GUIDE_AFTER_DISPATCH_MS >= 3 * 86400000 &&
      mod.USAGE_GUIDE_AFTER_DISPATCH_MS <= 6 * 86400000,
    "the how-to-use email allows ground transit before it lands"
  );
  assert(
    mod.ASSUMED_DISPATCH_MS >= 3 * 86400000,
    "an unshipped order is assumed to sit at least as long as policies.html promises (1-3 days)"
  );
  assert(
    mod.USAGE_GUIDE_DELAY_MS === undefined,
    "the old payment-anchored constant is gone, not left behind describing a schedule nothing uses"
  );
}

/* ==========================================================================
   4. Scheduling, the drain and the marketing sender
   ========================================================================== */

async function testScheduleAndDrain() {
  console.log("\n4. Scheduling, suppression and the queue drain");
  const mod = await import("../workers/routes/retention-emails.js");
  const state = await import("../workers/state/retention.js");
  const env = await makeEnv();
  const db = env.STATE_DB;
  const now = Date.UTC(2026, 8, 1, 12, 0, 0);
  const ASSUMED_DISPATCH_DAYS = Math.round(mod.ASSUMED_DISPATCH_MS / 86400000);

  const queued = await mod.scheduleOrderSequence(
    db,
    {
      order_id: "cs_test_slow",
      email: "salve@example.com",
      placed_at: now,
      product_ids: "sleep-salve",
      categories: "salves"
    },
    now
  );
  eq(
    queued,
    { usageGuide: true, reviewRequest: true, replenishment: true },
    "a consumable order queues usage-guide, review-request, and replenishment sends"
  );
  const slowRow = await state.getQueuedEmail(db, "review-request:cs_test_slow");
  assert(slowRow !== null, "the review row exists");
  const slowDue = await db
    .prepare("SELECT send_after FROM email_queue WHERE id = ?")
    .bind("review-request:cs_test_slow")
    .first();
  eq(
    Math.round((slowDue.send_after - now) / 86400000),
    ASSUMED_DISPATCH_DAYS + mod.REVIEW_DELAY_DAYS.slow,
    "a salve order waits the slow delay, counted from assumed dispatch"
  );
  const slowGuide = await db
    .prepare("SELECT send_after FROM email_queue WHERE id = ?")
    .bind("usage-guide:cs_test_slow")
    .first();
  eq(
    slowGuide.send_after,
    now + mod.ASSUMED_DISPATCH_MS + mod.USAGE_GUIDE_AFTER_DISPATCH_MS,
    "the how-to-use email clears the shop's own 1-3 day dispatch window first"
  );
  assert(
    slowGuide.send_after - now > 3 * 86400000,
    "it can no longer land before an order dispatched at the end of that window"
  );

  await mod.scheduleOrderSequence(
    db,
    {
      order_id: "cs_test_fast",
      email: "shirt@example.com",
      placed_at: now,
      product_ids: "tank-top",
      categories: "apparel"
    },
    now
  );
  const fastDue = await db
    .prepare("SELECT send_after FROM email_queue WHERE id = ?")
    .bind("review-request:cs_test_fast")
    .first();
  eq(
    Math.round((fastDue.send_after - now) / 86400000),
    ASSUMED_DISPATCH_DAYS + mod.REVIEW_DELAY_DAYS.fast,
    "an apparel order waits the fast delay, counted from assumed dispatch"
  );

  await mod.scheduleOrderSequence(
    db,
    {
      order_id: "cs_test_mixed",
      email: "both@example.com",
      placed_at: now,
      product_ids: "tank-top,sleep-salve",
      categories: "apparel,salves"
    },
    now
  );
  const mixedDue = await db
    .prepare("SELECT send_after FROM email_queue WHERE id = ?")
    .bind("review-request:cs_test_mixed")
    .first();
  eq(
    Math.round((mixedDue.send_after - now) / 86400000),
    ASSUMED_DISPATCH_DAYS + mod.REVIEW_DELAY_DAYS.slow,
    "a mixed order takes the slow delay -- asking about a salve too early is the mistake that matters"
  );

  /* A gift card is emailed by the same webhook that records the order: there is
     no parcel, so charging it the dispatch window would delay a how-to-use note
     about something the recipient already had before the tab closed. */
  await mod.scheduleOrderSequence(
    db,
    {
      order_id: "cs_test_card",
      email: "card@example.com",
      placed_at: now,
      product_ids: "yallternative-gift-card",
      categories: "gift-cards"
    },
    now
  );
  const cardGuide = await db
    .prepare("SELECT send_after FROM email_queue WHERE id = ?")
    .bind("usage-guide:cs_test_card")
    .first();
  eq(
    cardGuide.send_after,
    now + mod.USAGE_GUIDE_AFTER_DISPATCH_MS,
    "a gift-card-only order is dispatched at checkout, so it waits no shipping window"
  );

  await mod.scheduleOrderSequence(
    db,
    {
      order_id: "cs_test_card_plus",
      email: "cardplus@example.com",
      placed_at: now,
      product_ids: "yallternative-gift-card,sleep-salve",
      categories: "gift-cards,salves"
    },
    now
  );
  const cardPlusGuide = await db
    .prepare("SELECT send_after FROM email_queue WHERE id = ?")
    .bind("usage-guide:cs_test_card_plus")
    .first();
  eq(
    cardPlusGuide.send_after,
    now + mod.ASSUMED_DISPATCH_MS + mod.USAGE_GUIDE_AFTER_DISPATCH_MS,
    "a card bought alongside a salve still waits: something in that order gets packed"
  );

  /* Those two orders exist only to check the arithmetic above. Drop their rows
     so the drain further down still sees exactly the queue it was written for --
     a shared fixture table is how a "sent 4 emails" assertion quietly becomes a
     "sent 6" one every time somebody adds a scheduling case. */
  await db
    .prepare(
      "DELETE FROM email_queue WHERE id LIKE '%:cs_test_card' OR id LIKE '%:cs_test_card_plus'"
    )
    .run();

  // --- the drain ---------------------------------------------------------
  const later = now + 30 * 86400000;
  await state.suppressEmail(db, "shirt@example.com", "unsubscribe", now + 1000);

  const summary = await withMocks(async (calls) => {
    const result = await mod.drainEmailQueue(env, noCtx, later, 50);
    // The suppressed recipient's two rows must not have produced a send.
    const recipients = calls.resend.map((c) => c.message.to);
    assert(
      !recipients.includes("shirt@example.com"),
      "AN UNSUBSCRIBED ADDRESS IS NOT MAILED, even for a send queued before the opt-out"
    );
    assert(recipients.includes("salve@example.com"), "the un-suppressed recipient is mailed");

    const sample = calls.resend.find((c) => c.message.to === "salve@example.com");
    assert(sample !== undefined, "a real Resend request was made");
    const headers = sample.message.headers || {};
    assert(
      typeof headers["List-Unsubscribe"] === "string" && headers["List-Unsubscribe"].length > 0,
      "every marketing send carries a List-Unsubscribe header"
    );
    eq(
      headers["List-Unsubscribe-Post"],
      "List-Unsubscribe=One-Click",
      "and the RFC 8058 one-click header beside it"
    );
    const httpsPart = (headers["List-Unsubscribe"].match(/<(https:[^>]+)>/) || [])[1] || "";
    assert(httpsPart.includes("/api/unsubscribe?t="), "the header points at POST /api/unsubscribe");
    assert(
      !httpsPart.includes("@") && !httpsPart.includes("salve"),
      "NO PII IN THE UNSUBSCRIBE URL -- it carries an opaque HMAC id"
    );
    assert(
      String(sample.message.html).includes("unsubscribe"),
      "the visible body carries an opt-out line too"
    );
    assert(
      sample.headers["Idempotency-Key"] === "usage-guide:cs_test_slow" ||
        calls.resend.some((c) => c.headers["Idempotency-Key"] === "usage-guide:cs_test_slow"),
      "the queue row id is the Resend idempotency key"
    );
    return result;
  });

  eq(
    summary.sent,
    4,
    "four sends left the Worker -- both rows for each of the two un-suppressed buyers"
  );
  eq(summary.skipped, 2, "the suppressed recipient's two rows were skipped, not retried");
  eq(
    (await state.dueEmails(db, later)).length,
    0,
    "nothing is left pending -- every row reached a terminal state"
  );

  // A second drain must be a no-op, not a second send.
  const second = await withMocks(async (calls) => {
    const result = await mod.drainEmailQueue(env, noCtx, later, 50);
    eq(calls.resend.length, 0, "a repeated drain sends nothing");
    return result;
  });
  eq(second.processed, 0, "a repeated drain has nothing to process");

  // --- a refused send is retried, not lost -------------------------------
  const retryEnv = await makeEnv();
  await mod.scheduleOrderSequence(
    retryEnv.STATE_DB,
    {
      order_id: "cs_test_retry",
      email: "retry@example.com",
      placed_at: now,
      product_ids: "sleep-salve",
      categories: "salves"
    },
    now
  );
  const failed = await withMocks(async () => mod.drainEmailQueue(retryEnv, noCtx, later, 50), {
    resendFails: true
  });
  eq(failed.failed, 2, "a Resend refusal is counted as a failure");
  eq(
    (await state.dueEmails(retryEnv.STATE_DB, later)).length,
    2,
    "and the rows stay pending so the next cron tick tries again"
  );

  // --- a row the templates cannot render is skipped, never retried -------
  const junkEnv = await makeEnv();
  await state.enqueueEmail(
    junkEnv.STATE_DB,
    {
      id: "recovery:cs_junk",
      kind: "recovery",
      email: "junk@example.com",
      payload: {},
      sendAfter: now
    },
    now
  );
  const junk = await withMocks(async (calls) => {
    const result = await mod.drainEmailQueue(junkEnv, noCtx, later, 50);
    eq(calls.resend.length, 0, "a recovery row with no URL sends nothing");
    return result;
  });
  eq(junk.skipped, 1, "and is marked skipped rather than retried forever");

  // --- no signing secret means no marketing email at all -----------------
  const unsignedEnv = await makeEnv({ MAGIC_LINK_SECRET: undefined });
  await mod.scheduleOrderSequence(
    unsignedEnv.STATE_DB,
    {
      order_id: "cs_test_unsigned",
      email: "nosecret@example.com",
      placed_at: now,
      product_ids: "sleep-salve",
      categories: "salves"
    },
    now
  );
  await withMocks(async (calls) => {
    await mod.drainEmailQueue(unsignedEnv, noCtx, later, 50);
    eq(
      calls.resend.length,
      0,
      "with no MAGIC_LINK_SECRET nothing is sent -- an email with no working opt-out is not sent at all"
    );
  });
}

/* ==========================================================================
   5. Birthday club job
   ========================================================================== */

async function testBirthdayJob() {
  console.log("\n5. The birthday club cron job");
  const mod = await import("../workers/routes/retention-emails.js");
  const state = await import("../workers/state/retention.js");
  const env = await makeEnv();
  const db = env.STATE_DB;

  // 2026-06-14, 14:00 UTC == 10:00 America/New_York (EDT).
  const morning = Date.UTC(2026, 5, 14, 14, 0, 0);
  const parts = mod.shopDateParts(morning);
  eq(parts.monthDay, "06-14", "the date is read in the shop's timezone, not UTC");
  eq(parts.hour, 10, "and so is the hour");
  eq(
    mod.shopDateParts(Date.UTC(2026, 5, 15, 3, 0, 0)).monthDay,
    "06-14",
    "3am UTC on the 15th is still the 14th in Landrum -- the UTC date would send a day early"
  );

  await state.saveBirthday(db, { email: "party@example.com", monthDay: "06/14" }, morning - 1000);
  await state.saveBirthday(db, { email: "quiet@example.com", monthDay: "06/14" }, morning - 1000);
  await state.suppressEmail(db, "quiet@example.com", "unsubscribe", morning - 500);

  const tooEarly = await withMocks(async (calls) => {
    const result = await mod.runBirthdayClub(env, noCtx, Date.UTC(2026, 5, 14, 8, 0, 0));
    eq(calls.promoBodies.length, 0, "no code is minted before 9am local time");
    return result;
  });
  eq(tooEarly.queued, 0, "and nothing is queued");

  const run = await withMocks(async (calls) => {
    const result = await mod.runBirthdayClub(env, noCtx, morning);
    eq(
      calls.promoBodies.length,
      1,
      "one code per eligible member -- the suppressed one is skipped"
    );
    const params = calls.promoBodies[0].params;
    eq(params.get("max_redemptions"), "1", "a birthday code is single-use");
    eq(params.get("promotion[type]"), "coupon", "the birthday promotion is a coupon promotion");
    eq(params.get("promotion[coupon]"), "coupon_five_off", "minted against the shared $5 coupon");
    const days = (Number(params.get("expires_at")) - Math.floor(morning / 1000)) / 86400;
    eq(Math.round(days), 30, "a birthday code expires in 30 days");
    eq(
      calls.promoBodies[0].headers["Idempotency-Key"],
      `birthday-${await state.hashEmail("party@example.com")}-2026`,
      "the Stripe idempotency key is per member per year, and carries a hash not an address"
    );
    return result;
  });
  eq(run.matched, 2, "both members match today");
  eq(run.queued, 1, "one send is queued");

  const rerun = await withMocks(async (calls) => {
    const result = await mod.runBirthdayClub(env, noCtx, morning + 3600000);
    eq(calls.promoBodies.length, 0, "the next hourly tick mints nothing more");
    return result;
  });
  eq(rerun.queued, 0, "and queues nothing more -- one code per person per birthday");

  // A year later the same member is eligible again.
  const nextYear = Date.UTC(2027, 5, 14, 14, 0, 0);
  const later = await withMocks(async () => mod.runBirthdayClub(env, noCtx, nextYear));
  eq(later.queued, 1, "the same member is eligible again next year");

  const unconfigured = await makeEnv({ STRIPE_BIRTHDAY_COUPON_ID: undefined });
  await state.saveBirthday(unconfigured.STATE_DB, {
    email: "party@example.com",
    monthDay: "06/14"
  });
  const noCoupon = await withMocks(async (calls) => {
    const result = await mod.runBirthdayClub(unconfigured, noCtx, morning);
    eq(calls.promoBodies.length, 0, "with no coupon id configured nothing is minted");
    return result;
  });
  eq(noCoupon.queued, 0, "and nothing is queued against a coupon that does not exist");
}

/* ==========================================================================
   6. Loyalty: credit, payout, and the balance route's token rule
   ========================================================================== */

async function testLoyalty() {
  console.log("\n6. Loyalty points: credit, atomic payout, balance");
  const mod = await import("../workers/routes/retention-emails.js");
  const { balance, statement } = await import("../workers/state/loyalty.js");
  const env = await makeEnv();
  const db = env.STATE_DB;
  const now = Date.UTC(2026, 8, 1, 12, 0, 0);

  const credited = await withMocks(async () =>
    mod.creditLoyaltyForOrder(
      env,
      noCtx,
      { orderId: "cs_points_1", email: "Points@Example.com", amountCents: 4550 },
      now
    )
  );
  eq(
    credited.points,
    90,
    "points come from content.json's loyaltyPointsPerDollar (2) on whole dollars ($45)"
  );
  eq(await balance(db, "points@example.com"), 90, "the balance is the credited points");
  eq(credited.reward.reason, "below_threshold", "90 points is below the 100-point threshold");

  const replay = await withMocks(async () =>
    mod.creditLoyaltyForOrder(
      env,
      noCtx,
      { orderId: "cs_points_1", email: "points@example.com", amountCents: 4550 },
      now
    )
  );
  eq(replay.credited, false, "a redelivered order credits nothing twice");
  eq(await balance(db, "points@example.com"), 90, "and the balance is unchanged");

  const paid = await withMocks(async (calls) => {
    const result = await mod.creditLoyaltyForOrder(
      env,
      noCtx,
      { orderId: "cs_points_2", email: "points@example.com", amountCents: 1000 },
      now + 1000
    );
    eq(calls.promoBodies.length, 1, "crossing the threshold mints exactly one code");
    eq(calls.promoBodies[0].params.get("max_redemptions"), "1", "the reward code is single-use");
    return result;
  });
  eq(paid.points, 20, "the second order credits 20 points");
  eq(paid.reward.paid, true, "and the payout fires");
  eq(
    await balance(db, "points@example.com"),
    10,
    "the ledger is debited by exactly the threshold (90 + 20 - 100)"
  );
  const entries = (await statement(db, "points@example.com")).entries;
  eq(
    entries.filter((e) => e.points < 0).length,
    1,
    "exactly one debit row exists -- the ledger stays append-only and auditable"
  );

  const queuedReward = await db
    .prepare("SELECT kind, payload FROM email_queue WHERE kind = 'loyalty-reward'")
    .all();
  eq(queuedReward.results.length, 1, "one reward email is queued");
  assert(
    JSON.parse(queuedReward.results[0].payload).code === "MINTED1",
    "the queued payload carries the minted code"
  );

  // Replaying the SAME order must not debit again.
  const replayPaid = await withMocks(async () =>
    mod.payOutLoyalty(env, db, { email: "points@example.com", orderId: "cs_points_2" }, now + 2000)
  );
  eq(
    replayPaid.reason,
    "below_threshold",
    "a replay below the threshold pays nothing and debits nothing"
  );
  eq(await balance(db, "points@example.com"), 10, "the balance is untouched by the replay");

  // A mint failure must throw rather than silently swallowing spent points.
  const failEnv = await makeEnv();
  await withMocks(
    async () => {
      await mod.creditLoyaltyForOrder(
        failEnv,
        noCtx,
        { orderId: "cs_fail_1", email: "unlucky@example.com", amountCents: 10000 },
        now
      );
    },
    { promoFails: false }
  ).catch(() => {});
  await throwsAsync(
    () =>
      withMocks(
        async () =>
          mod.payOutLoyalty(
            failEnv,
            failEnv.STATE_DB,
            { email: "unlucky@example.com", orderId: "cs_fail_2" },
            now
          ),
        { promoFails: true }
      ),
    "Stripe refused",
    "a refused mint throws, so Stripe retries the webhook and the points are not lost silently"
  );
}

/* ==========================================================================
   7. The four routes, through the real entrypoint
   ========================================================================== */

async function testRoutes() {
  console.log("\n7. Routes: /unsubscribe, /welcome-code, /birthday-club, /loyalty-balance");
  const worker = (await import("../workers/checkout.js")).default;
  const state = await import("../workers/state/retention.js");
  const {
    handleBirthdayClub,
    NEWSLETTER_SIGNUP_RATE_LIMIT,
    NEWSLETTER_SIGNED_UP_MESSAGE,
    WELCOME_EMAILED_MESSAGE,
    WELCOME_CODE_EMAIL_RATE_LIMIT,
    BIRTHDAY_SAVED_MESSAGE
  } = await import("../workers/routes/retention.js");
  const { signToken } = await import("../workers/state/magic-link.js");

  // --- Direct handleBirthdayClub mock tests ------------------------------
  const directEnv = await makeEnv();
  const origin = "https://yallternativeliving.com";

  // JSON Request
  const jsonReq = new Request("https://example.com/api/birthday-club", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "direct.json@example.com", birthday: "10/31" })
  });
  const jsonRes = await handleBirthdayClub(jsonReq, directEnv, origin);
  const jsonBody = await jsonRes.json();
  eq(jsonRes.status, 200, "handleBirthdayClub directly handles JSON body");
  eq(jsonBody.success, true, "and says it succeeded");

  // Form Request
  const formReq = new Request("https://example.com/api/birthday-club", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "email=direct.form%40example.com&birthday=11%2F01"
  });
  const formRes = await handleBirthdayClub(formReq, directEnv, origin);
  // No-JS: a page of its own. The 303 it replaces landed on thank-you.html,
  // where only thank-you.js reads ?birthday=saved -- with JavaScript off the
  // visitor saw "Your order is in" and no word about their birthday.
  eq(formRes.status, 200, "handleBirthdayClub answers a form post with a page, not a redirect");
  eq(formRes.headers.get("Location"), null, "...and no Location header");
  assert(String(formRes.headers.get("Content-Type")).startsWith("text/html"), "...served as HTML");
  const formHtml = await formRes.text();
  assert(formHtml.includes("birthday club"), "the page says the birthday was saved");
  assert(formHtml.includes("/shop.html"), "...and links back to the shop");
  assert(!/<script/i.test(formHtml), "...with no script at all (the site CSP is hash-based)");

  // Missing DB (Form)
  const noDbEnv = await makeEnv({ STATE_DB: undefined });
  const noDbFormReq = new Request("https://example.com/api/birthday-club", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "email=direct.nodb%40example.com&birthday=12%2F01"
  });
  const noDbFormRes = await handleBirthdayClub(noDbFormReq, noDbEnv, origin);
  eq(noDbFormRes.status, 503, "a form post with STATE_DB missing gets a 503 page");
  const noDbHtml = await noDbFormRes.text();
  assert(noDbHtml.includes("didn"), "...that says it did not save");
  assert(
    noDbHtml.includes("thank-you.html#birthday-club-reward"),
    "...and links back to the form to try again"
  );

  // Malformed multipart form body on /api/birthday-club -> 400 (not 500)
  const badBdayFormReq = new Request("https://example.com/api/birthday-club", {
    method: "POST",
    headers: { "Content-Type": "multipart/form-data" },
    body: "not a valid multipart payload"
  });
  const badBdayFormRes = await handleBirthdayClub(badBdayFormReq, directEnv, origin);
  eq(badBdayFormRes.status, 400, "malformed multipart form on /api/birthday-club returns 400");
  const badBdayFormHtml = await badBdayFormRes.text();
  assert(
    badBdayFormHtml.includes("Invalid request payload."),
    "malformed multipart form on /api/birthday-club surfaces the 400 message"
  );

  // --- /api/welcome-code -------------------------------------------------
  // The code is EMAILED, never returned: welcome.html asks for an address
  // because Kit's redirect does not carry one, so the address in the request
  // is whatever somebody typed. Every accepted request gets the same answer.
  const WELCOME_KEY = { KIT_API_KEY: "kit_test_key" };
  const sameAnswer = (body, label) =>
    eq(
      body,
      { configured: true, emailed: true, message: WELCOME_EMAILED_MESSAGE },
      `${label}: the one uniform answer, with no code in it`
    );
  const env = await makeEnv(WELCOME_KEY);
  await withMocks(
    async (calls) => {
      const res = await worker.fetch(
        post("/api/welcome-code", { email: "New@Example.com" }),
        env,
        noCtx
      );
      const body = await res.json();
      eq(res.status, 200, "a valid welcome-code request is a 200");
      sameAnswer(body, "a subscriber");
      assert(!JSON.stringify(body).includes("MINTED1"), "the minted code is NOT in the response");
      eq(calls.kit.length, 1, "Kit is asked whether the address subscribed");
      eq(
        calls.kit[0].headers["X-Kit-Api-Key"],
        "kit_test_key",
        "...with the key in a header, never the URL"
      );
      eq(calls.promoBodies.length, 1, "one code is minted for the subscriber");
      eq(calls.resend.length, 1, "and it is emailed");
      eq(calls.resend[0].message.to, "new@example.com", "...to the address it was minted for");
      assert(calls.resend[0].message.html.includes("MINTED1"), "...with the code in the email");
      assert(
        String(calls.resend[0].message.headers["List-Unsubscribe"] || "").includes(
          "/api/unsubscribe"
        ),
        "...as a marketing email carrying the one-click unsubscribe"
      );
      eq(
        res.headers.get("Cache-Control"),
        "no-store",
        "the answer is never stored in a shared cache"
      );
      eq(
        res.headers.get("Access-Control-Allow-Origin"),
        SITE,
        "CORS stays locked to the site origin"
      );
      eq(
        calls.promoBodies[0].params.get("restrictions[first_time_transaction]"),
        "true",
        "first order only"
      );
      eq(
        calls.promoBodies[0].params.get("metadata[order_email_hash]"),
        await state.hashEmail("new@example.com"),
        "the code carries the hash checkout checks order history against"
      );

      // Someone ELSE types the subscriber's address: same answer, no code on
      // screen, and the existing code goes to the subscriber's own inbox.
      const again = await worker.fetch(
        post("/api/welcome-code", { email: "new@example.com" }),
        env,
        noCtx
      );
      const againBody = await again.json();
      sameAnswer(againBody, "a repeat for an address that already has a code");
      assert(
        !JSON.stringify(againBody).includes("MINTED1"),
        "another person's existing code is never revealed on screen"
      );
      eq(calls.promoBodies.length, 1, "and nothing more is minted -- one code per subscriber");
      eq(calls.resend.length, 2, "the existing code is re-sent to its own inbox");
      eq(calls.resend[1].message.to, "new@example.com", "...and only there");
    },
    { kit: { "new@example.com": "active" } }
  );

  // Not on the list (or unsubscribed from it): nothing minted, nothing sent,
  // and the answer is identical -- the route is not a "who subscribed" oracle.
  const strangerEnv = await makeEnv(WELCOME_KEY);
  await withMocks(
    async (calls) => {
      const stranger = await worker.fetch(
        post("/api/welcome-code", { email: "stranger@example.com" }),
        strangerEnv,
        noCtx
      );
      eq(stranger.status, 200, "an address Kit does not know is answered 200");
      sameAnswer(await stranger.json(), "an address that never subscribed");
      const lapsed = await worker.fetch(
        post("/api/welcome-code", { email: "lapsed@example.com" }),
        strangerEnv,
        noCtx
      );
      sameAnswer(await lapsed.json(), "an address Kit reports as cancelled");
      eq(calls.kit.length, 2, "Kit was asked about both (the subject exists)");
      eq(calls.promoBodies.length, 0, "no code is minted for an address that did not subscribe");
      eq(calls.resend.length, 0, "and no email is sent");
    },
    { kit: { "lapsed@example.com": "cancelled" } }
  );

  // Already a customer: the welcome code is for a first order, so none is made.
  const customerEnv = await makeEnv(WELCOME_KEY);
  const { recordOrderRow } = await import("../workers/state/orders.js");
  await recordOrderRow(customerEnv.STATE_DB, {
    sessionId: "cs_prior_welcome",
    email: "Regular@Example.com",
    amountTotal: 1800,
    items: []
  });
  await withMocks(
    async (calls) => {
      const res = await worker.fetch(
        post("/api/welcome-code", { email: "regular@example.com" }),
        customerEnv,
        noCtx
      );
      sameAnswer(await res.json(), "a subscriber who has already ordered");
      eq(calls.kit.length, 1, "the subscriber is on Kit (the subject exists)");
      eq(calls.promoBodies.length, 0, "no first-order code is minted for a returning customer");
      eq(calls.resend.length, 0, "and nothing is sent");
    },
    { kit: { "regular@example.com": "active" } }
  );

  // Kit unreachable: an honest failure, never "on its way" for a real subscriber.
  const kitDownEnv = await makeEnv(WELCOME_KEY);
  await withMocks(
    async (calls) => {
      const res = await worker.fetch(
        post("/api/welcome-code", { email: "new@example.com" }),
        kitDownEnv,
        noCtx
      );
      eq(res.status, 503, "Kit unreachable answers 503");
      eq(calls.promoBodies.length + calls.resend.length, 0, "...and mints and sends nothing");
    },
    { kitDown: true }
  );

  // No KIT_API_KEY: the subscription cannot be checked, but the code still
  // reaches only the inbox it was minted for.
  const noKitEnv = await makeEnv();
  await withMocks(async (calls) => {
    const res = await worker.fetch(
      post("/api/welcome-code", { email: "nokit@example.com" }),
      noKitEnv,
      noCtx
    );
    const body = await res.json();
    sameAnswer(body, "without KIT_API_KEY");
    eq(calls.kit.length, 0, "Kit is not asked without a key");
    eq(calls.resend.length, 1, "the code is emailed");
    eq(calls.resend[0].message.to, "nokit@example.com", "...to the typed inbox only");
    assert(!JSON.stringify(body).includes("MINTED"), "...and never shown on screen");
  });

  // An inbox cannot be flooded through the route.
  const floodEnv = await makeEnv(WELCOME_KEY);
  await withMocks(
    async (calls) => {
      for (let i = 0; i < 6; i++) {
        await worker.fetch(
          post("/api/welcome-code", { email: "target@example.com" }),
          floodEnv,
          noCtx
        );
      }
      eq(
        calls.resend.length,
        WELCOME_CODE_EMAIL_RATE_LIMIT.limit,
        "six requests for one address send at most the per-address hourly limit"
      );
    },
    { kit: { "target@example.com": "active" } }
  );

  // Resend refusing: an honest error rather than "on its way".
  const resendDownEnv = await makeEnv(WELCOME_KEY);
  await withMocks(
    async () => {
      const res = await worker.fetch(
        post("/api/welcome-code", { email: "new@example.com" }),
        resendDownEnv,
        noCtx
      );
      eq(res.status, 502, "a refused send is reported, not hidden");
      assert(!("code" in (await res.json())), "...and still carries no code");
    },
    { kit: { "new@example.com": "active" }, resendFails: true }
  );

  await withMocks(async () => {
    const bad = await worker.fetch(post("/api/welcome-code", { email: "nope" }), env, noCtx);
    eq(bad.status, 400, "an unparseable address is refused");
    const body = await bad.json();
    assert(
      typeof body.error === "string" && body.error.length > 0,
      "with a message a person can act on"
    );
  });

  const unconfigured = await makeEnv({ STRIPE_WELCOME_COUPON_ID: undefined });
  await withMocks(async (calls) => {
    const res = await worker.fetch(
      post("/api/welcome-code", { email: "a@b.co" }),
      unconfigured,
      noCtx
    );
    const body = await res.json();
    eq(res.status, 200, "an unconfigured route still answers 200");
    eq(
      body.configured,
      false,
      "and says so, which is what makes welcome.html fall back to the CMS code"
    );
    eq(calls.promoBodies.length, 0, "nothing is minted");
  });

  // --- /api/newsletter-signup + signed-token /api/welcome-code -----------
  const signupEnv = await makeEnv({
    KIT_API_KEY: "kit_test_key",
    KIT_FORM_ID: "9867317"
  });
  let claimTokenFromEmail = "";
  await withMocks(async (calls) => {
    const res = await worker.fetch(
      post("/api/newsletter-signup", {
        email_address: "FirstTime@Example.com",
        footer_website: ""
      }),
      signupEnv,
      noCtx
    );
    const body = await res.json();
    eq(res.status, 200, "newsletter-signup accepts a new subscriber");
    eq(
      body,
      { success: true, message: NEWSLETTER_SIGNED_UP_MESSAGE },
      "newsletter-signup returns the neutral confirmation message with no code"
    );
    assert(!JSON.stringify(body).includes("MINTED1"), "promo code is never in signup response");
    eq(calls.kit.length, 2, "Kit subscribes the address and attaches it to KIT_FORM_ID");
    eq(calls.kit[0].method, "POST", "Kit subscriber call uses POST");
    assert(calls.kit[0].url.endsWith("/subscribers"), "posts to Kit v4 /subscribers");
    assert(
      calls.kit[1].url.endsWith("/forms/9867317/subscribers"),
      "posts to Kit v4 /forms/:id/subscribers when KIT_FORM_ID is set"
    );
    eq(calls.promoBodies.length, 1, "mints one single-use Stripe Promotion Code");
    eq(calls.resend.length, 1, "sends one welcome email");
    const html = calls.resend[0].message.html;
    const text = calls.resend[0].message.text;
    assert(html.includes("MINTED1"), "welcome email HTML includes the minted code");
    assert(text.includes("MINTED1"), "welcome email text includes the minted code");
    const linkMatch = /welcome\.html\?t=([A-Za-z0-9._%-]+)/.exec(html);
    assert(linkMatch !== null, "welcome email includes a signed welcome.html?t=<token> link");
    claimTokenFromEmail = linkMatch ? decodeURIComponent(linkMatch[1]) : "";
    assert(
      text.includes("welcome.html?t="),
      "plain-text welcome email also includes the signed claim link"
    );

    // Exchange the signed token on POST /api/welcome-code -> returns the code!
    const claimed = await worker.fetch(
      post("/api/welcome-code", { token: claimTokenFromEmail }),
      signupEnv,
      noCtx
    );
    const claimedBody = await claimed.json();
    eq(claimed.status, 200, "valid signed token claims the welcome code with 200");
    eq(claimedBody.configured, true, "token claim reports configured: true");
    eq(claimedBody.code, "MINTED1", "token claim returns the stored promo code");

    // Tampered token -> 403, no code revealed
    const tampered = await worker.fetch(
      post("/api/welcome-code", { token: `${claimTokenFromEmail}x` }),
      signupEnv,
      noCtx
    );
    const tamperedBody = await tampered.json();
    eq(tampered.status, 403, "tampered token is rejected with 403");
    assert(!("code" in tamperedBody), "tampered token reveals no promo code");

    // Wrong-purpose token (e.g. a points token) -> 403, no code revealed
    const pointsToken = await signToken(SIGNING_SECRET, {
      email: "firsttime@example.com",
      purpose: "points"
    });
    const wrongPurpose = await worker.fetch(
      post("/api/welcome-code", { token: pointsToken.token }),
      signupEnv,
      noCtx
    );
    eq(wrongPurpose.status, 403, "wrong-purpose token is rejected with 403");
    assert(!("code" in (await wrongPurpose.json())), "wrong-purpose token reveals no code");

    // Unconfigured STRIPE_WELCOME_COUPON_ID with a token -> configured: false
    const unconfTokenRes = await worker.fetch(
      post("/api/welcome-code", { token: claimTokenFromEmail }),
      unconfigured,
      noCtx
    );
    eq(
      (await unconfTokenRes.json()).configured,
      false,
      "token claim still reports configured: false when STRIPE_WELCOME_COUPON_ID is unset"
    );

    // Repeat signup reuses existing code (idempotent) and returns identical neutral message
    const repeat = await worker.fetch(
      post("/api/newsletter-signup", { email_address: "firsttime+alias@example.com" }),
      signupEnv,
      noCtx
    );
    eq(
      await repeat.json(),
      { success: true, message: NEWSLETTER_SIGNED_UP_MESSAGE },
      "repeat signup returns the exact same neutral message"
    );
    eq(calls.promoBodies.length, 1, "repeat signup does not mint a second code");
    eq(calls.resend.length, 2, "repeat signup re-emails the existing code");
  });

  // Plain HTML form POST progressive enhancement on /api/newsletter-signup
  const formSignupEnv = await makeEnv({ KIT_API_KEY: "kit_test_key" });
  await withMocks(async (calls) => {
    const formReq = new Request(`${SITE}/api/newsletter-signup`, {
      method: "POST",
      headers: {
        Origin: SITE,
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Forwarded-For": freshIp()
      },
      body: new URLSearchParams({ email_address: "nojs@example.com", footer_website: "" })
    });
    const res = await worker.fetch(formReq, formSignupEnv, noCtx);
    eq(res.status, 200, "plain-HTML form signup returns 200");
    assert(
      (res.headers.get("Content-Type") || "").includes("text/html"),
      "plain-HTML form signup answers with an HTML confirmation page"
    );
    eq(calls.promoBodies.length, 1, "plain-HTML form signup still mints a welcome code");
    eq(calls.resend.length, 1, "plain-HTML form signup still sends the welcome email");

    const badNewsletterFormReq = new Request(`${SITE}/api/newsletter-signup`, {
      method: "POST",
      headers: {
        Origin: SITE,
        "Content-Type": "multipart/form-data",
        "X-Forwarded-For": freshIp()
      },
      body: "not a valid multipart payload"
    });
    const badNewsletterFormRes = await worker.fetch(badNewsletterFormReq, formSignupEnv, noCtx);
    eq(
      badNewsletterFormRes.status,
      400,
      "malformed multipart form on /api/newsletter-signup returns 400"
    );
    const badNewsletterFormHtml = await badNewsletterFormRes.text();
    assert(
      badNewsletterFormHtml.includes("Invalid request payload."),
      "malformed multipart form on /api/newsletter-signup surfaces the 400 message"
    );
  });

  // Returning customer on /api/newsletter-signup -> neutral 200, no code minted or emailed
  const returningSignupEnv = await makeEnv({ KIT_API_KEY: "kit_test_key" });
  await recordOrderRow(returningSignupEnv.STATE_DB, {
    sessionId: "cs_prior_newsletter",
    email: "Returning@Example.com",
    amountTotal: 2500,
    items: []
  });
  await withMocks(async (calls) => {
    const res = await worker.fetch(
      post("/api/newsletter-signup", { email_address: "returning@example.com" }),
      returningSignupEnv,
      noCtx
    );
    eq(res.status, 200, "returning customer signup answers 200");
    eq(
      await res.json(),
      { success: true, message: NEWSLETTER_SIGNED_UP_MESSAGE },
      "returning customer receives the exact same neutral confirmation"
    );
    eq(calls.kit.length, 1, "returning customer is still subscribed in Kit");
    eq(calls.promoBodies.length, 0, "no welcome code is minted for a returning customer");
    eq(calls.resend.length, 0, "no welcome email is sent to a returning customer");
  });

  // Honeypot rejection + IP rate limit on /api/newsletter-signup
  const abuseEnv = await makeEnv({ KIT_API_KEY: "kit_test_key" });
  await withMocks(async (calls) => {
    const bot = await worker.fetch(
      post("/api/newsletter-signup", {
        email_address: "bot@example.com",
        footer_website: "https://spam.invalid"
      }),
      abuseEnv,
      noCtx
    );
    eq(bot.status, 400, "non-empty footer_website honeypot is rejected with 400");
    eq(
      calls.kit.length + calls.promoBodies.length + calls.resend.length,
      0,
      "honeypot calls nothing"
    );

    const sameIp = freshIp();
    let lastStatus = 200;
    for (let i = 0; i < NEWSLETTER_SIGNUP_RATE_LIMIT.limit + 1; i++) {
      const r = await worker.fetch(
        post(
          "/api/newsletter-signup",
          { email_address: `ip${i}@example.com` },
          { "X-Forwarded-For": sameIp }
        ),
        abuseEnv,
        noCtx
      );
      lastStatus = r.status;
    }
    eq(lastStatus, 429, "IP rate limit blocks excessive newsletter signups with 429");
  });

  // Kit double opt-in deferral + authenticated /api/kit-webhook
  const doubleOptInEnv = await makeEnv({
    KIT_API_KEY: "kit_test_key",
    KIT_DOUBLE_OPT_IN: "true",
    KIT_WEBHOOK_SECRET: "kit_webhook_secret_for_tests_32chars_long"
  });
  await withMocks(
    async (calls) => {
      const res = await worker.fetch(
        post("/api/newsletter-signup", { email_address: "doubleopt@example.com" }),
        doubleOptInEnv,
        noCtx
      );
      eq(res.status, 200, "double opt-in signup still returns neutral 200");
      eq(calls.kit.length, 1, "subscribes address in Kit");
      eq(calls.promoBodies.length, 0, "does NOT mint welcome code before confirmation");
      eq(calls.resend.length, 0, "does NOT email welcome code before confirmation");

      // Unconfigured webhook returns 404
      const noSecretEnv = await makeEnv();
      const unconfHook = await worker.fetch(
        new Request(`${SITE}/api/kit-webhook`, { method: "POST", body: "{}" }),
        noSecretEnv,
        noCtx
      );
      eq(unconfHook.status, 404, "/api/kit-webhook answers 404 when KIT_WEBHOOK_SECRET is unset");

      // Bad signature returns 401
      const badHook = await worker.fetch(
        new Request(`${SITE}/api/kit-webhook`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Kit-Signature": "deadbeef" },
          body: JSON.stringify({
            event: "subscriber.subscriber_activate",
            subscriber: { email_address: "doubleopt@example.com" }
          })
        }),
        doubleOptInEnv,
        noCtx
      );
      eq(badHook.status, 401, "/api/kit-webhook rejects invalid signatures with 401");

      // Valid HMAC-SHA256 signature on subscriber.subscriber_activate mints + emails welcome code
      const { bytesToHex, hmacSha256 } = await import("../workers/state/crypto.js");
      const webhookPayload = JSON.stringify({
        event: "subscriber.subscriber_activate",
        subscriber: { email_address: "doubleopt@example.com", state: "active" }
      });
      const sig = bytesToHex(await hmacSha256(doubleOptInEnv.KIT_WEBHOOK_SECRET, webhookPayload));
      const goodHook = await worker.fetch(
        new Request(`${SITE}/api/kit-webhook`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Kit-Signature": sig },
          body: webhookPayload
        }),
        doubleOptInEnv,
        noCtx
      );
      eq(goodHook.status, 200, "authenticated subscriber.subscriber_activate webhook answers 200");
      eq(calls.promoBodies.length, 1, "webhook mints the welcome code on activation");
      eq(calls.resend.length, 1, "webhook emails the welcome code + signed link");
      assert(
        calls.resend[0].message.html.includes("welcome.html?t="),
        "webhook welcome email includes the signed claim link"
      );
    },
    { kitSubscribeState: "inactive" }
  );

  // Non-active Kit subscriber states (bounced, complained, cancelled, inactive without
  // KIT_DOUBLE_OPT_IN) must return the same neutral 200 confirmation without minting a
  // Stripe promotion code or sending a Resend welcome email.
  for (const state of ["bounced", "complained", "cancelled", "inactive"]) {
    const nonActiveEnv = await makeEnv({ KIT_API_KEY: "kit_test_key" });
    await withMocks(
      async (calls) => {
        const res = await worker.fetch(
          post("/api/newsletter-signup", { email_address: `${state}@example.com` }),
          nonActiveEnv,
          noCtx
        );
        eq(res.status, 200, `newsletter-signup returns neutral 200 for Kit "${state}" state`);
        eq(
          await res.json(),
          { success: true, message: NEWSLETTER_SIGNED_UP_MESSAGE },
          `newsletter-signup keeps neutral confirmation body for Kit "${state}" state`
        );
        eq(calls.kit.length, 1, `subscribes address in Kit for "${state}" state`);
        eq(
          calls.promoBodies.length,
          0,
          `does NOT mint a Stripe promotion code for Kit "${state}" state`
        );
        eq(calls.resend.length, 0, `does NOT send a Resend welcome email for Kit "${state}" state`);
      },
      { kitSubscribeState: state }
    );
  }

  // Public Kit form fallback when KIT_API_KEY is unset and KIT_FORM_ID is set
  const fallbackEnv = await makeEnv({ KIT_FORM_ID: "9867317" });
  await withMocks(async (calls) => {
    const res = await worker.fetch(
      post("/api/newsletter-signup", { email_address: "fallback@example.com" }),
      fallbackEnv,
      noCtx
    );
    eq(
      res.status,
      200,
      "newsletter-signup succeeds via public Kit form fallback when KIT_API_KEY is unset"
    );
    eq(
      await res.json(),
      { success: true, message: NEWSLETTER_SIGNED_UP_MESSAGE },
      "fallback signup returns the same neutral confirmation"
    );
    eq(calls.kit.length, 0, "does not call Kit v4 API without KIT_API_KEY");
    eq(calls.kitForm.length, 1, "posts to Kit public form endpoint when KIT_FORM_ID is set");
    eq(
      calls.kitForm[0].url,
      "https://app.kit.com/forms/9867317/subscriptions",
      "uses the configured KIT_FORM_ID public subscriptions URL"
    );
    eq(
      calls.kitForm[0].email,
      "fallback@example.com",
      "passes normalized email_address to Kit form"
    );
    eq(calls.promoBodies.length, 1, "still mints welcome code after public form fallback succeeds");
    eq(calls.resend.length, 1, "still emails welcome code + signed claim link");
  });

  // Public Kit form fallback fails closed when Kit returns an error body or 500
  const fallbackErrEnv = await makeEnv({ KIT_FORM_ID: "9867317" });
  await withMocks(
    async (calls) => {
      const res = await worker.fetch(
        post("/api/newsletter-signup", { email_address: "badform@example.com" }),
        fallbackErrEnv,
        noCtx
      );
      eq(res.status, 503, "public Kit form JSON error returns 503");
      eq(calls.promoBodies.length, 0, "does not mint welcome code when Kit form rejects signup");
      eq(calls.resend.length, 0, "does not email welcome code when Kit form rejects signup");
    },
    { kitFormError: true }
  );
  await withMocks(
    async (calls) => {
      const res = await worker.fetch(
        post("/api/newsletter-signup", { email_address: "downform@example.com" }),
        fallbackErrEnv,
        noCtx
      );
      eq(res.status, 503, "public Kit form 500 outage returns 503");
      eq(calls.promoBodies.length, 0, "does not mint welcome code when Kit form is down");
      eq(calls.resend.length, 0, "does not email welcome code when Kit form is down");
    },
    { kitDown: true }
  );

  // Neither KIT_API_KEY nor KIT_FORM_ID configured -> fail closed with 503 (never silently drop signup)
  const unconfiguredKitSignupEnv = await makeEnv();
  await withMocks(async (calls) => {
    const res = await worker.fetch(
      post("/api/newsletter-signup", { email_address: "unconfigured@example.com" }),
      unconfiguredKitSignupEnv,
      noCtx
    );
    eq(
      res.status,
      503,
      "newsletter-signup fails closed with 503 when neither KIT_API_KEY nor KIT_FORM_ID is set"
    );
    eq(calls.kit.length + calls.kitForm.length, 0, "makes no Kit requests when unconfigured");
    eq(calls.promoBodies.length, 0, "does not mint welcome code when Kit is unconfigured");
    eq(calls.resend.length, 0, "does not email welcome code when Kit is unconfigured");
  });

  // Typed error payloads on /api/newsletter-signup (400 invalid_email, 429 rate_limited, 503 service_unavailable)
  const typedErrEnv = await makeEnv({ KIT_API_KEY: "kit_test_key" });
  await withMocks(async () => {
    const badRes = await worker.fetch(
      post("/api/newsletter-signup", { email_address: "not-an-email" }),
      typedErrEnv,
      noCtx
    );
    const badBody = await badRes.json();
    eq(badRes.status, 400, "invalid email returns 400");
    eq(badBody.code, "invalid_email", "invalid email returns code: invalid_email");
    assert(
      typeof badBody.error === "string" && badBody.error.length > 0,
      "invalid email includes error text"
    );

    const rlIp = freshIp();
    let rlRes;
    for (let i = 0; i < NEWSLETTER_SIGNUP_RATE_LIMIT.limit + 1; i++) {
      rlRes = await worker.fetch(
        post(
          "/api/newsletter-signup",
          { email_address: `rl${i}@example.com` },
          { "X-Forwarded-For": rlIp }
        ),
        typedErrEnv,
        noCtx
      );
    }
    const rlBody = await rlRes.json();
    eq(rlRes.status, 429, "rate-limited signup returns 429");
    eq(rlBody.code, "rate_limited", "rate-limited signup returns code: rate_limited");
    assert(
      typeof rlBody.error === "string" && rlBody.error.length > 0,
      "rate-limited signup includes error text"
    );

    const noDbEnv = await makeEnv({ KIT_API_KEY: "kit_test_key", STATE_DB: undefined });
    const noDbRes = await worker.fetch(
      post("/api/newsletter-signup", { email_address: "nodb@example.com" }),
      noDbEnv,
      noCtx
    );
    const noDbBody = await noDbRes.json();
    eq(noDbRes.status, 503, "missing STATE_DB returns 503");
    eq(noDbBody.code, "service_unavailable", "missing STATE_DB returns code: service_unavailable");
  });

  await withMocks(
    async () => {
      const kitDownRes = await worker.fetch(
        post("/api/newsletter-signup", { email_address: "kitdown@example.com" }),
        typedErrEnv,
        noCtx
      );
      const kitDownBody = await kitDownRes.json();
      eq(kitDownRes.status, 503, "Kit outage returns 503");
      eq(kitDownBody.code, "service_unavailable", "Kit outage returns code: service_unavailable");
    },
    { kitDown: true }
  );

  // Progressive-enhancement plain-HTML form error and queued-recovery responses
  const formErrEnv = await makeEnv({ KIT_API_KEY: "kit_test_key" });
  const makeFormPost = (fields, ip = freshIp()) =>
    new Request(`${SITE}/api/newsletter-signup`, {
      method: "POST",
      headers: {
        Origin: SITE,
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Forwarded-For": ip
      },
      body: new URLSearchParams(fields)
    });
  await withMocks(async () => {
    const badForm = await worker.fetch(
      makeFormPost({ email_address: "bad-address", footer_website: "" }),
      formErrEnv,
      noCtx
    );
    eq(badForm.status, 400, "plain-HTML invalid email returns 400");
    assert(
      (badForm.headers.get("Content-Type") || "").includes("text/html"),
      "plain-HTML invalid email returns HTML"
    );

    const noDbFormEnv = await makeEnv({ KIT_API_KEY: "kit_test_key", STATE_DB: undefined });
    const unavailForm = await worker.fetch(
      makeFormPost({ email_address: "ok@example.com", footer_website: "" }),
      noDbFormEnv,
      noCtx
    );
    eq(unavailForm.status, 503, "plain-HTML missing STATE_DB returns 503");
    assert(
      (unavailForm.headers.get("Content-Type") || "").includes("text/html"),
      "plain-HTML missing STATE_DB returns HTML"
    );
  });

  // Queued welcome-code recovery when Stripe fails during signup
  const stripeOutageEnv = await makeEnv({ KIT_API_KEY: "kit_test_key" });
  const retentionEmails = await import("../workers/routes/retention-emails.js");
  const retentionState = await import("../workers/state/retention.js");
  await withMocks(
    async (calls) => {
      const res = await worker.fetch(
        post("/api/newsletter-signup", { email_address: "StripeDown@Example.com" }),
        stripeOutageEnv,
        noCtx
      );
      const body = await res.json();
      eq(res.status, 200, "Stripe failure after Kit subscribe still returns HTTP 200");
      eq(
        body,
        {
          success: true,
          message: NEWSLETTER_SIGNED_UP_MESSAGE,
          welcomeDelivery: "queued"
        },
        "Stripe failure returns neutral confirmation with welcomeDelivery: queued"
      );
      eq(calls.kit.length, 1, "Kit subscription succeeded");
      eq(calls.promoBodies.length, 1, "attempted synchronous Stripe mint");
      eq(calls.resend.length, 0, "did not send email when Stripe failed");

      // Second signup attempt during outage is idempotent (still one queue row)
      const dupRes = await worker.fetch(
        post("/api/newsletter-signup", { email_address: "stripedown+alias@example.com" }),
        stripeOutageEnv,
        noCtx
      );
      eq(dupRes.status, 200, "duplicate signup during outage still returns 200");
      const queuedRows = await retentionState.dueEmails(
        stripeOutageEnv.STATE_DB,
        Date.now() + 60000
      );
      eq(queuedRows.length, 1, "enqueues exactly one idempotent welcome-code row");
      eq(queuedRows[0].kind, "welcome-code", "queued row has kind welcome-code");
    },
    { promoFails: true }
  );

  // Hourly drain recovers the queued welcome-code row once Stripe is healthy
  await withMocks(async (calls) => {
    const drain = await retentionEmails.drainEmailQueue(
      stripeOutageEnv,
      noCtx,
      Date.now() + 60000,
      25
    );
    eq(drain.sent, 1, "drainEmailQueue mints and sends the queued welcome-code row");
    eq(calls.promoBodies.length, 1, "drain mints one Stripe promotion code");
    eq(calls.resend.length, 1, "drain sends one welcome email");
    assert(
      calls.resend[0].message.html.includes("MINTED1") &&
        calls.resend[0].message.html.includes("welcome.html?t="),
      "recovered welcome email includes minted code and signed claim link"
    );
    const remaining = await retentionState.dueEmails(stripeOutageEnv.STATE_DB, Date.now() + 60000);
    eq(remaining.length, 0, "recovered welcome-code row is marked sent and no longer due");

    const secondDrain = await retentionEmails.drainEmailQueue(
      stripeOutageEnv,
      noCtx,
      Date.now() + 120000,
      25
    );
    eq(secondDrain.processed, 0, "repeated drain is a no-op");
  });

  // Queued welcome-code recovery when Resend fails during signup (reuses minted code) + HTML form
  const resendOutageEnv = await makeEnv({ KIT_API_KEY: "kit_test_key" });
  await withMocks(
    async (calls) => {
      const formRes = await worker.fetch(
        makeFormPost({ email_address: "ResendDown@Example.com", footer_website: "" }),
        resendOutageEnv,
        noCtx
      );
      eq(formRes.status, 200, "plain-HTML signup during Resend outage still returns 200");
      assert(
        (formRes.headers.get("Content-Type") || "").includes("text/html"),
        "plain-HTML signup during Resend outage returns HTML confirmation"
      );
      eq(calls.promoBodies.length, 1, "Stripe minted the code before Resend failed");
    },
    { resendFails: true }
  );
  await withMocks(async (calls) => {
    const drain = await retentionEmails.drainEmailQueue(
      resendOutageEnv,
      noCtx,
      Date.now() + 60000,
      25
    );
    eq(drain.sent, 1, "drain recovers the Resend-failed welcome-code row");
    eq(calls.promoBodies.length, 0, "drain reuses the already-minted Stripe code");
    eq(calls.resend.length, 1, "drain delivers the welcome email");
    assert(
      calls.resend[0].message.html.includes("MINTED1"),
      "delivered email carries the originally minted code"
    );
  });

  // 5-attempt owner alert policy for persistently failing welcome-code queue rows
  const { resetAlertMemo } = await import("../workers/routes/alerts.js");
  resetAlertMemo();
  const alertEnv = await makeEnv({
    KIT_API_KEY: "kit_test_key",
    ALERT_NOTIFY_EMAIL: "owner@yallternativeliving.com"
  });
  const pendingPromises = [];
  const alertCtx = { waitUntil: (p) => pendingPromises.push(p) };
  await withMocks(
    async (calls) => {
      const res = await worker.fetch(
        post("/api/newsletter-signup", { email_address: "exhaust@example.com" }),
        alertEnv,
        alertCtx
      );
      eq(res.status, 200, "initial signup with Stripe down returns 200 queued");
      const baseNow = Date.now() + 60000;
      for (let attempt = 0; attempt < retentionState.MAX_SEND_ATTEMPTS; attempt++) {
        await retentionEmails.drainEmailQueue(alertEnv, alertCtx, baseNow + attempt * 1000, 25);
      }
      await Promise.allSettled(pendingPromises);
      const stillDue = await retentionState.dueEmails(alertEnv.STATE_DB, baseNow + 999999);
      eq(stillDue.length, 0, "welcome-code row is marked failed after 5 failed attempts");
      const ownerAlerts = calls.resend.filter(
        (c) => c.message.to === "owner@yallternativeliving.com"
      );
      eq(
        ownerAlerts.length,
        1,
        "owner receives one alert email after 5 failed welcome-code drain attempts"
      );
    },
    { promoFails: true }
  );

  // workers/wrangler.toml KIT_FORM_ID stays in sync with assets/data/content.json site.kitFormAction
  const wranglerToml = fs.readFileSync(path.join(ROOT, "workers", "wrangler.toml"), "utf8");
  const contentJson = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets", "data", "content.json"), "utf8")
  );
  const wranglerKitFormMatch = /^KIT_FORM_ID\s*=\s*"([^"]+)"/m.exec(wranglerToml);
  const contentKitFormMatch = /\/forms\/([^/]+)\/subscriptions/.exec(
    String((contentJson.site && contentJson.site.kitFormAction) || "")
  );
  assert(
    wranglerKitFormMatch !== null && contentKitFormMatch !== null,
    "KIT_FORM_ID is configured in workers/wrangler.toml and site.kitFormAction in content.json"
  );
  eq(
    wranglerKitFormMatch && wranglerKitFormMatch[1],
    contentKitFormMatch && contentKitFormMatch[1],
    "workers/wrangler.toml KIT_FORM_ID matches site.kitFormAction form ID"
  );

  // --- /api/unsubscribe --------------------------------------------------
  const unsubEnv = await makeEnv();
  const token = await state.unsubscribeToken(SIGNING_SECRET, "leaver@example.com");
  await state.rememberContact(
    unsubEnv.STATE_DB,
    await state.unsubscribeId(SIGNING_SECRET, "leaver@example.com"),
    "leaver@example.com"
  );
  await withMocks(async () => {
    // Exactly what a mail client's one-click POST looks like: no Origin, a
    // form body, and the token in the query string.
    const req = new Request(`${SITE}/api/unsubscribe?t=${token}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Forwarded-For": freshIp()
      },
      body: "List-Unsubscribe=One-Click"
    });
    const res = await worker.fetch(req, unsubEnv, noCtx);
    eq(res.status, 200, "a one-click unsubscribe from a mail client succeeds");
    eq((await res.json()).success, true, "and reports success");
    eq(
      await state.isSuppressed(unsubEnv.STATE_DB, "leaver@example.com"),
      true,
      "the address is now suppressed"
    );

    const junk = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${"a".repeat(32)}.${"b".repeat(32)}`, {
        method: "POST",
        headers: { "X-Forwarded-For": freshIp() }
      }),
      unsubEnv,
      noCtx
    );
    eq(junk.status, 400, "a forged token is refused");

    const none = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe`, {
        method: "POST",
        headers: { "X-Forwarded-For": freshIp() }
      }),
      unsubEnv,
      noCtx
    );
    eq(none.status, 400, "a request with no token at all is refused");

    const jsonToken = await state.unsubscribeToken(SIGNING_SECRET, "json@example.com");
    await state.rememberContact(
      unsubEnv.STATE_DB,
      await state.unsubscribeId(SIGNING_SECRET, "json@example.com"),
      "json@example.com"
    );
    const jsonReq = new Request(`${SITE}/api/unsubscribe`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": freshIp()
      },
      body: JSON.stringify({ token: jsonToken })
    });
    const jsonRes = await worker.fetch(jsonReq, unsubEnv, noCtx);
    eq(jsonRes.status, 200, "a JSON request with the token in the body succeeds");
    eq(
      await state.isSuppressed(unsubEnv.STATE_DB, "json@example.com"),
      true,
      "the address is suppressed via JSON"
    );

    let ratelimitRes;
    for (let i = 0; i < 25; i++) {
      ratelimitRes = await worker.fetch(
        new Request(`${SITE}/api/unsubscribe?t=${token}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "X-Forwarded-For": "203.0.113.99"
          },
          body: "List-Unsubscribe=One-Click"
        }),
        unsubEnv,
        noCtx
      );
    }
    eq(ratelimitRes.status, 429, "spamming the route trips the rate limit");
  });

  const unconfiguredUnsub = await makeEnv({ MAGIC_LINK_SECRET: undefined });
  await withMocks(async () => {
    const res = await worker.fetch(
      post("/api/unsubscribe", { token: "anything" }),
      unconfiguredUnsub,
      noCtx
    );
    eq(res.status, 503, "unsubscribe answers 503 when MAGIC_LINK_SECRET is missing");
  });

  // --- /api/birthday-club ------------------------------------------------
  const bdayEnv = await makeEnv();
  await withMocks(async () => {
    const res = await worker.fetch(
      post("/api/birthday-club", { email: "Cake@Example.com", birthday: "06/14" }),
      bdayEnv,
      noCtx
    );
    const body = await res.json();
    eq(res.status, 200, "a JSON birthday submission succeeds");
    eq(body.success, true, "and says so");
    const row = await bdayEnv.STATE_DB.prepare("SELECT * FROM birthday_club WHERE email = ?")
      .bind("cake@example.com")
      .first();
    assert(row !== null, "the membership row exists");
    eq(row.month_day, "06-14", "stored as MM-DD");
    assert(Number(row.consent_at) > 0, "with a consent timestamp");

    const withYear = await worker.fetch(
      post("/api/birthday-club", { email: "cake@example.com", birthday: "1990-06-14" }),
      bdayEnv,
      noCtx
    );
    eq(withYear.status, 400, "a full date of birth is refused -- MM/DD only, never a year");

    const hp = await worker.fetch(
      post("/api/birthday-club", {
        email: "bot@example.com",
        birthday: "01/01",
        website_hp: "spam"
      }),
      bdayEnv,
      noCtx
    );
    eq(hp.status, 200, "a honeypot hit gets the same success shape a person gets");
    eq(
      await bdayEnv.STATE_DB.prepare("SELECT 1 AS hit FROM birthday_club WHERE email = ?")
        .bind("bot@example.com")
        .first(),
      null,
      "but nothing is stored for it"
    );

    // The no-JavaScript path: a plain form post gets a page of its own.
    const formRes = await worker.fetch(
      post("/api/birthday-club", "email=noscript%40example.com&birthday=07%2F04"),
      bdayEnv,
      noCtx
    );
    eq(formRes.status, 200, "a plain form post is answered with a page, not raw JSON");
    assert(
      (await formRes.text()).includes(BIRTHDAY_SAVED_MESSAGE.replace(/'/g, "&#39;")),
      "and the page says what happened, in the same words the JSON answer uses"
    );
    const noscriptRow = await bdayEnv.STATE_DB.prepare(
      "SELECT month_day FROM birthday_club WHERE email = ?"
    )
      .bind("noscript@example.com")
      .first();
    eq(noscriptRow.month_day, "07-04", "and the form post really stored the birthday");
  });

  // --- a corrected birthday ---------------------------------------------
  // Re-submitting with a different date used to answer "You're in" and keep
  // the old date. The form is unauthenticated, so the new date is not
  // written directly (anybody could move anybody's birthday): the address is
  // emailed a signed link that applies it.
  const fixEnv = await makeEnv();
  await withMocks(async (calls) => {
    const first = await worker.fetch(
      post("/api/birthday-club", { email: "Fixer@Example.com", birthday: "06/14" }),
      fixEnv,
      noCtx
    );
    const firstBody = await first.json();
    eq(calls.resend.length, 0, "a new member is not emailed a confirmation");
    const second = await worker.fetch(
      post("/api/birthday-club", { email: "fixer@example.com", birthday: "06/15" }),
      fixEnv,
      noCtx
    );
    const secondBody = await second.json();
    eq(second.status, 200, "a corrected date for an existing member answers 200");
    eq(
      secondBody,
      firstBody,
      "...with exactly the answer a new member gets (no membership oracle)"
    );
    eq(secondBody.message, BIRTHDAY_SAVED_MESSAGE, "...which says a change link is emailed");
    const readDate = async () =>
      (
        await fixEnv.STATE_DB.prepare("SELECT month_day FROM birthday_club WHERE email = ?")
          .bind("fixer@example.com")
          .first()
      ).month_day;
    eq(await readDate(), "06-14", "the stored date is not changed by the form alone");
    eq(calls.resend.length, 1, "the member is emailed a link to confirm the new date");
    eq(calls.resend[0].message.to, "fixer@example.com", "...at their own address");
    const link = /https:\/\/[^"\s]+\/api\/birthday-club\/confirm\?t=[^"\s<]+/.exec(
      calls.resend[0].message.text
    );
    assert(link, "the email carries the confirm link");
    assert(calls.resend[0].message.text.includes("06/15"), "...and names the new date");
    const url = link[0].replace(/&amp;/g, "&");

    const scan = await worker.fetch(
      new Request(url, { method: "GET", headers: { "X-Forwarded-For": freshIp() } }),
      fixEnv,
      noCtx
    );
    eq(scan.status, 200, "opening the link renders a confirm page");
    assert((await scan.text()).includes("06/15"), "...naming the new date");
    eq(await readDate(), "06-14", "a GET (a mail scanner) changes nothing");

    const confirm = await worker.fetch(
      new Request(url, {
        method: "POST",
        headers: {
          Origin: SITE,
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Forwarded-For": freshIp()
        },
        body: ""
      }),
      fixEnv,
      noCtx
    );
    eq(confirm.status, 200, "pressing the button applies the change");
    eq(await readDate(), "06-15", "the birthday on file is now the corrected date");
    eq(
      (await state.birthdaysOn(fixEnv.STATE_DB, "06-15")).map((r) => r.email),
      ["fixer@example.com"],
      "and the birthday job will find the member on the new date"
    );

    const replay = await worker.fetch(
      new Request(url, {
        method: "POST",
        headers: { Origin: SITE, "X-Forwarded-For": freshIp() },
        body: ""
      }),
      fixEnv,
      noCtx
    );
    eq(replay.status, 400, "the link works once");

    const forged = await worker.fetch(
      new Request(`${SITE}/api/birthday-club/confirm?t=v1.e30.AAAA`, {
        method: "POST",
        headers: { Origin: SITE, "X-Forwarded-For": freshIp() },
        body: ""
      }),
      fixEnv,
      noCtx
    );
    eq(forged.status, 400, "a forged token changes nothing");

    const same = await worker.fetch(
      post("/api/birthday-club", { email: "fixer@example.com", birthday: "06/15" }),
      fixEnv,
      noCtx
    );
    eq(same.status, 200, "re-sending the date already on file answers 200");
    eq(calls.resend.length, 1, "...and sends nothing: there is nothing to change");
  });

  // A points token (or any other purpose) cannot be replayed as a change.
  {
    const pointsTok = await signToken(SIGNING_SECRET, {
      email: "fixer@example.com",
      purpose: "points"
    });
    const wrong = await worker.fetch(
      new Request(`${SITE}/api/birthday-club/confirm?t=${encodeURIComponent(pointsTok.token)}`, {
        method: "POST",
        headers: { Origin: SITE, "X-Forwarded-For": freshIp() },
        body: ""
      }),
      fixEnv,
      noCtx
    );
    eq(wrong.status, 400, "a token minted for another purpose is refused");
  }

  // --- /api/loyalty-balance ----------------------------------------------
  const pointsEnv = await makeEnv();
  const { credit } = await import("../workers/state/loyalty.js");
  await credit(pointsEnv.STATE_DB, {
    email: "holder@example.com",
    points: 40,
    orderId: "cs_hold_1"
  });
  await withMocks(async () => {
    const noToken = await worker.fetch(
      post("/api/loyalty-balance", { email: "holder@example.com" }),
      pointsEnv,
      noCtx
    );
    eq(
      noToken.status,
      403,
      "A BALANCE IS NEVER READABLE BY EMAIL ALONE -- the signed token is required"
    );

    const minted = await signToken(SIGNING_SECRET, {
      email: "holder@example.com",
      purpose: "points",
      ttlSeconds: 3600
    });
    const ok = await worker.fetch(
      post("/api/loyalty-balance", { email: "holder@example.com", token: minted.token }),
      pointsEnv,
      noCtx
    );
    const body = await ok.json();
    eq(ok.status, 200, "email plus its own token reads the balance");
    eq(body.balance, 40, "and the balance is right");
    eq(body.threshold, 100, "the payout threshold is reported");
    eq(body.pointsToReward, 60, "so is the distance to the next payout");

    const mismatched = await worker.fetch(
      post("/api/loyalty-balance", { email: "someone.else@example.com", token: minted.token }),
      pointsEnv,
      noCtx
    );
    eq(mismatched.status, 403, "a token for one address cannot read another's balance");

    const wrongPurpose = await signToken(SIGNING_SECRET, {
      email: "holder@example.com",
      purpose: "order-status",
      ttlSeconds: 3600
    });
    const refused = await worker.fetch(
      post("/api/loyalty-balance", { email: "holder@example.com", token: wrongPurpose.token }),
      pointsEnv,
      noCtx
    );
    eq(refused.status, 403, "an order-status token cannot be replayed at the points endpoint");
  });

  // --- STATE_DB missing --------------------------------------------------
  const noDb = await makeEnv({ STATE_DB: undefined });
  await withMocks(async () => {
    for (const [route, body] of [
      ["/api/unsubscribe", { token }],
      ["/api/birthday-club", { email: "a@b.co", birthday: "01/01" }],
      ["/api/loyalty-balance", { email: "a@b.co", token: "x" }]
    ]) {
      const res = await worker.fetch(post(route, body), noDb, noCtx);
      eq(res.status, 503, `${route} answers 503 without STATE_DB rather than pretending`);
    }
  });
}

/* ==========================================================================
   8. Checkout Session params
   ========================================================================== */

async function testCheckoutSessionParams() {
  console.log("\n8. Checkout Session: recovery, consent and retention metadata");
  const worker = (await import("../workers/checkout.js")).default;
  const env = await makeEnv();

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
    eq(res.status, 200, "the checkout still creates a session");
    const params = calls.sessionBodies[0];
    assert(params !== undefined, "a Checkout Session request reached Stripe");

    eq(
      params.get("after_expiration[recovery][enabled]"),
      "true",
      "abandoned-checkout recovery is enabled, which is what generates the recovery URL"
    );
    eq(
      params.get("consent_collection[promotions]"),
      "auto",
      "the marketing opt-in box is offered, so the recovery email has real consent behind it"
    );
    eq(
      params.get("consent_collection[terms_of_service]"),
      "required",
      "a terms checkbox is required -- dispute evidence, per audit R5"
    );
    const termsText = params.get("custom_text[terms_of_service_acceptance][message]") || "";
    assert(termsText.includes(`${SITE}/terms.html`), "the terms text links /terms.html");
    assert(termsText.includes(`${SITE}/policies.html`), "and /policies.html");

    eq(
      params.get("metadata[retention_product_ids]"),
      "sleep-salve,tank-top",
      "the session carries the product ids the retention layer needs"
    );
    eq(
      params.get("metadata[retention_categories]"),
      "salves,apparel",
      "and their categories, which decide the review-request delay"
    );
    assert(
      !Array.from(params.keys()).some((k) => k.startsWith("metadata[") && /email/.test(k)),
      "no customer address is written into session metadata by the retention wiring"
    );
    eq(
      params.get("metadata[recovery_cart]"),
      "sleep-salve:2,tank-top:1:M",
      "hosted-recovery checkout also writes compact metadata.recovery_cart for itemized emails"
    );
  });

  // Tracked-stock cart: Stripe hosted recovery stays OFF, metadata.recovery_cart is written
  // and decodes cleanly with assets/js/cart.js + assets/js/shop-tools.js parseSharedCartParam.
  const cartEngine = require("../assets/js/cart.js");
  const trackedCatalog = {
    products: [
      {
        id: "frankincense-salve",
        name: "Frankincense Salve",
        category: "salves",
        price: 22,
        stock: 8,
        inStock: true,
        variants: {
          name: "Size",
          options: [
            { label: "1oz", priceDelta: -6 },
            { label: "2oz", priceDelta: 0 }
          ]
        }
      },
      {
        id: "lavender-soak",
        name: "Lavender Soak",
        category: "soaks",
        price: 18,
        stock: 5,
        inStock: true
      },
      {
        id: "shea-butter",
        name: "Whipped Shea Butter",
        category: "body",
        price: 24,
        stock: 6,
        inStock: true
      },
      {
        id: "shimmer-oil",
        name: "Shimmer Body Oil",
        category: "body",
        price: 20,
        stock: 6,
        inStock: true,
        variants: {
          name: "Scent",
          options: [
            { label: "Seduction", priceDelta: 0 },
            { label: "Y'all Means All", priceDelta: 0 }
          ]
        }
      },
      {
        id: "yallternative-gift-card",
        name: "Gift Card",
        category: "gifts",
        price: 25,
        inStock: true
      },
      {
        id: "herbal-workshop",
        name: "Herbal Salve Workshop",
        category: "workshops",
        price: 45,
        stock: 10,
        isTicket: true,
        inStock: true
      }
    ],
    bundles: [
      {
        id: "cozy-set",
        name: "Cozy Set",
        price: 36,
        productIds: ["frankincense-salve", "lavender-soak"]
      }
    ],
    sales: [],
    shop: {
      freeShippingThreshold: 40,
      customBox: {
        minItems: 3,
        maxItems: 5,
        discountPercent: 15,
        eligibleCategories: ["salves", "soaks", "body"]
      }
    }
  };

  await withMocks(
    async (calls) => {
      const res = await worker.fetch(
        post("/api/checkout", {
          items: [
            { id: "frankincense-salve", qty: 2, variant: "2oz" },
            { id: "cozy-set", qty: 1, bundleVariants: { "frankincense-salve": "1oz" } },
            {
              id: "custom-box",
              qty: 1,
              boxProductIds: ["lavender-soak", "shea-butter", "shimmer-oil"],
              bundleVariants: { "shimmer-oil": "Seduction" }
            }
          ]
        }),
        env,
        noCtx
      );
      eq(res.status, 200, "tracked-stock checkout creates a session");
      const params = calls.sessionBodies[0];
      eq(
        params.get("after_expiration[recovery][enabled]"),
        null,
        "tracked-stock checkout omits Stripe after_expiration[recovery][enabled]"
      );
      const recoveryCart = params.get("metadata[recovery_cart]");
      assert(
        typeof recoveryCart === "string" && recoveryCart.length > 0 && recoveryCart.length <= 490,
        "tracked-stock checkout writes metadata[recovery_cart] within 490 chars"
      );
      const decoded = cartEngine.parseSharedCartParam(recoveryCart, trackedCatalog);
      eq(decoded.length, 3, "parseSharedCartParam decodes all 3 lines cleanly");
      eq(decoded.lost, 0, "parseSharedCartParam reports 0 lost items");
      eq(decoded[0].id, "frankincense-salve", "decoded product id matches");
      eq(decoded[0].qty, 2, "decoded product qty matches");
      eq(decoded[0].variantLabel, "2oz", "decoded product variant matches");
      eq(decoded[1].id, "bundle-cozy-set", "decoded bundle id matches");
      eq(
        decoded[1].bundleVariants["frankincense-salve"],
        "1oz",
        "decoded bundle variant choice matches"
      );
      eq(decoded[2].id, "custom-box", "decoded custom box id matches");
      eq(
        decoded[2].boxProductIds,
        ["lavender-soak", "shea-butter", "shimmer-oil"],
        "decoded custom box members match"
      );
      eq(
        decoded[2].bundleVariants["shimmer-oil"],
        "Seduction",
        "decoded custom box variant choice matches"
      );
    },
    { catalog: trackedCatalog }
  );

  // Exclusions: gift card purchase, market pickup, workshop ticket, and >490-char cart must NOT write metadata.recovery_cart
  await withMocks(
    async (calls) => {
      const res = await worker.fetch(
        post("/api/checkout", {
          items: [
            { id: "lavender-soak", qty: 1 },
            { id: "yallternative-gift-card", qty: 1, variant: "Preset $25" }
          ]
        }),
        env,
        noCtx
      );
      eq(res.status, 200, "mixed stocked + gift-card checkout succeeds");
      eq(
        calls.sessionBodies[0].get("metadata[recovery_cart]"),
        null,
        "gift-card purchase omits metadata[recovery_cart]"
      );
    },
    { catalog: trackedCatalog }
  );

  // >490 character serialized cart omits metadata.recovery_cart rather than truncating it
  const longProducts = Array.from({ length: 22 }, (_, i) => ({
    id: `very-long-tracked-product-identifier-${String(i).padStart(2, "0")}`,
    name: `Tracked Product ${i}`,
    category: "salves",
    price: 15,
    stock: 5,
    inStock: true
  }));
  await withMocks(
    async (calls) => {
      const res = await worker.fetch(
        post("/api/checkout", {
          items: longProducts.map((p) => ({ id: p.id, qty: 1 }))
        }),
        env,
        noCtx
      );
      eq(res.status, 200, "large tracked-stock checkout succeeds");
      eq(
        calls.sessionBodies[0].get("metadata[recovery_cart]"),
        null,
        "serialized recovery_cart exceeding 490 chars is omitted"
      );
    },
    { catalog: { ...trackedCatalog, products: longProducts } }
  );

  await withMocks(
    async (calls) => {
      const res = await worker.fetch(
        post("/api/checkout", {
          items: [{ id: "lavender-soak", qty: 1 }],
          pickupMarket: "Landrum Farmers Market — Jun 1, 2099 (Landrum, SC 29356)"
        }),
        env,
        noCtx
      );
      eq(res.status, 200, "stocked market pickup checkout succeeds");
      eq(
        calls.sessionBodies[0].get("metadata[pickup_market]"),
        "Landrum Farmers Market — Jun 1, 2099 (Landrum, SC 29356)",
        "market pickup was recognized by checkout"
      );
      eq(
        calls.sessionBodies[0].get("metadata[recovery_cart]"),
        null,
        "market pickup omits metadata[recovery_cart]"
      );
    },
    {
      catalog: trackedCatalog,
      events: {
        upcoming: [
          {
            name: "Landrum Farmers Market",
            date: "2099-06-01",
            dateLabel: "Jun 1, 2099",
            location: "Landrum, SC 29356"
          }
        ]
      }
    }
  );

  await withMocks(
    async (calls) => {
      const res = await worker.fetch(
        post("/api/checkout", {
          items: [{ id: "herbal-workshop", qty: 1 }]
        }),
        env,
        noCtx
      );
      eq(res.status, 200, "workshop ticket checkout succeeds");
      eq(
        calls.sessionBodies[0].get("metadata[recovery_cart]"),
        null,
        "workshop ticket omits metadata[recovery_cart]"
      );
    },
    {
      catalog: {
        ...trackedCatalog,
        products: trackedCatalog.products.map((p) =>
          p.id === "herbal-workshop" ? { ...p, stock: undefined } : p
        )
      }
    }
  );
}

/* ==========================================================================
   9. The webhook, end to end
   ========================================================================== */

async function testWebhookWiring() {
  console.log("\n9. Webhook: order signal, sequence, points, recovery");
  const worker = (await import("../workers/checkout.js")).default;
  const state = await import("../workers/state/retention.js");
  const { balance } = await import("../workers/state/loyalty.js");
  const env = await makeEnv();
  const db = env.STATE_DB;

  const completed = {
    id: "evt_completed_1",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_test_hooked",
        payment_status: "paid",
        amount_subtotal: 5000,
        amount_total: 5000,
        customer_details: { email: "Hooked@Example.com" },
        metadata: {
          retention_product_ids: "sleep-salve",
          retention_categories: "salves"
        }
      }
    }
  };

  await withMocks(async () => {
    const res = await worker.fetch(webhookRequest(completed), env, noCtx);
    eq(res.status, 200, "the webhook accepts a completed session");
    eq((await res.json()).received, true, "and reports it");
  });

  const signal = await state.getOrderSignal(db, "cs_test_hooked");
  assert(signal !== null, "one order_signals row was written");
  eq(signal.email, "hooked@example.com", "with the normalised address");
  eq(signal.product_ids, "sleep-salve", "and the products, copied from session metadata");
  assert(
    signal.email_hash && signal.email_hash !== signal.email,
    "and a hash that is not the address"
  );

  const queued = await db.prepare("SELECT id, kind FROM email_queue ORDER BY id").all();
  const kinds = queued.results.map((r) => r.kind).sort();
  eq(
    kinds,
    ["loyalty-reward", "replenishment", "review-request", "reward-expiry-reminder", "usage-guide"],
    "all post-purchase sends are queued -- plus the payout and its expiry reminder, because this order crossed the threshold"
  );
  // $50 x 2 points/dollar = 100 points, which IS the threshold, so the Worker
  // spends them on the customer's behalf in the same webhook.
  eq(
    await balance(db, "hooked@example.com"),
    0,
    "100 points were credited and immediately paid out, leaving a zero balance"
  );
  const ledger = await db
    .prepare("SELECT points, reason FROM loyalty_ledger WHERE email = ? ORDER BY id")
    .bind("hooked@example.com")
    .all();
  eq(
    ledger.results.map((r) => r.points),
    [100, -100],
    "one credit row and one debit row -- the ledger stays append-only"
  );

  // A redelivery of the same event must change nothing.
  await withMocks(async () => {
    const again = await worker.fetch(
      webhookRequest({ ...completed, id: "evt_completed_2" }),
      env,
      noCtx
    );
    eq(again.status, 200, "a second delivery is accepted");
  });
  eq(
    (await db.prepare("SELECT COUNT(*) AS n FROM order_signals").first()).n,
    1,
    "and records no second order signal"
  );
  eq(
    (await db.prepare("SELECT COUNT(*) AS n FROM email_queue WHERE kind = 'usage-guide'").first())
      .n,
    1,
    "queues no second usage-guide email"
  );
  eq(
    (
      await db
        .prepare("SELECT COUNT(*) AS n FROM loyalty_ledger WHERE email = ?")
        .bind("hooked@example.com")
        .first()
    ).n,
    2,
    "and pays out no second reward -- the debit refId is keyed on the order"
  );

  // --- points on money actually paid (audit 2026-09-08 §4) ----------------
  // `amount_subtotal` is the goods BEFORE a promo code or a gift card is
  // taken off; Stripe reports both under total_details.amount_discount. A $50
  // basket with $20 covered by a card is $30 of goods paid for: 60 points at
  // 2/dollar, not 100 -- and, below the 100 threshold, no payout.
  const discounted = {
    id: "evt_completed_discounted",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_test_discounted",
        payment_status: "paid",
        amount_subtotal: 5000,
        amount_total: 3000,
        total_details: { amount_discount: 2000, amount_shipping: 0, amount_tax: 0 },
        customer_details: { email: "discounted@example.com" },
        metadata: { retention_product_ids: "sleep-salve", retention_categories: "salves" }
      }
    }
  };
  await withMocks(async () => {
    const res = await worker.fetch(webhookRequest(discounted), env, noCtx);
    eq(res.status, 200, "a discounted session is accepted");
  });
  eq(
    await balance(db, "discounted@example.com"),
    60,
    "points accrue on subtotal minus the discount ($50 - $20 = $30 x 2), not on the $50 subtotal"
  );
  eq(
    (
      await db
        .prepare("SELECT COUNT(*) AS n FROM loyalty_ledger WHERE email = ?")
        .bind("discounted@example.com")
        .first()
    ).n,
    1,
    "one credit row and no payout: 60 points is below the 100-point threshold"
  );

  // Shipping and tax stay out of it: they sit in amount_total, never in the
  // subtotal, so a $30 basket shipped for $10 with $2 tax is still 60 points.
  const shipped = {
    id: "evt_completed_shipped",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_test_shipped_pts",
        payment_status: "paid",
        amount_subtotal: 3000,
        amount_total: 4200,
        total_details: { amount_discount: 0, amount_shipping: 1000, amount_tax: 200 },
        customer_details: { email: "shipped@example.com" },
        metadata: {}
      }
    }
  };
  await withMocks(async () => {
    await worker.fetch(webhookRequest(shipped), env, noCtx);
  });
  eq(
    await balance(db, "shipped@example.com"),
    60,
    "shipping and tax earn nothing: points come from the goods subtotal alone"
  );

  // A card that covers the whole basket paid for nothing new: no points at
  // all, and no ledger row either -- the credit is skipped, not zeroed.
  const covered = {
    id: "evt_completed_covered",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_test_covered",
        payment_status: "paid",
        amount_subtotal: 2500,
        amount_total: 0,
        total_details: { amount_discount: 2500, amount_shipping: 0, amount_tax: 0 },
        customer_details: { email: "covered@example.com" },
        metadata: { gift_card_redeemed_code: "YALL-TEST-TEST-TEST" }
      }
    }
  };
  await withMocks(async () => {
    await worker.fetch(webhookRequest(covered), env, noCtx);
  });
  eq(await balance(db, "covered@example.com"), 0, "a fully gift-carded order earns no points");
  eq(
    (
      await db
        .prepare("SELECT COUNT(*) AS n FROM loyalty_ledger WHERE email = ?")
        .bind("covered@example.com")
        .first()
    ).n,
    0,
    "...and writes no ledger row"
  );

  // --- expired sessions --------------------------------------------------
  const expiredWithConsent = {
    id: "evt_expired_1",
    type: "checkout.session.expired",
    data: {
      object: {
        id: "cs_test_expired",
        customer_details: { email: "left@example.com" },
        consent: { promotions: "opt_in" },
        after_expiration: { recovery: { url: "https://checkout.stripe.com/c/pay/recover_1" } },
        metadata: {}
      }
    }
  };
  await withMocks(async () => {
    const res = await worker.fetch(webhookRequest(expiredWithConsent), env, noCtx);
    eq(res.status, 200, "an expired session is accepted");
  });
  const recovery = await state.getQueuedEmail(db, "recovery:cs_test_expired");
  assert(recovery !== null, "a recovery email is queued");
  assert(
    JSON.parse(recovery.payload).recoveryUrl.includes("recover_1"),
    "carrying Stripe's own recovery URL"
  );

  const expiredNoConsent = {
    id: "evt_expired_2",
    type: "checkout.session.expired",
    data: {
      object: {
        id: "cs_test_noconsent",
        customer_details: { email: "shy@example.com" },
        consent: { promotions: "opt_out" },
        after_expiration: { recovery: { url: "https://checkout.stripe.com/c/pay/recover_2" } },
        metadata: {}
      }
    }
  };
  await withMocks(async () => {
    await worker.fetch(webhookRequest(expiredNoConsent), env, noCtx);
  });
  eq(
    await state.getQueuedEmail(db, "recovery:cs_test_noconsent"),
    null,
    "NO CONSENT, NO RECOVERY EMAIL -- abandoning a cart is not permission to market"
  );

  const expiredNoEmail = {
    id: "evt_expired_3",
    type: "checkout.session.expired",
    data: {
      object: {
        id: "cs_test_noemail",
        consent: { promotions: "opt_in" },
        after_expiration: { recovery: { url: "https://checkout.stripe.com/c/pay/recover_3" } },
        metadata: {}
      }
    }
  };
  await withMocks(async () => {
    await worker.fetch(webhookRequest(expiredNoEmail), env, noCtx);
  });
  eq(
    await state.getQueuedEmail(db, "recovery:cs_test_noemail"),
    null,
    "and a session with no address queues nothing either"
  );

  // Storefront cart-link fallback when Stripe emitted no after_expiration.recovery.url
  const expiredTrackedStock = {
    id: "evt_expired_4",
    type: "checkout.session.expired",
    data: {
      object: {
        id: "cs_test_tracked_expired",
        customer_details: { email: "stocked@example.com" },
        consent: { promotions: "opt_in" },
        metadata: { recovery_cart: "frankincense-salve:2:2oz,lavender-soak:1" }
      }
    }
  };
  await withMocks(async () => {
    const res = await worker.fetch(webhookRequest(expiredTrackedStock), env, noCtx);
    eq(res.status, 200, "expired tracked-stock session is accepted");
  });
  const trackedRecovery = await state.getQueuedEmail(db, "recovery:cs_test_tracked_expired");
  assert(trackedRecovery !== null, "a storefront recovery email is queued for tracked stock");
  eq(
    JSON.parse(trackedRecovery.payload).recoveryUrl,
    `${SITE}/shop.html?cart=${encodeURIComponent("frankincense-salve:2:2oz,lavender-soak:1")}&recovery=1`,
    "queued storefront recovery email points to /shop.html?cart=...&recovery=1"
  );

  const expiredTrackedNoConsent = {
    id: "evt_expired_5",
    type: "checkout.session.expired",
    data: {
      object: {
        id: "cs_test_tracked_noconsent",
        customer_details: { email: "shy-stocked@example.com" },
        consent: { promotions: "opt_out" },
        metadata: { recovery_cart: "lavender-soak:1" }
      }
    }
  };
  await withMocks(async () => {
    await worker.fetch(webhookRequest(expiredTrackedNoConsent), env, noCtx);
  });
  eq(
    await state.getQueuedEmail(db, "recovery:cs_test_tracked_noconsent"),
    null,
    "tracked-stock session without opt_in consent still queues nothing"
  );

  const expiredTrackedNoEmail = {
    id: "evt_expired_6",
    type: "checkout.session.expired",
    data: {
      object: {
        id: "cs_test_tracked_noemail",
        consent: { promotions: "opt_in" },
        metadata: { recovery_cart: "lavender-soak:1" }
      }
    }
  };
  await withMocks(async () => {
    await worker.fetch(webhookRequest(expiredTrackedNoEmail), env, noCtx);
  });
  eq(
    await state.getQueuedEmail(db, "recovery:cs_test_tracked_noemail"),
    null,
    "tracked-stock session without customer email still queues nothing"
  );
}

/* ==========================================================================
   10. The cron handler
   ========================================================================== */

async function testCron() {
  console.log("\n10. The scheduled (cron) handler");
  const worker = (await import("../workers/checkout.js")).default;
  const mod = await import("../workers/routes/retention-emails.js");
  const state = await import("../workers/state/retention.js");
  const env = await makeEnv();
  const now = Date.now();

  await mod.scheduleOrderSequence(
    env.STATE_DB,
    {
      order_id: "cs_cron_1",
      email: "cron@example.com",
      placed_at: now - 40 * 86400000,
      product_ids: "sleep-salve",
      categories: "salves"
    },
    now - 40 * 86400000
  );
  eq(
    (await state.dueEmails(env.STATE_DB, now)).length,
    2,
    "two sends are overdue before the cron runs"
  );

  const pending = [];
  await withMocks(async (calls) => {
    await worker.scheduled({ scheduledTime: now }, env, { waitUntil: (p) => pending.push(p) });
    assert(pending.length === 1, "the cron handler hands its work to waitUntil");
    await Promise.all(pending);
    assert(calls.resend.length >= 2, "the cron drained the queue and actually sent the mail");
  });
  eq((await state.dueEmails(env.STATE_DB, now)).length, 0, "and nothing is left due afterwards");

  // A cron run without STATE_DB must not throw.
  let threw = false;
  try {
    await worker.scheduled({ scheduledTime: now }, { ...env, STATE_DB: undefined }, noCtx);
  } catch {
    threw = true;
  }
  eq(threw, false, "a cron tick with no database is a no-op, not a crash");
}

/* ==========================================================================
   11. Config and documentation parity
   ========================================================================== */

function testConfig() {
  console.log("\n11. wrangler.toml, schema.sql and the docs");
  const toml = fs.readFileSync(path.join(ROOT, "workers", "wrangler.toml"), "utf8");
  assert(/^\[triggers\]$/m.test(toml), "wrangler.toml declares a [triggers] section");
  const crons = /crons\s*=\s*\[([^\]]*)\]/.exec(toml);
  assert(crons !== null, "with a crons list");
  assert(
    crons !== null && /"[^"]+"/.test(crons[1]),
    "that names at least one real cron expression"
  );
  assert(/LOYALTY_REDEEM_THRESHOLD/.test(toml), "wrangler.toml documents LOYALTY_REDEEM_THRESHOLD");
  assert(/LOYALTY_REWARD_CENTS/.test(toml), "wrangler.toml documents LOYALTY_REWARD_CENTS");
  assert(/STRIPE_WELCOME_COUPON_ID/.test(toml), "wrangler.toml documents STRIPE_WELCOME_COUPON_ID");
  assert(
    /STRIPE_BIRTHDAY_COUPON_ID/.test(toml),
    "wrangler.toml documents STRIPE_BIRTHDAY_COUPON_ID"
  );
  assert(/MAGIC_LINK_SECRET/.test(toml), "wrangler.toml names MAGIC_LINK_SECRET as a SECRET");
  assert(
    !/MAGIC_LINK_SECRET\s*=/.test(toml),
    "and never assigns it a value -- a secret in this file would be committed"
  );
  assert(
    !/(sk_live|sk_test|re_[A-Za-z0-9]{10}|whsec_)/.test(toml),
    "no secret value of any kind is present in wrangler.toml"
  );

  const schema = fs.readFileSync(path.join(ROOT, "workers", "schema.sql"), "utf8");
  for (const table of [
    "order_signals",
    "email_queue",
    "email_suppression",
    "email_contacts",
    "birthday_club",
    "welcome_codes"
  ]) {
    assert(
      new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`).test(schema),
      `schema.sql documents the ${table} table`
    );
  }
  assert(
    !/birth_year|\byear\s+INTEGER/.test(schema),
    "no table has a birth-year column -- the club stores MM-DD and nothing else"
  );

  const readme = fs.readFileSync(path.join(ROOT, "workers", "README.md"), "utf8");
  for (const route of [
    "/api/unsubscribe",
    "/api/welcome-code",
    "/api/birthday-club",
    "/api/loyalty-balance"
  ]) {
    assert(readme.includes(route), `workers/README.md documents ${route}`);
  }
  for (const name of [
    "STRIPE_WELCOME_COUPON_ID",
    "STRIPE_BIRTHDAY_COUPON_ID",
    "LOYALTY_REDEEM_THRESHOLD",
    "MAGIC_LINK_SECRET"
  ]) {
    assert(readme.includes(name), `workers/README.md documents ${name}`);
  }

  const stateDoc = fs.readFileSync(path.join(ROOT, "docs", "STATE-LAYER.md"), "utf8");
  assert(stateDoc.includes("email_queue"), "docs/STATE-LAYER.md documents the email queue");
  assert(stateDoc.includes("order_signals"), "docs/STATE-LAYER.md documents the order signals");
}

/* ==========================================================================
   12. The front-end this Worker answers
   ========================================================================== */

async function testFrontEnd() {
  console.log("\n12. thank-you.js, thank-you.html and welcome.html");
  const thankYouJs = fs.readFileSync(path.join(ROOT, "assets", "js", "thank-you.js"), "utf8");

  // Purchase is still fired -- it is the last step of the conversion funnel --
  // but it carries NOTHING. The money is booked once, server-side, by the
  // Stripe webhook ("Order Paid", workers/routes/stripe-webhook.js) off the
  // amount Stripe actually captured. Sending revenue from here as well would
  // double-count every order whose shopper returns to this page, and would
  // miss every order whose shopper does not.
  assert(
    /window\.plausible\("Purchase"\)/.test(thankYouJs),
    "thank-you.js still fires the Purchase event"
  );
  assert(
    !/window\.plausible\("Purchase",/.test(thankYouJs),
    "and it passes no properties -- booking revenue is the webhook's job now"
  );
  assert(
    !/[{,]\s*(revenue|currency)\s*:/.test(thankYouJs),
    "no revenue or currency property is built anywhere in thank-you.js"
  );
  assert(
    thankYouJs.includes("claimSession(sessionId)"),
    "the once-per-order session dedupe survived the edit"
  );

  const thankYouHtml = fs.readFileSync(path.join(ROOT, "thank-you.html"), "utf8");
  const bdayForm = /<form[^>]*id="birthdayClubForm"[\s\S]*?<\/form>/.exec(thankYouHtml);
  assert(bdayForm !== null, "the Birthday Club form is still on thank-you.html");
  const formHtml = bdayForm ? bdayForm[0] : "";
  assert(/action="\/api\/birthday-club"/.test(formHtml), "and it posts to the Worker, not to Kit");
  assert(!/app\.kit\.com/.test(formHtml), "no Kit endpoint is left on the birthday form");
  assert(!/name="[^"]*year[^"]*"/i.test(formHtml), "the form has no year field -- MM/DD only");
  assert(/name="website_hp"/.test(formHtml), "it carries the same honeypot the restock form uses");
  // The footer newsletter form now proxies through the first-party Worker.
  assert(
    /class="footer-signup-form"[^>]*action="\/api\/newsletter-signup"/.test(thankYouHtml),
    "the footer newsletter form posts to the first-party /api/newsletter-signup proxy"
  );

  const welcomeHtml = fs.readFileSync(path.join(ROOT, "welcome.html"), "utf8");
  assert(
    welcomeHtml.includes('src="assets/js/welcome.js'),
    "welcome.html loads assets/js/welcome.js"
  );
  assert(
    welcomeHtml.indexOf("assets/js/welcome.js") < welcomeHtml.indexOf("assets/js/main.js"),
    "BEFORE main.js -- deferred scripts run in document order, and welcome.js has to claim the card first"
  );
  assert(
    welcomeHtml.includes('id="welcomeCodeForm"'),
    "and carries the email form for the fallback path"
  );
  assert(
    !welcomeHtml.includes('id="footerSignup"') && !welcomeHtml.includes("footer-signup-form"),
    "welcome.html omits #footerSignup so confirmed subscribers are not pitched the 10% signup again"
  );
  assert(
    /<a\s+class="btn btn-primary"\s+id="welcomeShopCta"\s+href="shop\.html">Start Shopping<\/a>/.test(
      welcomeHtml
    ),
    "welcome.html gives Start Shopping id=welcomeShopCta and keeps .btn-primary as the no-JS default"
  );
  assert(
    /<a\s+class="btn btn-ghost"\s+href="\/">Back To Home<\/a>/.test(welcomeHtml),
    "welcome.html styles Back To Home as .btn-ghost"
  );

  const welcomeJs = fs.readFileSync(path.join(ROOT, "assets", "js", "welcome.js"), "utf8");
  assert(welcomeJs.includes("/api/welcome-code"), "welcome.js asks the Worker for a code");
  assert(
    welcomeJs.includes('codeEl.removeAttribute("id")'),
    "and claims #welcomeCode so main.js cannot write the shared CMS code into it"
  );
  assert(
    welcomeJs.includes("site.welcomeCode"),
    "the CMS code survives as the fallback for the unconfigured case"
  );
  assert(
    welcomeJs.includes("configured === false"),
    "which is reached only when the route reports itself unconfigured"
  );

  // Runtime DOM + localization checks for welcome.js (CTA toggling & Spanish copy)
  const esLocale = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets", "data", "locales", "es.json"), "utf8")
  ).phrases;

  function makeEl(id, opts = {}) {
    const el = createMockElement("div", {
      overrides: {
        value: opts.value || "",
        disabled: false,
        dispatch(type, ev) {
          this.dispatchEvent(ev ? Object.assign({ type }, ev) : { type, preventDefault: () => {} });
        },
        querySelector: opts.querySelector || (() => null)
      }
    });
    if (id) el.id = id;
    if (opts.hidden) el.hidden = true;
    el.style.display = opts.display || "";
    if (opts.textContent) el.textContent = opts.textContent;
    if (opts.classes) el.classList.add(...opts.classes);
    return el;
  }

  function runWelcomeSandbox({ fetchImpl, search = "", ylContent = {}, withSpanish = false }) {
    const submitBtn = makeEl("", { textContent: "Email my code", classes: ["btn", "btn-primary"] });
    const elements = {
      welcomeCodeCard: makeEl("welcomeCodeCard", { hidden: true }),
      welcomeCode: makeEl("welcomeCode"),
      welcomeNoCode: makeEl("welcomeNoCode", { hidden: true }),
      welcomeCodeForm: makeEl("welcomeCodeForm", {
        hidden: true,
        display: "none",
        querySelector: (sel) => (sel === 'button[type="submit"]' ? submitBtn : null)
      }),
      welcomeCodeStatus: makeEl("welcomeCodeStatus", { hidden: true }),
      welcomeLede: makeEl("welcomeLede", {
        textContent: "Here's 10% off your first order, as promised."
      }),
      welcomeShopCta: makeEl("welcomeShopCta", { classes: ["btn", "btn-primary"] }),
      welcome_email: makeEl("welcome_email"),
      welcomeCodeCopyBtn: makeEl("welcomeCodeCopyBtn", { textContent: "Copy Code" }),
      welcomeCodeCopyStatus: makeEl("welcomeCodeCopyStatus")
    };
    const docListeners = {};
    const doc = {
      getElementById: (id) => elements[id] || null,
      addEventListener: (type, fn) => {
        (docListeners[type] = docListeners[type] || []).push(fn);
      },
      dispatch: (type) => {
        (docListeners[type] || []).forEach((fn) => fn({ type }));
      }
    };
    const translateEs = (key, vars) => {
      let s = esLocale[key];
      if (!s) return key;
      if (vars) {
        Object.keys(vars).forEach((k) => {
          s = s.replace(new RegExp(`\\{${k}\\}`, "g"), String(vars[k]));
        });
      }
      return s;
    };
    const win = {
      location: { search, pathname: "/welcome.html", hash: "" },
      history: { replaceState: () => {} },
      YL_CONTENT: ylContent,
      YL_T: withSpanish ? translateEs : undefined
    };
    const ctx = {
      window: win,
      document: doc,
      fetch: fetchImpl,
      URLSearchParams,
      navigator: { clipboard: { writeText: () => Promise.resolve() } },
      sessionStorage: { setItem: () => {} },
      setTimeout: () => 0
    };
    vm.runInNewContext(welcomeJs, ctx, { filename: "welcome.js" });
    return { elements, submitBtn, doc, win, translateEs };
  }

  // 1) No email param -> form visible, Start Shopping steps down to .btn-outline
  const formRun = runWelcomeSandbox({
    fetchImpl: () =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ emailed: true })
      })
  });
  eq(
    formRun.elements.welcomeCodeForm.hidden,
    false,
    "welcome.js shows the form when no email param"
  );
  assert(
    formRun.elements.welcomeShopCta.classList.contains("btn-outline") &&
      !formRun.elements.welcomeShopCta.classList.contains("btn-primary"),
    "Start Shopping switches to .btn-outline while #welcomeCodeForm is visible"
  );

  // 2) Switching to Spanish re-renders the visible lede and translates validation + emailed states
  formRun.win.YL_T = formRun.translateEs;
  formRun.doc.dispatch("yl-language-changed");
  eq(
    formRun.elements.welcomeLede.textContent,
    esLocale["welcome.codeGoesToInbox"],
    "yl-language-changed re-renders the welcome lede in Spanish"
  );

  formRun.elements.welcome_email.value = "not-an-email";
  formRun.elements.welcomeCodeForm.dispatch("submit");
  eq(
    formRun.elements.welcomeCodeStatus.textContent,
    esLocale["welcome.badEmail"],
    "invalid email validation uses the Spanish locale string"
  );
  eq(
    formRun.elements.welcomeCodeStatus.getAttribute("role"),
    "alert",
    "validation error announces with role=alert"
  );

  formRun.elements.welcome_email.value = "reader@example.com";
  formRun.elements.welcomeCodeForm.dispatch("submit");
  eq(
    formRun.submitBtn.textContent,
    esLocale["welcome.gettingIt"],
    "submit button shows localized loading label while claiming"
  );
  eq(
    formRun.elements.welcomeCodeStatus.textContent,
    esLocale["welcome.sending"],
    "status shows localized sending copy while claiming"
  );
  await new Promise((r) => setImmediate(r));
  eq(formRun.elements.welcomeCodeForm.hidden, true, "form hides after emailed response");
  assert(
    formRun.elements.welcomeShopCta.classList.contains("btn-primary") &&
      !formRun.elements.welcomeShopCta.classList.contains("btn-outline"),
    "Start Shopping returns to .btn-primary once #welcomeCodeForm hides"
  );
  eq(
    formRun.elements.welcomeLede.textContent,
    esLocale["welcome.checkInbox"],
    "emailed state lede is localized to Spanish"
  );
  eq(
    formRun.elements.welcomeCodeStatus.textContent,
    esLocale["welcome.maybeSent"],
    "emailed state status message is localized to Spanish"
  );

  // 3) Unconfigured fallback reveals code card, restores .btn-primary, and localizes copy feedback
  const fallbackRun = runWelcomeSandbox({
    search: "?email=reader@example.com",
    ylContent: { site: { welcomeCode: "YALL10" } },
    withSpanish: true,
    fetchImpl: () =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ configured: false })
      })
  });
  await new Promise((r) => setImmediate(r));
  eq(fallbackRun.elements.welcomeCodeCard.hidden, false, "fallback reveals the code card");
  assert(
    fallbackRun.elements.welcomeShopCta.classList.contains("btn-primary") &&
      !fallbackRun.elements.welcomeShopCta.classList.contains("btn-outline"),
    "Start Shopping is .btn-primary in fallback code card state"
  );
  eq(
    fallbackRun.elements.welcomeLede.textContent,
    esLocale["welcome.tenPercentPromise"],
    "fallback code card lede is localized to Spanish"
  );
  fallbackRun.elements.welcomeCodeCopyBtn.dispatch("click");
  await new Promise((r) => setImmediate(r));
  eq(
    fallbackRun.elements.welcomeCodeCopyBtn.textContent,
    esLocale["welcome.copied"],
    "copy button shows localized Copied! text"
  );
  eq(
    fallbackRun.elements.welcomeCodeCopyStatus.textContent,
    esLocale["tpl.welcomeCodeCopied"].replace("{code}", "YALL10"),
    "copy status announces localized code copied message"
  );

  // 4) claimWithToken localizes loading, HTTP 429, invalid-link (403), and network errors
  //    and re-renders them live on yl-language-changed
  let resolvePendingToken;
  const loadingRun = runWelcomeSandbox({
    search: "?t=pending_token",
    fetchImpl: () =>
      new Promise((resolve) => {
        resolvePendingToken = resolve;
      })
  });
  eq(
    loadingRun.elements.welcomeCodeStatus.textContent,
    "Loading your welcome code...",
    "claimWithToken shows English loading copy before language switch"
  );
  loadingRun.win.YL_T = loadingRun.translateEs;
  loadingRun.doc.dispatch("yl-language-changed");
  eq(
    loadingRun.elements.welcomeCodeStatus.textContent,
    esLocale["welcome.loadingCode"],
    "yl-language-changed re-renders claimWithToken loading copy in Spanish"
  );
  resolvePendingToken({
    ok: false,
    status: 403,
    json: () => Promise.resolve({ error: "That welcome link is not valid any more." })
  });
  await new Promise((r) => setImmediate(r));
  eq(
    loadingRun.elements.welcomeCodeStatus.textContent,
    esLocale["welcome.invalidLink"],
    "claimWithToken 403 invalid link uses localized Spanish copy instead of raw Worker English"
  );

  const rateLimitedTokenRun = runWelcomeSandbox({
    search: "?t=slow_token",
    fetchImpl: () =>
      Promise.resolve({
        ok: false,
        status: 429,
        json: () => Promise.resolve({ error: "Too many requests." })
      })
  });
  await new Promise((r) => setImmediate(r));
  eq(
    rateLimitedTokenRun.elements.welcomeCodeStatus.textContent,
    "A few tries in a row; give it a minute and try again.",
    "claimWithToken 429 starts in English"
  );
  rateLimitedTokenRun.win.YL_T = rateLimitedTokenRun.translateEs;
  rateLimitedTokenRun.doc.dispatch("yl-language-changed");
  eq(
    rateLimitedTokenRun.elements.welcomeCodeStatus.textContent,
    esLocale["welcome.slow"],
    "yl-language-changed re-renders claimWithToken 429 copy in Spanish"
  );

  const networkErrTokenRun = runWelcomeSandbox({
    search: "?t=offline_token",
    fetchImpl: () => Promise.reject(new Error("offline"))
  });
  await new Promise((r) => setImmediate(r));
  eq(
    networkErrTokenRun.elements.welcomeCodeStatus.textContent,
    "Couldn't reach the server. Enter your email below to try again.",
    "claimWithToken network error starts in English"
  );
  networkErrTokenRun.win.YL_T = networkErrTokenRun.translateEs;
  networkErrTokenRun.doc.dispatch("yl-language-changed");
  eq(
    networkErrTokenRun.elements.welcomeCodeStatus.textContent,
    esLocale["welcome.tokenDown"],
    "yl-language-changed re-renders claimWithToken network error copy in Spanish"
  );
}

/* ==========================================================================
   13. The ship notice, and the dispatch anchor it corrects
   ========================================================================== */

async function testShipNotice() {
  console.log("\n13. The ship notice (payment_intent.updated)");
  const worker = (await import("../workers/checkout.js")).default;
  const mod = await import("../workers/routes/ship-notice.js");
  const retention = await import("../workers/routes/retention-emails.js");
  const orderEmails = await import("../workers/state/order-emails.js");

  /* --- the status vocabulary, against the page that shares it ------------ */
  const orderStatusJs = fs.readFileSync(path.join(ROOT, "assets", "js", "order-status.js"), "utf8");
  const plainWords = orderStatusJs.slice(
    orderStatusJs.indexOf("function orderStatusPlainWords"),
    orderStatusJs.indexOf("function formatOrderAmount")
  );
  assert(plainWords.length > 100, "orderStatusPlainWords was actually found in order-status.js");
  for (const status of mod.SHIPPED_STATUSES) {
    assert(
      plainWords.includes(`"${status}"`),
      `order-status.html calls "${status}" shipped too -- the page and the email agree`
    );
  }
  assert(
    mod.emailKindForStatus("  SHIPPED ") === orderEmails.SHIP_NOTICE,
    "the status match is trimmed and case-insensitive"
  );
  assert(
    mod.emailKindForStatus("delivered") === orderEmails.DELIVERED_NOTICE,
    "delivered maps to the delivered-notice email kind"
  );
  assert(
    mod.emailKindForStatus("ready_for_pickup") === orderEmails.PICKUP_READY,
    "ready_for_pickup maps to the pickup-ready email kind"
  );
  assert(
    mod.emailKindForStatus("packing") === null,
    "a status that is not one of them does not send"
  );
  assert(mod.emailKindForStatus("") === null, "and neither does an empty one");

  /* --- the template ------------------------------------------------------ */
  const withTracking = mod.shipNoticeEmail("cs_abc123", "https://tools.usps.com/go/x", SITE);
  assert(withTracking.html.includes("tools.usps.com/go/x"), "the tracking link is in the HTML");
  assert(withTracking.text.includes("tools.usps.com/go/x"), "and in the plain-text part");
  assert(withTracking.html.includes("cs_abc123"), "the reference is shown so support can use it");
  assert(
    withTracking.html.includes("order-status.html?session_id=cs_abc123"),
    "the status link prefills the lookup with that reference"
  );
  assert(
    !/unsubscribe/i.test(withTracking.html) && !/unsubscribe/i.test(withTracking.text),
    "it is transactional: no unsubscribe line anywhere in it"
  );
  const noTracking = mod.shipNoticeEmail("cs_abc123", null, SITE);
  assert(
    /no tracking link/i.test(noTracking.text),
    "with no tracking number it says so rather than printing a dead button"
  );
  assert(!noTracking.html.includes("Track this shipment"), "and shows no button");

  /* --- the wiring, through the real webhook entrypoint -------------------- */
  const shipped = (id, metadata, intentId = "pi_test_ship") => ({
    id,
    type: "payment_intent.updated",
    data: { object: { id: intentId, metadata } }
  });

  const env = await makeEnv();
  const db = env.STATE_DB;
  const placedAt = Date.now() - 5 * 86400000;
  await (
    await import("../workers/state/retention.js")
  ).recordOrder(
    db,
    {
      orderId: "cs_test_shipped",
      email: "parcel@example.com",
      productIds: "sleep-salve",
      categories: "salves"
    },
    placedAt
  );
  await retention.scheduleOrderSequence(
    db,
    {
      order_id: "cs_test_shipped",
      email: "parcel@example.com",
      placed_at: placedAt,
      product_ids: "sleep-salve",
      categories: "salves"
    },
    placedAt
  );
  const before = await db
    .prepare("SELECT id, send_after FROM email_queue WHERE id LIKE '%:cs_test_shipped' ORDER BY id")
    .all();
  eq(
    before.results.length,
    3,
    "the consumable order starts with usage-guide, review-request, and replenishment rows queued"
  );

  await withMocks(async (calls) => {
    const res = await worker.fetch(
      webhookRequest(
        shipped("evt_ship_1", {
          fulfillment_status: "shipped",
          tracking_url: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400"
        })
      ),
      env,
      noCtx
    );
    eq(res.status, 200, "the webhook accepts payment_intent.updated");
    eq(calls.resend.length, 1, "exactly one email went out");
    eq(calls.resend[0].message.to, "Parcel@Example.com", "addressed to the buyer");
    assert(
      calls.resend[0].message.subject.length > 0 &&
        calls.resend[0].message.html.includes("tools.usps.com"),
      "carrying the tracking link the shop pasted into Stripe"
    );
    eq(
      calls.resend[0].headers["Idempotency-Key"],
      "ship-notice-pi_test_ship",
      "under a per-order idempotency key, so two deliveries at once cannot double-send"
    );
  });

  assert(
    await orderEmails.orderEmailSent(db, orderEmails.SHIP_NOTICE, "pi_test_ship"),
    "the send is recorded against the PaymentIntent"
  );

  /* --- the sweep: the trigger that actually exists ------------------------
     Stripe fires no event for a metadata edit, so the hourly cron lists recent
     PaymentIntents and sends for the ones marked shipped. pi_test_ship was
     just recorded above, so it must be skipped; pi_sweep_new must be sent;
     the unshipped one must not cost a call. */
  await withMocks(
    async (calls) => {
      const outcome = await mod.runShipNoticeSweep(env, noCtx);
      eq(outcome.scanned, 3, "every PaymentIntent in the window is looked at");
      eq(outcome.shipped, 2, "two of them are marked shipped");
      eq(outcome.sent, 1, "one had not been told yet");
      eq(outcome.skipped, 1, "the one already told is left alone");
      eq(calls.resend.length, 1, "exactly one email went out");
      eq(
        calls.resend[0].headers["Idempotency-Key"],
        "ship-notice-pi_sweep_new",
        "under the same per-order key the webhook path uses"
      );
      const again = await mod.runShipNoticeSweep(env, noCtx);
      eq(again.sent, 0, "a second tick sends nothing -- the send was recorded");
      eq(calls.resend.length, 1, "no second email");
    },
    {
      intents: {
        has_more: false,
        data: [
          { id: "pi_sweep_new", metadata: { fulfillment_status: "shipped" } },
          { id: "pi_test_ship", metadata: { fulfillment_status: "shipped" } },
          { id: "pi_sweep_pending", metadata: {} }
        ]
      }
    }
  );

  /* The whole point of the anchor fix: the sequence now counts from dispatch. */
  const after = await db
    .prepare("SELECT id, send_after FROM email_queue WHERE id LIKE '%:cs_test_shipped' ORDER BY id")
    .all();
  const dueById = Object.fromEntries(after.results.map((r) => [r.id, r.send_after]));
  const beforeById = Object.fromEntries(before.results.map((r) => [r.id, r.send_after]));
  assert(
    dueById["usage-guide:cs_test_shipped"] > beforeById["usage-guide:cs_test_shipped"],
    "an order that sat five days before shipping has its how-to-use email pushed back"
  );
  assert(
    dueById["review-request:cs_test_shipped"] > beforeById["review-request:cs_test_shipped"],
    "and its review request with it"
  );
  assert(
    dueById["replenishment:cs_test_shipped"] > beforeById["replenishment:cs_test_shipped"],
    "and its replenishment reminder with it"
  );
  assert(
    dueById["usage-guide:cs_test_shipped"] - Date.now() >=
      retention.USAGE_GUIDE_AFTER_DISPATCH_MS - 60000,
    "both are now measured from the moment the parcel actually left"
  );

  /* --- pasting the tracking link later must not write again -------------- */
  await withMocks(async (calls) => {
    const res = await worker.fetch(
      webhookRequest(
        shipped("evt_ship_2", {
          fulfillment_status: "shipped",
          tracking_url: "https://tools.usps.com/go/CORRECTED"
        })
      ),
      env,
      noCtx
    );
    eq(res.status, 200, "a second edit of the same order's metadata is accepted");
    eq(calls.resend.length, 0, "but sends nothing -- one parcel, one notice");
    eq(calls.sessionLookups.length, 0, "and does not even ask Stripe who the order belongs to");
  });

  /* --- every other reason a PaymentIntent changes ------------------------- */
  await withMocks(async (calls) => {
    const res = await worker.fetch(
      webhookRequest(shipped("evt_ship_3", { fulfillment_status: "packing" }, "pi_test_other")),
      env,
      noCtx
    );
    eq(res.status, 200, "an unrelated PaymentIntent update is accepted");
    eq(calls.resend.length, 0, "and sends nothing");
    eq(calls.sessionLookups.length, 0, "without costing a Stripe call");
  });

  /* --- a hostile tracking_url -------------------------------------------- */
  await withMocks(async (calls) => {
    await worker.fetch(
      webhookRequest(
        shipped(
          "evt_ship_4",
          { fulfillment_status: "shipped", tracking_url: "javascript:alert(1)" },
          "pi_test_xss"
        )
      ),
      env,
      noCtx
    );
    eq(calls.resend.length, 1, "the notice still goes out");
    assert(
      !calls.resend[0].message.html.includes("javascript:"),
      "but a javascript: tracking_url is dropped, not linked"
    );
    assert(
      /no tracking link/i.test(calls.resend[0].message.text),
      "and it falls back to the honest 'no tracking yet' copy"
    );
  });

  /* --- a refused send has to be retried, not swallowed -------------------- */
  const retryEnv = await makeEnv();
  // The refusal also raises an owner alert (routes/alerts.js) behind
  // ctx.waitUntil; collect it and let it settle inside the mocks, then count
  // only the customer-facing send.
  const alertCtx = {
    promises: [],
    waitUntil(p) {
      this.promises.push(p);
    }
  };
  await withMocks(
    async (calls) => {
      const res = await worker.fetch(
        webhookRequest(shipped("evt_ship_5", { fulfillment_status: "shipped" }, "pi_test_refused")),
        retryEnv,
        alertCtx
      );
      eq(
        calls.resend.filter((c) => !/^\[Shop alert\]/.test(c.message.subject)).length,
        1,
        "the send was attempted"
      );
      eq(res.status, 500, "a refusal answers non-2xx so Stripe redelivers");
      await Promise.all(alertCtx.promises);
      eq(
        calls.resend.filter((c) => /^\[Shop alert\]/.test(c.message.subject)).length,
        1,
        "and the shop was alerted that the webhook failed"
      );
    },
    { resendFails: true }
  );
  assert(
    !(await orderEmails.orderEmailSent(
      retryEnv.STATE_DB,
      orderEmails.SHIP_NOTICE,
      "pi_test_refused"
    )),
    "and nothing is recorded, so the retry is free to send properly"
  );

  /* --- delivered & pickup-ready templates and transitions ----------------- */
  const deliveredTpl = mod.deliveredNoticeEmail(
    "cs_deliv_1",
    "https://tools.usps.com/go/deliv1",
    SITE
  );
  assert(
    deliveredTpl.subject.includes("delivered") &&
      !deliveredTpl.subject.includes("left Landrum") &&
      deliveredTpl.html.includes("order-status.html?session_id=cs_deliv_1") &&
      deliveredTpl.html.includes("tools.usps.com/go/deliv1") &&
      !/unsubscribe/i.test(deliveredTpl.html),
    "deliveredNoticeEmail uses neutral delivery copy, status link, and no unsubscribe footer"
  );

  const pickupTpl = mod.pickupReadyEmail("cs_pick_1", "Landrum Farmers Market", SITE);
  assert(
    pickupTpl.subject.includes("Landrum Farmers Market") &&
      pickupTpl.html.includes("Landrum Farmers Market") &&
      pickupTpl.html.includes("order-status.html?session_id=cs_pick_1") &&
      !/unsubscribe/i.test(pickupTpl.html),
    "pickupReadyEmail includes market name, status link, and no unsubscribe footer"
  );

  // Advancing pi_test_ship (already sent SHIP_NOTICE) to delivered sends DELIVERED_NOTICE
  // and re-anchors pending retention emails without duplicating email_queue rows.
  const queueBeforeDelivered = await db
    .prepare("SELECT id, send_after FROM email_queue WHERE id LIKE '%:cs_test_shipped' ORDER BY id")
    .all();
  await withMocks(async (calls) => {
    const out = await mod.emailShipNotice(
      {
        id: "pi_test_ship",
        metadata: {
          fulfillment_status: "delivered",
          tracking_url: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400"
        }
      },
      env,
      noCtx,
      Date.now() + 2 * 86400000
    );
    eq(
      out.kind,
      orderEmails.DELIVERED_NOTICE,
      "advancing shipped -> delivered sends DELIVERED_NOTICE"
    );
    eq(out.recorded, true, "DELIVERED_NOTICE is recorded");
    eq(calls.resend.length, 1, "exactly one delivered email sent");
    eq(
      calls.resend[0].headers["Idempotency-Key"],
      "delivered-notice-pi_test_ship",
      "delivered email uses distinct delivered-notice- Idempotency-Key"
    );
    assert(
      !calls.resend[0].message.subject.includes("left Landrum") &&
        /delivered/i.test(calls.resend[0].message.subject),
      "delivered email uses delivery confirmation subject"
    );

    const repeat = await mod.emailShipNotice(
      { id: "pi_test_ship", metadata: { fulfillment_status: "delivered" } },
      env,
      noCtx
    );
    eq(repeat.skipped, "already-sent", "a second delivered pass skips with already-sent");
    eq(calls.resend.length, 1, "no duplicate delivered email");
  });
  const queueAfterDelivered = await db
    .prepare("SELECT id, send_after FROM email_queue WHERE id LIKE '%:cs_test_shipped' ORDER BY id")
    .all();
  eq(
    queueAfterDelivered.results.length,
    queueBeforeDelivered.results.length,
    "re-anchoring on delivered does not duplicate scheduled email_queue rows"
  );

  // Market pickup ready_for_pickup sends PICKUP_READY (not skipped as non-shipping:pickup)
  await withMocks(
    async (calls) => {
      const out = await mod.emailShipNotice(
        { id: "pi_pickup_ready_1", metadata: { fulfillment_status: "ready_for_pickup" } },
        env,
        noCtx
      );
      eq(
        out.kind,
        orderEmails.PICKUP_READY,
        "pickup order marked ready_for_pickup sends PICKUP_READY"
      );
      eq(calls.resend.length, 1, "one pickup-ready email sent");
      eq(
        calls.resend[0].headers["Idempotency-Key"],
        "pickup-ready-pi_pickup_ready_1",
        "pickup-ready email uses pickup-ready- Idempotency-Key"
      );
      assert(
        calls.resend[0].message.html.includes("Landrum Farmers Market"),
        "pickup-ready email includes pickup market name from session metadata"
      );
    },
    {
      session: {
        id: "cs_pickup_ready_1",
        customer_details: { email: "market@example.com" },
        metadata: { pickup_market: "Landrum Farmers Market" }
      }
    }
  );

  // Non-pickup order marked ready_for_pickup is skipped
  await withMocks(
    async (calls) => {
      const out = await mod.emailShipNotice(
        { id: "pi_ship_not_pickup", metadata: { fulfillment_status: "ready_for_pickup" } },
        env,
        noCtx
      );
      eq(out.skipped, "non-pickup:ship", "ready_for_pickup skips non-pickup orders");
      eq(calls.resend.length, 0, "no email sent for non-pickup ready_for_pickup");
    },
    {
      session: {
        id: "cs_ship_not_pickup",
        customer_details: { email: "parcel@example.com" },
        shipping_details: { address: { city: "Landrum", state: "SC", country: "US" } }
      }
    }
  );

  // runShipNoticeSweep batch-checks SHIP_NOTICE, DELIVERED_NOTICE, and PICKUP_READY
  await withMocks(
    async (calls) => {
      const sweepRes = await mod.runShipNoticeSweep(env, noCtx);
      eq(sweepRes.shipped, 3, "sweep recognizes shipped, delivered, and ready_for_pickup intents");
      eq(sweepRes.sent, 2, "sweep sends unsent delivered and pickup-ready intents");
      eq(sweepRes.skipped, 1, "sweep skips already-sent shipped intent");
      const keys = calls.resend.map((c) => c.headers["Idempotency-Key"]).sort();
      eq(
        keys,
        ["delivered-notice-pi_sweep_deliv", "pickup-ready-pi_sweep_pickup"],
        "sweep uses distinct Idempotency-Keys for delivered and pickup-ready"
      );
    },
    {
      session: null,
      intents: {
        has_more: false,
        data: [
          { id: "pi_test_ship", metadata: { fulfillment_status: "shipped" } },
          {
            id: "pi_sweep_deliv",
            metadata: {
              fulfillment_status: "delivered",
              yl_checkout_flow: "express",
              yl_has_physical: "true"
            },
            receipt_email: "express-deliv@example.com"
          },
          {
            id: "pi_sweep_pickup",
            metadata: {
              fulfillment_status: "ready_for_pickup",
              yl_checkout_flow: "express",
              pickup_market: "Tryon Market"
            },
            receipt_email: "express-pickup@example.com"
          }
        ]
      }
    }
  );
}

/* ==========================================================================
   14. Savanna's switches for the how-to-use email
   ========================================================================== */

async function testUsageGuideControls() {
  console.log("\n14. The how-to-use email's CMS switch and timing");
  const mod = await import("../workers/routes/retention-emails.js");

  eq(mod.usageGuideEnabled({}), true, "absent means on, like every other enable* switch");
  eq(mod.usageGuideEnabled({ enableUsageGuideEmails: true }), true, "true is on");
  eq(mod.usageGuideEnabled({ enableUsageGuideEmails: false }), false, "false is off");

  eq(
    mod.usageGuideDelayMs({}),
    mod.USAGE_GUIDE_AFTER_DISPATCH_MS,
    "an unset delay falls back to the default"
  );
  eq(mod.usageGuideDelayMs({ usageGuideDelayDays: 7 }), 7 * 86400000, "a set delay is honoured");
  eq(mod.usageGuideDelayMs({ usageGuideDelayDays: 0 }), 0, "zero means 'on dispatch', not 'unset'");
  eq(
    mod.usageGuideDelayMs({ usageGuideDelayDays: "" }),
    mod.USAGE_GUIDE_AFTER_DISPATCH_MS,
    "a blank field falls back rather than sending the moment it ships"
  );
  eq(
    mod.usageGuideDelayMs({ usageGuideDelayDays: -3 }),
    mod.USAGE_GUIDE_AFTER_DISPATCH_MS,
    "and so does a negative one"
  );
  eq(
    mod.usageGuideDelayMs({ usageGuideDelayDays: 9000 }),
    mod.USAGE_GUIDE_DELAY_MAX_DAYS * 86400000,
    "an absurd value is clamped instead of parking the email past the sweeper"
  );

  // The delay reaches the queue.
  const env = await makeEnv();
  const now = Date.UTC(2026, 8, 1, 12, 0, 0);
  await mod.scheduleOrderSequence(
    env.STATE_DB,
    {
      order_id: "cs_test_delayed",
      email: "slow@example.com",
      placed_at: now,
      product_ids: "sleep-salve",
      categories: "salves"
    },
    now,
    { usageGuideDelayDays: 9 }
  );
  const row = await env.STATE_DB.prepare("SELECT send_after FROM email_queue WHERE id = ?")
    .bind("usage-guide:cs_test_delayed")
    .first();
  eq(
    row.send_after,
    now + mod.ASSUMED_DISPATCH_MS + 9 * 86400000,
    "the CMS number is what the queue row is scheduled on"
  );

  /* Off is read at SEND time. The row below was queued while the switch was on,
     and must still be skipped -- the same rule the suppression list follows. */
  const offEnv = await makeEnv();
  await mod.scheduleOrderSequence(
    offEnv.STATE_DB,
    {
      order_id: "cs_test_switched_off",
      email: "quiet@example.com",
      placed_at: now,
      product_ids: "sleep-salve",
      categories: "salves"
    },
    now
  );
  await withMocks(
    async (calls) => {
      const summary = await mod.drainEmailQueue(offEnv, noCtx, now + 400 * 86400000);
      eq(summary.sent, 2, "the review request and replenishment reminder go out");
      eq(summary.skipped, 1, "the how-to-use email is skipped");
      assert(
        calls.resend.every((c) => !/how to/i.test(c.message.subject)),
        "nothing that went out is the how-to-use email"
      );
    },
    { content: { site: { loyaltyPointsPerDollar: 2, enableUsageGuideEmails: false } } }
  );
  const skipped = await offEnv.STATE_DB.prepare("SELECT status FROM email_queue WHERE id = ?")
    .bind("usage-guide:cs_test_switched_off")
    .first();
  eq(
    skipped.status,
    "skipped",
    "and the row is terminal, not left pending to be retried every hour"
  );
}

/* ==========================================================================
   15. Automated replenishment reminders with reorder links
   ========================================================================== */

async function testReplenishmentFlow() {
  console.log("\n15. Automated replenishment reminders with reorder links");
  const mod = await import("../workers/routes/retention-emails.js");
  const state = await import("../workers/state/retention.js");
  const ordersState = await import("../workers/state/orders.js");
  const DAY = 86400000;

  // --- category identification & delay rules ------------------------------
  eq(mod.hasConsumableCategory("salves"), true, "salves is consumable");
  eq(mod.hasConsumableCategory("soaks"), true, "soaks is consumable");
  eq(mod.hasConsumableCategory("body"), true, "body is consumable");
  eq(mod.hasConsumableCategory("ritual"), true, "ritual is consumable");
  eq(mod.hasConsumableCategory("apparel"), false, "apparel is not consumable");
  eq(mod.hasConsumableCategory("potions"), false, "potions is not consumable");
  eq(mod.hasConsumableCategory("gift-cards"), false, "gift-cards is not consumable");
  eq(
    mod.hasConsumableCategory("apparel,salves"),
    true,
    "mixed order with apparel and salves is consumable"
  );

  eq(mod.replenishmentCategoryDelayDays("salves"), 40, "2 oz salves default to 40 days");
  eq(mod.replenishmentCategoryDelayDays("soaks"), 30, "soaks default to 30 days");
  eq(mod.replenishmentCategoryDelayDays("body"), 45, "body care defaults to 45 days");
  eq(mod.replenishmentCategoryDelayDays("ritual"), 45, "ritual defaults to 45 days");
  eq(
    mod.replenishmentCategoryDelayDays("soaks,body"),
    30,
    "mixed consumable order uses earliest expected run-out"
  );

  eq(mod.replenishmentEnabled({}), true, "absent enableReplenishmentEmails means on");
  eq(mod.replenishmentEnabled({ enableReplenishmentEmails: true }), true, "true is on");
  eq(mod.replenishmentEnabled({ enableReplenishmentEmails: false }), false, "false is off");

  eq(
    mod.replenishmentDelayMs("salves", {}),
    40 * DAY,
    "unset CMS delay falls back to category default"
  );
  eq(
    mod.replenishmentDelayMs("soaks", { replenishmentDelayDays: "" }),
    30 * DAY,
    "blank CMS delay falls back to category default"
  );
  eq(
    mod.replenishmentDelayMs("salves", { replenishmentDelayDays: -5 }),
    40 * DAY,
    "negative CMS delay falls back to category default"
  );
  eq(
    mod.replenishmentDelayMs("salves", { replenishmentDelayDays: 35 }),
    35 * DAY,
    "explicit CMS delay overrides default"
  );
  eq(
    mod.replenishmentDelayMs("salves", { replenishmentDelayDays: 999 }),
    mod.REPLENISHMENT_DELAY_MAX_DAYS * DAY,
    "absurd CMS delay is clamped to max"
  );
  eq(
    mod.replenishmentDelayMs("salves", { replenishmentDelayDays: 2 }),
    mod.REPLENISHMENT_DELAY_MIN_DAYS * DAY,
    "too-short CMS delay is clamped to min"
  );

  // --- enqueueing: consumables vs non-consumables -------------------------
  const env = await makeEnv();
  const db = env.STATE_DB;
  const now = Date.UTC(2026, 8, 1, 12, 0, 0);

  const nonConsumable = await mod.scheduleOrderSequence(
    db,
    {
      order_id: "cs_rep_nonconsumable",
      email: "tee@example.com",
      placed_at: now,
      product_ids: "tank-top,yallternative-gift-card",
      categories: "apparel,gift-cards"
    },
    now
  );
  eq(nonConsumable.replenishment, false, "non-consumable order enqueues no replenishment row");
  eq(
    await state.getQueuedEmail(db, "replenishment:cs_rep_nonconsumable"),
    null,
    "no replenishment row exists in email_queue for non-consumable order"
  );

  // Mixed order: apparel + consumable salve with variant/qty persisted in orders
  await state.recordOrder(
    db,
    {
      orderId: "cs_rep_mixed",
      email: "mixed@example.com",
      productIds: ["tank-top", "sleep-salve"],
      categories: ["apparel", "salves"]
    },
    now
  );
  await ordersState.recordOrderRow(
    db,
    {
      sessionId: "cs_rep_mixed",
      email: "mixed@example.com",
      created: now,
      amountTotal: 5000,
      items: [
        {
          name: "Y'allternative Living Tank Top",
          quantity: 1,
          unitCents: 3000,
          productId: "tank-top",
          variant: "L",
          kind: "product"
        },
        {
          name: "Hush Y'all Magnesium Arnica Sleep Salve",
          quantity: 2,
          unitCents: 2000,
          productId: "sleep-salve",
          variant: "",
          kind: "product"
        }
      ]
    },
    now
  );
  const mixedQueued = await mod.scheduleOrderSequence(
    db,
    {
      order_id: "cs_rep_mixed",
      email: "mixed@example.com",
      placed_at: now,
      product_ids: "tank-top,sleep-salve",
      categories: "apparel,salves"
    },
    now
  );
  eq(mixedQueued.replenishment, true, "mixed order enqueues replenishment row");
  const mixedRow = await db
    .prepare("SELECT id, kind, send_after FROM email_queue WHERE id = ?")
    .bind("replenishment:cs_rep_mixed")
    .first();
  eq(mixedRow.kind, "replenishment", "row uses reserved replenishment kind");
  eq(
    mixedRow.send_after,
    now + mod.ASSUMED_DISPATCH_MS + 40 * DAY,
    "scheduled at assumed dispatch + 40 days for salves"
  );

  // Re-anchoring moves pending replenishment row to real dispatch
  const realDispatch = now + 5 * DAY;
  const reanchored = await mod.reanchorOrderSequence(
    db,
    "cs_rep_mixed",
    realDispatch,
    realDispatch
  );
  eq(reanchored.replenishment, true, "reanchorOrderSequence moves pending replenishment row");
  const movedRow = await db
    .prepare("SELECT send_after FROM email_queue WHERE id = ?")
    .bind("replenishment:cs_rep_mixed")
    .first();
  eq(
    movedRow.send_after,
    realDispatch + 40 * DAY,
    "replenishment send_after re-anchors to real dispatch + 40 days"
  );

  // Drain sends mixed replenishment email with ONLY consumable SKU & reorder link
  const catalogWithStock = {
    products: [
      {
        id: "sleep-salve",
        name: "Hush Y'all Magnesium Arnica Sleep Salve",
        category: "salves",
        inStock: true,
        stock: 10
      },
      {
        id: "tank-top",
        name: "Y'allternative Living Tank Top",
        category: "apparel",
        inStock: true,
        stock: 5
      },
      {
        id: "cream-deodorant",
        name: "Feral but FRESH Cream Deodorant",
        category: "body",
        inStock: true,
        stock: 0
      },
      {
        id: "backroad-soak",
        name: "Backroad Recovery Epsom Salt Soak",
        category: "soaks",
        inStock: true,
        stock: 8
      }
    ],
    bundles: []
  };

  // Mark usage-guide & review-request as already sent (and drop non-consumable order rows)
  // so this drain checks only the mixed order's replenishment send.
  await db.prepare("DELETE FROM email_queue WHERE id LIKE '%:cs_rep_nonconsumable'").run();
  await state.markEmailSent(db, "usage-guide:cs_rep_mixed", now + 10 * DAY);
  await state.markEmailSent(db, "review-request:cs_rep_mixed", now + 20 * DAY);

  await withMocks(
    async (calls) => {
      const summary = await mod.drainEmailQueue(env, noCtx, realDispatch + 41 * DAY);
      eq(summary.sent, 1, "replenishment email sent for mixed order");
      eq(calls.resend.length, 1, "exactly one Resend call made");
      const msg = calls.resend[0].message;
      assert(
        msg.html.includes("Sleep Salve") && !msg.html.includes("Tank Top"),
        "HTML lists only the consumable SKU, not apparel"
      );
      assert(
        msg.text.includes("Sleep Salve") && !msg.text.includes("Tank Top"),
        "plain text lists only the consumable SKU, not apparel"
      );
      const expectedUrl = `${SITE}/shop.html?cart=${encodeURIComponent("sleep-salve:2")}&replenish=1`;
      assert(
        msg.text.includes(expectedUrl),
        "reorder link uses compact cart format with replenish=1 and preserved quantity"
      );
      assert(
        msg.html.includes("Custom restock intro line"),
        "honours site.automations.replenishmentEmailIntro"
      );
      assert(!/promo|coupon|discount|% off/i.test(msg.text), "no automatic discount code attached");
      assert(
        typeof msg.headers["List-Unsubscribe"] === "string" &&
          msg.headers["List-Unsubscribe-Post"] === "List-Unsubscribe=One-Click",
        "sent through sendMarketingEmail with RFC 8058 unsubscribe headers"
      );
    },
    {
      catalog: catalogWithStock,
      content: {
        site: {
          enableReplenishmentEmails: true,
          automations: { replenishmentEmailIntro: "Custom restock intro line" }
        }
      }
    }
  );

  // --- chargeback cancels pending replenishment row -----------------------
  const disputeEnv = await makeEnv();
  await mod.scheduleOrderSequence(
    disputeEnv.STATE_DB,
    {
      order_id: "cs_rep_disputed",
      email: "disputed@example.com",
      placed_at: now,
      product_ids: "sleep-salve",
      categories: "salves"
    },
    now
  );
  const cancelled = await ordersState.cancelPendingOrderEmails(
    disputeEnv.STATE_DB,
    "cs_rep_disputed",
    now + DAY
  );
  eq(cancelled, 3, "chargeback cancels usage-guide, review-request, and replenishment");
  const disputedRow = await state.getQueuedEmail(
    disputeEnv.STATE_DB,
    "replenishment:cs_rep_disputed"
  );
  eq(disputedRow.status, "skipped", "disputed replenishment row is marked skipped");

  // --- skip when enableReplenishmentEmails is false -----------------------
  const offEnv = await makeEnv();
  await state.enqueueEmail(
    offEnv.STATE_DB,
    {
      id: "replenishment:cs_rep_off",
      kind: "replenishment",
      email: "off@example.com",
      payload: { orderId: "cs_rep_off", productIds: "sleep-salve", placedAt: now },
      sendAfter: now + 40 * DAY
    },
    now
  );
  await withMocks(
    async (calls) => {
      const summary = await mod.drainEmailQueue(offEnv, noCtx, now + 50 * DAY);
      eq(summary.skipped, 1, "disabled feature switch skips pending replenishment");
      eq(calls.resend.length, 0, "no email sent when switch is off");
    },
    {
      catalog: catalogWithStock,
      content: { site: { enableReplenishmentEmails: false } }
    }
  );

  // --- skip when all referenced consumables are out of stock --------------
  const oosEnv = await makeEnv();
  await state.enqueueEmail(
    oosEnv.STATE_DB,
    {
      id: "replenishment:cs_rep_oos",
      kind: "replenishment",
      email: "oos@example.com",
      payload: { orderId: "cs_rep_oos", productIds: "cream-deodorant", placedAt: now },
      sendAfter: now + 45 * DAY
    },
    now
  );
  await withMocks(
    async (calls) => {
      const summary = await mod.drainEmailQueue(oosEnv, noCtx, now + 50 * DAY);
      eq(summary.skipped, 1, "all out-of-stock consumables cause replenishment to skip");
      eq(calls.resend.length, 0, "no email sent when all consumables are out of stock");
    },
    { catalog: catalogWithStock }
  );

  // --- strict variant matching: sold-out ordered variant skips when no exact item is in stock ---
  const strictVariantCatalog = {
    products: [
      {
        id: "frankincense-salve",
        name: "Frankincense Salve",
        category: "salves",
        inStock: true,
        stock: 10,
        variants: {
          name: "Size",
          options: [
            { label: "2 oz", priceDelta: 0, soldOut: false },
            { label: "1 oz", priceDelta: -6, soldOut: true }
          ]
        }
      },
      {
        id: "sleep-salve",
        name: "Hush Y'all Magnesium Arnica Sleep Salve",
        category: "salves",
        inStock: true,
        stock: 10
      }
    ],
    bundles: []
  };

  const soldOutVarEnv = await makeEnv();
  await ordersState.recordOrderRow(
    soldOutVarEnv.STATE_DB,
    {
      sessionId: "cs_rep_soldout_var",
      email: "soldout-var@example.com",
      created: now,
      amountTotal: 2800,
      items: [
        {
          name: "Frankincense Salve",
          quantity: 2,
          unitCents: 1400,
          productId: "frankincense-salve",
          variant: "1 oz",
          kind: "product"
        }
      ]
    },
    now
  );
  await state.enqueueEmail(
    soldOutVarEnv.STATE_DB,
    {
      id: "replenishment:cs_rep_soldout_var",
      kind: "replenishment",
      email: "soldout-var@example.com",
      payload: {
        orderId: "cs_rep_soldout_var",
        productIds: "frankincense-salve",
        placedAt: now
      },
      sendAfter: now + 40 * DAY
    },
    now
  );
  await withMocks(
    async (calls) => {
      const summary = await mod.drainEmailQueue(soldOutVarEnv, noCtx, now + 50 * DAY);
      eq(
        summary.skipped,
        1,
        "sold-out ordered variant skips replenishment even when another variant is in stock"
      );
      eq(
        calls.resend.length,
        0,
        "never emits empty-variant reorder link when ordered variant is sold out"
      );
    },
    { catalog: strictVariantCatalog }
  );

  // --- mixed replenishment: 1 exact in-stock item + 1 sold-out variant discloses sold-out item with /products/<id>.html ---
  const mixedVarEnv = await makeEnv();
  await ordersState.recordOrderRow(
    mixedVarEnv.STATE_DB,
    {
      sessionId: "cs_rep_mixed_var",
      email: "mixed-var@example.com",
      created: now,
      amountTotal: 4800,
      items: [
        {
          name: "Hush Y'all Magnesium Arnica Sleep Salve",
          quantity: 1,
          unitCents: 2000,
          productId: "sleep-salve",
          variant: "",
          kind: "product"
        },
        {
          name: "Frankincense Salve",
          quantity: 2,
          unitCents: 1400,
          productId: "frankincense-salve",
          variant: "1 oz",
          kind: "product"
        }
      ]
    },
    now
  );
  await state.enqueueEmail(
    mixedVarEnv.STATE_DB,
    {
      id: "replenishment:cs_rep_mixed_var",
      kind: "replenishment",
      email: "mixed-var@example.com",
      payload: {
        orderId: "cs_rep_mixed_var",
        productIds: "sleep-salve,frankincense-salve",
        placedAt: now
      },
      sendAfter: now + 40 * DAY
    },
    now
  );
  await withMocks(
    async (calls) => {
      const summary = await mod.drainEmailQueue(mixedVarEnv, noCtx, now + 50 * DAY);
      eq(summary.sent, 1, "mixed exact-in-stock + sold-out-variant replenishment email sends");
      const msg = calls.resend[0].message;
      const expectedReorder = `${SITE}/shop.html?cart=${encodeURIComponent("sleep-salve:1")}&replenish=1`;
      assert(
        msg.text.includes(expectedReorder) &&
          msg.html.includes(expectedReorder.replace(/&/g, "&amp;")),
        "mixed replenishment reorderUrl includes only the exact in-stock item"
      );
      assert(
        !msg.text.includes("frankincense-salve%3A2") && !msg.text.includes("frankincense-salve:2"),
        "mixed replenishment reorderUrl never includes sold-out variant with empty variant"
      );
      const expectedProductUrl = `${SITE}/products/frankincense-salve.html`;
      assert(
        msg.html.includes("Frankincense Salve (1 oz)") && msg.html.includes(expectedProductUrl),
        "mixed replenishment HTML discloses sold-out variant with /products/<id>.html link"
      );
      assert(
        msg.text.includes("Frankincense Salve (1 oz)") && msg.text.includes(expectedProductUrl),
        "mixed replenishment plain text discloses sold-out variant with /products/<id>.html link"
      );
    },
    { catalog: strictVariantCatalog }
  );

  // --- skip when customer already reordered the same SKU ------------------
  const reorderEnv = await makeEnv();
  await state.recordOrder(
    reorderEnv.STATE_DB,
    {
      orderId: "cs_rep_orig",
      email: "repeat@example.com",
      productIds: ["sleep-salve"],
      categories: ["salves"]
    },
    now
  );
  await state.recordOrder(
    reorderEnv.STATE_DB,
    {
      orderId: "cs_rep_early_repeat",
      email: "repeat@example.com",
      productIds: ["sleep-salve"],
      categories: ["salves"]
    },
    now + 20 * DAY
  );
  await state.enqueueEmail(
    reorderEnv.STATE_DB,
    {
      id: "replenishment:cs_rep_orig",
      kind: "replenishment",
      email: "repeat@example.com",
      payload: { orderId: "cs_rep_orig", productIds: "sleep-salve", placedAt: now },
      sendAfter: now + 40 * DAY
    },
    now
  );
  await withMocks(
    async (calls) => {
      const summary = await mod.drainEmailQueue(reorderEnv, noCtx, now + 50 * DAY);
      eq(summary.skipped, 1, "early repeat order causes pending replenishment to skip");
      eq(calls.resend.length, 0, "no email sent when customer already reordered the SKU");
    },
    { catalog: catalogWithStock }
  );

  // --- skip when recipient is suppressed ----------------------------------
  const suppEnv = await makeEnv();
  await state.suppressEmail(suppEnv.STATE_DB, "unsub@example.com", "unsubscribe", now + DAY);
  await state.enqueueEmail(
    suppEnv.STATE_DB,
    {
      id: "replenishment:cs_rep_supp",
      kind: "replenishment",
      email: "unsub@example.com",
      payload: { orderId: "cs_rep_supp", productIds: "sleep-salve", placedAt: now },
      sendAfter: now + 40 * DAY
    },
    now
  );
  await withMocks(
    async (calls) => {
      const summary = await mod.drainEmailQueue(suppEnv, noCtx, now + 50 * DAY);
      eq(summary.skipped, 1, "suppressed address skips replenishment");
      eq(calls.resend.length, 0, "no email sent to suppressed address");
    },
    { catalog: catalogWithStock }
  );

  // --- replenishmentEmail direct template tests: with & without subscribeUrl ---
  const tplItems = [{ id: "sleep-salve", name: "Hush Y'all Magnesium Arnica Sleep Salve", qty: 1 }];
  const tplReorderUrl = `${SITE}/shop.html?cart=${encodeURIComponent("sleep-salve:1")}&replenish=1`;
  const tplSubscribeUrl = `${tplReorderUrl}&subscribe=1&interval=every-30-days`;

  const withoutSub = mod.replenishmentEmail(tplItems, tplReorderUrl, SITE, "", []);
  assert(
    withoutSub.html.includes("Restock my cart") &&
      !withoutSub.html.includes("Subscribe &amp; Save 10%") &&
      !withoutSub.html.includes("subscribe=1"),
    "replenishmentEmail HTML omits Subscribe & Save section when subscribeUrl is omitted"
  );
  assert(
    withoutSub.text.includes(tplReorderUrl) &&
      !withoutSub.text.includes("Subscribe & Save 10%") &&
      !withoutSub.text.includes("subscribe=1"),
    "replenishmentEmail plain text omits Subscribe & Save section when subscribeUrl is omitted"
  );

  const withSub = mod.replenishmentEmail(tplItems, tplReorderUrl, SITE, "", [], tplSubscribeUrl);
  assert(
    withSub.html.includes("Restock my cart") &&
      withSub.html.includes("Subscribe &amp; Save 10%") &&
      withSub.html.includes(tplSubscribeUrl.replace(/&/g, "&amp;")) &&
      /pause, skip, or cancel/i.test(withSub.html),
    "replenishmentEmail HTML renders Subscribe & Save 10% upgrade link and flexible controls when subscribeUrl is provided"
  );
  assert(
    withSub.text.includes(tplReorderUrl) &&
      withSub.text.includes("Subscribe & Save 10%") &&
      withSub.text.includes(tplSubscribeUrl) &&
      /pause, skip, or cancel/i.test(withSub.text),
    "replenishmentEmail plain text includes Subscribe & Save 10% upgrade link when subscribeUrl is provided"
  );

  // --- renderQueuedEmail / drainEmailQueue: subscribe CTA gated by hasActiveSubscription ---
  const subsState = await import("../workers/state/subscriptions.js");
  const subGateEnv = await makeEnv();
  const activeEmail = "active-sub-rep@example.com";
  const nonSubEmail = "one-time-rep@example.com";
  await subsState.upsertSubscription(subGateEnv.STATE_DB, {
    subscriptionId: "sub_rep_active",
    customerId: "cus_rep_active",
    emailHash: await state.hashEmail(activeEmail),
    status: "active"
  });
  await state.enqueueEmail(
    subGateEnv.STATE_DB,
    {
      id: "replenishment:cs_rep_active_sub",
      kind: "replenishment",
      email: activeEmail,
      payload: { orderId: "cs_rep_active_sub", productIds: "sleep-salve", placedAt: now },
      sendAfter: now + 40 * DAY
    },
    now
  );
  await state.enqueueEmail(
    subGateEnv.STATE_DB,
    {
      id: "replenishment:cs_rep_non_sub",
      kind: "replenishment",
      email: nonSubEmail,
      payload: { orderId: "cs_rep_non_sub", productIds: "sleep-salve", placedAt: now },
      sendAfter: now + 40 * DAY
    },
    now
  );
  await withMocks(
    async (calls) => {
      const summary = await mod.drainEmailQueue(subGateEnv, noCtx, now + 50 * DAY);
      eq(summary.sent, 2, "both active-subscriber and non-subscriber replenishment emails send");
      const activeMsg = calls.resend.find((c) => c.message.to === activeEmail)?.message;
      const nonSubMsg = calls.resend.find((c) => c.message.to === nonSubEmail)?.message;
      assert(activeMsg && nonSubMsg, "both replenishment messages captured");

      const expectedReorder = `${SITE}/shop.html?cart=${encodeURIComponent("sleep-salve:1")}&replenish=1`;
      const expectedSub = `${expectedReorder}&subscribe=1&interval=every-30-days`;

      assert(
        nonSubMsg.html.includes(expectedSub.replace(/&/g, "&amp;")) &&
          nonSubMsg.text.includes(expectedSub) &&
          nonSubMsg.text.includes("Subscribe & Save 10%"),
        "non-subscriber replenishment email includes subscribe=1&interval=every-30-days upgrade link"
      );
      assert(
        activeMsg.text.includes(expectedReorder) &&
          !activeMsg.html.includes("Subscribe &amp; Save 10%") &&
          !activeMsg.html.includes("subscribe=1") &&
          !activeMsg.text.includes("subscribe=1"),
        "active subscriber replenishment email keeps one-time restock CTA and omits Subscribe & Save pitch"
      );
    },
    { catalog: catalogWithStock }
  );
}

/* ==========================================================================
   14. Topic-based email preference center & scoped suppression
   ========================================================================== */

async function testTopicPreferenceCenter() {
  console.log("\n14. Topic-based email preference center & scoped suppression");
  const state = await import("../workers/state/retention.js");
  const emails = await import("../workers/routes/retention-emails.js");
  const orders = await import("../workers/routes/orders.js");
  const ordersState = await import("../workers/state/orders.js");
  const worker = (await import("../workers/checkout.js")).default;

  const env = await makeEnv();
  const db = env.STATE_DB;

  // --- state layer: 4 topics, selective opt-out, per-topic re-opt-in, bounce precedence ---
  eq(
    state.EMAIL_TOPICS,
    ["lifecycle", "restock", "market", "birthday"],
    "four distinct email topics are defined"
  );
  eq(
    (await state.getEmailPreferences(db, "fresh@example.com")).topics,
    { lifecycle: true, restock: true, market: true, birthday: true },
    "new address defaults to subscribed on all four topics"
  );

  // Opt out of lifecycle only; restock, market, birthday remain enabled.
  await state.setEmailPreferences(db, "selective@example.com", {
    lifecycle: false,
    restock: true,
    market: true,
    birthday: true
  });
  eq(
    await state.isSuppressed(db, "selective@example.com", "lifecycle"),
    true,
    "lifecycle is suppressed"
  );
  eq(
    await state.isSuppressed(db, "selective@example.com", "restock"),
    false,
    "restock stays allowed"
  );
  eq(
    await state.isSuppressed(db, "selective@example.com", "market"),
    false,
    "market stays allowed"
  );
  eq(
    await state.isSuppressed(db, "selective@example.com", "birthday"),
    false,
    "birthday stays allowed"
  );
  eq(
    await state.isSuppressed(db, "selective@example.com"),
    false,
    "not globally suppressed when topics remain on"
  );

  // Global opt-out suppresses all four topics; default enableEmailTopic refuses
  // suppressed addresses, while an explicit authenticated override re-enables only that topic.
  await state.suppressEmail(db, "global@example.com", "unsubscribe");
  for (const t of state.EMAIL_TOPICS) {
    eq(await state.isSuppressed(db, "global@example.com", t), true, `global opt-out blocks ${t}`);
  }
  const blockedEnable = await state.enableEmailTopic(db, "global@example.com", "restock");
  eq(
    blockedEnable,
    { enabled: false, bounced: false },
    "enableEmailTopic refuses globally unsubscribed address by default"
  );
  for (const t of state.EMAIL_TOPICS) {
    eq(
      await state.isSuppressed(db, "global@example.com", t),
      true,
      `default enableEmailTopic keeps ${t} suppressed`
    );
  }
  const topicOptOutBlocked = await state.enableEmailTopic(db, "selective@example.com", "lifecycle");
  eq(
    topicOptOutBlocked,
    { enabled: false, bounced: false },
    "enableEmailTopic refuses per-topic opted-out address by default"
  );
  eq(
    await state.isSuppressed(db, "selective@example.com", "lifecycle"),
    true,
    "per-topic opt-out stays suppressed on default enableEmailTopic"
  );
  const overrideEnable = await state.enableEmailTopic(
    db,
    "global@example.com",
    "restock",
    Date.now(),
    { allowSuppressedOverride: true }
  );
  eq(
    overrideEnable,
    { enabled: true, bounced: false },
    "enableEmailTopic with allowSuppressedOverride re-enables restock"
  );
  eq(
    await state.isSuppressed(db, "global@example.com", "restock"),
    false,
    "enableEmailTopic override clears restock suppression"
  );
  eq(
    await state.isSuppressed(db, "global@example.com", "lifecycle"),
    true,
    "lifecycle remains opted out"
  );
  eq(
    await state.isSuppressed(db, "global@example.com", "market"),
    true,
    "market remains opted out"
  );
  eq(
    await state.isSuppressed(db, "global@example.com", "birthday"),
    true,
    "birthday remains opted out"
  );

  // Hard bounce outranks everything and cannot be re-enabled by topic toggles or signups.
  await state.suppressEmail(db, "bounced@example.com", "bounce");
  const bounceSet = await state.setEmailPreferences(db, "bounced@example.com", {
    lifecycle: true,
    restock: true,
    market: true,
    birthday: true
  });
  eq(bounceSet.bounced, true, "setEmailPreferences reports bounced");
  eq(bounceSet.updated, false, "setEmailPreferences does not modify hard-bounced rows");
  const bounceEnable = await state.enableEmailTopic(db, "bounced@example.com", "birthday");
  eq(bounceEnable.enabled, false, "enableEmailTopic refuses hard-bounced address");
  eq(
    await state.suppressionReason(db, "bounced@example.com"),
    "bounce",
    "hard-bounce reason preserved"
  );
  for (const t of state.EMAIL_TOPICS) {
    eq(await state.isSuppressed(db, "bounced@example.com", t), true, `hard bounce blocks ${t}`);
  }

  // --- sendMarketingEmail requires a valid topic and gates on it ---
  await withMocks(async (calls) => {
    let threwMissing = false;
    try {
      await emails.sendMarketingEmail(env, db, {
        to: "fresh@example.com",
        subject: "Test",
        html: "<p>Hi</p>",
        text: "Hi",
        idempotencyKey: "missing-topic-1"
      });
    } catch (err) {
      threwMissing = err instanceof TypeError;
    }
    eq(threwMissing, true, "sendMarketingEmail throws TypeError when topic is missing");

    let threwInvalid = false;
    try {
      await emails.sendMarketingEmail(env, db, {
        to: "fresh@example.com",
        topic: "unknown-topic",
        subject: "Test",
        html: "<p>Hi</p>",
        text: "Hi",
        idempotencyKey: "bad-topic-1"
      });
    } catch (err) {
      threwInvalid = err instanceof TypeError;
    }
    eq(threwInvalid, true, "sendMarketingEmail throws TypeError when topic is invalid");

    const skippedLifecycle = await emails.sendMarketingEmail(env, db, {
      to: "selective@example.com",
      topic: "lifecycle",
      subject: "Lifecycle",
      html: "<p>Lifecycle</p>",
      text: "Lifecycle",
      idempotencyKey: "sel-lifecycle-1"
    });
    eq(skippedLifecycle.skipped, true, "sendMarketingEmail skips opted-out topic");
    eq(skippedLifecycle.reason, "suppressed", "skip reason is suppressed");

    const sentRestock = await emails.sendMarketingEmail(env, db, {
      to: "selective@example.com",
      topic: "restock",
      subject: "Restock",
      html: "<p>Restock</p>",
      text: "Restock",
      idempotencyKey: "sel-restock-1"
    });
    eq(sentRestock.ok, true, "sendMarketingEmail sends when requested topic is allowed");
    eq(calls.resend.length, 1, "exactly one email left Resend");

    const skippedBounce = await emails.sendMarketingEmail(env, db, {
      to: "bounced@example.com",
      topic: "restock",
      subject: "Restock",
      html: "<p>Restock</p>",
      text: "Restock",
      idempotencyKey: "bounce-restock-1"
    });
    eq(skippedBounce.skipped, true, "sendMarketingEmail skips hard-bounced address");
  });

  // --- GET /api/unsubscribe?t=<token>: preference center HTML, saved state, strict CSP, no JS ---
  const prefEmail = "shopper-prefs@example.com";
  const prefToken = await state.unsubscribeToken(SIGNING_SECRET, prefEmail);
  await state.rememberContact(db, await state.unsubscribeId(SIGNING_SECRET, prefEmail), prefEmail);
  await state.setEmailPreferences(db, prefEmail, {
    lifecycle: false,
    restock: true,
    market: false,
    birthday: true
  });

  await withMocks(async () => {
    const getRes = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(prefToken)}`, { method: "GET" }),
      env,
      noCtx
    );
    eq(getRes.status, 200, "GET /api/unsubscribe with valid token returns 200");
    const csp = getRes.headers.get("Content-Security-Policy") || "";
    assert(csp.includes("default-src 'none'"), "strict CSP default-src 'none' preserved");
    assert(csp.includes("form-action 'self'"), "strict CSP form-action 'self' preserved");
    const html = await getRes.text();
    assert(!/<script\b/i.test(html), "preference page contains no JavaScript");
    assert(!html.includes(prefEmail), "preference page never leaks raw email address");
    assert(
      html.includes('name="topics" value="lifecycle"') &&
        !html.includes('value="lifecycle" checked'),
      "lifecycle checkbox renders unchecked to match saved state"
    );
    assert(
      html.includes('name="topics" value="restock" checked'),
      "restock checkbox renders checked to match saved state"
    );
    assert(
      html.includes('name="topics" value="market"') && !html.includes('value="market" checked'),
      "market checkbox renders unchecked to match saved state"
    );
    assert(
      html.includes('name="topics" value="birthday" checked'),
      "birthday checkbox renders checked to match saved state"
    );
    assert(html.includes('name="action" value="save"'), "Save preferences submit button present");
    assert(
      html.includes('name="action" value="unsubscribe_all"'),
      "Global unsubscribe submit button present"
    );

    // POST action=save updates selected topics without JS
    const saveRes = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(prefToken)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/html",
          "X-Forwarded-For": freshIp()
        },
        body: "action=save&topics=restock&topics=market"
      }),
      env,
      noCtx
    );
    eq(saveRes.status, 200, "POST /api/unsubscribe action=save returns 200");
    const saveHtml = await saveRes.text();
    assert(
      saveHtml.includes("Preferences saved"),
      "HTML confirmation acknowledges saved preferences"
    );
    eq(
      (await state.getEmailPreferences(db, prefEmail)).topics,
      { lifecycle: false, restock: true, market: true, birthday: false },
      "D1 reflects newly saved topic selections"
    );

    // Next GET reflects updated checkboxes
    const getAfter = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(prefToken)}`, { method: "GET" }),
      env,
      noCtx
    );
    const htmlAfter = await getAfter.text();
    assert(htmlAfter.includes('value="market" checked'), "re-fetched page reflects market checked");
    assert(
      !htmlAfter.includes('value="birthday" checked'),
      "re-fetched page reflects birthday unchecked"
    );

    // POST action=unsubscribe_all suppresses all four topics even if checkboxes were checked
    const unsubAllRes = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(prefToken)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Forwarded-For": freshIp()
        },
        body: "action=unsubscribe_all&topics=restock&topics=market"
      }),
      env,
      noCtx
    );
    eq(unsubAllRes.status, 200, "POST action=unsubscribe_all returns 200");
    for (const t of state.EMAIL_TOPICS) {
      eq(await state.isSuppressed(db, prefEmail, t), true, `unsubscribe_all blocks ${t}`);
    }

    // Re-enable one topic via save, then verify RFC 8058 One-Click still suppresses all four
    await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(prefToken)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Forwarded-For": freshIp()
        },
        body: "action=save&topics=restock"
      }),
      env,
      noCtx
    );
    eq(await state.isSuppressed(db, prefEmail, "restock"), false, "restock re-enabled via save");

    const oneClickRes = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(prefToken)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Forwarded-For": freshIp()
        },
        body: "List-Unsubscribe=One-Click"
      }),
      env,
      noCtx
    );
    eq(oneClickRes.status, 200, "RFC 8058 one-click returns 200");
    for (const t of state.EMAIL_TOPICS) {
      eq(await state.isSuppressed(db, prefEmail, t), true, `RFC 8058 one-click blocks ${t}`);
    }

    // Hard-bounced address posting preference update via /api/unsubscribe does NOT clear bounce
    const bounceToken = await state.unsubscribeToken(SIGNING_SECRET, "bounced@example.com");
    await state.rememberContact(
      db,
      await state.unsubscribeId(SIGNING_SECRET, "bounced@example.com"),
      "bounced@example.com"
    );
    const bouncePost = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(bounceToken)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Forwarded-For": freshIp()
        },
        body: "action=save&topics=lifecycle&topics=restock&topics=market&topics=birthday"
      }),
      env,
      noCtx
    );
    eq(bouncePost.status, 200, "hard-bounced preference POST still responds 200");
    eq(
      await state.suppressionReason(db, "bounced@example.com"),
      "bounce",
      "hard-bounce row in email_suppression is untouched by preference POST"
    );
    for (const t of state.EMAIL_TOPICS) {
      eq(
        await state.isSuppressed(db, "bounced@example.com", t),
        true,
        `hard bounce still blocks ${t}`
      );
    }
  });

  // --- Unauthenticated birthday club signup preserves prior opt-outs, blocks bounced, anti-enumeration ---
  const bdayEnv = await makeEnv();
  const bdayDb = bdayEnv.STATE_DB;
  const morning = Date.UTC(2026, 5, 14, 14, 0, 0);
  await state.suppressEmail(bdayDb, "returning-bday@example.com", "unsubscribe", morning - 5000);
  await state.suppressEmail(bdayDb, "bounced-bday@example.com", "bounce", morning - 5000);
  await state.setEmailPreferences(
    bdayDb,
    "topic-optout-bday@example.com",
    { lifecycle: true, restock: false, market: false, birthday: false },
    morning - 5000
  );
  // Seed an order for bounced-bday so we can also verify transactional order-link stays blocked
  const bouncedHash = await state.hashEmail("bounced-bday@example.com");
  await ordersState.recordOrderRow(bdayDb, {
    sessionId: "cs_bounced_order",
    email: "bounced-bday@example.com",
    paymentIntent: "pi_bounced",
    created: morning - 10000,
    amountTotal: 2500,
    currency: "usd",
    status: "paid",
    lineItems: [
      {
        kind: "product",
        productId: "sleep-salve",
        name: "Sleep Salve",
        quantity: 1,
        unitAmount: 2500
      }
    ]
  });

  await withMocks(async (calls) => {
    const resNormal = await worker.fetch(
      post("/api/birthday-club", { email: "returning-bday@example.com", birthday: "06/14" }),
      bdayEnv,
      noCtx
    );
    const bodyNormal = await resNormal.json();
    const resBounced = await worker.fetch(
      post("/api/birthday-club", { email: "bounced-bday@example.com", birthday: "06/14" }),
      bdayEnv,
      noCtx
    );
    const bodyBounced = await resBounced.json();
    const resTopicOptOut = await worker.fetch(
      post("/api/birthday-club", { email: "topic-optout-bday@example.com", birthday: "06/14" }),
      bdayEnv,
      noCtx
    );
    const bodyTopicOptOut = await resTopicOptOut.json();
    eq(resNormal.status, 200, "previously unsubscribed birthday signup returns 200");
    eq(resBounced.status, 200, "hard-bounced birthday signup returns 200 (anti-enumeration)");
    eq(resTopicOptOut.status, 200, "per-topic opted-out birthday signup returns 200");
    eq(
      bodyNormal,
      bodyBounced,
      "birthday signup response is identical for unsubscribed and hard-bounced addresses"
    );
    eq(
      bodyNormal,
      bodyTopicOptOut,
      "birthday signup response is identical for globally unsubscribed and topic opted-out addresses"
    );

    eq(
      await state.isSuppressed(bdayDb, "returning-bday@example.com", "birthday"),
      true,
      "unauthenticated birthday signup preserves global unsubscribe for birthday"
    );
    eq(
      await state.isSuppressed(bdayDb, "returning-bday@example.com", "lifecycle"),
      true,
      "lifecycle stays off"
    );
    eq(
      await state.isSuppressed(bdayDb, "returning-bday@example.com", "restock"),
      true,
      "restock stays off"
    );
    eq(
      await state.isSuppressed(bdayDb, "returning-bday@example.com", "market"),
      true,
      "market stays off"
    );
    eq(
      await state.isSuppressed(bdayDb, "topic-optout-bday@example.com", "birthday"),
      true,
      "unauthenticated birthday signup preserves per-topic birthday opt-out"
    );
    eq(
      await state.isSuppressed(bdayDb, "bounced-bday@example.com", "birthday"),
      true,
      "hard-bounced stays blocked"
    );

    // Scheduled birthday run sends nothing to globally unsubscribed, topic opted-out, or hard-bounced addresses
    const bdayRun = await emails.runBirthdayClub(bdayEnv, noCtx, morning);
    eq(bdayRun.queued, 0, "runBirthdayClub queues no birthday reward for suppressed members");
    const drained = await emails.drainEmailQueue(bdayEnv, noCtx, morning + 1000, 10);
    eq(drained.sent, 0, "no birthday reward email is delivered to suppressed addresses");
    eq(
      calls.resend.map((c) => c.message.to),
      [],
      "no suppressed member receives a birthday reward"
    );

    // Transactional order link remains blocked for hard-bounced address
    const orderLinkOutcome = await orders.sendOrderLink(
      bdayEnv,
      "bounced-bday@example.com",
      bouncedHash,
      morning
    );
    eq(
      orderLinkOutcome,
      { sent: false, reason: "suppressed" },
      "hard-bounced address remains blocked for transactional order-history links"
    );
  });
}

/* ==========================================================================
   Runner
   ========================================================================== */

async function testRedTeamSuppressionAndLoyalty() {
  console.log("\n15. Red-team: Gmail canonical suppression, manual lock, and payOutLoyalty guard");
  const retention = await import("../workers/state/retention.js");
  const emails = await import("../workers/routes/retention-emails.js");
  const loyalty = await import("../workers/state/loyalty.js");
  const env = await makeEnv({ STRIPE_LOYALTY_COUPON_ID: "coupon_loyalty_test" });
  const now = Date.now();

  // Dotted Gmail + +tag unsubscribe blocks canonical birthday email address
  await retention.suppressEmail(env.STATE_DB, "jane.doe+shop@gmail.com", "unsubscribe", now);
  eq(
    await retention.isSuppressed(env.STATE_DB, "janedoe@gmail.com", "birthday"),
    true,
    "canonical Gmail address is suppressed when dotted/+tag alias unsubscribes"
  );

  // manual suppression is non-overridable like bounce
  await retention.suppressEmail(env.STATE_DB, "manual-lock@example.com", "manual", now);
  const manualSet = await retention.setEmailPreferences(
    env.STATE_DB,
    "manual-lock@example.com",
    { lifecycle: true, restock: true, market: true, birthday: true },
    now
  );
  eq(manualSet.updated, false, "setEmailPreferences cannot override manual suppression");
  const manualEnable = await retention.enableEmailTopic(
    env.STATE_DB,
    "manual-lock@example.com",
    "restock",
    now
  );
  eq(manualEnable.enabled, false, "enableEmailTopic cannot override manual suppression");

  // payOutLoyalty mints & stores the $5 reward in loyalty_rewards even when
  // lifecycle emails are suppressed, skipping ONLY enqueueEmail so earned
  // points are never stranded.
  await loyalty.credit(env.STATE_DB, {
    email: "no-lifecycle@example.com",
    orderId: "cs_pts_seed",
    points: 120
  });
  await retention.setEmailPreferences(
    env.STATE_DB,
    "no-lifecycle@example.com",
    { lifecycle: false, restock: true, market: false, birthday: false },
    now
  );
  const origLoyaltyFetch = globalThis.fetch;
  let deactivatedPromos = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = String(init.method || "GET").toUpperCase();
    if (u.endsWith("/v1/promotion_codes") && method === "POST") {
      return new Response(
        JSON.stringify({
          id: "promo_suppressed_1",
          code: "ALT5-SUP1",
          active: true,
          expires_at: Math.floor(now / 1000) + 30 * 86400
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (u.includes("/v1/promotion_codes/promo_suppressed_1") && method === "GET") {
      return new Response(
        JSON.stringify({
          id: "promo_suppressed_1",
          code: "ALT5-SUP1",
          active: true,
          times_redeemed: 0
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (u.includes("/v1/promotion_codes/promo_suppressed_1") && method === "POST") {
      deactivatedPromos.push("promo_suppressed_1");
      return new Response(JSON.stringify({ id: "promo_suppressed_1", active: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    throw new Error(`unexpected fetch in suppressed loyalty test: ${method} ${u}`);
  };
  try {
    const payout = await emails.payOutLoyalty(
      { ...env, STRIPE_SECRET_KEY: "sk_test_dummy" },
      env.STATE_DB,
      { email: "no-lifecycle@example.com", orderId: "cs_pts_seed" },
      now
    );
    eq(payout.paid, true, "payOutLoyalty mints reward for lifecycle-suppressed user");
    eq(payout.code, "ALT5-SUP1", "payOutLoyalty returns minted code for suppressed user");
    eq(payout.emailSuppressed, true, "payOutLoyalty flags emailSuppressed=true");
    eq(
      await loyalty.balance(env.STATE_DB, "no-lifecycle@example.com"),
      20,
      "lifecycle-suppressed user debits 100 points and keeps 20 remaining"
    );
    const queuedSuppressed = await env.STATE_DB.prepare(
      "SELECT COUNT(*) AS n FROM email_queue WHERE email = ? AND kind = 'loyalty-reward'"
    )
      .bind("no-lifecycle@example.com")
      .first();
    eq(
      Number(queuedSuppressed && queuedSuppressed.n),
      0,
      "payOutLoyalty does NOT queue a suppressed lifecycle email"
    );
    const vaultRewards = await loyalty.listActiveRewards(
      env.STATE_DB,
      "no-lifecycle@example.com",
      now
    );
    eq(vaultRewards.length, 1, "suppressed user sees active $5 reward in loyalty_rewards vault");
    eq(vaultRewards[0].code, "ALT5-SUP1", "vault stores exact minted promo code");

    // Revoking the refunded order deactivates Stripe promo, marks vault row revoked, and restores points
    const rev = await emails.revokeLoyaltyForOrder(
      { ...env, STRIPE_SECRET_KEY: "sk_test_dummy" },
      "cs_pts_seed",
      "order_refunded",
      now + 1000
    );
    eq(rev.revoked, true, "revokeLoyaltyForOrder revokes suppressed user order");
    eq(rev.promoDeactivated, true, "revokeLoyaltyForOrder deactivates Stripe promo code");
    eq(rev.restoredPayoutPoints, 100, "revokeLoyaltyForOrder restores 100 payout points");
    eq(deactivatedPromos, ["promo_suppressed_1"], "Stripe deactivatePromotionCode called");
    const afterRevokeVault = await loyalty.listActiveRewards(
      env.STATE_DB,
      "no-lifecycle@example.com",
      now + 1000
    );
    eq(afterRevokeVault.length, 0, "revoked reward is removed from active vault");
    const revokedRow = await loyalty.findRewardForOrder(env.STATE_DB, "cs_pts_seed");
    eq(revokedRow && revokedRow.status, "revoked", "loyalty_rewards row marked revoked");
  } finally {
    globalThis.fetch = origLoyaltyFetch;
  }

  // POST /api/loyalty/redeem & statement/rewards snapshot tests
  const redeemEmail = "redeemer@example.com";
  await loyalty.credit(env.STATE_DB, {
    email: redeemEmail,
    orderId: "cs_redeem_seed",
    points: 140
  });
  await retention.recordOrder(
    env.STATE_DB,
    {
      orderId: "cs_redeem_seed",
      email: redeemEmail,
      productIds: ["frankincense-salve"],
      categories: ["salves"]
    },
    now
  );
  const magicLink = await import("../workers/state/magic-link.js");
  const redeemHash = await retention.hashEmail(redeemEmail);
  const sessToken = await magicLink.signToken(env.MAGIC_LINK_SECRET, {
    subject: await magicLink.sealSubject(env.MAGIC_LINK_SECRET, redeemHash),
    purpose: "orders-session",
    ttlSeconds: 1800
  });
  const workerMod = await import("../workers/checkout.js");
  const workerFetch = workerMod.default.fetch;

  // 1) Unauthenticated redeem is rejected with 403 (C-1 boundary)
  const unauthRes = await workerFetch(
    new Request("https://api.example.test/api/loyalty/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: env.SITE_ORIGIN },
      body: JSON.stringify({ email: redeemEmail })
    }),
    env,
    { waitUntil() {} }
  );
  eq(unauthRes.status, 403, "POST /api/loyalty/redeem rejects raw email without token (403)");

  // 2) Authenticated balance via Bearer orders-session returns entries + rewards + canRedeem
  const balRes = await workerFetch(
    new Request("https://api.example.test/api/loyalty-balance", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: env.SITE_ORIGIN,
        Authorization: `Bearer ${sessToken.token}`
      },
      body: "{}"
    }),
    env,
    { waitUntil() {} }
  );
  eq(balRes.status, 200, "POST /api/loyalty-balance accepts Bearer orders-session");
  const balData = await balRes.json();
  eq(balData.balance, 140, "loyalty-balance returns balance");
  eq(balData.canRedeem, true, "loyalty-balance returns canRedeem=true at 140 pts");
  assert(
    Array.isArray(balData.entries) && balData.entries.length === 1,
    "loyalty-balance returns ledger entries"
  );
  assert(Array.isArray(balData.rewards), "loyalty-balance returns active rewards array");

  // 3) Concurrent POST /api/loyalty/redeem on 140 pts: exactly ONE succeeds, second gets 409
  let mintCounter = 0;
  const origRedeemFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith("/v1/promotion_codes") && String(init.method || "").toUpperCase() === "POST") {
      mintCounter++;
      return new Response(
        JSON.stringify({
          id: `promo_manual_${mintCounter}`,
          code: `ALT5-M${mintCounter}K2`,
          active: true,
          expires_at: Math.floor(Date.now() / 1000) + 30 * 86400
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error(`unexpected fetch in redeem test: ${u}`);
  };
  try {
    const redeemEnv = { ...env, STRIPE_SECRET_KEY: "sk_test_dummy" };
    const [r1, r2] = await Promise.all([
      workerFetch(
        new Request("https://api.example.test/api/loyalty/redeem", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: env.SITE_ORIGIN,
            Authorization: `Bearer ${sessToken.token}`
          },
          body: JSON.stringify({ idempotencyKey: "concurrent-key-1" })
        }),
        redeemEnv,
        { waitUntil() {} }
      ),
      workerFetch(
        new Request("https://api.example.test/api/loyalty/redeem", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: env.SITE_ORIGIN,
            Authorization: `Bearer ${sessToken.token}`
          },
          body: JSON.stringify({ idempotencyKey: "concurrent-key-2" })
        }),
        redeemEnv,
        { waitUntil() {} }
      )
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    eq(statuses, [200, 409], "concurrent redeem prevents double-spend (one 200, one 409)");
    eq(mintCounter, 1, "Stripe promotion code minted exactly once");
    const okRes = r1.status === 200 ? r1 : r2;
    const okBody = await okRes.json();
    eq(okBody.ok, true, "successful redeem returns ok=true");
    eq(okBody.reward.code, "ALT5-M1K2", "successful redeem returns minted code");
    eq(okBody.promo.amountOffCents, 500, "successful redeem returns $5 promo verdict");
    eq(okBody.loyalty.balance, 40, "successful redeem updates balance to 40");
    eq(okBody.loyalty.rewards.length, 1, "successful redeem includes active reward in vault");
    eq(okBody.loyalty.entries.length, 2, "successful redeem includes earn + debit entries");

    // 4) Idempotent retry with same idempotencyKey returns existing reward without extra debit
    const retryRes = await workerFetch(
      new Request("https://api.example.test/api/loyalty/redeem", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: env.SITE_ORIGIN,
          Authorization: `Bearer ${sessToken.token}`
        },
        body: JSON.stringify({
          idempotencyKey: r1.status === 200 ? "concurrent-key-1" : "concurrent-key-2"
        })
      }),
      redeemEnv,
      { waitUntil() {} }
    );
    eq(retryRes.status, 200, "idempotent redeem retry returns 200");
    const retryBody = await retryRes.json();
    eq(retryBody.duplicate, true, "idempotent redeem retry flags duplicate=true");
    eq(retryBody.reward.code, "ALT5-M1K2", "idempotent redeem retry returns same code");
    eq(mintCounter, 1, "idempotent retry does not call Stripe again");

    // 5) Cross-email IDOR guard (Red-team #452 C1): attacker with 0 pts passing
    //    victim's idempotencyKey must NOT receive victim's active reward code
    const attackerEmail = "attacker-zero@example.com";
    await retention.recordOrder(
      env.STATE_DB,
      {
        orderId: "cs_attacker_zero",
        email: attackerEmail,
        productIds: ["salve-a"],
        categories: []
      },
      now
    );
    const attackerToken = await magicLink.signToken(env.MAGIC_LINK_SECRET, {
      subject: await magicLink.sealSubject(
        env.MAGIC_LINK_SECRET,
        await retention.hashEmail(attackerEmail)
      ),
      purpose: "orders-session",
      ttlSeconds: 1800
    });
    const usedKey = r1.status === 200 ? "concurrent-key-1" : "concurrent-key-2";
    const idorRes = await workerFetch(
      new Request("https://api.example.test/api/loyalty/redeem", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: env.SITE_ORIGIN,
          Authorization: `Bearer ${attackerToken.token}`
        },
        body: JSON.stringify({ idempotencyKey: usedKey })
      }),
      redeemEnv,
      { waitUntil() {} }
    );
    eq(idorRes.status, 409, "cross-email idempotencyKey replay is rejected with 409 (no IDOR)");
    const idorBody = await idorRes.json();
    assert(
      !JSON.stringify(idorBody).includes("ALT5-M1K2"),
      "cross-email idempotencyKey replay never leaks victim's Stripe code"
    );

    // 6) Refund clawback of manual reward (Red-team #452 C3): refunding the
    //    earning order revokes the manually minted (order_id IS NULL) reward
    let deactivatedManualPromo = null;
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (
        u.endsWith("/v1/promotion_codes/promo_manual_1") &&
        (!init.method || init.method === "GET")
      ) {
        return new Response(
          JSON.stringify({ id: "promo_manual_1", active: true, times_redeemed: 0 }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (
        u.endsWith("/v1/promotion_codes/promo_manual_1") &&
        String(init.method || "").toUpperCase() === "POST"
      ) {
        deactivatedManualPromo = "promo_manual_1";
        return new Response(
          JSON.stringify({ id: "promo_manual_1", active: false, times_redeemed: 0 }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error(`unexpected fetch in manual clawback test: ${u}`);
    };
    const manualRevoke = await emails.revokeLoyaltyForOrder(
      redeemEnv,
      "cs_redeem_seed",
      "order_refunded",
      now + 1000
    );
    eq(manualRevoke.revoked, true, "refund reverses cs_redeem_seed points");
    eq(
      deactivatedManualPromo,
      "promo_manual_1",
      "refund deactivates manually redeemed unspent reward in Stripe"
    );
    eq(manualRevoke.clawedBackVaultCount, 1, "clawedBackVaultCount=1 for manual reward");
    eq(
      await loyalty.balance(env.STATE_DB, redeemEmail),
      0,
      "balance returns to 0 after manual reward clawback"
    );
  } finally {
    globalThis.fetch = origRedeemFetch;
  }

  // mintAndSendWelcomeCode stops before calling Stripe for a suppressed address
  let promoFetchCalls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes("/v1/promotion_codes")) promoFetchCalls++;
    throw new Error(`unexpected fetch in suppressed welcome test: ${url}`);
  };
  try {
    await retention.suppressEmail(env.STATE_DB, "bounced-welcome@example.com", "bounce", now);
    const welcomeRes = await emails.mintAndSendWelcomeCode(
      { ...env, STRIPE_SECRET_KEY: "sk_test_dummy", RESEND_API_KEY: "re_test_dummy" },
      "bounced-welcome@example.com",
      "bounced-welcome@example.com",
      {
        welcomeCouponId: "coupon_welcome_test",
        signingSecret: "secret_test_signing_key_1234567890",
        siteOrigin: "https://yallternativeliving.com"
      },
      { now, skipRateLimit: true }
    );
    eq(
      welcomeRes,
      { ok: true, sent: false, skipped: "suppressed" },
      "mintAndSendWelcomeCode returns suppressed without minting a code"
    );
    eq(promoFetchCalls, 0, "no Stripe /v1/promotion_codes request for suppressed address");
  } finally {
    globalThis.fetch = origFetch;
  }
}

async function testPreferenceCenterHardening() {
  console.log("\n16. Preference center hardening: HTML errors, bounce UX, store links, ES/EN");
  const { default: worker } = await import("../workers/checkout.js");
  const state = await import("../workers/state/retention.js");
  const { renderEmailShell } = await import("../workers/routes/email-shell.js");

  // --- renderEmailShell lang option ---
  assert(
    renderEmailShell({ heading: "Hi", bodyHtml: "<p>Test</p>" }).includes('<html lang="en">'),
    'renderEmailShell defaults to lang="en"'
  );
  assert(
    renderEmailShell({ heading: "Hola", bodyHtml: "<p>Prueba</p>", lang: "es" }).includes(
      '<html lang="es">'
    ),
    'renderEmailShell emits lang="es" when requested'
  );
  assert(
    renderEmailShell({ heading: "Hi", bodyHtml: "<p>Test</p>", lang: 'es" onclick="x' }).includes(
      '<html lang="en">'
    ),
    'renderEmailShell falls back to lang="en" on invalid lang tags'
  );

  const assertPreferenceHtml = (res, html, expectedLang, label) => {
    const ct = res.headers.get("Content-Type") || "";
    const csp = res.headers.get("Content-Security-Policy") || "";
    assert(ct.includes("text/html"), `${label}: returns text/html`);
    assert(csp.includes("default-src 'none'"), `${label}: preserves strict default-src 'none' CSP`);
    assert(csp.includes("form-action 'self'"), `${label}: preserves form-action 'self' CSP`);
    eq(res.headers.get("Cache-Control"), "no-store", `${label}: sets Cache-Control: no-store`);
    assert(
      (res.headers.get("X-Robots-Tag") || "").includes("noindex"),
      `${label}: sets X-Robots-Tag noindex`
    );
    assert(!/<script\b/i.test(html), `${label}: contains zero JavaScript`);
    assert(
      html.includes(`<html lang="${expectedLang}">`),
      `${label}: sets <html lang="${expectedLang}">`
    );
    assert(html.includes("/shop.html"), `${label}: includes /shop.html storefront link`);
    assert(html.includes("/index.html"), `${label}: includes /index.html storefront link`);
  };

  const env = await makeEnv();
  const db = env.STATE_DB;

  const activeEmail = "bilingual-shopper@example.com";
  const activeToken = await state.unsubscribeToken(SIGNING_SECRET, activeEmail);
  await state.rememberContact(
    db,
    await state.unsubscribeId(SIGNING_SECRET, activeEmail),
    activeEmail
  );
  await state.setEmailPreferences(db, activeEmail, {
    lifecycle: true,
    restock: false,
    market: true,
    birthday: false
  });

  const bouncedEmail = "hard-bounced-shopper@example.com";
  const bouncedToken = await state.unsubscribeToken(SIGNING_SECRET, bouncedEmail);
  await state.rememberContact(
    db,
    await state.unsubscribeId(SIGNING_SECRET, bouncedEmail),
    bouncedEmail
  );
  await state.suppressEmail(db, bouncedEmail, "bounce");

  await withMocks(async () => {
    // --- 1. Browser POST HTML errors on 400, 429, 503, 500 ---
    const badTokenPost = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${"a".repeat(32)}.${"b".repeat(32)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/html,application/xhtml+xml",
          "X-Forwarded-For": freshIp()
        },
        body: "action=save&topics=restock"
      }),
      env,
      noCtx
    );
    eq(badTokenPost.status, 400, "browser POST with invalid token returns 400");
    const badTokenHtml = await badTokenPost.text();
    assertPreferenceHtml(badTokenPost, badTokenHtml, "en", "POST 400 invalid token");
    assert(
      badTokenHtml.includes("hello@yallternativeliving.com"),
      "POST 400 HTML includes support email"
    );

    const missingTokenPost = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/html",
          "X-Forwarded-For": freshIp()
        },
        body: "action=save"
      }),
      env,
      noCtx
    );
    eq(missingTokenPost.status, 400, "browser POST with missing token returns 400");
    const missingTokenHtml = await missingTokenPost.text();
    assertPreferenceHtml(missingTokenPost, missingTokenHtml, "en", "POST 400 missing token");

    // 429 rate limit for browser POST
    const rlIp = "203.0.113.201";
    let rlHtmlRes;
    for (let i = 0; i < 22; i++) {
      rlHtmlRes = await worker.fetch(
        new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(activeToken)}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "text/html",
            "X-Forwarded-For": rlIp
          },
          body: "action=save&topics=lifecycle"
        }),
        env,
        noCtx
      );
    }
    eq(rlHtmlRes.status, 429, "browser POST hitting rate limit returns 429");
    const rlHtml = await rlHtmlRes.text();
    assertPreferenceHtml(rlHtmlRes, rlHtml, "en", "POST 429 rate limit");
    assert(
      rlHtml.includes("hello@yallternativeliving.com"),
      "POST 429 HTML includes support email"
    );
    assert(
      rlHtml.includes(`/api/unsubscribe?t=${encodeURIComponent(activeToken)}`),
      "POST 429 HTML includes safe back link preserving token"
    );

    // 503 missing STATE_DB for browser POST and GET
    const noDbEnv = { ...env, STATE_DB: undefined };
    const noDbPost = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(activeToken)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/html",
          "X-Forwarded-For": freshIp()
        },
        body: "action=save&topics=lifecycle"
      }),
      noDbEnv,
      noCtx
    );
    eq(noDbPost.status, 503, "browser POST with missing STATE_DB returns 503");
    const noDbPostHtml = await noDbPost.text();
    assertPreferenceHtml(noDbPost, noDbPostHtml, "en", "POST 503 missing STATE_DB");
    assert(
      noDbPostHtml.includes("hello@yallternativeliving.com"),
      "POST 503 HTML includes support email"
    );

    const noDbGet = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(activeToken)}`, {
        method: "GET"
      }),
      noDbEnv,
      noCtx
    );
    eq(noDbGet.status, 503, "GET with missing STATE_DB returns 503");
    assertPreferenceHtml(noDbGet, await noDbGet.text(), "en", "GET 503 missing STATE_DB");

    const badGet = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=invalid-token`, { method: "GET" }),
      env,
      noCtx
    );
    eq(badGet.status, 400, "GET with invalid token returns 400");
    assertPreferenceHtml(badGet, await badGet.text(), "en", "GET 400 invalid token");

    // 500 unexpected DB exception on GET and POST (top-level checkout.js catch blocks)
    const brokenDb = {
      prepare() {
        throw new Error("simulated D1 outage");
      }
    };
    const brokenEnv = { ...env, STATE_DB: brokenDb };
    const errGet = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(activeToken)}`, {
        method: "GET"
      }),
      brokenEnv,
      noCtx
    );
    eq(errGet.status, 500, "GET with unexpected DB failure returns 500");
    const errGetHtml = await errGet.text();
    assertPreferenceHtml(errGet, errGetHtml, "en", "GET 500 unexpected error");
    assert(
      errGetHtml.includes("hello@yallternativeliving.com"),
      "GET 500 HTML includes support email"
    );

    const errPost = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(activeToken)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/html",
          "X-Forwarded-For": freshIp()
        },
        body: "action=save&topics=lifecycle"
      }),
      brokenEnv,
      noCtx
    );
    eq(errPost.status, 500, "browser POST with unexpected DB failure returns 500");
    const errPostHtml = await errPost.text();
    assertPreferenceHtml(errPost, errPostHtml, "en", "POST 500 unexpected error");
    assert(
      errPostHtml.includes("hello@yallternativeliving.com"),
      "POST 500 HTML includes support email"
    );

    // JSON POST with unexpected DB failure still returns 500 JSON
    const errJsonPost = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify({ token: activeToken, action: "save", topics: ["lifecycle"] })
      }),
      brokenEnv,
      noCtx
    );
    eq(errJsonPost.status, 500, "JSON POST with unexpected DB failure returns 500");
    assert(
      (errJsonPost.headers.get("Content-Type") || "").includes("application/json"),
      "JSON POST 500 stays application/json"
    );
    const errJsonBody = await errJsonPost.json();
    assert(typeof errJsonBody.error === "string", "JSON POST 500 has error field");

    // --- 2. JSON & RFC 8058 One-Click payloads include bounced & updated flags ---
    const jsonSaveRes = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify({
          token: activeToken,
          action: "save",
          topics: ["lifecycle", "market"]
        })
      }),
      env,
      noCtx
    );
    eq(jsonSaveRes.status, 200, "JSON POST action=save returns 200");
    const jsonSaveBody = await jsonSaveRes.json();
    eq(jsonSaveBody.success, true, "JSON save reports success: true");
    eq(jsonSaveBody.bounced, false, "JSON save reports bounced: false");
    eq(jsonSaveBody.updated, true, "JSON save reports updated: true");

    const oneClickJsonRes = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(activeToken)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Forwarded-For": freshIp()
        },
        body: "List-Unsubscribe=One-Click"
      }),
      env,
      noCtx
    );
    eq(oneClickJsonRes.status, 200, "RFC 8058 One-Click returns 200");
    assert(
      (oneClickJsonRes.headers.get("Content-Type") || "").includes("application/json"),
      "RFC 8058 One-Click returns JSON"
    );
    const oneClickBody = await oneClickJsonRes.json();
    eq(oneClickBody.success, true, "RFC 8058 One-Click reports success: true");
    eq(oneClickBody.bounced, false, "RFC 8058 One-Click reports bounced: false");
    eq(oneClickBody.updated, true, "RFC 8058 One-Click reports updated: true");

    // --- 3. Hard-bounced GET and POST states ---
    const bounceGet = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(bouncedToken)}`, {
        method: "GET"
      }),
      env,
      noCtx
    );
    eq(bounceGet.status, 200, "GET for hard-bounced address returns 200");
    const bounceGetHtml = await bounceGet.text();
    assertPreferenceHtml(bounceGet, bounceGetHtml, "en", "GET bounced");
    assert(!bounceGetHtml.includes('type="checkbox"'), "GET bounced renders no topic checkboxes");
    assert(!/<form\b/i.test(bounceGetHtml), "GET bounced renders no preference form");
    assert(!bounceGetHtml.includes(bouncedEmail), "GET bounced never leaks raw email address");
    assert(
      bounceGetHtml.includes("Email delivery is paused"),
      "GET bounced explains delivery pause"
    );
    assert(
      bounceGetHtml.includes("mailto:hello@yallternativeliving.com"),
      "GET bounced links to hello@yallternativeliving.com"
    );

    const bouncePostSaveHtmlRes = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(bouncedToken)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/html",
          "X-Forwarded-For": freshIp()
        },
        body: "action=save&topics=lifecycle&topics=restock"
      }),
      env,
      noCtx
    );
    eq(bouncePostSaveHtmlRes.status, 200, "browser POST save for hard-bounced address returns 200");
    const bouncePostSaveHtml = await bouncePostSaveHtmlRes.text();
    assertPreferenceHtml(bouncePostSaveHtmlRes, bouncePostSaveHtml, "en", "POST save bounced");
    assert(
      !bouncePostSaveHtml.includes("You're off the list") &&
        !bouncePostSaveHtml.includes("You&#39;re off the list"),
      "POST bounced never displays You're off the list"
    );
    assert(
      bouncePostSaveHtml.includes("Email delivery is paused"),
      "POST bounced explains bounce pause in HTML"
    );
    assert(
      bouncePostSaveHtml.includes("mailto:hello@yallternativeliving.com"),
      "POST bounced HTML links to hello@yallternativeliving.com"
    );

    const bouncePostUnsubHtmlRes = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(bouncedToken)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/html",
          "X-Forwarded-For": freshIp()
        },
        body: "action=unsubscribe_all"
      }),
      env,
      noCtx
    );
    const bouncePostUnsubHtml = await bouncePostUnsubHtmlRes.text();
    assert(
      !bouncePostUnsubHtml.includes("You're off the list") &&
        !bouncePostUnsubHtml.includes("You&#39;re off the list"),
      "POST unsubscribe_all for bounced address never displays You're off the list"
    );
    assert(
      bouncePostUnsubHtml.includes("Email delivery is paused"),
      "POST unsubscribe_all for bounced address explains bounce pause"
    );

    const bouncePostJsonRes = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify({ token: bouncedToken, action: "save", topics: ["lifecycle"] })
      }),
      env,
      noCtx
    );
    eq(bouncePostJsonRes.status, 200, "JSON POST for hard-bounced address returns 200");
    const bouncePostJson = await bouncePostJsonRes.json();
    eq(bouncePostJson.bounced, true, "JSON POST for bounced address returns bounced: true");
    eq(bouncePostJson.updated, false, "JSON POST for bounced address returns updated: false");
    eq(
      await state.suppressionReason(db, bouncedEmail),
      "bounce",
      "hard bounce row remains untouched in D1"
    );

    // --- 4. Bilingual English & Spanish rendering and token-preserving toggle ---
    const esQueryGet = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(activeToken)}&lang=es`, {
        method: "GET"
      }),
      env,
      noCtx
    );
    eq(esQueryGet.status, 200, "GET ?lang=es returns 200");
    const esQueryHtml = await esQueryGet.text();
    assertPreferenceHtml(esQueryGet, esQueryHtml, "es", "GET ?lang=es");
    assert(esQueryHtml.includes("Preferencias de correo"), "Spanish heading rendered");
    assert(
      esQueryHtml.includes("Seguimiento de pedidos y lealtad") &&
        esQueryHtml.includes("Alertas de reposición") &&
        esQueryHtml.includes("Recordatorios de mercados locales") &&
        esQueryHtml.includes("Recompensas del club de cumpleaños"),
      "All four Spanish topic labels rendered"
    );
    assert(
      esQueryHtml.includes("Guardar preferencias") &&
        esQueryHtml.includes("Cancelar suscripción a todos los correos"),
      "Spanish action buttons rendered"
    );
    assert(
      esQueryHtml.includes("Empieza a comprar") && esQueryHtml.includes("Volver al inicio"),
      "Spanish storefront links rendered"
    );
    assert(
      esQueryHtml.includes(`/api/unsubscribe?t=${encodeURIComponent(activeToken)}&amp;lang=en`),
      "Spanish page language toggle points to lang=en and preserves token"
    );

    // Accept-Language: es fallback
    const esHeaderGet = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(activeToken)}`, {
        method: "GET",
        headers: { "Accept-Language": "es-MX,es;q=0.9,en;q=0.5" }
      }),
      env,
      noCtx
    );
    const esHeaderHtml = await esHeaderGet.text();
    assertPreferenceHtml(esHeaderGet, esHeaderHtml, "es", "GET Accept-Language: es");
    assert(esHeaderHtml.includes("Preferencias de correo"), "Accept-Language: es renders Spanish");

    // Explicit ?lang=en overrides Accept-Language: es
    const enOverrideGet = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(activeToken)}&lang=en`, {
        method: "GET",
        headers: { "Accept-Language": "es" }
      }),
      env,
      noCtx
    );
    const enOverrideHtml = await enOverrideGet.text();
    assertPreferenceHtml(enOverrideGet, enOverrideHtml, "en", "GET ?lang=en override");
    assert(enOverrideHtml.includes("Email preferences"), "?lang=en overrides Accept-Language: es");
    assert(
      enOverrideHtml.includes(`/api/unsubscribe?t=${encodeURIComponent(activeToken)}&amp;lang=es`),
      "English page language toggle points to lang=es and preserves token"
    );

    // Spanish POST save confirmation
    const esSavePost = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(activeToken)}&lang=es`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/html",
          "X-Forwarded-For": freshIp()
        },
        body: "action=save&topics=restock"
      }),
      env,
      noCtx
    );
    eq(esSavePost.status, 200, "Spanish POST save returns 200");
    const esSaveHtml = await esSavePost.text();
    assertPreferenceHtml(esSavePost, esSaveHtml, "es", "POST save Spanish");
    assert(esSaveHtml.includes("Preferencias guardadas"), "Spanish saved heading rendered");
    assert(esSaveHtml.includes("Alertas de reposición"), "Spanish saved topic label rendered");

    // Spanish POST unsubscribe_all confirmation
    const esUnsubPost = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(activeToken)}&lang=es`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/html",
          "X-Forwarded-For": freshIp()
        },
        body: "action=unsubscribe_all"
      }),
      env,
      noCtx
    );
    const esUnsubHtml = await esUnsubPost.text();
    assertPreferenceHtml(esUnsubPost, esUnsubHtml, "es", "POST unsubscribe_all Spanish");
    assert(esUnsubHtml.includes("Ya saliste de la lista"), "Spanish unsubscribed heading rendered");

    // Spanish bounce notice
    const esBounceGet = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(bouncedToken)}&lang=es`, {
        method: "GET"
      }),
      env,
      noCtx
    );
    const esBounceHtml = await esBounceGet.text();
    assertPreferenceHtml(esBounceGet, esBounceHtml, "es", "GET bounced Spanish");
    assert(
      esBounceHtml.includes("El envío de correos está en pausa"),
      "Spanish bounce heading rendered"
    );

    // Spanish error page (400 invalid token) and 500 via Accept-Language: es
    const esBadPost = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=bad&lang=es`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/html",
          "X-Forwarded-For": freshIp()
        },
        body: "action=save"
      }),
      env,
      noCtx
    );
    eq(esBadPost.status, 400, "Spanish POST invalid token returns 400");
    const esBadHtml = await esBadPost.text();
    assertPreferenceHtml(esBadPost, esBadHtml, "es", "POST 400 Spanish");
    assert(esBadHtml.includes("Este enlace no es válido"), "Spanish 400 heading rendered");

    const esErrPost = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(activeToken)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/html",
          "Accept-Language": "es",
          "X-Forwarded-For": freshIp()
        },
        body: "action=save&topics=restock"
      }),
      brokenEnv,
      noCtx
    );
    eq(esErrPost.status, 500, "Spanish POST 500 returns 500");
    const esErrHtml = await esErrPost.text();
    assertPreferenceHtml(esErrPost, esErrHtml, "es", "POST 500 Spanish");
    assert(esErrHtml.includes("Algo salió mal"), "Spanish 500 heading rendered");
  });

  // --- 5. Isolate cache + fallback when email-preference-copy.json fails ---
  const { resetPreferenceCopyCache } = await import("../workers/state/site-data.js");
  resetPreferenceCopyCache();
  await withMocks(async (calls) => {
    const firstRes = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(activeToken)}`, {
        method: "GET"
      }),
      env,
      noCtx
    );
    eq(firstRes.status, 200, "GET /api/unsubscribe succeeds on cold preference-copy cache");
    const secondRes = await worker.fetch(
      new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(activeToken)}&lang=es`, {
        method: "GET"
      }),
      env,
      noCtx
    );
    eq(secondRes.status, 200, "second GET /api/unsubscribe succeeds from isolate cache");
    eq(
      calls.preferenceCopy,
      1,
      "loadPreferenceCopy caches email-preference-copy.json in isolate memory"
    );
  });

  resetPreferenceCopyCache();
  await withMocks(
    async () => {
      const fbGet = await worker.fetch(
        new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(activeToken)}`, {
          method: "GET"
        }),
        env,
        noCtx
      );
      eq(fbGet.status, 200, "GET /api/unsubscribe degrades cleanly when copy JSON returns 503");
      const fbGetHtml = await fbGet.text();
      assertPreferenceHtml(fbGet, fbGetHtml, "en", "GET 503 copy fallback");
      assert(
        fbGetHtml.includes("Email preferences") &&
          fbGetHtml.includes('name="topics" value="lifecycle"') &&
          fbGetHtml.includes('name="topics" value="restock"') &&
          fbGetHtml.includes('name="topics" value="market"') &&
          fbGetHtml.includes('name="topics" value="birthday"') &&
          fbGetHtml.includes('name="action" value="save"') &&
          fbGetHtml.includes('name="action" value="unsubscribe_all"'),
        "fallback preference form renders all 4 topic checkboxes and both submit actions"
      );

      const fbSave = await worker.fetch(
        new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(activeToken)}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "text/html",
            "X-Forwarded-For": freshIp()
          },
          body: "action=save&topics=restock"
        }),
        env,
        noCtx
      );
      eq(fbSave.status, 200, "POST /api/unsubscribe HTML succeeds under fallback copy");
      const fbSaveHtml = await fbSave.text();
      assert(
        fbSaveHtml.includes("Preferences saved") && fbSaveHtml.includes("Back-in-stock alerts"),
        "fallback POST save renders confirmation and saved topic label"
      );

      const fbErr = await worker.fetch(
        new Request(`${SITE}/api/unsubscribe?t=invalid-token`, { method: "GET" }),
        env,
        noCtx
      );
      eq(fbErr.status, 400, "GET 400 error page degrades cleanly under fallback copy");
      const fbErrHtml = await fbErr.text();
      assert(
        fbErrHtml.includes("hello@yallternativeliving.com"),
        "fallback 400 error page includes support email"
      );
    },
    { preferenceCopyFails: true }
  );

  resetPreferenceCopyCache();
  await withMocks(
    async () => {
      const fbThrow = await worker.fetch(
        new Request(`${SITE}/api/unsubscribe?t=${encodeURIComponent(activeToken)}&lang=es`, {
          method: "GET"
        }),
        env
      );
      eq(
        fbThrow.status,
        200,
        "GET /api/unsubscribe degrades cleanly when copy JSON fetch throws and ctx is omitted"
      );
      const fbThrowHtml = await fbThrow.text();
      assert(
        fbThrowHtml.includes("Email preferences") &&
          fbThrowHtml.includes('name="topics" value="lifecycle"'),
        "thrown fetch falls back to compact English dictionary without throwing"
      );
    },
    { preferenceCopyThrows: true }
  );
  resetPreferenceCopyCache();
}

async function testItemizedRecoveryAndFollowup() {
  console.log("\n17. Itemized cart recovery & 24-hour follow-up");
  const mod = await import("../workers/routes/retention-emails.js");
  const state = await import("../workers/state/retention.js");
  const worker = (await import("../workers/checkout.js")).default;

  // 1) parseRecoveryCartItems: products, variants + priceDelta, bundles, custom-box, unknown IDs
  const productIndex = new Map([
    [
      "frankincense-salve",
      {
        id: "frankincense-salve",
        name: "Frankincense Salve",
        price: 22,
        variants: {
          options: [
            { label: "1oz", priceDelta: -6 },
            { label: "2oz", priceDelta: 0 }
          ]
        }
      }
    ],
    ["lavender-soak", { id: "lavender-soak", name: "Lavender Soak", price: 18, variants: null }],
    [
      "winter-set",
      {
        id: "winter-set",
        name: "Winter Apothecary Set",
        price: 36,
        variants: null,
        productIds: ["frankincense-salve", "lavender-soak"]
      }
    ]
  ]);
  const parsed = mod.parseRecoveryCartItems(
    "frankincense-salve:2:1oz,lavender-soak:1,unknown-item:3:XL",
    productIndex
  );
  eq(parsed.length, 2, "unrecognized product IDs are skipped without throwing");
  eq(parsed[0].name, "Frankincense Salve", "resolves product name");
  eq(parsed[0].variant, "1oz", "resolves selected variant");
  eq(parsed[0].qty, 2, "resolves quantity");
  eq(parsed[0].unitPrice, 16, "applies variant priceDelta to unit price");
  eq(parsed[1].name, "Lavender Soak", "resolves second product name");
  eq(parsed[1].variant, "", "product without variant has empty variant string");
  eq(parsed[1].qty, 1, "resolves single quantity");
  eq(parsed[1].unitPrice, 18, "resolves base unit price");

  const parsedBundle = mod.parseRecoveryCartItems(
    "winter-set:1:~frankincense-salve=1oz,custom-box:1:~frankincense-salve=2oz|lavender-soak=",
    productIndex
  );
  eq(parsedBundle.length, 2, "parses bundle choices and custom-box tokens");
  eq(parsedBundle[0].unitPrice, 30, "bundle unit price reflects member option delta");
  assert(
    parsedBundle[0].variant.includes("Frankincense Salve: 1oz"),
    "bundle variant summarizes chosen member options"
  );
  eq(parsedBundle[1].name, "Build-Your-Own Box", "custom-box resolves display name");

  eq(
    mod.parseRecoveryCartItems("nonexistent-sku:2", productIndex).length,
    0,
    "cart with only unrecognized product IDs yields empty list for clean generic fallback"
  );
  eq(
    mod.parseRecoveryCartItems("", productIndex).length,
    0,
    "empty recovery_cart yields empty list"
  );

  // 2) Template rendering: step 1 & step 2 itemized + generic fallback + brand voice
  const step1 = mod.recoveryEmail("https://checkout.stripe.com/c/pay/recover_itemized", "", {
    items: parsed
  });
  assert(
    step1.html.includes("Frankincense Salve (1oz)") &&
      step1.html.includes("&times; 2") &&
      step1.html.includes("$16.00") &&
      step1.html.includes("Lavender Soak") &&
      step1.html.includes("$18.00"),
    "step 1 HTML renders product names, variants, quantities, and unit prices"
  );
  assert(
    step1.text.includes("- Frankincense Salve (1oz) x 2 — $16.00") &&
      step1.text.includes("- Lavender Soak x 1 — $18.00"),
    "step 1 plain text renders product names, variants, quantities, and unit prices"
  );

  const step2 = mod.recoveryEmail(
    `${SITE}/shop.html?cart=frankincense-salve%3A2%3A1oz&recovery=1`,
    "",
    {
      items: parsed,
      followup: true
    }
  );
  assert(step2.subject !== step1.subject, "step 2 uses a distinct subject from step 1");
  assert(
    step2.html.includes("Still thinking it over?") &&
      step2.html.includes("Frankincense Salve (1oz)") &&
      step2.html.includes("$16.00") &&
      step2.text.includes("- Frankincense Salve (1oz) x 2 — $16.00"),
    "step 2 renders distinct heading and itemized list in both HTML and plain text"
  );
  assert(
    !/\b(I|my|me)\b/.test(step2.text) &&
      !/\b(hurry|almost gone|last chance|act now|selling fast)\b/i.test(step2.text),
    "step 2 follows neutral shop brand voice with no first-person maker voice or fake urgency"
  );

  const genericFallback = mod.recoveryEmail("https://checkout.stripe.com/c/pay/recover_generic");
  assert(
    !genericFallback.html.includes("<ul") &&
      genericFallback.html.includes("You left something in your cart"),
    "empty items fall back cleanly to generic recovery copy without an empty list"
  );

  // 3) Webhook scheduling: enqueues both +45m and +24h rows; redelivery is a no-op
  const env = await makeEnv();
  const db = env.STATE_DB;
  const t0 = Date.now();
  const expiredHosted = {
    id: "evt_exp_itemized_hosted",
    type: "checkout.session.expired",
    data: {
      object: {
        id: "cs_exp_hosted_items",
        customer_details: { email: "mobile-buyer@example.com" },
        consent: { promotions: "opt_in" },
        after_expiration: { recovery: { url: "https://checkout.stripe.com/c/pay/recover_hosted" } },
        metadata: { recovery_cart: "sleep-salve:2,tank-top:1:M" }
      }
    }
  };
  await withMocks(async () => {
    const res = await worker.fetch(webhookRequest(expiredHosted), env, noCtx);
    eq(res.status, 200, "hosted expired session webhook accepted");
  });
  const row1 = await db
    .prepare("SELECT id, kind, status, send_after, payload FROM email_queue WHERE id = ?")
    .bind("recovery:cs_exp_hosted_items")
    .first();
  const row2 = await db
    .prepare("SELECT id, kind, status, send_after, payload FROM email_queue WHERE id = ?")
    .bind("recovery-followup:cs_exp_hosted_items")
    .first();
  assert(row1 !== null && row2 !== null, "enqueues both step 1 and step 2 recovery rows");
  eq(row1.kind, "recovery", "step 1 has kind recovery");
  eq(row2.kind, "recovery-followup", "step 2 has kind recovery-followup");
  eq(
    row2.send_after - row1.send_after,
    mod.RECOVERY_FOLLOWUP_DELAY_MS - mod.RECOVERY_DELAY_MS,
    "step 2 is scheduled 24h after expiry while step 1 is scheduled 45m after expiry"
  );
  // Direct redelivery of scheduleRecoveryEmail is idempotent
  const redelivery = await mod.scheduleRecoveryEmail(
    db,
    expiredHosted.data.object,
    t0 + 1000,
    SITE
  );
  eq(redelivery.queued, false, "redelivered webhook does not duplicate queued rows");
  eq(redelivery.reason, "already_queued", "redelivery reports already_queued");

  // 4) Drain step 1 at +45m and step 2 at +24h for hosted session (verifies itemized + headers + no email PII)
  const after45m = row1.send_after + 1000;
  await withMocks(async (calls) => {
    const res = await mod.drainEmailQueue(env, noCtx, after45m, 50);
    eq(res.sent, 1, "at +45m only step 1 is due and sent");
    eq(calls.resend.length, 1, "Resend receives step 1");
    const mail = calls.resend[0].message;
    assert(
      mail.html.includes("Sleep Salve") &&
        mail.html.includes("$18.00") &&
        mail.html.includes("Y&#39;all Tank Top (M)") &&
        mail.html.includes("$28.00"),
      "step 1 hosted recovery email includes itemized catalog names, variants, quantities, and unit prices"
    );
    assert(
      mail.text.includes("Sleep Salve x 2 — $18.00") &&
        mail.text.includes("Y'all Tank Top (M) x 1 — $28.00"),
      "step 1 hosted recovery plain text includes itemized items"
    );
    assert(
      Boolean(mail.headers && mail.headers["List-Unsubscribe"]) &&
        mail.headers["List-Unsubscribe-Post"] === "List-Unsubscribe=One-Click",
      "step 1 includes RFC 8058 one-click unsubscribe headers"
    );
    assert(
      !mail.html.includes("mobile-buyer@example.com") &&
        !mail.text.includes("mobile-buyer@example.com"),
      "step 1 includes no email PII in links or body"
    );
  });

  const after24h = row2.send_after + 1000;
  await withMocks(async (calls) => {
    const res = await mod.drainEmailQueue(env, noCtx, after24h, 50);
    eq(res.sent, 1, "at +24h step 2 is due and sent");
    eq(calls.resend.length, 1, "Resend receives step 2");
    const mail = calls.resend[0].message;
    eq(
      mail.subject,
      "Still thinking it over? Your cart is waiting",
      "step 2 sends follow-up subject"
    );
    assert(
      mail.html.includes("Sleep Salve") && mail.text.includes("Y'all Tank Top (M) x 1 — $28.00"),
      "step 2 includes itemized cart list in HTML and plain text"
    );
    assert(
      Boolean(mail.headers && mail.headers["List-Unsubscribe"]) &&
        mail.headers["List-Unsubscribe-Post"] === "List-Unsubscribe=One-Click",
      "step 2 includes RFC 8058 one-click unsubscribe headers"
    );
  });

  // 5) Storefront recovery session without metadata.recovery_cart vs with recovery_cart
  const envStorefront = await makeEnv();
  const sfNow = Date.now();
  await mod.scheduleRecoveryEmail(
    envStorefront.STATE_DB,
    {
      id: "cs_sf_items",
      customer_details: { email: "storefront-buyer@example.com" },
      consent: { promotions: "opt_in" },
      metadata: { recovery_cart: "sleep-salve:2,tank-top:1:L" }
    },
    sfNow,
    SITE
  );
  await mod.scheduleRecoveryEmail(
    envStorefront.STATE_DB,
    {
      id: "cs_no_cart_meta",
      customer_details: { email: "nocart@example.com" },
      consent: { promotions: "opt_in" },
      after_expiration: { recovery: { url: "https://checkout.stripe.com/c/pay/recover_plain" } },
      metadata: {}
    },
    sfNow,
    SITE
  );
  await withMocks(async (calls) => {
    const res = await mod.drainEmailQueue(
      envStorefront,
      noCtx,
      sfNow + mod.RECOVERY_DELAY_MS + 1000,
      50
    );
    eq(res.sent, 2, "both storefront-itemized and metadata-less hosted recovery emails send");
    const sfCall = calls.resend.find((m) => m.message.to === "storefront-buyer@example.com");
    const plainCall = calls.resend.find((m) => m.message.to === "nocart@example.com");
    const sfMail = sfCall && sfCall.message;
    const plainMail = plainCall && plainCall.message;
    assert(
      sfMail &&
        sfMail.html.includes("Sleep Salve") &&
        sfMail.html.includes("Y&#39;all Tank Top (L)") &&
        sfMail.html.includes("$28.00") &&
        sfMail.text.includes("recovery=1"),
      "storefront recovery email renders itemized list and storefront recovery link"
    );
    assert(
      plainMail && !plainMail.html.includes("<ul") && plainMail.html.includes("recover_plain"),
      "session without metadata.recovery_cart renders generic copy without skipping valid link"
    );
  });

  // 6) Order suppression: completed order AFTER expiry skips step 1 & step 2; prior order does NOT
  const envOrder = await makeEnv();
  const oNow = Date.now();
  // Returning buyer who ordered BEFORE abandoning a new cart -> should NOT be suppressed
  await state.recordOrder(
    envOrder.STATE_DB,
    { orderId: "cs_prior_order", email: "returning@example.com", productIds: ["sleep-salve"] },
    oNow - 86400000
  );
  await mod.scheduleRecoveryEmail(
    envOrder.STATE_DB,
    {
      id: "cs_returning_abandoned",
      customer_details: { email: "returning@example.com" },
      consent: { promotions: "opt_in" },
      after_expiration: { recovery: { url: "https://checkout.stripe.com/c/pay/recover_ret" } },
      metadata: { recovery_cart: "sleep-salve:1" }
    },
    oNow,
    SITE
  );
  // Buyer who completes order AFTER session expiry -> BOTH step 1 and step 2 skipped
  await mod.scheduleRecoveryEmail(
    envOrder.STATE_DB,
    {
      id: "cs_bought_later",
      customer_details: { email: "bought-it@example.com" },
      consent: { promotions: "opt_in" },
      after_expiration: { recovery: { url: "https://checkout.stripe.com/c/pay/recover_bought" } },
      metadata: { recovery_cart: "sleep-salve:1" }
    },
    oNow,
    SITE
  );
  await state.recordOrder(
    envOrder.STATE_DB,
    { orderId: "cs_completed_after", email: "bought-it@example.com", productIds: ["sleep-salve"] },
    oNow + 10 * 60 * 1000
  );
  await withMocks(async (calls) => {
    const res = await mod.drainEmailQueue(
      envOrder,
      noCtx,
      oNow + mod.RECOVERY_FOLLOWUP_DELAY_MS + 1000,
      50
    );
    eq(res.sent, 2, "returning buyer with only prior order still receives step 1 and step 2");
    eq(res.skipped, 2, "buyer who completed an order after expiry has both steps skipped");
    assert(
      calls.resend.every((m) => m.message.to === "returning@example.com"),
      "zero recovery emails sent to buyer who completed order after expiry"
    );
  });
  const boughtStep1 = await state.getQueuedEmail(envOrder.STATE_DB, "recovery:cs_bought_later");
  const boughtStep2 = await state.getQueuedEmail(
    envOrder.STATE_DB,
    "recovery-followup:cs_bought_later"
  );
  eq(boughtStep1.status, "skipped", "step 1 marked skipped after completed order");
  eq(boughtStep2.status, "skipped", "step 2 marked skipped after completed order");

  // 7) Topic opt-out between step 1 and step 2 + global bounce suppression
  const envOptOut = await makeEnv();
  const uNow = Date.now();
  await mod.scheduleRecoveryEmail(
    envOptOut.STATE_DB,
    {
      id: "cs_optout_midway",
      customer_details: { email: "optout-midway@example.com" },
      consent: { promotions: "opt_in" },
      after_expiration: { recovery: { url: "https://checkout.stripe.com/c/pay/recover_mid" } },
      metadata: { recovery_cart: "sleep-salve:1" }
    },
    uNow,
    SITE
  );
  await mod.scheduleRecoveryEmail(
    envOptOut.STATE_DB,
    {
      id: "cs_bounced_user",
      customer_details: { email: "bounced-rec@example.com" },
      consent: { promotions: "opt_in" },
      after_expiration: { recovery: { url: "https://checkout.stripe.com/c/pay/recover_bnc" } },
      metadata: { recovery_cart: "sleep-salve:1" }
    },
    uNow,
    SITE
  );
  await state.suppressEmail(envOptOut.STATE_DB, "bounced-rec@example.com", "bounce", uNow);

  await withMocks(async (calls) => {
    const step1Drain = await mod.drainEmailQueue(
      envOptOut,
      noCtx,
      uNow + mod.RECOVERY_DELAY_MS + 1000,
      50
    );
    eq(step1Drain.sent, 1, "non-suppressed shopper receives step 1");
    eq(step1Drain.skipped, 1, "bounced shopper has step 1 skipped");
    eq(
      calls.resend[0].message.to,
      "optout-midway@example.com",
      "step 1 goes only to opted-in shopper"
    );
  });

  // Shopper opts out of lifecycle topic (keeping other topics on) before step 2
  await state.setEmailPreferences(
    envOptOut.STATE_DB,
    "optout-midway@example.com",
    { lifecycle: false, restock: true, market: true, birthday: true },
    uNow + mod.RECOVERY_DELAY_MS + 5000
  );
  await withMocks(async (calls) => {
    const step2Drain = await mod.drainEmailQueue(
      envOptOut,
      noCtx,
      uNow + mod.RECOVERY_FOLLOWUP_DELAY_MS + 1000,
      50
    );
    eq(step2Drain.sent, 0, "lifecycle topic opt-out and bounce both block step 2");
    eq(step2Drain.skipped, 2, "both step 2 rows are marked skipped");
    eq(calls.resend.length, 0, "zero follow-up emails sent after opt-out/bounce");
  });
}

async function testBatch57PerfOptimizations() {
  console.log("\n16. Batch 57: birthday daily gate, batched suppression, and ship-notice batching");
  const retention = await import("../workers/state/retention.js");
  const emails = await import("../workers/routes/retention-emails.js");
  const ship = await import("../workers/routes/ship-notice.js");
  const orderEmails = await import("../workers/state/order-emails.js");
  const ordersState = await import("../workers/state/orders.js");
  const jobState = await import("../workers/state/job-state.js");

  // 16a: suppressedEmails matches isSuppressed across bounce, manual, topic opt-out, Gmail alias, invalid
  {
    const env = await makeEnv({ STRIPE_BIRTHDAY_COUPON_ID: "coupon_bday_57" });
    const db = env.STATE_DB;
    const now = Date.UTC(2026, 5, 14, 14, 0, 0);
    await retention.suppressEmail(db, "bounce57@example.com", "bounce", now);
    await retention.suppressEmail(db, "manual57@example.com", "manual", now);
    await retention.suppressEmail(db, "alice.smith+promo@gmail.com", "unsubscribe", now);
    await retention.setEmailPreferences(
      db,
      "topic57@example.com",
      { lifecycle: true, restock: true, market: true, birthday: false },
      now
    );

    const candidates = [
      "bounce57@example.com",
      "manual57@example.com",
      "alicesmith@gmail.com",
      "topic57@example.com",
      "ok57@example.com",
      "not-an-email"
    ];
    const batched = await retention.suppressedEmails(db, candidates, "birthday");
    for (const addr of candidates) {
      const expected = await retention.isSuppressed(db, addr, "birthday");
      const key = expected && addr === "not-an-email" ? addr : addr.toLowerCase();
      eq(batched.has(key), expected, `suppressedEmails parity for ${addr}`);
    }

    // 16b: runBirthdayClub daily gate — clean run writes marker; next tick does only 1 job_state read
    const dayStr = jobState.nyClock(now).day;
    const monthDay = dayStr.slice(5); // MM-DD
    await retention.saveBirthday(db, { email: "ok57@example.com", monthDay }, now);
    await retention.saveBirthday(db, { email: "bounce57@example.com", monthDay }, now);

    const first = await withMocks(async () => emails.runBirthdayClub(env, noCtx, now));
    eq(first.minted, 1, "birthday first run mints 1 code for unsuppressed member");
    eq(await jobState.getJobState(db, "birthday-club"), dayStr, "birthday marker set on clean run");

    let queries = 0;
    const countingDb = {
      prepare(sql) {
        queries++;
        return db.prepare(sql);
      }
    };
    const secondEnv = { ...env, STATE_DB: countingDb };
    const second = await withMocks(async () =>
      emails.runBirthdayClub(secondEnv, noCtx, now + 3600000)
    );
    eq(second.matched, 0, "second hourly tick skips birthday query");
    eq(queries, 1, "second hourly tick performs only 1 job_state read");

    // 16c: missing coupon config leaves marker unset
    const db2 = (await makeEnv()).STATE_DB;
    await retention.saveBirthday(db2, { email: "retry57@example.com", monthDay }, now);
    const noCouponEnv = { ...(await makeEnv()), STATE_DB: db2, STRIPE_BIRTHDAY_COUPON_ID: "" };
    await withMocks(async () => emails.runBirthdayClub(noCouponEnv, noCtx, now));
    eq(
      await jobState.getJobState(db2, "birthday-club"),
      null,
      "missing birthdayCouponId leaves job_state marker unset"
    );

    // 16d: Stripe failure leaves marker unset for next-hour retry
    const db3 = (await makeEnv()).STATE_DB;
    await retention.saveBirthday(db3, { email: "fail57@example.com", monthDay }, now);
    const failEnv = {
      ...(await makeEnv({ STRIPE_BIRTHDAY_COUPON_ID: "coupon_bday_fail" })),
      STATE_DB: db3
    };
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("/promotion_codes")) {
        return new Response(JSON.stringify({ error: { message: "boom" } }), { status: 500 });
      }
      return origFetch(url, init);
    };
    try {
      await emails.runBirthdayClub(failEnv, noCtx, now);
    } finally {
      globalThis.fetch = origFetch;
    }
    eq(
      await jobState.getJobState(db3, "birthday-club"),
      null,
      "Stripe refusal leaves birthday-club marker unset"
    );
  }

  // 16e: runShipNoticeSweep batches D1 pre-reads for 25 already-sent shipped intents
  // while still merging an updated tracking URL
  {
    const env = await makeEnv({ STRIPE_SECRET_KEY: "sk_test_ship57" });
    const rawDb = env.STATE_DB;
    const now = Date.now();
    const intents = [];
    for (let i = 1; i <= 25; i++) {
      const pi = `pi_batch57_${i}`;
      await ordersState.recordOrderRow(rawDb, {
        sessionId: `cs_batch57_${i}`,
        email: `ship57-${i}@example.com`,
        paymentIntent: pi,
        created: Math.floor(now / 1000) - 3600,
        amountTotal: 2500,
        currency: "usd",
        status: "shipped",
        lineItems: [{ name: "Salve", qty: 1, unitAmount: 2500 }],
        trackingUrl: `https://tools.usps.com/track/${i}`,
        shippedAt: "2026-12-20"
      });
      await orderEmails.recordOrderEmail(rawDb, orderEmails.SHIP_NOTICE, pi, now);
      intents.push({
        id: pi,
        metadata: {
          fulfillment_status: "shipped",
          tracking_url:
            i === 1
              ? "https://tools.usps.com/track/updated-1"
              : `https://tools.usps.com/track/${i}`,
          shipped_at: "2026-12-20"
        }
      });
    }

    let dbQueries = 0;
    const countedDb = {
      prepare(sql) {
        dbQueries++;
        return rawDb.prepare(sql);
      }
    };
    const sweepEnv = { ...env, STATE_DB: countedDb };
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (String(url).includes("/payment_intents?")) {
        return new Response(JSON.stringify({ data: intents, has_more: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      throw new Error(`Unexpected fetch in ship-notice batch test: ${url}`);
    };
    try {
      const res = await ship.runShipNoticeSweep(sweepEnv, noCtx, now);
      eq(res.shipped, 25, "sweep sees 25 shipped intents");
      eq(res.sent, 0, "sweep sends 0 duplicate ship notices");
      eq(res.skipped, 25, "sweep skips all 25 already-sent notices");
      assert(
        dbQueries <= 4,
        `sweep uses bounded batched D1 queries (got ${dbQueries}, expected <= 4)`
      );
      const updated = await ordersState.findOrderByPaymentIntent(rawDb, "pi_batch57_1");
      eq(
        updated && updated.tracking_url,
        "https://tools.usps.com/track/updated-1",
        "sweep still updates orders.tracking_url when changed after send"
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  }
}

async function testWinbackFlow() {
  console.log("\n17. 75-day lapsed-buyer winback flow");
  const state = await import("../workers/state/retention.js");
  const subs = await import("../workers/state/subscriptions.js");
  const emails = await import("../workers/routes/retention-emails.js");
  const winback = await import("../workers/routes/winback.js");
  const { default: worker } = await import("../workers/checkout.js");

  const DAY = 86400000;
  const noCtx = { waitUntil() {} };

  // --- 17a: constants, topic mapping, kill switch, and template guardrails ---
  assert(state.EMAIL_KINDS.includes("winback"), "EMAIL_KINDS includes winback");
  eq(state.EMAIL_KIND_TOPICS.winback, "lifecycle", "winback maps to lifecycle topic");
  eq(state.topicForEmailKind("winback"), "lifecycle", "topicForEmailKind('winback') is lifecycle");
  eq(winback.winbackEnabled({}), false, "absent enableWinbackEmails fails closed (off)");
  eq(winback.winbackEnabled(null), false, "null site settings fail closed (off)");
  eq(winback.winbackEnabled({ enableWinbackEmails: true }), true, "true means on");
  eq(winback.winbackEnabled({ enableWinbackEmails: false }), false, "false means off");

  eq(winback.winbackDiscountLabel({ percent_off: 15 }), "15% off", "percent coupon label");
  eq(
    winback.winbackDiscountLabel({ amount_off: 500, currency: "usd" }),
    "$5 off",
    "amount coupon label"
  );
  eq(winback.winbackDiscountLabel({}), "", "coupon with no discount yields no label");

  const rendered = winback.winbackEmail("BACK-10", SITE, undefined, "15% off");
  assert(rendered.subject.includes("15% off"), "winback subject states the discount");
  assert(rendered.html.includes("15% off"), "winback HTML states the discount");
  assert(rendered.text.includes("15% off"), "winback text states the discount");
  assert(
    !/\b(we|we're|we've|us|our|ours)\b/i.test(
      `${rendered.subject}\n${rendered.text}\n${rendered.html.replace(/<[^>]+>/g, " ")}`
    ),
    "winback copy uses shop voice with zero we/us/our"
  );
  assert(!/little something/i.test(rendered.subject), "winback subject is no longer vague");
  assert(rendered.html.includes("BACK-10"), "winback HTML includes promo code");
  assert(rendered.text.includes("BACK-10"), "winback text includes promo code");
  assert(
    rendered.html.includes(`${SITE}/shop.html?promo=BACK-10`),
    "winback HTML links to /shop.html?promo=<code>"
  );
  assert(
    rendered.text.includes(`${SITE}/shop.html?promo=BACK-10`),
    "winback text links to /shop.html?promo=<code>"
  );
  const combinedCopy = `${rendered.subject}\n${rendered.html}\n${rendered.text}`;
  assert(
    !/\b(review|reviews|rating|ratings|rate us|stars?|feedback)\b/i.test(combinedCopy),
    "FTC 16 CFR 465: winback copy contains zero review/rating/star prompts"
  );
  assert(
    !/\/reviews|review-form|#reviews/i.test(combinedCopy),
    "FTC 16 CFR 465: winback copy contains zero review links"
  );
  assert(
    !/\b(I|I'm|I've|me|my|mine)\b/.test(`${rendered.subject}\n${rendered.text}`),
    "winback copy uses neutral shop/plural voice with zero solo first-person bio pronouns"
  );

  // --- 17b: eligibility, exclusions, Stripe promo params, and coupon fallback ---
  const morning = Date.UTC(2026, 8, 15, 14, 0, 0); // 10:00 AM EDT
  const tooEarly = Date.UTC(2026, 8, 15, 11, 0, 0); // 7:00 AM EDT
  const env = await makeEnv({
    STRIPE_WINBACK_COUPON_ID: "coupon_winback_15",
    ALERT_NOTIFY_EMAIL: "owner@example.net"
  });
  const db = env.STATE_DB;

  // Shop-owned addresses (alert recipient + the shop's own domain) are never
  // sent a winback, even with a qualifying 75+ day old test order.
  await state.recordOrder(
    db,
    { orderId: "cs_wb_owner", email: "owner@example.net" },
    morning - 90 * DAY
  );
  await state.recordOrder(
    db,
    { orderId: "cs_wb_shop", email: "hello@yallternativeliving.com" },
    morning - 90 * DAY
  );

  await state.recordOrder(
    db,
    { orderId: "cs_wb_eligible", email: "lapsed@example.com" },
    morning - 75 * DAY
  );
  await state.recordOrder(
    db,
    { orderId: "cs_wb_recent", email: "recent@example.com" },
    morning - 74 * DAY
  );
  await state.recordOrder(
    db,
    { orderId: "cs_wb_cold", email: "cold@example.com" },
    morning - 366 * DAY
  );
  await state.recordOrder(
    db,
    { orderId: "cs_wb_reordered_old", email: "repeat@example.com" },
    morning - 120 * DAY
  );
  await state.recordOrder(
    db,
    { orderId: "cs_wb_reordered_new", email: "repeat@example.com" },
    morning - 20 * DAY
  );
  await state.recordOrder(
    db,
    { orderId: "cs_wb_sub_active", email: "sub-active@example.com" },
    morning - 90 * DAY
  );
  await state.recordOrder(
    db,
    { orderId: "cs_wb_sub_trial", email: "sub-trial@example.com" },
    morning - 90 * DAY
  );
  await state.recordOrder(
    db,
    { orderId: "cs_wb_sub_pastdue", email: "sub-pastdue@example.com" },
    morning - 90 * DAY
  );
  await state.recordOrder(
    db,
    { orderId: "cs_wb_sub_canceled", email: "sub-canceled@example.com" },
    morning - 90 * DAY
  );
  await state.recordOrder(
    db,
    { orderId: "cs_wb_suppressed", email: "suppressed@example.com" },
    morning - 85 * DAY
  );
  await state.recordOrder(
    db,
    { orderId: "cs_wb_topic_out", email: "topic-out@example.com" },
    morning - 85 * DAY
  );

  await subs.upsertSubscription(db, {
    subscriptionId: "sub_1",
    customerId: "cus_1",
    emailHash: await state.hashEmail("sub-active@example.com"),
    status: "active"
  });
  await subs.upsertSubscription(db, {
    subscriptionId: "sub_2",
    customerId: "cus_2",
    emailHash: await state.hashEmail("sub-trial@example.com"),
    status: "trialing"
  });
  await subs.upsertSubscription(db, {
    subscriptionId: "sub_3",
    customerId: "cus_3",
    emailHash: await state.hashEmail("sub-pastdue@example.com"),
    status: "past_due"
  });
  await subs.upsertSubscription(db, {
    subscriptionId: "sub_4",
    customerId: "cus_4",
    emailHash: await state.hashEmail("sub-canceled@example.com"),
    status: "canceled"
  });

  await state.suppressEmail(db, "suppressed@example.com", "unsubscribe", morning - 10 * DAY);
  await state.setEmailPreferences(
    db,
    "topic-out@example.com",
    { lifecycle: false, restock: true, market: true, birthday: true },
    morning - 10 * DAY
  );

  // Before 9 AM NY: no-op
  const earlyRes = await withMocks(async (calls) => {
    const res = await winback.runWinback(env, noCtx, tooEarly);
    eq(calls.promoBodies.length, 0, "winback mints nothing before 9 AM NY");
    return res;
  });
  eq(earlyRes.queued, 0, "winback queues nothing before 9 AM NY");

  // A coupon Stripe will not describe: nothing is minted (no vague emails)
  const noLabelRes = await withMocks(
    async (calls) => {
      const res = await winback.runWinback(env, noCtx, morning);
      eq(calls.promoBodies.length, 0, "coupon without percent/amount off mints nothing");
      return res;
    },
    { coupon: {} }
  );
  eq(noLabelRes.queued, 0, "coupon without percent/amount off queues nothing");

  // Kill switch off at enqueue time: no-op
  const disabledRes = await withMocks(
    async (calls) => {
      const res = await winback.runWinback(env, noCtx, morning);
      eq(calls.promoBodies.length, 0, "enableWinbackEmails=false mints nothing");
      return res;
    },
    { content: { site: { enableWinbackEmails: false } } }
  );
  eq(disabledRes.queued, 0, "enableWinbackEmails=false queues nothing");

  // Eligible sweep at 10 AM NY: only lapsed@example.com and sub-canceled@example.com
  const lapsedHash = await state.hashEmail("lapsed@example.com");
  const canceledHash = await state.hashEmail("sub-canceled@example.com");
  const sweepRes = await withMocks(async (calls) => {
    const res = await winback.runWinback(env, noCtx, morning);
    eq(calls.promoBodies.length, 2, "only the 2 eligible lapsed buyers get Stripe promo codes");
    const ownerHash = await state.hashEmail("owner@example.net");
    const shopHash = await state.hashEmail("hello@yallternativeliving.com");
    assert(
      !calls.promoBodies.some((c) =>
        [ownerHash, shopHash].includes(c.params.get("metadata[email_hash]"))
      ),
      "shop-owned addresses (alert recipient and shop domain) get no winback code"
    );
    const lapsedCall = calls.promoBodies.find(
      (c) => c.headers["Idempotency-Key"] === `winback-${lapsedHash}-cs_wb_eligible`
    );
    assert(Boolean(lapsedCall), "Stripe idempotency key uses winback-<emailHash>-<lastOrderId>");
    const p = lapsedCall.params;
    eq(p.get("promotion[coupon]"), "coupon_winback_15", "uses STRIPE_WINBACK_COUPON_ID when set");
    eq(p.get("max_redemptions"), "1", "winback promo code is single-use");
    eq(p.get("restrictions[minimum_amount]"), "2000", "minimum order is $20 (2000 cents)");
    eq(p.get("restrictions[minimum_amount_currency]"), "usd", "minimum order currency is usd");
    eq(
      p.get("restrictions[first_time_transaction]"),
      null,
      "firstTimeTransaction is false (not sent)"
    );
    const expiryDays = (Number(p.get("expires_at")) - Math.floor(morning / 1000)) / 86400;
    eq(Math.round(expiryDays), 30, "winback promo code expires in 30 days");
    eq(p.get("metadata[purpose]"), "winback", "metadata records purpose=winback");
    eq(p.get("metadata[email_hash]"), lapsedHash, "metadata records email_hash");
    eq(p.get("metadata[last_order_id]"), "cs_wb_eligible", "metadata records last_order_id");
    assert(
      !p.toString().includes("lapsed%40example.com") &&
        !p.toString().includes("lapsed@example.com"),
      "Stripe promo payload never contains raw email address"
    );
    return res;
  });
  eq(sweepRes.minted, 2, "minted count is 2");
  eq(sweepRes.queued, 2, "queued count is 2");
  assert(
    (await state.getQueuedEmail(db, `winback:${lapsedHash}:cs_wb_eligible`)) !== null,
    "enqueued winback row uses winback:<emailHash>:<lastOrderId>"
  );
  assert(
    (await state.getQueuedEmail(db, `winback:${canceledHash}:cs_wb_sub_canceled`)) !== null,
    "canceled subscriber is eligible for winback"
  );

  // Re-running on same day or 30 days later (within 180-day cooldown) mints/queues 0
  const sameDayRerun = await withMocks(async (calls) => {
    const res = await winback.runWinback(env, noCtx, morning + 3600000);
    eq(calls.promoBodies.length, 0, "same-day rerun mints zero duplicate Stripe codes");
    return res;
  });
  eq(sameDayRerun.queued, 0, "same-day rerun queues zero duplicate rows");

  const nextMonthRerun = await withMocks(async (calls) => {
    const res = await winback.runWinback(env, noCtx, morning + 30 * DAY);
    eq(
      calls.promoBodies.length,
      1,
      "30 days later only the newly-aged 74d->104d buyer mints; prior winback buyers stay in 180-day cooldown"
    );
    const recentHash = await state.hashEmail("recent@example.com");
    eq(
      calls.promoBodies[0].headers["Idempotency-Key"],
      `winback-${recentHash}-cs_wb_recent`,
      "newly-aged buyer is minted while lapsed@example.com and sub-canceled@example.com are not duplicated"
    );
    return res;
  });
  eq(nextMonthRerun.queued, 1, "only the newly-aged buyer is queued");

  const nextDayRerun = await withMocks(async (calls) => {
    const res = await winback.runWinback(env, noCtx, morning + 31 * DAY);
    eq(
      calls.promoBodies.length,
      0,
      "rerun within 180-day cooldown mints zero duplicate Stripe codes"
    );
    return res;
  });
  eq(nextDayRerun.queued, 0, "rerun within 180-day cooldown queues zero duplicate rows");

  // Fallback to STRIPE_WELCOME_COUPON_ID when STRIPE_WINBACK_COUPON_ID is unset
  const fallbackEnv = await makeEnv({ STRIPE_WINBACK_COUPON_ID: undefined });
  await state.recordOrder(
    fallbackEnv.STATE_DB,
    { orderId: "cs_wb_fb", email: "fallback@example.com" },
    morning - 80 * DAY
  );
  await withMocks(async (calls) => {
    const res = await winback.runWinback(fallbackEnv, noCtx, morning);
    eq(res.queued, 1, "fallback coupon queues winback email");
    eq(
      calls.promoBodies[0].params.get("promotion[coupon]"),
      "coupon_welcome_10",
      "falls back to STRIPE_WELCOME_COUPON_ID when STRIPE_WINBACK_COUPON_ID is unset"
    );
  });

  // --- 17c: drain sends with RFC 8058 headers; send-time reorder/sub/kill-switch skips ---
  // Mark sub-canceled as having placed a new order before drain -> must be skipped at send time
  await state.recordOrder(
    db,
    { orderId: "cs_wb_just_reordered", email: "sub-canceled@example.com" },
    morning + 1000
  );
  // Queue two more winback rows to test send-time active subscription skip & kill switch
  const newSubHash = await state.hashEmail("new-sub@example.com");
  await state.enqueueEmail(
    db,
    {
      id: `winback:${newSubHash}:cs_wb_newsub`,
      kind: "winback",
      email: "new-sub@example.com",
      payload: {
        code: "WB-SUB",
        discount: "15% off",
        lastOrderId: "cs_wb_newsub",
        lastPlacedAt: morning - 80 * DAY
      },
      sendAfter: morning
    },
    morning
  );
  await subs.upsertSubscription(db, {
    subscriptionId: "sub_new",
    customerId: "cus_new",
    emailHash: newSubHash,
    status: "active"
  });

  // Drain with kill switch off first -> skips rows if disabled; test on a separate env
  const ksEnv = await makeEnv();
  const ksHash = await state.hashEmail("ks@example.com");
  await state.enqueueEmail(
    ksEnv.STATE_DB,
    {
      id: `winback:${ksHash}:cs_wb_ks`,
      kind: "winback",
      email: "ks@example.com",
      payload: {
        code: "WB-KS",
        discount: "15% off",
        lastOrderId: "cs_wb_ks",
        lastPlacedAt: morning - 80 * DAY
      },
      sendAfter: morning
    },
    morning
  );
  await withMocks(
    async (calls) => {
      const drained = await emails.drainEmailQueue(ksEnv, noCtx, morning + 5000);
      eq(drained.sent, 0, "send-time kill switch sends 0 emails");
      eq(drained.skipped, 1, "send-time kill switch marks queued winback row skipped");
      eq(calls.resend.length, 0, "Resend is not called when enableWinbackEmails is false");
    },
    { content: { site: { enableWinbackEmails: false } } }
  );

  // Drain main env: lapsed@example.com sends, sub-canceled (reordered) & new-sub (subscribed) skip
  await withMocks(async (calls) => {
    const drained = await emails.drainEmailQueue(env, noCtx, morning + 5000);
    eq(drained.sent, 1, "only the still-eligible lapsed buyer receives the winback email");
    eq(drained.skipped, 2, "reordered buyer and newly-subscribed buyer are skipped at send time");
    eq(calls.resend.length, 1, "Resend receives exactly 1 winback email");
    const sent = calls.resend[0].message;
    eq(sent.to, "lapsed@example.com", "winback email delivered to lapsed buyer");
    assert(
      String(sent.subject || "").includes("15% off"),
      "sent winback subject states the coupon's discount"
    );
    assert(
      sent.headers &&
        typeof sent.headers["List-Unsubscribe"] === "string" &&
        sent.headers["List-Unsubscribe"].includes("/api/unsubscribe?t="),
      "RFC 8058 List-Unsubscribe header with HMAC token is present"
    );
    eq(
      sent.headers && sent.headers["List-Unsubscribe-Post"],
      "List-Unsubscribe=One-Click",
      "RFC 8058 List-Unsubscribe-Post header is present"
    );
  });

  // --- 17d: sweepEmailQueue retains winback rows for 180 days vs 90 days for others ---
  const sweepEnv = await makeEnv();
  const sdb = sweepEnv.STATE_DB;
  const t0 = Date.UTC(2026, 0, 1, 14, 0, 0);
  await state.enqueueEmail(
    sdb,
    {
      id: "usage-guide:cs_sw_1",
      kind: "usage-guide",
      email: "a@example.com",
      payload: {},
      sendAfter: t0
    },
    t0
  );
  await state.markEmailSent(sdb, "usage-guide:cs_sw_1", t0 + 1000);
  await state.enqueueEmail(
    sdb,
    {
      id: "winback:hash1:cs_sw_2",
      kind: "winback",
      email: "a@example.com",
      payload: {},
      sendAfter: t0
    },
    t0
  );
  await state.markEmailSent(sdb, "winback:hash1:cs_sw_2", t0 + 1000);

  eq(
    await state.sweepEmailQueue(sdb, 90, t0 + 91 * DAY),
    1,
    "at day 91, sweepEmailQueue deletes the settled non-winback row and keeps the winback row"
  );
  assert(
    (await state.getQueuedEmail(sdb, "winback:hash1:cs_sw_2")) !== null,
    "settled winback row is preserved at day 91"
  );
  eq(
    await state.sweepEmailQueue(sdb, 90, t0 + 179 * DAY),
    0,
    "settled winback row is still preserved at day 179"
  );
  eq(
    await state.sweepEmailQueue(sdb, 90, t0 + 181 * DAY),
    1,
    "settled winback row is deleted after 180 days pass"
  );

  // --- 17e: end-to-end scheduled() cron integration in workers/checkout.js ---
  const cronEnv = await makeEnv({ STRIPE_WINBACK_COUPON_ID: "coupon_winback_cron" });
  const cronNow = Date.UTC(2026, 9, 10, 15, 0, 0); // 11:00 AM EDT
  await state.recordOrder(
    cronEnv.STATE_DB,
    { orderId: "cs_wb_cron", email: "cron-lapsed@example.com" },
    cronNow - 80 * DAY
  );
  const cronHash = await state.hashEmail("cron-lapsed@example.com");
  await withMocks(async () => {
    const waitPromises = [];
    await worker.scheduled({ scheduledTime: cronNow }, cronEnv, {
      waitUntil: (p) => waitPromises.push(p)
    });
    await Promise.all(waitPromises);
  });
  const cronRow = await state.getQueuedEmail(cronEnv.STATE_DB, `winback:${cronHash}:cs_wb_cron`);
  assert(cronRow !== null, "workers/checkout.js scheduled() runs winback and enqueues the send");

  // --- 17f: custom winbackEmailIntro HTML escaping ---
  const xssIntro = '  Fresh <script>alert("xss")</script> & "cozy" small batches  ';
  const customRendered = winback.winbackEmail("BACK-ESC", SITE, xssIntro);
  assert(
    !customRendered.html.includes("<script>alert("),
    "winbackEmail HTML never injects raw <script> from custom winbackEmailIntro"
  );
  assert(
    customRendered.html.includes(
      "Fresh &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &quot;cozy&quot; small batches"
    ),
    "winbackEmail HTML escapes angle brackets, quotes, and ampersands in custom winbackEmailIntro"
  );
  assert(
    customRendered.text.includes('Fresh <script>alert("xss")</script> & "cozy" small batches'),
    "winbackEmail plain text preserves trimmed custom winbackEmailIntro"
  );

  // --- 17g: promoFailures > 0 withholds setJobState and retries cleanly without duplicates ---
  const { getJobState, nyClock } = await import("../workers/state/job-state.js");
  const todayNy = nyClock(morning).day;
  const retryEnv = await makeEnv({ STRIPE_WINBACK_COUPON_ID: "coupon_winback_retry" });
  const rdb = retryEnv.STATE_DB;
  await state.recordOrder(
    rdb,
    { orderId: "cs_wb_retry_1", email: "retry-first@example.com" },
    morning - 95 * DAY
  );
  await state.recordOrder(
    rdb,
    { orderId: "cs_wb_retry_2", email: "retry-second@example.com" },
    morning - 85 * DAY
  );
  const retryFirstHash = await state.hashEmail("retry-first@example.com");
  const retrySecondHash = await state.hashEmail("retry-second@example.com");

  const retryTick1 = await withMocks(
    async (calls) => {
      const res = await winback.runWinback(retryEnv, noCtx, morning);
      eq(calls.promoBodies.length, 2, "tick 1 attempts promo minting for both candidates");
      return res;
    },
    { promoFails: (callIdx) => callIdx === 2 }
  );
  eq(retryTick1.matched, 2, "tick 1 matches 2 lapsed buyers");
  eq(retryTick1.minted, 1, "tick 1 mints 1 code before second fails");
  eq(retryTick1.queued, 1, "tick 1 enqueues only the succeeded buyer");
  eq(
    await getJobState(rdb, winback.WINBACK_JOB_NAME),
    null,
    "promoFailures > 0 withholds setJobState so the next hourly tick retries"
  );
  assert(
    (await state.getQueuedEmail(rdb, `winback:${retryFirstHash}:cs_wb_retry_1`)) !== null,
    "succeeded buyer is already enqueued after tick 1"
  );
  eq(
    await state.getQueuedEmail(rdb, `winback:${retrySecondHash}:cs_wb_retry_2`),
    null,
    "failed buyer is not enqueued after tick 1"
  );

  const retryTick2 = await withMocks(async (calls) => {
    const res = await winback.runWinback(retryEnv, noCtx, morning + 3600000);
    eq(calls.promoBodies.length, 1, "tick 2 mints only for the previously-failed buyer");
    eq(
      calls.promoBodies[0].headers["Idempotency-Key"],
      `winback-${retrySecondHash}-cs_wb_retry_2`,
      "tick 2 does not duplicate the already-enqueued buyer"
    );
    return res;
  });
  eq(retryTick2.matched, 1, "tick 2 matches only the remaining unqueued buyer");
  eq(retryTick2.minted, 1, "tick 2 mints the remaining buyer");
  eq(retryTick2.queued, 1, "tick 2 enqueues the remaining buyer");
  eq(
    await getJobState(rdb, winback.WINBACK_JOB_NAME),
    todayNy,
    "clean retry advances job_state to todayNy"
  );
  assert(
    (await state.getQueuedEmail(rdb, `winback:${retrySecondHash}:cs_wb_retry_2`)) !== null,
    "failed buyer is enqueued after tick 2 retry"
  );

  // --- 17h: WINBACK_BATCH_LIMIT withholds setJobState until the final partial batch ---
  const batchEnv = await makeEnv({ STRIPE_WINBACK_COUPON_ID: "coupon_winback_batch" });
  const bdb = batchEnv.STATE_DB;
  const totalBuyers = winback.WINBACK_BATCH_LIMIT + 1;
  const insertStmt = bdb.prepare(
    "INSERT INTO order_signals (order_id, email, email_hash, product_ids, categories, placed_at) VALUES (?, ?, ?, '', '', ?)"
  );
  for (let i = 0; i < totalBuyers; i++) {
    const idx = String(i).padStart(4, "0");
    await insertStmt
      .bind(
        `cs_wb_batch_${idx}`,
        `batch-${idx}@example.com`,
        `hash_batch_${idx}`,
        morning - 100 * DAY + i * 1000
      )
      .run();
  }
  const batchTick1 = await withMocks(async () => winback.runWinback(batchEnv, noCtx, morning));
  eq(batchTick1.matched, winback.WINBACK_BATCH_LIMIT, "batch tick 1 caps at WINBACK_BATCH_LIMIT");
  eq(batchTick1.minted, winback.WINBACK_BATCH_LIMIT, "batch tick 1 mints 500 codes");
  eq(batchTick1.queued, winback.WINBACK_BATCH_LIMIT, "batch tick 1 enqueues 500 buyers");
  eq(
    await getJobState(bdb, winback.WINBACK_JOB_NAME),
    null,
    "hitting WINBACK_BATCH_LIMIT withholds setJobState so the next tick continues"
  );

  const batchTick2 = await withMocks(async () =>
    winback.runWinback(batchEnv, noCtx, morning + 3600000)
  );
  eq(batchTick2.matched, 1, "batch tick 2 picks up the 501st buyer");
  eq(batchTick2.minted, 1, "batch tick 2 mints 1 code");
  eq(batchTick2.queued, 1, "batch tick 2 enqueues 1 buyer");
  eq(
    await getJobState(bdb, winback.WINBACK_JOB_NAME),
    todayNy,
    "partial final batch advances job_state to todayNy"
  );

  // --- 17i: both coupon IDs unset returns early without advancing job_state ---
  const noCouponEnv = await makeEnv({
    STRIPE_WINBACK_COUPON_ID: undefined,
    STRIPE_WELCOME_COUPON_ID: undefined
  });
  await state.recordOrder(
    noCouponEnv.STATE_DB,
    { orderId: "cs_wb_nocoupon", email: "nocoupon@example.com" },
    morning - 80 * DAY
  );
  const noCouponRes = await withMocks(async (calls) => {
    const res = await winback.runWinback(noCouponEnv, noCtx, morning);
    eq(calls.promoBodies.length, 0, "unset coupons mint zero Stripe codes");
    return res;
  });
  eq(noCouponRes.matched, 0, "unset coupons returns before querying candidates");
  eq(noCouponRes.queued, 0, "unset coupons queues zero rows");
  eq(
    await getJobState(noCouponEnv.STATE_DB, winback.WINBACK_JOB_NAME),
    null,
    "unset coupons does not advance job_state"
  );

  // --- 17j: zero candidates advances job_state ---
  const emptyEnv = await makeEnv({ STRIPE_WINBACK_COUPON_ID: "coupon_winback_empty" });
  const emptyRes = await withMocks(async (calls) => {
    const res = await winback.runWinback(emptyEnv, noCtx, morning);
    eq(calls.promoBodies.length, 0, "zero candidates mints zero codes");
    return res;
  });
  eq(emptyRes.matched, 0, "zero candidates reports matched=0");
  eq(emptyRes.queued, 0, "zero candidates reports queued=0");
  eq(
    await getJobState(emptyEnv.STATE_DB, winback.WINBACK_JOB_NAME),
    todayNy,
    "zero candidates advances job_state to todayNy"
  );

  // --- 17k: malformed rows (bad email, empty order_id) are skipped while valid rows proceed ---
  const malformedEnv = await makeEnv({ STRIPE_WINBACK_COUPON_ID: "coupon_winback_malformed" });
  const mdb = malformedEnv.STATE_DB;
  const badInsert = mdb.prepare(
    "INSERT INTO order_signals (order_id, email, email_hash, product_ids, categories, placed_at) VALUES (?, ?, ?, '', '', ?)"
  );
  await badInsert.bind("cs_wb_bad_email", "not-an-email", "hash_bad", morning - 90 * DAY).run();
  await badInsert
    .bind("   ", "blank-order@example.com", "hash_blank_order", morning - 88 * DAY)
    .run();
  await badInsert
    .bind("cs_wb_valid_nohash", "valid-nohash@example.com", "", morning - 85 * DAY)
    .run();
  const validNoHashDigest = await state.hashEmail("valid-nohash@example.com");

  const malformedRes = await withMocks(async (calls) => {
    const res = await winback.runWinback(malformedEnv, noCtx, morning);
    eq(calls.promoBodies.length, 1, "only the valid row mints a promo code");
    return res;
  });
  eq(malformedRes.matched, 3, "malformed test matches all 3 raw order_signals rows");
  eq(malformedRes.skipped, 2, "invalid email and blank order_id rows are skipped");
  eq(malformedRes.minted, 1, "valid row with missing email_hash still mints");
  eq(malformedRes.queued, 1, "valid row with missing email_hash still enqueues");
  assert(
    (await state.getQueuedEmail(mdb, `winback:${validNoHashDigest}:cs_wb_valid_nohash`)) !== null,
    "valid row computes fallback email_hash and enqueues cleanly"
  );
  eq(
    await getJobState(mdb, winback.WINBACK_JOB_NAME),
    todayNy,
    "skipping malformed rows still advances job_state to todayNy"
  );

  // --- 17l: runWinback and drainEmailQueue fail closed on content.json HTTP 500 or malformed JSON ---
  for (const [label, mockOpts] of [
    ["HTTP 500", { contentStatus: 500 }],
    ["malformed JSON", { contentMalformed: true }]
  ]) {
    const fcEnv = await makeEnv({ STRIPE_WINBACK_COUPON_ID: "coupon_winback_fc" });
    await state.recordOrder(
      fcEnv.STATE_DB,
      { orderId: "cs_wb_fc_1", email: "failclosed@example.com" },
      morning - 90 * DAY
    );
    const fcRes = await withMocks(async (calls) => {
      const res = await winback.runWinback(fcEnv, noCtx, morning);
      eq(
        calls.promoBodies.length,
        0,
        `content.json ${label}: runWinback mints zero Stripe promo codes`
      );
      return res;
    }, mockOpts);
    eq(fcRes.matched, 0, `content.json ${label}: runWinback fails closed before matching`);
    eq(fcRes.minted, 0, `content.json ${label}: runWinback mints 0`);
    eq(fcRes.queued, 0, `content.json ${label}: runWinback queues 0`);
    eq(
      await getJobState(fcEnv.STATE_DB, winback.WINBACK_JOB_NAME),
      null,
      `content.json ${label}: runWinback does not advance job_state`
    );

    const fcHash = await state.hashEmail("failclosed@example.com");
    await state.enqueueEmail(
      fcEnv.STATE_DB,
      {
        id: `winback:${fcHash}:cs_wb_fc_queued`,
        kind: "winback",
        email: "failclosed@example.com",
        payload: {
          code: "WB-FC",
          discount: "15% off",
          lastOrderId: "cs_wb_fc_queued",
          lastPlacedAt: morning - 90 * DAY
        },
        sendAfter: morning
      },
      morning
    );
    await withMocks(async (calls) => {
      const drained = await emails.drainEmailQueue(fcEnv, noCtx, morning + 5000);
      eq(drained.sent, 0, `content.json ${label}: drainEmailQueue sends 0 winback emails`);
      eq(drained.skipped, 1, `content.json ${label}: drainEmailQueue skips queued winback row`);
      eq(calls.resend.length, 0, `content.json ${label}: Resend not called for winback`);
    }, mockOpts);
  }

  // --- 17m: winback exclusions (+tag aliases, Display Name <...>, subdomains, notify/from envs) ---
  const exclEnv = await makeEnv({
    STRIPE_WINBACK_COUPON_ID: "coupon_winback_excl",
    ALERT_NOTIFY_EMAIL: "Shop Owner <owner+alerts@example.net>",
    ORDER_NOTIFY_EMAIL: "Display Name <owner+test@yallternativeliving.com>",
    RESTOCK_NOTIFY_EMAIL: "restock+list@notify-test.org",
    CONTACT_NOTIFY_EMAIL: "contact@notify-test.org",
    REVIEW_NOTIFY_EMAIL: "reviews+mod@notify-test.org",
    SAFETY_REPORT_EMAIL: "Safety Desk <safety+reports@safety-test.org>",
    WHOLESALE_NOTIFY_EMAIL: "wholesale@partner-test.org",
    RETENTION_FROM_EMAIL: "Y'allternative Living <hello+retention@sender-test.org>",
    GIFT_CARD_FROM_EMAIL: "Y'allternative Living <gifts+cards@gift-sender.org>"
  });
  const excluded = winback.winbackExcludedEmails(exclEnv, SITE);
  assert(
    excluded.addresses.has("owner+alerts@example.net") &&
      excluded.baseAddresses.has("owner@example.net"),
    "winbackExcludedEmails extracts bare and +tag-stripped base from Display Name <...> notify email"
  );
  assert(
    excluded.addresses.has("owner+test@yallternativeliving.com") &&
      excluded.baseAddresses.has("owner@yallternativeliving.com"),
    "winbackExcludedEmails extracts Display Name <owner+test@yallternativeliving.com>"
  );
  assert(
    excluded.baseAddresses.has("hello@sender-test.org") &&
      excluded.baseAddresses.has("gifts@gift-sender.org") &&
      excluded.baseAddresses.has("safety@safety-test.org") &&
      excluded.baseAddresses.has("wholesale@partner-test.org"),
    "winbackExcludedEmails covers RETENTION_FROM_EMAIL, GIFT_CARD_FROM_EMAIL, SAFETY_REPORT_EMAIL, and WHOLESALE_NOTIFY_EMAIL"
  );
  assert(
    excluded.domains.has("yallternativeliving.com"),
    "winbackExcludedEmails tracks shop domain"
  );

  const exclDb = exclEnv.STATE_DB;
  const exclInsert = exclDb.prepare(
    "INSERT INTO order_signals (order_id, email, email_hash, product_ids, categories, placed_at) VALUES (?, ?, ?, '', '', ?)"
  );
  const excludedAddresses = [
    ["cs_wb_ex_1", "owner+qa@example.net"],
    ["cs_wb_ex_2", "owner@example.net"],
    ["cs_wb_ex_3", "Display Name <owner+test@yallternativeliving.com>"],
    ["cs_wb_ex_4", "owner+test@yallternativeliving.com"],
    ["cs_wb_ex_5", "tester@mail.yallternativeliving.com"],
    ["cs_wb_ex_6", "hello+test@sender-test.org"],
    ["cs_wb_ex_7", "gifts@gift-sender.org"],
    ["cs_wb_ex_8", "safety@safety-test.org"],
    ["cs_wb_ex_9", "wholesale+buyer@partner-test.org"],
    ["cs_wb_ex_10", "restock@notify-test.org"],
    ["cs_wb_ex_11", "contact+qa@notify-test.org"],
    ["cs_wb_ex_12", "reviews@notify-test.org"]
  ];
  for (const [oid, addr] of excludedAddresses) {
    await exclInsert
      .bind(oid, addr, await state.hashEmail(addr).catch(() => `h_${oid}`), morning - 90 * DAY)
      .run();
  }
  await state.recordOrder(
    exclDb,
    { orderId: "cs_wb_ex_control", email: "real-buyer+vip@example.com" },
    morning - 90 * DAY
  );
  const controlHash = await state.hashEmail("real-buyer+vip@example.com");
  const exclRun = await withMocks(async (calls) => {
    const res = await winback.runWinback(exclEnv, noCtx, morning);
    eq(
      calls.promoBodies.length,
      1,
      "all +tag aliases, Display Name forms, subdomains, and notify/from addresses are excluded; only control buyer mints"
    );
    eq(
      calls.promoBodies[0].params.get("metadata[email_hash]"),
      controlHash,
      "control buyer with +tag on external domain still receives winback code"
    );
    return res;
  });
  eq(exclRun.minted, 1, "exclusion sweep mints exactly 1 code (control buyer)");
  eq(exclRun.queued, 1, "exclusion sweep queues exactly 1 email (control buyer)");
  eq(
    exclRun.skipped,
    excludedAddresses.length,
    "all 12 shop/notify/from/subdomain/+tag/Display Name addresses are counted as skipped"
  );
}

async function testPickupRemindersHardening() {
  console.log("\n18. Pickup reminders hardening (ready_for_pickup inclusion)");
  const { runPickupReminders } = await import("../workers/routes/pickup-reminders.js");
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const { recordChangeRequest } = await import("../workers/state/change-requests.js");

  const env = await makeEnv();
  const db = env.STATE_DB;
  const tomorrowMarket = {
    id: "landrum-farmers-2027-07-10",
    name: "Landrum Farmers Market",
    date: "2027-07-10",
    dateLabel: "Saturday, July 10, 2027",
    time: "8am-12pm",
    venue: "Depot Pavilion",
    address: "221 W Rutherford St",
    location: "Landrum, SC",
    zip: "29356",
    kind: "market",
    status: "upcoming"
  };
  const marketLabel = "Landrum Farmers Market — Saturday, July 10, 2027 (Landrum, SC)";
  const nowMs = Date.parse("2027-07-09T14:00:00Z"); // 10:00 AM EDT Friday -> tomorrow is 2027-07-10

  const seedPickup = async (sessionId, email, status) => {
    const emailHash = await hashEmail(email);
    await recordOrderRow(db, {
      sessionId,
      email,
      created: nowMs - 86400000,
      amountTotal: 2200,
      currency: "usd",
      status,
      delivery: "pickup",
      pickupMarket: marketLabel,
      items: [{ name: "Sleep Salve", quantity: 1, unitCents: 2200 }]
    });
    await db
      .prepare(
        "INSERT INTO order_signals (order_id, email_hash, email, placed_at) VALUES (?, ?, ?, ?)"
      )
      .bind(sessionId, emailHash, email, nowMs - 86400000)
      .run();
    return emailHash;
  };

  await seedPickup("cs_pr_ready_1", "ready-pickup@example.com", "ready_for_pickup");
  const cancelHash = await seedPickup("cs_pr_cancel_1", "cancel-pickup@example.com", "processing");
  await recordChangeRequest(db, {
    id: "YL-CR-PR-CAN1",
    sessionId: "cs_pr_cancel_1",
    emailHash: cancelHash,
    requestType: "cancel_order"
  });
  const pendingReschedHash = await seedPickup(
    "cs_pr_resched_pending",
    "resched-pending@example.com",
    "processing"
  );
  await recordChangeRequest(db, {
    id: "YL-CR-PR-RP1",
    sessionId: "cs_pr_resched_pending",
    emailHash: pendingReschedHash,
    requestType: "reschedule_pickup"
  });
  const resolvedReschedHash = await seedPickup(
    "cs_pr_resched_resolved",
    "resched-resolved@example.com",
    "processing"
  );
  await recordChangeRequest(db, {
    id: "YL-CR-PR-RP2",
    sessionId: "cs_pr_resched_resolved",
    emailHash: resolvedReschedHash,
    requestType: "reschedule_pickup"
  });
  await db
    .prepare("UPDATE order_change_requests SET status = 'resolved' WHERE id = ?")
    .bind("YL-CR-PR-RP2")
    .run();

  await withMocks(
    async (calls) => {
      const res = await runPickupReminders(env, noCtx, nowMs);
      eq(
        res.sent,
        2,
        "runPickupReminders sends reminders for ready_for_pickup and resolved reschedule_pickup"
      );
      const recipients = calls.resend.map((c) => c.message.to).sort();
      eq(
        recipients,
        ["ready-pickup@example.com", "resched-resolved@example.com"],
        "ready_for_pickup and resolved reschedule_pickup receive reminders while cancel_order and pending reschedule_pickup stay suppressed"
      );
    },
    {
      events: { upcoming: [tomorrowMarket] },
      content: { site: { enablePickupReminders: true, automations: {} } }
    }
  );
}

async function testRewardExpiryReminders() {
  const state = await import("../workers/state/retention.js");
  const mod = await import("../workers/routes/retention-emails.js");
  const { handleLoyaltyRedeem } = await import("../workers/routes/retention.js");
  const { attributeReferralForOrder } = await import("../workers/routes/referrals.js");
  const { saveReferralCode, markReferralRewardRedeemed, markReferralAttributionRevoked } =
    await import("../workers/state/referrals.js");
  const { credit, markRewardStatus } = await import("../workers/state/loyalty.js");
  const { sealSubject, signToken } = await import("../workers/state/magic-link.js");
  const { reservePromoRedemption, commitPromoRedemption } =
    await import("../workers/state/promo-redemptions.js");

  // 1. EMAIL_KINDS, EMAIL_KIND_TOPICS, and kill switch defaults
  assert(
    state.EMAIL_KINDS.includes("reward-expiry-reminder"),
    "EMAIL_KINDS includes reward-expiry-reminder"
  );
  eq(
    state.EMAIL_KIND_TOPICS["reward-expiry-reminder"],
    "lifecycle",
    "reward-expiry-reminder maps to lifecycle topic by default"
  );
  eq(
    mod.rewardExpiryRemindersEnabled({}),
    false,
    "absent enableRewardExpiryReminders fails closed (off)"
  );
  eq(
    mod.rewardExpiryRemindersEnabled({ enableRewardExpiryReminders: false }),
    false,
    "enableRewardExpiryReminders=false is off"
  );
  eq(
    mod.rewardExpiryRemindersEnabled({ enableRewardExpiryReminders: true }),
    true,
    "enableRewardExpiryReminders=true is on"
  );

  // 2. Shared reminder email template: code well, discount, exact expiry date, shop?promo=, solo-maker voice, no reviews
  const sampleExpiresAt = Math.floor(Date.UTC(2027, 4, 15, 16, 0, 0) / 1000); // May 15, 2027
  const rendered = mod.rewardExpiryReminderEmail({
    source: "loyalty",
    code: "LOYAL500",
    amountCents: 500,
    expiresAt: sampleExpiresAt,
    siteOrigin: "https://yallternativeliving.com"
  });
  assert(rendered.subject.includes("$5 off"), "reminder subject states discount value");
  assert(rendered.subject.includes("May 15, 2027"), "reminder subject states exact expiry date");
  assert(rendered.html.includes("LOYAL500"), "reminder HTML renders the code");
  assert(
    rendered.html.includes("https://yallternativeliving.com/shop.html?promo=LOYAL500"),
    "reminder HTML includes shop.html?promo=<CODE> CTA link"
  );
  assert(rendered.html.includes("May 15, 2027"), "reminder HTML includes exact expiry date");
  assert(
    rendered.html.includes("Y&#39;allternative Living") &&
      !/\b(we|our|us|ours)\b/i.test(rendered.text),
    "reminder uses solo-maker voice with zero corporate we/our pronouns"
  );
  assert(
    !/review|rating|five stars/i.test(`${rendered.subject} ${rendered.html} ${rendered.text}`),
    "reminder contains no review requests, rating prompts, or review links (FTC 16 CFR 465)"
  );

  // 3. Minting in all 5 flows enqueues one idempotent reward-expiry-reminder 5 days before expires_at
  const env = await makeEnv();
  const db = env.STATE_DB;
  const baseNow = Date.UTC(2027, 3, 1, 14, 0, 0); // 2027-04-01 10:00 America/New_York
  const leadMs = mod.REWARD_EXPIRY_REMINDER_LEAD_MS;
  eq(leadMs, 5 * 86400000, "reminder lead time is 5 days");

  // 3a. Welcome code (45 days -> reminder at day 40)
  await withMocks(async () => {
    const res = await mod.mintAndSendWelcomeCode(
      env,
      "welcome.user@example.com",
      state.canonicalEmailForDedupe("welcome.user@example.com"),
      mod.retentionConfig(env),
      { now: baseNow, skipRateLimit: true }
    );
    eq(res.ok, true, "welcome code minted");
  });
  const welcomeHash = await state.hashEmail(
    state.canonicalEmailForDedupe("welcome.user@example.com")
  );
  const welcomeRow = await db
    .prepare("SELECT * FROM email_queue WHERE id = ?")
    .bind(`reward-expiry-reminder:welcome:${welcomeHash}`)
    .first();
  assert(Boolean(welcomeRow), "welcome code mint enqueues reward-expiry-reminder");
  eq(welcomeRow.kind, "reward-expiry-reminder", "welcome reminder has right kind");
  const welcomePayload = JSON.parse(welcomeRow.payload);
  eq(welcomePayload.source, "welcome", "welcome reminder payload source is welcome");
  eq(
    welcomeRow.send_after,
    welcomePayload.expiresAt * 1000 - leadMs,
    "welcome reminder scheduled 5 days before expires_at"
  );

  // Idempotency retry check
  const dupSchedule = await mod.scheduleRewardExpiryReminder(
    db,
    {
      id: welcomeRow.id,
      email: "welcome.user@example.com",
      source: "welcome",
      code: welcomePayload.code,
      promoId: welcomePayload.promoId,
      discount: "10% off",
      expiresAt: welcomePayload.expiresAt
    },
    baseNow + 1000
  );
  eq(dupSchedule.queued, false, "deterministic queue ID prevents duplicate reminders");

  // 3b. Birthday club (30 days -> reminder at day 25)
  await state.saveBirthday(db, { email: "bday@example.com", monthDay: "04-01" }, baseNow);
  await withMocks(async () => {
    const res = await mod.runBirthdayClub(env, noCtx, baseNow);
    eq(res.minted, 1, "birthday code minted");
  });
  const bdayHash = await state.hashEmail("bday@example.com");
  const bdayRow = await db
    .prepare("SELECT * FROM email_queue WHERE id = ?")
    .bind(`reward-expiry-reminder:birthday:${bdayHash}:2027`)
    .first();
  assert(Boolean(bdayRow), "runBirthdayClub enqueues reward-expiry-reminder");
  const bdayPayload = JSON.parse(bdayRow.payload);
  eq(bdayPayload.source, "birthday", "birthday reminder source is birthday");
  eq(
    bdayRow.send_after,
    bdayPayload.expiresAt * 1000 - leadMs,
    "birthday reminder scheduled 5 days before expires_at"
  );

  // 3c. Auto-loyalty payout (30 days -> reminder at day 25)
  await credit(
    db,
    { email: "auto.loyal@example.com", points: 100, orderId: "cs_auto_exp" },
    baseNow
  );
  await withMocks(async () => {
    const paid = await mod.payOutLoyalty(
      env,
      db,
      { email: "auto.loyal@example.com", orderId: "cs_auto_exp" },
      baseNow
    );
    eq(paid.paid, true, "auto-loyalty paid out");
  });
  const autoLoyalRow = await db
    .prepare("SELECT * FROM email_queue WHERE id = ?")
    .bind("reward-expiry-reminder:loyalty:loyalty-cs_auto_exp")
    .first();
  assert(Boolean(autoLoyalRow), "payOutLoyalty enqueues reward-expiry-reminder");
  const autoLoyalPayload = JSON.parse(autoLoyalRow.payload);
  eq(autoLoyalPayload.source, "loyalty", "auto-loyalty reminder source is loyalty");
  eq(
    autoLoyalRow.send_after,
    autoLoyalPayload.expiresAt * 1000 - leadMs,
    "auto-loyalty reminder scheduled 5 days before expires_at"
  );

  // 3d. Manual on-demand loyalty redeem (30 days -> reminder at day 25)
  const manualEmail = "manual.loyal@example.com";
  await state.recordOrder(
    db,
    { orderId: "cs_manual_src", email: manualEmail, productIds: ["sleep-salve"] },
    baseNow
  );
  await credit(db, { email: manualEmail, points: 100, orderId: "cs_manual_src" }, baseNow);
  const manualHash = await state.hashEmail(manualEmail);
  const { token: sessionToken } = await signToken(env.MAGIC_LINK_SECRET, {
    subject: await sealSubject(env.MAGIC_LINK_SECRET, manualHash),
    purpose: "orders-session",
    ttlSeconds: 1800
  });
  await withMocks(
    async () => {
      const req = new Request("https://yallternativeliving.com/api/loyalty/redeem", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionToken}`
        },
        body: JSON.stringify({ idempotencyKey: "manualkey1234" })
      });
      const res = await handleLoyaltyRedeem(req, env, "https://yallternativeliving.com", noCtx);
      eq(res.status, 200, "handleLoyaltyRedeem succeeded");
    },
    { content: { site: { enableLoyaltyPoints: true, enablePromoCodes: true } } }
  );
  const manualRefId = `loyalty-redeem-${manualHash.slice(0, 16)}-manualkey1234`;
  const manualLoyalRow = await db
    .prepare("SELECT * FROM email_queue WHERE id = ?")
    .bind(`reward-expiry-reminder:loyalty:${manualRefId}`)
    .first();
  assert(Boolean(manualLoyalRow), "handleLoyaltyRedeem enqueues reward-expiry-reminder");
  const manualLoyalPayload = JSON.parse(manualLoyalRow.payload);
  eq(manualLoyalPayload.source, "loyalty", "manual-loyalty reminder source is loyalty");
  eq(
    manualLoyalRow.send_after,
    manualLoyalPayload.expiresAt * 1000 - leadMs,
    "manual-loyalty reminder scheduled 5 days before expires_at"
  );

  // 3e. Referral reward (30 days -> reminder at day 25)
  const referrerEmail = "referrer@example.com";
  const referrerHash = await state.hashEmail(referrerEmail);
  await saveReferralCode(
    db,
    {
      canonicalEmail: state.canonicalEmailForDedupe(referrerEmail),
      email: referrerEmail,
      emailHash: referrerHash,
      code: "FRIEND5CODE",
      promoId: "promo_friend_ref_1"
    },
    baseNow
  );
  await withMocks(async () => {
    const res = await attributeReferralForOrder(
      env,
      noCtx,
      {
        id: "cs_ref_order_exp",
        amount_subtotal: 3000,
        customer_details: { email: "newfriend@example.com" },
        discounts: [{ promotion_code: "promo_friend_ref_1" }],
        total_details: {
          breakdown: {
            discounts: [{ discount: { promotion_code: "promo_friend_ref_1" } }]
          }
        }
      },
      baseNow
    );
    eq(res.attributed, true, "referral reward attributed");
  });
  const refRow = await db
    .prepare("SELECT * FROM email_queue WHERE id = ?")
    .bind(`reward-expiry-reminder:referral:${referrerHash}:cs_ref_order_exp`)
    .first();
  assert(Boolean(refRow), "attributeReferralForOrder enqueues reward-expiry-reminder");
  const refPayload = JSON.parse(refRow.payload);
  eq(refPayload.source, "referral", "referral reminder source is referral");
  eq(
    refRow.send_after,
    refPayload.expiresAt * 1000 - leadMs,
    "referral reminder scheduled 5 days before expires_at"
  );

  // 4. Drain-time checks: kill switch, happy path, D1 status/redemption, Stripe live check, topic opt-out
  const runDrainCase = async ({
    source,
    email = "shopper@example.com",
    promoId = "promo_live_1",
    code = "REMIND5",
    expiresAtSec,
    drainNow,
    site = { enableRewardExpiryReminders: true },
    promoGet,
    beforeDrain
  }) => {
    const caseEnv = await makeEnv();
    const caseDb = caseEnv.STATE_DB;
    const id = `reward-expiry-reminder:${source}:case`;
    const exp = expiresAtSec || Math.floor(baseNow / 1000) + 30 * 86400;
    const drainAt = drainNow !== undefined ? drainNow : exp * 1000 - leadMs + 1000;
    await mod.scheduleRewardExpiryReminder(
      caseDb,
      {
        id,
        email,
        source,
        code,
        promoId,
        discount: source === "welcome" ? "10% off" : undefined,
        amountCents: source === "welcome" ? undefined : 500,
        minimumAmountCents: source === "birthday" ? 2000 : undefined,
        rewardId: source === "loyalty" ? "loyalty-case-1" : undefined,
        sessionId: source === "referral" ? "cs_ref_case_1" : undefined,
        expiresAt: exp
      },
      baseNow
    );
    if (beforeDrain) await beforeDrain(caseDb, caseEnv, exp);
    let summary;
    let resendCalls = [];
    let stripeCalls = [];
    await withMocks(
      async (calls) => {
        summary = await mod.drainEmailQueue(caseEnv, noCtx, drainAt, 25);
        resendCalls = calls.resend;
        stripeCalls = calls.stripe;
      },
      { content: { site }, promoGet }
    );
    const row = await caseDb
      .prepare("SELECT status, attempts, send_after FROM email_queue WHERE id = ?")
      .bind(id)
      .first();
    return {
      summary,
      status: row && row.status,
      attempts: row && row.attempts,
      sendAfter: row && row.send_after,
      caseEnv,
      caseDb,
      id,
      drainAt,
      resendCalls,
      stripeCalls
    };
  };

  // 4a. CMS kill switch off skips without calling Stripe or Resend
  const offCase = await runDrainCase({
    source: "birthday",
    site: { enableRewardExpiryReminders: false }
  });
  eq(offCase.status, "skipped", "kill switch off marks reminder skipped");
  eq(offCase.resendCalls.length, 0, "kill switch off sends no email");
  eq(offCase.stripeCalls.length, 0, "kill switch off makes no Stripe lookup");

  // 4b. Happy path sends email with List-Unsubscribe headers and shop?promo= link
  const okCase = await runDrainCase({ source: "loyalty", code: "KEEPME5", promoId: "promo_ok_1" });
  eq(okCase.status, "sent", "active unredeemed loyalty reminder is sent");
  eq(okCase.resendCalls.length, 1, "Resend called once");
  eq(okCase.stripeCalls.length, 1, "Stripe GET /promotion_codes/{id} called once");
  assert(
    okCase.resendCalls[0].message.html.includes("shop.html?promo=KEEPME5"),
    "sent reminder contains working shop.html?promo=<CODE> link"
  );
  assert(
    okCase.resendCalls[0].message.headers &&
      okCase.resendCalls[0].message.headers["List-Unsubscribe"] &&
      okCase.resendCalls[0].message.headers["List-Unsubscribe-Post"] ===
        "List-Unsubscribe=One-Click",
    "sent reminder includes RFC 8058 List-Unsubscribe headers"
  );

  // 4c. Expired code is skipped without calling Resend
  const expSec = Math.floor(baseNow / 1000) + 30 * 86400;
  const expiredCase = await runDrainCase({
    source: "birthday",
    expiresAtSec: expSec,
    drainNow: expSec * 1000 + 1000
  });
  eq(expiredCase.status, "skipped", "expired code is skipped");
  eq(expiredCase.resendCalls.length, 0, "expired code sends no email");

  // 4d. Redeemed or revoked loyalty_rewards is skipped
  for (const badStatus of ["redeemed", "revoked"]) {
    const loyalCase = await runDrainCase({
      source: "loyalty",
      promoId: `promo_loyal_${badStatus}`,
      beforeDrain: async (caseDb, _caseEnv, exp) => {
        const { recordReward } = await import("../workers/state/loyalty.js");
        await recordReward(
          caseDb,
          {
            id: "loyalty-case-1",
            email: "shopper@example.com",
            code: "REMIND5",
            promoId: `promo_loyal_${badStatus}`,
            amountCents: 500,
            pointsSpent: 100,
            orderId: "cs_src",
            expiresAt: exp
          },
          baseNow
        );
        await markRewardStatus(caseDb, { id: "loyalty-case-1" }, badStatus, baseNow + 1000);
      }
    });
    eq(loyalCase.status, "skipped", `loyalty_rewards status=${badStatus} skips reminder`);
    eq(loyalCase.resendCalls.length, 0, `loyalty_rewards status=${badStatus} sends no email`);
  }

  // 4e. Redeemed or revoked referral_attributions is skipped
  for (const mode of ["redeemed", "revoked"]) {
    const refCase = await runDrainCase({
      source: "referral",
      promoId: `promo_ref_${mode}`,
      beforeDrain: async (caseDb, _caseEnv, exp) => {
        const { saveReferralAttribution } = await import("../workers/state/referrals.js");
        await saveReferralAttribution(
          caseDb,
          {
            referredSessionId: "cs_ref_case_1",
            referrerCanonical: "shopper@example.com",
            referrerEmailHash: await state.hashEmail("shopper@example.com"),
            referredCanonicalHash: await state.hashEmail("friend@example.com"),
            friendCode: "FRIEND5",
            friendPromoId: "promo_f_1",
            rewardPromoId: `promo_ref_${mode}`,
            rewardCode: "REMIND5",
            rewardEmailId: null,
            rewardExpiresAt: exp,
            status: "rewarded"
          },
          baseNow
        );
        if (mode === "redeemed") {
          await markReferralRewardRedeemed(caseDb, `promo_ref_${mode}`, baseNow + 1000);
        } else {
          await markReferralAttributionRevoked(caseDb, "cs_ref_case_1", baseNow + 1000, "revoked");
        }
      }
    });
    eq(refCase.status, "skipped", `referral_attributions status=${mode} skips reminder`);
    eq(refCase.resendCalls.length, 0, `referral_attributions status=${mode} sends no email`);
  }

  // 4f. Welcome code skipped when shopper placed an order in order_signals
  const welcomeOrderCase = await runDrainCase({
    source: "welcome",
    promoId: "promo_welcome_ordered",
    beforeDrain: async (caseDb) => {
      await state.recordOrder(
        caseDb,
        { orderId: "cs_first_order", email: "shopper@example.com", productIds: ["sleep-salve"] },
        baseNow + 5000
      );
    }
  });
  eq(
    welcomeOrderCase.status,
    "skipped",
    "welcome reminder skipped when order_signals has an order"
  );
  eq(welcomeOrderCase.resendCalls.length, 0, "welcome reminder sends no email after order");

  // 4g. Birthday code skipped when redeemed in promo_redemptions
  const bdayRedeemedCase = await runDrainCase({
    source: "birthday",
    promoId: "promo_bday_d1_used",
    beforeDrain: async (caseDb) => {
      await reservePromoRedemption(
        caseDb,
        {
          sessionId: "cs_bday_stack",
          promoId: "promo_bday_d1_used",
          code: "REMIND5",
          maxPromoRedemptions: 1
        },
        baseNow + 2000
      );
      await commitPromoRedemption(caseDb, "cs_bday_stack", baseNow + 3000);
    }
  });
  eq(
    bdayRedeemedCase.status,
    "skipped",
    "birthday reminder skipped when redeemed in promo_redemptions"
  );
  eq(
    bdayRedeemedCase.resendCalls.length,
    0,
    "birthday reminder sends no email when redeemed in D1"
  );

  // 4h. Stripe live check: 404/inactive/redeemed skip permanently; transient 5xx/429/network retry via markEmailFailed without aborting the batch
  const stripeNotFound = await runDrainCase({
    source: "loyalty",
    promoId: "promo_stripe_404",
    promoGet: () => null
  });
  eq(stripeNotFound.status, "skipped", "Stripe 404 marks reminder permanently skipped");
  eq(stripeNotFound.resendCalls.length, 0, "Stripe 404 sends no email");

  const stripeInactive = await runDrainCase({
    source: "loyalty",
    promoId: "promo_stripe_off",
    promoGet: () => ({ id: "promo_stripe_off", active: false, times_redeemed: 0 })
  });
  eq(stripeInactive.status, "skipped", "Stripe active=false skips reminder");
  eq(stripeInactive.resendCalls.length, 0, "Stripe active=false sends no email");

  const stripeRedeemed = await runDrainCase({
    source: "birthday",
    promoId: "promo_stripe_used",
    promoGet: () => ({ id: "promo_stripe_used", active: true, times_redeemed: 1 })
  });
  eq(stripeRedeemed.status, "skipped", "Stripe times_redeemed>0 skips reminder");
  eq(stripeRedeemed.resendCalls.length, 0, "Stripe times_redeemed>0 sends no email");

  // Regression: transient Stripe 503/429/network failure marks failed (retriable) and does NOT abort sibling rows
  for (const [label, promoFail] of [
    [
      "503",
      () => ({
        __response: {
          ok: false,
          status: 503,
          json: async () => ({ error: { message: "upstream unavailable" } })
        }
      })
    ],
    [
      "429",
      () => ({
        __response: {
          ok: false,
          status: 429,
          json: async () => ({ error: { message: "rate limited" } })
        }
      })
    ],
    [
      "network error",
      () => {
        throw new Error("simulated Stripe connection reset");
      }
    ]
  ]) {
    const batchEnv = await makeEnv();
    const batchDb = batchEnv.STATE_DB;
    const exp = Math.floor(baseNow / 1000) + 30 * 86400;
    const drainAt = exp * 1000 - leadMs + 1000;
    await mod.scheduleRewardExpiryReminder(
      batchDb,
      {
        id: "reward-expiry-reminder:loyalty:transient-1",
        email: "retry-me@example.com",
        source: "loyalty",
        code: "RETRY5",
        promoId: "promo_transient_fail",
        amountCents: 500,
        expiresAt: exp
      },
      baseNow
    );
    await mod.scheduleRewardExpiryReminder(
      batchDb,
      {
        id: "reward-expiry-reminder:loyalty:healthy-2",
        email: "healthy-sibling@example.com",
        source: "loyalty",
        code: "HEALTHY5",
        promoId: "promo_healthy_sibling",
        amountCents: 500,
        expiresAt: exp
      },
      baseNow + 1
    );

    let firstSummary;
    await withMocks(
      async (calls) => {
        firstSummary = await mod.drainEmailQueue(batchEnv, noCtx, drainAt, 25);
        eq(
          calls.resend.length,
          1,
          `Stripe ${label}: healthy sibling still sends in the same batch`
        );
        eq(
          calls.resend[0].message.to,
          "healthy-sibling@example.com",
          `Stripe ${label}: healthy sibling receives its email`
        );
      },
      {
        content: { site: { enableRewardExpiryReminders: true } },
        promoGet: (pid) => {
          if (pid === "promo_transient_fail") return promoFail();
          return { id: pid, active: true, times_redeemed: 0 };
        }
      }
    );
    eq(firstSummary.failed, 1, `Stripe ${label}: transient row counted as failed`);
    eq(firstSummary.sent, 1, `Stripe ${label}: sibling row counted as sent`);
    const failedRow = await batchDb
      .prepare("SELECT status, attempts, send_after, sent_at FROM email_queue WHERE id = ?")
      .bind("reward-expiry-reminder:loyalty:transient-1")
      .first();
    eq(failedRow.status, "pending", `Stripe ${label}: transient row stays pending for retry`);
    eq(failedRow.attempts, 1, `Stripe ${label}: attempts incremented to 1`);
    eq(
      failedRow.sent_at,
      drainAt,
      `Stripe ${label}: failure timestamp recorded for next cron tick`
    );

    // Next hourly cron tick when Stripe recovers: retried row sends cleanly
    await withMocks(
      async (calls) => {
        const retrySummary = await mod.drainEmailQueue(batchEnv, noCtx, drainAt + 3600000, 25);
        eq(retrySummary.sent, 1, `Stripe ${label}: row succeeds on retry after Stripe recovers`);
        eq(calls.resend.length, 1, `Stripe ${label}: retried row sends once`);
        eq(calls.resend[0].message.to, "retry-me@example.com", `Stripe ${label}: sent to buyer`);
      },
      {
        content: { site: { enableRewardExpiryReminders: true } },
        promoGet: (pid) => ({ id: pid, active: true, times_redeemed: 0 })
      }
    );
  }

  // 4i. Topic opt-outs: birthday topic controls birthday reminders; lifecycle controls welcome/loyalty/referral
  const bdayOptOut = await runDrainCase({
    source: "birthday",
    beforeDrain: async (caseDb) => {
      await state.setEmailPreferences(
        caseDb,
        "shopper@example.com",
        { lifecycle: true, restock: true, market: true, birthday: false },
        baseNow + 1000
      );
    }
  });
  eq(bdayOptOut.status, "skipped", "opting out of birthday skips birthday expiry reminder");
  eq(bdayOptOut.resendCalls.length, 0, "opting out of birthday sends no birthday reminder");

  const lifecycleOptOutBdayOk = await runDrainCase({
    source: "birthday",
    beforeDrain: async (caseDb) => {
      await state.setEmailPreferences(
        caseDb,
        "shopper@example.com",
        { lifecycle: false, restock: true, market: true, birthday: true },
        baseNow + 1000
      );
    }
  });
  eq(
    lifecycleOptOutBdayOk.status,
    "sent",
    "opting out of lifecycle does NOT block birthday expiry reminder"
  );

  for (const lifecycleSource of ["welcome", "loyalty", "referral"]) {
    const lcOptOut = await runDrainCase({
      source: lifecycleSource,
      beforeDrain: async (caseDb) => {
        await state.setEmailPreferences(
          caseDb,
          "shopper@example.com",
          { lifecycle: false, restock: true, market: true, birthday: true },
          baseNow + 1000
        );
      }
    });
    eq(
      lcOptOut.status,
      "skipped",
      `opting out of lifecycle skips ${lifecycleSource} expiry reminder`
    );
    eq(
      lcOptOut.resendCalls.length,
      0,
      `opting out of lifecycle sends no ${lifecycleSource} expiry reminder`
    );
  }
}

(async () => {
  await testRetentionState();
  await testCreatePromotionCode();
  await testTemplates();
  await testScheduleAndDrain();
  await testBirthdayJob();
  await testLoyalty();
  await testRoutes();
  await testCheckoutSessionParams();
  await testWebhookWiring();
  await testCron();
  await testShipNotice();
  await testUsageGuideControls();
  await testReplenishmentFlow();
  await testTopicPreferenceCenter();
  await testPreferenceCenterHardening();
  await testRedTeamSuppressionAndLoyalty();
  await testBatch57PerfOptimizations();
  await testItemizedRecoveryAndFollowup();
  await testWinbackFlow();
  await testPickupRemindersHardening();
  await testRewardExpiryReminders();
  testConfig();
  await testFrontEnd();

  const { resetSchemaMemo } = await import("../workers/state/migrations.js");
  resetSchemaMemo();

  if (passed === 0) {
    console.error(
      "\nworker-retention.test.js: NO assertions ran -- that is a failure, not a pass."
    );
    process.exit(1);
  }
  console.log(`\nworker-retention.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})().catch((err) => {
  console.error("worker-retention.test.js crashed:", err);
  process.exit(1);
});
