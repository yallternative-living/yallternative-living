/**
 * @fileoverview Unit tests for the back-in-stock automation:
 *   - workers/state/restock-signups.js  (D1: signups, de-duplication, pending
 *                                        reads, the notified flag)
 *   - workers/routes/restock.js         (POST /api/restock, runRestockAlerts,
 *                                        runLowStockCheck, the templates)
 *
 * Same harness as scripts/worker-retention.test.js: no network, no wrangler.
 * D1 is emulated on `node:sqlite` (scripts/lib/d1-emulator.js) and only Resend
 * and the site's own JSON are mocked, so the route is driven through the REAL
 * entrypoint (workers/checkout.js's default export) rather than by calling the
 * handler directly -- the router wiring is part of what is under test.
 *
 * The cron jobs are called on the module they live in, with an explicit `now`,
 * because the `scheduled` handler that calls them is covered by
 * worker-retention.test.js and re-driving the whole tick here would test the
 * other agents' jobs, not this one.
 *
 * Run: node scripts/worker-restock.test.js
 */

const { DatabaseSync } = require("node:sqlite");
const { makeD1 } = require("./lib/d1-emulator.js");
const { createIpGenerator, createWorkerEnvFactory } = require("./lib/worker-test-env.js");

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

/* ==========================================================================
   Fixtures and harness
   ========================================================================== */

const SITE = "https://yallternativeliving.com";
const SIGNING_SECRET = "restock-suite-signing-secret";

/**
 * Shaped exactly like products.json, and deliberately covering every
 * availability spelling the real catalogue uses:
 *   sleep-salve      -- no `stock` key at all (made to order: always buyable)
 *   frankincense-salve -- stock: null (the CMS writes this; NOT zero)
 *   tank-top         -- stock: 2   (buyable, and low)
 *   last-three-balm  -- stock: 3   (buyable, and exactly at the threshold)
 *   sold-out-soak    -- stock: 0   (not buyable, and low)
 *   retired-tee      -- inStock: false with units on hand
 *   sugar-scrub      -- comingSoon (never buyable, never "low")
 */
const mockCatalog = {
  products: [
    { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 18 },
    { id: "frankincense-salve", name: "Frankincense Salve", category: "salves", stock: null },
    { id: "tank-top", name: "Y'all Tank Top", category: "apparel", stock: 2, inStock: true },
    { id: "last-three-balm", name: "Last Three Balm", category: "salves", stock: 3 },
    { id: "sold-out-soak", name: "Sold Out Soak", category: "soaks", stock: 0 },
    { id: "retired-tee", name: "Retired Tee", category: "apparel", stock: 5, inStock: false },
    { id: "sugar-scrub", name: "Sugar Scrub", category: "body", stock: 1, comingSoon: true }
  ],
  bundles: [],
  shop: { freeShippingThreshold: 40 }
};

const INTRO = "Good news: the thing you asked me to watch is back on the shelf.";

const mockContent = {
  site: {
    enableRestockAlerts: true,
    enableLowStockAlerts: true,
    automations: { lowStockThreshold: 3, restockEmailIntro: INTRO }
  }
};

/** 2026-09-02 13:00 UTC = 09:00 America/New_York (EDT). */
const NINE_AM_NY = Date.parse("2026-09-02T13:00:00Z");
/** 2026-09-02 10:00 UTC = 06:00 America/New_York. */
const SIX_AM_NY = Date.parse("2026-09-02T10:00:00Z");
/** The next NY day, still after 08:00. */
const NEXT_DAY_NY = Date.parse("2026-09-03T13:00:00Z");

const freshIp = createIpGenerator("198.51.100");

const makeEnv = createWorkerEnvFactory({
  giftCardLedger: false,
  defaults: {
    SITE_ORIGIN: SITE,
    RESEND_API_KEY: "re_test_restock",
    MAGIC_LINK_SECRET: SIGNING_SECRET,
    RESTOCK_NOTIFY_EMAIL: "shop@yallternativeliving.com"
  }
});

/**
 * Swap global.fetch for a recorder answering products.json, content.json and
 * Resend. Everything sent is captured.
 */
async function withMocks(fn, options = {}) {
  const original = global.fetch;
  const calls = { resend: [] };
  const content = options.content || mockContent;
  const catalog = options.catalog || mockCatalog;
  global.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes("products.json")) {
      if (options.catalogDown) return { ok: false, status: 500, json: async () => ({}) };
      return { ok: true, clone: () => ({ body: null }), json: async () => catalog };
    }
    if (u.includes("content.json")) {
      return { ok: true, clone: () => ({ body: null }), json: async () => content };
    }
    if (u.includes("events.json")) {
      if (options.events) {
        return { ok: true, clone: () => ({ body: null }), json: async () => options.events };
      }
      return { ok: true, clone: () => ({ body: null }), json: async () => ({ workshops: [] }) };
    }
    if (u.includes("api.resend.com")) {
      calls.resend.push({
        message: JSON.parse((opts && opts.body) || "{}"),
        headers: (opts && opts.headers) || {}
      });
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

/** Records console output instead of printing it, so it can be asserted on. */
async function withConsole(fn) {
  const lines = [];
  const originals = {};
  for (const level of ["log", "warn", "error"]) {
    originals[level] = console[level];
    console[level] = (...args) => lines.push(args.map((a) => String(a)).join(" "));
  }
  try {
    const value = await fn(lines);
    return { value, lines };
  } finally {
    for (const level of Object.keys(originals)) console[level] = originals[level];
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

const noCtx = { waitUntil: () => {} };

function rows(env, sql, ...params) {
  return env.STATE_DB._raw.prepare(sql).all(...params);
}

/** Every console line produced by a job, for the "no PII in logs" assertion. */
const allLogLines = [];

/* ==========================================================================
   1. workers/state/restock-signups.js
   ========================================================================== */

async function testSignupStore() {
  console.log("\n1. restock-signups.js (D1: store, de-duplicate, pending, notified)");
  const mod = await import("../workers/state/restock-signups.js");
  const { applyMigrations, resetSchemaMemo } = await import("../workers/migrations-runner.js");
  resetSchemaMemo();
  const db = makeD1(new DatabaseSync(":memory:"));
  await applyMigrations(db);

  const first = await mod.addRestockSignup(db, {
    productId: "sleep-salve",
    email: " Shopper@Example.COM "
  });
  eq(first, { stored: true, duplicate: false }, "a new signup is stored");

  const again = await mod.addRestockSignup(db, {
    productId: "sleep-salve",
    email: "shopper@example.com"
  });
  eq(
    again,
    { stored: false, duplicate: true },
    "the SAME product + address is a no-op, not an error -- UNIQUE(product_id,email)"
  );
  const stored = db._raw.prepare("SELECT email, notified_at FROM restock_signups").all();
  eq(stored.length, 1, "and there is still exactly one row");
  eq(stored[0].email, "shopper@example.com", "the address is stored lower-cased and trimmed");
  eq(stored[0].notified_at, null, "notified_at starts NULL -- that is the pending flag");

  await mod.addRestockSignup(db, { productId: "sleep-salve", email: "other@example.com" });
  await mod.addRestockSignup(db, { productId: "tank-top", email: "shopper@example.com" });
  eq(
    await mod.pendingRestockCounts(db),
    [
      { productId: "sleep-salve", variant: "", waiting: 2 },
      { productId: "tank-top", variant: "", waiting: 1 }
    ],
    "pendingRestockCounts groups the un-notified rows by (product, variant)"
  );
  eq(
    await mod.pendingRestockCountsFor(db, ["sleep-salve"]),
    [{ productId: "sleep-salve", waiting: 2 }],
    "pendingRestockCountsFor filters to requested productIds"
  );
  eq(
    await mod.pendingRestockCountsFor(db, ["tank-top", "non-existent"]),
    [{ productId: "tank-top", waiting: 1 }],
    "pendingRestockCountsFor returns only matching un-notified products"
  );
  eq(
    await mod.pendingRestockCountsFor(db, []),
    [],
    "pendingRestockCountsFor returns empty array for empty productIds"
  );
  eq(
    await mod.pendingRestockCountsFor(null, ["sleep-salve"]),
    [],
    "pendingRestockCountsFor returns empty array when db is missing"
  );

  const pending = await mod.pendingRestockSignups(db, "sleep-salve", 1);
  eq(pending.length, 1, "pendingRestockSignups honours its limit");
  await mod.markRestockNotified(db, pending[0].id, 1770000000000);
  eq(
    await mod.pendingRestockCountsFor(db, ["sleep-salve"]),
    [{ productId: "sleep-salve", waiting: 1 }],
    "a notified row drops out of the pending count"
  );
  eq(
    db._raw.prepare("SELECT notified_at FROM restock_signups WHERE id = ?").get(pending[0].id)
      .notified_at,
    1770000000000,
    "markRestockNotified writes the timestamp"
  );

  // Re-signing up after notification resets notified_at = NULL for the next batch
  const reSignupAt = 1770000005000;
  const reSignup = await mod.addRestockSignup(
    db,
    { productId: "sleep-salve", email: pending[0].email },
    reSignupAt
  );
  eq(
    reSignup,
    { stored: true, duplicate: false },
    "re-signing up after notification resets notified_at for the next batch"
  );
  const reRow = db._raw
    .prepare("SELECT id, created_at, notified_at FROM restock_signups WHERE id = ?")
    .get(pending[0].id);
  eq(reRow.notified_at, null, "re-signup clears notified_at back to NULL");
  eq(reRow.created_at, reSignupAt, "re-signup updates created_at to the new signup timestamp");
  eq(
    await mod.pendingRestockCountsFor(db, ["sleep-salve"]),
    [{ productId: "sleep-salve", waiting: 2 }],
    "re-signed shopper returns to pendingRestockCountsFor"
  );

  // Duplicate pending signup stays idempotent (no update while notified_at IS NULL)
  const dupPending = await mod.addRestockSignup(
    db,
    { productId: "sleep-salve", email: pending[0].email },
    reSignupAt + 4000
  );
  eq(
    dupPending,
    { stored: false, duplicate: true },
    "duplicate pending signup remains an idempotent no-op after re-signup"
  );
  eq(
    db._raw.prepare("SELECT created_at FROM restock_signups WHERE id = ?").get(pending[0].id)
      .created_at,
    reSignupAt,
    "duplicate pending signup does not overwrite created_at"
  );

  // Variant-scoped re-signup after notification resets only that variant row
  await mod.addRestockSignup(
    db,
    { productId: "tank-top", variant: "L", email: "variant-repeat@example.com" },
    1770000001000
  );
  const varPending = await mod.pendingRestockSignups(db, "tank-top", 10, "L");
  eq(varPending.length, 1, "variant signup starts pending");
  await mod.markRestockNotified(db, varPending[0].id, 1770000002000);
  eq(
    await mod.pendingRestockSignups(db, "tank-top", 10, "L"),
    [],
    "notified variant signup leaves pending queue"
  );
  const varAgain = await mod.addRestockSignup(
    db,
    { productId: "tank-top", variant: "L", email: "variant-repeat@example.com" },
    1770000006000
  );
  eq(
    varAgain,
    { stored: true, duplicate: false },
    "previously notified variant shopper can re-subscribe for the next batch"
  );
  eq(
    (await mod.pendingRestockSignups(db, "tank-top", 10, "L")).length,
    1,
    "re-subscribed variant signup re-enters pendingRestockSignups"
  );

  let threw = false;
  try {
    await mod.addRestockSignup(db, { productId: "sleep-salve", email: "not-an-address" });
  } catch {
    threw = true;
  }
  assert(threw, "an address that will not normalise is refused rather than stored");

  threw = false;
  try {
    await mod.addRestockSignup(db, { productId: "", email: "shopper@example.com" });
  } catch {
    threw = true;
  }
  assert(threw, "an empty product id is refused");

  eq(mod.RESTOCK_BATCH_LIMIT, 50, "the per-tick batch cap is 50");
}

/* ==========================================================================
   2. POST /api/restock -- through the real router
   ========================================================================== */

async function testRoute() {
  console.log("\n2. POST /api/restock (router, honeypot, validation, storage)");
  const worker = (await import("../workers/checkout.js")).default;

  await withMocks(async (calls) => {
    const env = await makeEnv();
    const { lines } = await withConsole(async () => {
      const res = await worker.fetch(
        post("/api/restock", { email: "Shopper@Example.com", product_id: "sold-out-soak" }),
        env,
        noCtx
      );
      const body = await res.json();
      eq(res.status, 200, "a valid signup answers 200");
      eq(body.success, true, "the response still carries {success: true} for the modal");
      assert(
        typeof body.message === "string" && body.message.includes("notify"),
        "and the same {message} confirmation string the restock modal renders"
      );
    });
    allLogLines.push(...lines);

    eq(calls.resend.length, 1, "the owner is still notified by email");
    eq(
      calls.resend[0].message.to,
      "shop@yallternativeliving.com",
      "to RESTOCK_NOTIFY_EMAIL, as before"
    );
    eq(
      calls.resend[0].message.reply_to,
      "Shopper@Example.com",
      "with the requester as reply-to, never as From"
    );

    const stored = rows(env, "SELECT product_id, email, notified_at FROM restock_signups");
    eq(stored.length, 1, "AND the signup is now stored for the alert job");
    eq(stored[0].product_id, "sold-out-soak", "under the product id");
    eq(stored[0].email, "shopper@example.com", "with the address lower-cased");
    eq(stored[0].notified_at, null, "pending");

    // --- de-duplication over the route ------------------------------------
    const dupe = await withConsole(() =>
      worker.fetch(
        post("/api/restock", { email: "shopper@example.com", product_id: "sold-out-soak" }),
        env,
        noCtx
      )
    );
    allLogLines.push(...dupe.lines);
    eq(dupe.value.status, 200, "signing up twice is a success, not an error");
    eq(
      rows(env, "SELECT id FROM restock_signups").length,
      1,
      "and stores no second row -- the shopper hears from us once"
    );

    // --- unknown product ---------------------------------------------------
    const unknown = await withConsole(() =>
      worker.fetch(
        post("/api/restock", { email: "shopper@example.com", product_id: "not-a-product" }),
        env,
        noCtx
      )
    );
    allLogLines.push(...unknown.lines);
    eq(unknown.value.status, 400, "a product the catalogue does not know is refused");
    eq(
      rows(env, "SELECT id FROM restock_signups").length,
      1,
      "and nothing is stored for it -- a row nothing can ever match is not kept"
    );

    // --- the product NAME is accepted too (the documented {email, product}) -
    const byName = await withConsole(() =>
      worker.fetch(
        post("/api/restock", { email: "byname@example.com", product: "Sold Out Soak" }),
        env,
        noCtx
      )
    );
    allLogLines.push(...byName.lines);
    eq(byName.value.status, 200, "the display name resolves to the product id");
    eq(
      rows(env, "SELECT product_id FROM restock_signups WHERE email = ?", "byname@example.com")[0]
        .product_id,
      "sold-out-soak",
      "and is stored as the id, not the name"
    );

    // --- honeypot ----------------------------------------------------------
    const before = calls.resend.length;
    const hp = await withConsole(() =>
      worker.fetch(
        post("/api/restock", {
          email: "bot@example.com",
          product_id: "sold-out-soak",
          website_hp: "gotcha"
        }),
        env,
        noCtx
      )
    );
    allLogLines.push(...hp.lines);
    const hpBody = await hp.value.json();
    eq(hp.value.status, 200, "the honeypot still gets a 200");
    eq(hpBody.success, true, "with the same success shape a person gets");
    eq(calls.resend.length, before, "but nothing is emailed");
    eq(
      rows(env, "SELECT id FROM restock_signups WHERE email = ?", "bot@example.com").length,
      0,
      "AND NOTHING IS STORED -- the honeypot must not fill the alert list"
    );

    // --- invalid address ---------------------------------------------------
    const bad = await withConsole(() =>
      worker.fetch(post("/api/restock", { email: "nope", product_id: "sold-out-soak" }), env, noCtx)
    );
    allLogLines.push(...bad.lines);
    eq(bad.value.status, 400, "an invalid address is still a 400");
    eq(rows(env, "SELECT id FROM restock_signups").length, 2, "and stores nothing");
  });

  // --- no STATE_DB: the old behaviour, a log line, and never a 500 ---------
  await withMocks(async (calls) => {
    const env = await makeEnv();
    delete env.STATE_DB;
    const { value: res, lines } = await withConsole(() =>
      worker.fetch(
        post("/api/restock", { email: "shopper@example.com", product_id: "sold-out-soak" }),
        env,
        noCtx
      )
    );
    allLogLines.push(...lines);
    eq(res.status, 200, "with no STATE_DB the route still answers 200, never a 500");
    eq(calls.resend.length, 1, "and the owner is still notified");
    assert(
      lines.some((l) => l.includes("STATE_DB is not bound")),
      "and it says so in the log rather than failing silently"
    );
  });

  // --- no RESEND_API_KEY: still a 503, still nothing stored ----------------
  await withMocks(async () => {
    const env = await makeEnv();
    delete env.RESEND_API_KEY;
    const { value: res, lines } = await withConsole(() =>
      worker.fetch(
        post("/api/restock", { email: "shopper@example.com", product_id: "sold-out-soak" }),
        env,
        noCtx
      )
    );
    allLogLines.push(...lines);
    eq(res.status, 503, "an unconfigured Resend key is still a 503, not a cheerful lie");
    eq(
      rows(env, "SELECT id FROM restock_signups").length,
      0,
      "and no row is stored for a request that was refused"
    );
  });

  // --- rate limit ----------------------------------------------------------
  await withMocks(async () => {
    const env = await makeEnv();
    const ip = "203.0.113.77";
    let last = null;
    // Pin Date.now so the 6-request burst stays inside one 60s fixed window
    // and never flakes when CI crosses a wall-clock minute boundary.
    const realNow = Date.now;
    Date.now = () => NINE_AM_NY;
    try {
      await withConsole(async () => {
        for (let i = 0; i < 6; i += 1) {
          last = await worker.fetch(
            post(
              "/api/restock",
              { email: `person${i}@example.com`, product_id: "sold-out-soak" },
              { "X-Forwarded-For": ip }
            ),
            env,
            noCtx
          );
        }
      });
    } finally {
      Date.now = realNow;
    }
    eq(last.status, 429, "the 6th request from one IP inside a minute is rate limited");
    eq(
      rows(env, "SELECT id FROM restock_signups").length,
      5,
      "and the limited request stored nothing"
    );
  });
}

/* ==========================================================================
   3. Templates and the stock predicate
   ========================================================================== */

async function testTemplatesAndStock() {
  console.log("\n3. Templates, isVariantInStock and stockLevel");
  const mod = await import("../workers/routes/restock.js");

  eq(mod.stockLevel({ stock: 4 }), 4, "a numeric stock reads as itself");
  eq(mod.stockLevel({ stock: 0 }), 0, "zero is zero");
  eq(mod.stockLevel({}), null, "a missing stock field is null -- 'not counted', not zero");
  eq(mod.stockLevel({ stock: null }), null, "an explicit null is 'not counted' too");
  eq(mod.stockLevel({ stock: "" }), null, "so is an empty string from the CMS");

  eq(
    mod.isVariantInStock({ id: "a" }, ""),
    true,
    "a product with no stock field is buyable (made to order)"
  );
  eq(mod.isVariantInStock({ stock: 2 }, ""), true, "units on hand is buyable");
  eq(mod.isVariantInStock({ stock: 0 }, ""), false, "zero units is not");
  eq(
    mod.isVariantInStock({ stock: 5, inStock: false }, ""),
    false,
    "inStock:false beats a unit count"
  );
  eq(
    mod.isVariantInStock({ stock: 5, comingSoon: true }, ""),
    false,
    "comingSoon is never buyable"
  );
  eq(mod.isVariantInStock(null, ""), false, "an unknown product is never buyable");

  const alert = mod.restockAlertEmail(
    { id: "sleep-salve", name: "Sleep Salve" },
    INTRO,
    "https://example.test"
  );
  assert(alert.subject.includes("Sleep Salve"), "the alert subject names the product");
  assert(alert.html.includes(INTRO), "the CMS intro line is the opening line of the HTML body");
  assert(alert.text.includes(INTRO), "and of the text body");
  assert(
    alert.html.includes("https://example.test/products/sleep-salve.html"),
    "the product page link is <SITE_ORIGIN>/products/<id>.html"
  );
  assert(
    alert.text.includes("https://example.test/products/sleep-salve.html"),
    "in the text part too"
  );
  const noIntro = mod.restockAlertEmail({ id: "x", name: "X" }, "", SITE);
  assert(
    noIntro.html.includes(mod.DEFAULT_RESTOCK_INTRO),
    "an unset restockEmailIntro falls back to a written default, never an empty paragraph"
  );

  const low = mod.lowStockEmail(
    [
      { id: "sold-out-soak", name: "Sold Out Soak", stock: 0, waiting: 4 },
      { id: "tank-top", name: "Y'all Tank Top", stock: 2, waiting: 0 }
    ],
    3,
    SITE
  );
  assert(low.subject.includes("2 items"), "the low-stock subject counts the products");
  assert(low.subject.includes("3"), "and names the threshold");
  assert(low.html.includes("Sold Out Soak") && low.html.includes("0 left"), "rows carry the count");
  assert(low.html.includes("4</strong> waiting"), "and how many shoppers are waiting");
  assert(low.text.includes("nobody waiting"), "a product with no waiting list says so plainly");
}

/* ==========================================================================
   4. runRestockAlerts
   ========================================================================== */

async function seed(env, pairs, now = 1770000000000) {
  const { addRestockSignup } = await import("../workers/state/restock-signups.js");
  let i = 0;
  for (const [productId, email] of pairs) {
    i += 1;
    await addRestockSignup(env.STATE_DB, { productId, email }, now + i);
  }
}

async function testRestockAlerts() {
  console.log("\n4. runRestockAlerts (in stock only, suppression, batch, idempotency)");
  const mod = await import("../workers/routes/restock.js");
  const { hashEmail } = await import("../workers/state/retention.js");

  // --- the happy path -----------------------------------------------------
  await withMocks(async (calls) => {
    const env = await makeEnv();
    await seed(env, [
      ["sleep-salve", "waiting@example.com"],
      ["frankincense-salve", "second@example.com"],
      ["sold-out-soak", "patient@example.com"],
      ["retired-tee", "hopeful@example.com"],
      ["sugar-scrub", "early@example.com"],
      ["deleted-product", "orphan@example.com"]
    ]);
    const { value: summary, lines } = await withConsole(() =>
      mod.runRestockAlerts(env, noCtx, NINE_AM_NY)
    );
    allLogLines.push(...lines);

    eq(summary.sent, 2, "only the two in-stock products are emailed");
    const recipients = calls.resend.map((c) => c.message.to).sort();
    eq(
      recipients,
      ["second@example.com", "waiting@example.com"],
      "the sold-out, coming-soon, inStock:false and unknown products send NOTHING"
    );

    const sent = calls.resend.find((c) => c.message.to === "waiting@example.com");
    assert(sent.message.subject.includes("Sleep Salve"), "the subject names the product");
    assert(sent.message.html.includes(INTRO), "the body opens with the CMS intro line");
    assert(
      sent.message.html.includes(`${SITE}/products/sleep-salve.html`),
      "and links to the product page"
    );
    assert(
      /\/api\/unsubscribe\?t=[a-f0-9]{32}\.[a-f0-9]{32}/.test(
        sent.message.headers["List-Unsubscribe"]
      ),
      "it carries the same signed unsubscribe link every marketing email carries"
    );
    eq(
      sent.message.headers["List-Unsubscribe-Post"],
      "List-Unsubscribe=One-Click",
      "with the RFC 8058 one-click header"
    );
    assert(
      sent.message.html.includes("unsubscribe") || sent.message.text.includes("unsubscribe"),
      "and the visible opt-out line in the body"
    );
    eq(
      sent.headers["Idempotency-Key"],
      `restock-sleep-salve-${await hashEmail("waiting@example.com")}`,
      "the idempotency key is restock-<product>-<sha256 of the address>"
    );
    assert(
      !sent.headers["Idempotency-Key"].includes("waiting@example.com"),
      "-- a hash, never the address itself"
    );

    const notified = rows(
      env,
      "SELECT product_id, notified_at FROM restock_signups WHERE notified_at IS NOT NULL"
    );
    eq(notified.length, 2, "the two sent rows have notified_at set");
    eq(
      rows(
        env,
        "SELECT id FROM restock_signups WHERE product_id = ? AND notified_at IS NULL",
        "sold-out-soak"
      ).length,
      1,
      "and the sold-out product's signup is still pending, waiting for the restock"
    );

    // --- a second tick sends nothing more --------------------------------
    const before = calls.resend.length;
    const second = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY));
    allLogLines.push(...second.lines);
    eq(calls.resend.length, before, "a second tick emails nobody twice -- notified_at is the gate");
    eq(second.value.sent, 0, "and the summary says so");
  });

  // --- suppression ---------------------------------------------------------
  await withMocks(async (calls) => {
    const env = await makeEnv();
    const { suppressEmail } = await import("../workers/state/retention.js");
    await suppressEmail(env.STATE_DB, "gone@example.com");
    await seed(env, [
      ["sleep-salve", "gone@example.com"],
      ["sleep-salve", "here@example.com"]
    ]);
    const { value: summary, lines } = await withConsole(() =>
      mod.runRestockAlerts(env, noCtx, NINE_AM_NY)
    );
    allLogLines.push(...lines);
    eq(calls.resend.length, 1, "an unsubscribed address is not emailed");
    eq(calls.resend[0].message.to, "here@example.com", "only the address still opted in is");
    eq(summary.skipped, 1, "and the skip is counted, not hidden");
    eq(
      rows(env, "SELECT id FROM restock_signups WHERE notified_at IS NULL").length,
      0,
      "the suppressed row is CLOSED too -- it is not reconsidered every hour forever"
    );
  });

  // --- unauthenticated restock signup preserves prior unsubscribes & topic opt-outs, anti-enumeration ---
  await withMocks(async (calls) => {
    const env = await makeEnv();
    const { isSuppressed, setEmailPreferences, suppressEmail, suppressionReason } =
      await import("../workers/state/retention.js");
    const worker = (await import("../workers/checkout.js")).default;
    await suppressEmail(env.STATE_DB, "unsub-restock@example.com", "unsubscribe");
    await suppressEmail(env.STATE_DB, "bounce-restock@example.com", "bounce");
    await setEmailPreferences(env.STATE_DB, "topic-optout-restock@example.com", {
      lifecycle: true,
      restock: false,
      market: false,
      birthday: false
    });

    const { value: resUnsub, lines: l1 } = await withConsole(() =>
      worker.fetch(
        post("/api/restock", { email: "unsub-restock@example.com", product_id: "sleep-salve" }),
        env,
        noCtx
      )
    );
    const { value: resBounce, lines: l2 } = await withConsole(() =>
      worker.fetch(
        post("/api/restock", { email: "bounce-restock@example.com", product_id: "sleep-salve" }),
        env,
        noCtx
      )
    );
    const { value: resTopicOptOut, lines: l3 } = await withConsole(() =>
      worker.fetch(
        post("/api/restock", {
          email: "topic-optout-restock@example.com",
          product_id: "sleep-salve"
        }),
        env,
        noCtx
      )
    );
    allLogLines.push(...l1, ...l2, ...l3);
    const bodyUnsub = await resUnsub.json();
    const bodyBounce = await resBounce.json();
    const bodyTopicOptOut = await resTopicOptOut.json();
    eq(resUnsub.status, 200, "previously unsubscribed restock signup returns 200");
    eq(resBounce.status, 200, "hard-bounced restock signup returns 200 (anti-enumeration)");
    eq(resTopicOptOut.status, 200, "per-topic opted-out restock signup returns 200");
    eq(bodyUnsub.success, true, "unsubscribed signup reports success");
    eq(bodyBounce.success, true, "hard-bounced signup reports same success shape");
    eq(bodyTopicOptOut.success, true, "per-topic opted-out signup reports same success shape");
    assert(
      !/suppressed|bounced|unsubscribed/i.test(
        `${bodyUnsub.message} ${bodyBounce.message} ${bodyTopicOptOut.message}`
      ),
      "restock signup responses never disclose prior suppression or bounce status"
    );

    eq(
      await isSuppressed(env.STATE_DB, "unsub-restock@example.com", "restock"),
      true,
      "unauthenticated restock signup preserves global unsubscribe for restock"
    );
    eq(
      await isSuppressed(env.STATE_DB, "unsub-restock@example.com", "lifecycle"),
      true,
      "unauthenticated restock signup leaves lifecycle opted out"
    );
    eq(
      await isSuppressed(env.STATE_DB, "unsub-restock@example.com", "market"),
      true,
      "unauthenticated restock signup leaves market opted out"
    );
    eq(
      await isSuppressed(env.STATE_DB, "unsub-restock@example.com", "birthday"),
      true,
      "unauthenticated restock signup leaves birthday opted out"
    );
    eq(
      await isSuppressed(env.STATE_DB, "topic-optout-restock@example.com", "restock"),
      true,
      "unauthenticated restock signup preserves per-topic restock opt-out"
    );
    eq(
      await isSuppressed(env.STATE_DB, "bounce-restock@example.com", "restock"),
      true,
      "hard-bounced address stays blocked for restock"
    );
    eq(
      await suppressionReason(env.STATE_DB, "bounce-restock@example.com"),
      "bounce",
      "hard-bounce row stays intact"
    );

    const beforeAlerts = calls.resend.length;
    const { value: summary, lines: l4 } = await withConsole(() =>
      mod.runRestockAlerts(env, noCtx, NINE_AM_NY)
    );
    allLogLines.push(...l4);
    const alertRecipients = calls.resend.slice(beforeAlerts).map((c) => c.message.to);
    eq(summary.sent, 0, "runRestockAlerts sends nothing to suppressed addresses");
    eq(summary.skipped, 3, "and skips globally unsubscribed, topic opted-out, and bounced");
    eq(alertRecipients, [], "no suppressed address is emailed");
  });

  // --- the batch bound -----------------------------------------------------
  await withMocks(async (calls) => {
    const env = await makeEnv();
    const pairs = [];
    for (let i = 0; i < 60; i += 1) pairs.push(["sleep-salve", `person${i}@example.com`]);
    await seed(env, pairs);
    const { value: summary, lines } = await withConsole(() =>
      mod.runRestockAlerts(env, noCtx, NINE_AM_NY)
    );
    allLogLines.push(...lines);
    eq(summary.sent, 50, "one tick sends at most RESTOCK_BATCH_LIMIT emails");
    eq(calls.resend.length, 50, "-- and really does stop at 50 Resend calls");
    eq(
      rows(env, "SELECT id FROM restock_signups WHERE notified_at IS NULL").length,
      10,
      "the remaining 10 stay pending and drain on the next tick"
    );
    const next = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY));
    allLogLines.push(...next.lines);
    eq(next.value.sent, 10, "which is exactly what the next tick does");
  });

  // --- a failed send is retried, not lost ----------------------------------
  await withMocks(
    async (calls) => {
      const env = await makeEnv();
      await seed(env, [["sleep-salve", "retry@example.com"]]);
      const { value: summary, lines } = await withConsole(() =>
        mod.runRestockAlerts(env, noCtx, NINE_AM_NY)
      );
      allLogLines.push(...lines);
      eq(calls.resend.length, 1, "the send was attempted");
      eq(summary.failed, 1, "and reported as deferred");
      eq(
        rows(env, "SELECT id FROM restock_signups WHERE notified_at IS NULL").length,
        1,
        "a Resend failure leaves notified_at NULL so the next tick retries it"
      );
    },
    { resendFails: true }
  );

  // --- the switches --------------------------------------------------------
  await withMocks(
    async (calls) => {
      const env = await makeEnv();
      await seed(env, [["sleep-salve", "waiting@example.com"]]);
      const { value: summary, lines } = await withConsole(() =>
        mod.runRestockAlerts(env, noCtx, NINE_AM_NY)
      );
      allLogLines.push(...lines);
      eq(summary.skipped, "disabled", "site.enableRestockAlerts:false stops the whole job");
      eq(calls.resend.length, 0, "and sends nothing");
      assert(
        lines.some((l) => l.includes("enableRestockAlerts")),
        "with a log line naming the switch"
      );
    },
    {
      content: {
        site: { enableRestockAlerts: false, automations: { restockEmailIntro: INTRO } }
      }
    }
  );

  await withMocks(async (calls) => {
    const env = await makeEnv();
    delete env.MAGIC_LINK_SECRET;
    await seed(env, [["sleep-salve", "waiting@example.com"]]);
    const { value: summary, lines } = await withConsole(() =>
      mod.runRestockAlerts(env, noCtx, NINE_AM_NY)
    );
    allLogLines.push(...lines);
    eq(
      summary.skipped,
      "unconfigured",
      "no MAGIC_LINK_SECRET means no signable unsubscribe link, so nothing is sent"
    );
    eq(calls.resend.length, 0, "quietly -- a configuration fact, not an error");
  });

  await withMocks(async (calls) => {
    const env = await makeEnv();
    delete env.RESEND_API_KEY;
    await seed(env, [["sleep-salve", "waiting@example.com"]]);
    const { value: summary, lines } = await withConsole(() =>
      mod.runRestockAlerts(env, noCtx, NINE_AM_NY)
    );
    allLogLines.push(...lines);
    eq(summary.skipped, "unconfigured", "and no RESEND_API_KEY skips too");
    eq(calls.resend.length, 0, "sending nothing");
  });

  await withMocks(async (calls) => {
    const env = await makeEnv();
    delete env.STATE_DB;
    const { value: summary, lines } = await withConsole(() =>
      mod.runRestockAlerts(env, noCtx, NINE_AM_NY)
    );
    allLogLines.push(...lines);
    eq(summary.skipped, "no-state-db", "no STATE_DB skips instead of throwing inside the cron");
    eq(calls.resend.length, 0, "and sends nothing");
  });

  // --- an unreachable catalogue sends nothing rather than guessing ---------
  await withMocks(
    async (calls) => {
      const env = await makeEnv();
      await seed(env, [["sleep-salve", "waiting@example.com"]]);
      const { value: summary, lines } = await withConsole(() =>
        mod.runRestockAlerts(env, noCtx, NINE_AM_NY)
      );
      allLogLines.push(...lines);
      eq(summary.skipped, "no-catalog", "an unreachable products.json skips the tick");
      eq(calls.resend.length, 0, "rather than emailing about a product it cannot check");
      eq(
        rows(env, "SELECT id FROM restock_signups WHERE notified_at IS NULL").length,
        1,
        "and the signup stays pending"
      );
    },
    { catalogDown: true }
  );
}

/* ==========================================================================
   5. runLowStockCheck
   ========================================================================== */

async function testLowStockCheck() {
  console.log("\n5. runLowStockCheck (once a day, 8am NY, owner only)");
  const mod = await import("../workers/routes/restock.js");

  await withMocks(async (calls) => {
    const env = await makeEnv({ ORDER_NOTIFY_EMAIL: "owner@yallternativeliving.com" });
    await seed(env, [
      ["sold-out-soak", "one@example.com"],
      ["sold-out-soak", "two@example.com"],
      ["tank-top", "three@example.com"]
    ]);

    // --- before 8am NY: nothing at all -----------------------------------
    const early = await withConsole(() => mod.runLowStockCheck(env, noCtx, SIX_AM_NY));
    allLogLines.push(...early.lines);
    eq(early.value.skipped, "too-early", "before 08:00 America/New_York the job does nothing");
    eq(calls.resend.length, 0, "and sends nothing");

    // --- the daily note ---------------------------------------------------
    const run = await withConsole(() => mod.runLowStockCheck(env, noCtx, NINE_AM_NY));
    allLogLines.push(...run.lines);
    eq(run.value.sent, 1, "at 09:00 NY the owner gets one note");
    eq(run.value.low, 3, "listing the three products at or under the threshold of 3");
    eq(calls.resend.length, 1, "one email, not one per product");

    const note = calls.resend[0];
    eq(note.message.to, "owner@yallternativeliving.com", "to ORDER_NOTIFY_EMAIL");
    assert(note.message.subject.includes("Low stock"), "with a subject that says what it is");
    assert(note.message.html.includes("Sold Out Soak"), "the zero-stock product is listed");
    assert(note.message.text.includes("Y'all Tank Top"), "so is the 2-left one");
    assert(
      note.message.html.includes("Y&#39;all Tank Top"),
      "and the HTML part escapes the apostrophe rather than emitting raw input"
    );
    assert(note.message.html.includes("Last Three Balm"), "and the one exactly at the threshold");
    assert(
      !note.message.html.includes("Sugar Scrub"),
      "a coming-soon product is NOT 'low stock' -- it has not launched"
    );
    assert(
      !note.message.html.includes("Sleep Salve") && !note.message.html.includes("Frankincense"),
      "and a product that does not count units is never low"
    );
    assert(
      note.message.text.includes("Sold Out Soak: 0 left, 2 waiting"),
      "counts the waiting list"
    );
    assert(
      note.message.text.includes("Last Three Balm: 3 left, nobody waiting"),
      "and says so plainly when nobody is waiting"
    );
    eq(
      note.headers["Idempotency-Key"],
      "low-stock-2026-09-02",
      "the idempotency key is one per New York day"
    );
    assert(
      !("List-Unsubscribe" in (note.message.headers || {})),
      "the owner's own operational note is transactional -- no unsubscribe link"
    );

    // --- once a day --------------------------------------------------------
    const second = await withConsole(() => mod.runLowStockCheck(env, noCtx, NINE_AM_NY + 3600000));
    allLogLines.push(...second.lines);
    eq(second.value.skipped, "already-ran-today", "the next hourly tick does not send again");
    eq(calls.resend.length, 1, "still one email today");
    eq(
      rows(env, "SELECT value FROM job_state WHERE job = ?", "low-stock")[0].value,
      "2026-09-02",
      "claimDaily recorded the New York day it ran"
    );

    // --- and again tomorrow -------------------------------------------------
    const tomorrow = await withConsole(() => mod.runLowStockCheck(env, noCtx, NEXT_DAY_NY));
    allLogLines.push(...tomorrow.lines);
    eq(tomorrow.value.sent, 1, "the next NY day it sends again");
    eq(calls.resend.length, 2, "two notes over two days");
    eq(
      calls.resend[1].headers["Idempotency-Key"],
      "low-stock-2026-09-03",
      "under the new day's key"
    );
  });

  // --- nothing low means no email -----------------------------------------
  await withMocks(
    async (calls) => {
      const env = await makeEnv();
      const { value: summary, lines } = await withConsole(() =>
        mod.runLowStockCheck(env, noCtx, NINE_AM_NY)
      );
      allLogLines.push(...lines);
      eq(summary.low, 0, "nothing is low");
      eq(
        calls.resend.length,
        0,
        "so no email is sent -- a daily 'all fine' trains the inbox to ignore it"
      );
    },
    {
      catalog: {
        products: [{ id: "sleep-salve", name: "Sleep Salve", stock: 40 }],
        bundles: []
      }
    }
  );

  // --- the threshold comes from the CMS ------------------------------------
  await withMocks(
    async (calls) => {
      const env = await makeEnv();
      const { value: summary, lines } = await withConsole(() =>
        mod.runLowStockCheck(env, noCtx, NINE_AM_NY)
      );
      allLogLines.push(...lines);
      eq(summary.threshold, 1, "site.automations.lowStockThreshold is honoured");
      eq(summary.low, 1, "so only the 0-left product qualifies at a threshold of 1");
      assert(calls.resend[0].message.subject.includes("under 1"), "and the subject says so");
    },
    {
      content: {
        site: { enableLowStockAlerts: true, automations: { lowStockThreshold: 1 } }
      }
    }
  );

  // --- the default threshold ------------------------------------------------
  await withMocks(
    async () => {
      const env = await makeEnv();
      const { value: summary, lines } = await withConsole(() =>
        mod.runLowStockCheck(env, noCtx, NINE_AM_NY)
      );
      allLogLines.push(...lines);
      eq(
        summary.threshold,
        mod.DEFAULT_LOW_STOCK_THRESHOLD,
        "an unset lowStockThreshold falls back to the documented default of 3"
      );
    },
    { content: { site: {} } }
  );

  // --- the switch -----------------------------------------------------------
  await withMocks(
    async (calls) => {
      const env = await makeEnv();
      const { value: summary, lines } = await withConsole(() =>
        mod.runLowStockCheck(env, noCtx, NINE_AM_NY)
      );
      allLogLines.push(...lines);
      eq(summary.skipped, "disabled", "site.enableLowStockAlerts:false stops the job");
      eq(calls.resend.length, 0, "and sends nothing");
      eq(
        rows(env, "SELECT job FROM job_state").length,
        0,
        "without burning the day, so switching it back on works the same day"
      );
    },
    { content: { site: { enableLowStockAlerts: false } } }
  );

  await withMocks(async (calls) => {
    const env = await makeEnv();
    delete env.STATE_DB;
    const { value: summary, lines } = await withConsole(() =>
      mod.runLowStockCheck(env, noCtx, NINE_AM_NY)
    );
    allLogLines.push(...lines);
    eq(summary.skipped, "no-state-db", "no STATE_DB skips instead of throwing inside the cron");
    eq(calls.resend.length, 0, "and sends nothing");
  });
}

/* ==========================================================================
   6. The logs carry no addresses
   ========================================================================== */

function testNoPiiInLogs() {
  console.log("\n6. Operational logs");
  assert(allLogLines.length > 0, "the jobs and the route did log something to assert about");
  const leaks = allLogLines.filter((line) => /[\w.+-]+@[\w-]+\.[\w.]+/.test(line));
  eq(leaks, [], "NO CONSOLE LINE CARRIES AN EMAIL ADDRESS -- logs are product ids and counts only");
}

/* ==========================================================================
   7. The cron wiring is real
   ========================================================================== */

async function testCronWiring() {
  console.log("\n7. Cron wiring");
  const fs = require("fs");
  const path = require("path");
  const source = fs.readFileSync(path.join(__dirname, "..", "workers", "checkout.js"), "utf8");
  assert(
    source.includes("runRestockAlerts(env, ctx)"),
    "the scheduled handler in checkout.js calls runRestockAlerts"
  );
  assert(
    /runLowStockCheck\(env, ctx(?:, now)?\)/.test(source),
    "and runLowStockCheck -- neither job is orphaned"
  );
  const mod = await import("../workers/routes/restock.js");
  assert(typeof mod.runRestockAlerts === "function", "runRestockAlerts is exported");
  assert(typeof mod.runLowStockCheck === "function", "runLowStockCheck is exported");
  const { value: stub } = await withConsole(() => mod.runRestockAlerts({}, noCtx));
  assert(
    stub && stub.skipped !== "not-implemented",
    "and neither is still the not-implemented stub"
  );
}

async function testLowStockUsesLiveInventory() {
  const mod = await import("../workers/routes/restock.js");
  // Static products.json still says 5 and 4, while live D1 inventory sold down to 0 and 3.
  await withMocks(
    async (calls) => {
      const env = await makeEnv();
      await env.STATE_DB.prepare(
        "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, seed_at, synced_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      )
        .bind("cream-deodorant", 0, 0, 5, 1, 1, 1)
        .run();
      await env.STATE_DB.prepare(
        "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, seed_at, synced_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      )
        .bind("shea-butter", 4, 1, 4, 1, 1, 1)
        .run();
      const { value: summary, lines } = await withConsole(() =>
        mod.runLowStockCheck(env, noCtx, NINE_AM_NY)
      );
      allLogLines.push(...lines);
      eq(summary.sent, 1, "live D1 low stock sends the daily owner note");
      eq(summary.low, 2, "sees both sold-down products even when products.json is still >= 4");
      assert(calls.resend[0].message.text.includes("Cream Deodorant: 0 left"), "flags 0 on hand");
      assert(
        calls.resend[0].message.text.includes("Shea Butter: 3 left"),
        "subtracts active reserved holds (4 - 1 = 3)"
      );
    },
    {
      catalog: {
        products: [
          { id: "cream-deodorant", name: "Cream Deodorant", stock: 5 },
          { id: "shea-butter", name: "Shea Butter", stock: 4 },
          { id: "sleep-salve", name: "Sleep Salve", stock: 20 }
        ],
        bundles: []
      }
    }
  );
}

async function testVariantRestockFlow() {
  console.log("\n8. Per-variant restock signups, validation, and targeted alerts");
  const worker = (await import("../workers/checkout.js")).default;
  const mod = await import("../workers/routes/restock.js");
  const { pendingRestockCounts } = await import("../workers/state/restock-signups.js");
  const { hashEmail } = await import("../workers/state/retention.js");

  const variantCatalog = {
    products: [
      {
        id: "tank-top",
        name: "Y'allternative Living Tank Top",
        category: "apparel",
        stock: 4,
        inStock: true,
        variants: {
          name: "Size",
          options: [
            { label: "S", priceDelta: 0, soldOut: true, stock: 0 },
            { label: "M", priceDelta: 0, soldOut: true, stock: 0 },
            { label: "L", priceDelta: 0, soldOut: false, stock: 2 },
            { label: "1X", priceDelta: 0, soldOut: false, stock: 2 }
          ]
        }
      }
    ],
    bundles: [],
    shop: { freeShippingThreshold: 40 }
  };

  let env;
  await withMocks(
    async (calls) => {
      env = await makeEnv();

      // Unknown variant is rejected with 400 and stores nothing.
      const badVar = await withConsole(() =>
        worker.fetch(
          post("/api/restock", {
            email: "multi@example.com",
            product_id: "tank-top",
            variant: "XXXL"
          }),
          env,
          noCtx
        )
      );
      allLogLines.push(...badVar.lines);
      eq(badVar.value.status, 400, "unknown variant is rejected with HTTP 400");
      eq(rows(env, "SELECT id FROM restock_signups").length, 0, "and stores no row");

      // Subscribe one email to two different sold-out sizes (case-insensitive canonicalization).
      const subS = await withConsole(() =>
        worker.fetch(
          post("/api/restock", {
            email: "multi@example.com",
            product_id: "tank-top",
            variant: " s "
          }),
          env,
          noCtx
        )
      );
      allLogLines.push(...subS.lines);
      const subSBody = await subS.value.json();
      eq(subS.value.status, 200, "variant S signup succeeds");
      assert(
        subSBody.message.includes("(S)"),
        "response message includes canonical variant label (S)"
      );

      const subM = await withConsole(() =>
        worker.fetch(
          post("/api/restock", {
            email: "multi@example.com",
            product_id: "tank-top",
            variant: "M"
          }),
          env,
          noCtx
        )
      );
      allLogLines.push(...subM.lines);
      eq(subM.value.status, 200, "same email can also subscribe to variant M of the same product");

      // Duplicate (product, variant, email) is a no-op and does not re-email owner.
      const beforeDupe = calls.resend.length;
      const dupeS = await withConsole(() =>
        worker.fetch(
          post("/api/restock", {
            email: "multi@example.com",
            product_id: "tank-top",
            variant: "S"
          }),
          env,
          noCtx
        )
      );
      allLogLines.push(...dupeS.lines);
      eq(dupeS.value.status, 200, "duplicate (product, variant, email) returns 200");
      eq(calls.resend.length, beforeDupe, "duplicate variant signup does not re-email owner");

      const stored = rows(
        env,
        "SELECT product_id, variant, email FROM restock_signups ORDER BY variant"
      );
      eq(
        stored,
        [
          { product_id: "tank-top", variant: "M", email: "multi@example.com" },
          { product_id: "tank-top", variant: "S", email: "multi@example.com" }
        ],
        "both sold-out sizes are stored with canonical variant labels"
      );
      eq(
        (await pendingRestockCounts(env.STATE_DB)).length,
        2,
        "pendingRestockCounts returns one group per (product, variant)"
      );
      assert(
        calls.resend[0].message.subject.includes("(S)"),
        "owner email subject includes the chosen variant"
      );

      // While both S and M are still sold out, runRestockAlerts sends nothing.
      const beforeTick = calls.resend.length;
      const noneReady = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY));
      allLogLines.push(...noneReady.lines);
      eq(
        noneReady.value.sent,
        0,
        "no alert sent while subscribed variants S and M remain sold out"
      );
      eq(calls.resend.length, beforeTick, "Resend is not called when subscribed variants are OOS");
    },
    { catalog: variantCatalog }
  );

  // Now restock ONLY size S while size M remains sold out.
  const restockedSCatalog = {
    ...variantCatalog,
    products: [
      {
        ...variantCatalog.products[0],
        variants: {
          name: "Size",
          options: [
            { label: "S", priceDelta: 0, soldOut: false, stock: 3 },
            { label: "M", priceDelta: 0, soldOut: true, stock: 0 },
            { label: "L", priceDelta: 0, soldOut: false, stock: 2 },
            { label: "1X", priceDelta: 0, soldOut: false, stock: 2 }
          ]
        }
      }
    ]
  };

  await withMocks(
    async (calls) => {
      const { value: summary, lines } = await withConsole(() =>
        mod.runRestockAlerts(env, noCtx, NINE_AM_NY)
      );
      allLogLines.push(...lines);
      eq(summary.sent, 1, "only the restocked variant S triggers an alert");
      eq(calls.resend.length, 1, "exactly one email sent");
      const sent = calls.resend[0];
      assert(
        sent.message.subject.includes("Y'allternative Living Tank Top (S)"),
        "alert subject includes the variant label"
      );
      assert(
        sent.message.html.includes(`${SITE}/products/tank-top.html?variant=S`),
        "HTML email links to the PDP with ?variant=S"
      );
      assert(
        sent.message.text.includes(`${SITE}/products/tank-top.html?variant=S`),
        "text email links to the PDP with ?variant=S"
      );
      eq(
        sent.headers["Idempotency-Key"],
        `restock-tank-top-s-${await hashEmail("multi@example.com")}`,
        "idempotency key includes optionKey(variant)"
      );

      const remaining = rows(env, "SELECT variant FROM restock_signups WHERE notified_at IS NULL");
      eq(remaining, [{ variant: "M" }], "size M stays pending while size S is marked notified");
    },
    { catalog: restockedSCatalog }
  );

  // Spaced variant label ("2 oz") resolves to catalog option "2oz" in both
  // findVariantOption / POST /api/restock and isVariantInStock.
  const salveCatalog = {
    products: [
      {
        id: "frankincense-salve",
        name: "Frankincense Salve",
        category: "salves",
        inStock: true,
        variants: {
          name: "Size",
          options: [
            { label: "2oz", priceDelta: 0, soldOut: false, stock: 0 },
            { label: "4oz", priceDelta: 8, soldOut: false, stock: 2 }
          ]
        }
      }
    ],
    bundles: [],
    shop: { freeShippingThreshold: 40 }
  };
  const salveEntry = salveCatalog.products[0];
  eq(
    mod.findVariantOption(salveEntry, "2 oz"),
    salveEntry.variants.options[0],
    'restock findVariantOption resolves spaced "2 oz" to catalog option "2oz"'
  );
  eq(
    mod.isVariantInStock(salveEntry, "2 oz", new Map([["frankincense-salve::2oz", 3]])),
    true,
    'isVariantInStock resolves spaced "2 oz" against live counts for "2oz"'
  );
  eq(
    mod.isVariantInStock(salveEntry, "2 oz", new Map([["frankincense-salve::2oz", 0]])),
    false,
    'isVariantInStock returns false when live count for "2oz" is 0'
  );

  const salveEnv = await makeEnv();
  await withMocks(
    async () => {
      const subSalve = await withConsole(() =>
        worker.fetch(
          post("/api/restock", {
            email: "salve-fan@example.com",
            product_id: "frankincense-salve",
            variant: "2 oz"
          }),
          salveEnv,
          noCtx
        )
      );
      allLogLines.push(...subSalve.lines);
      eq(subSalve.value.status, 200, 'POST /api/restock accepts spaced "2 oz" for "2oz" option');
      const storedSalve = rows(salveEnv, "SELECT product_id, variant, email FROM restock_signups");
      eq(
        storedSalve,
        [{ product_id: "frankincense-salve", variant: "2oz", email: "salve-fan@example.com" }],
        'POST /api/restock canonicalizes spaced "2 oz" to catalog label "2oz"'
      );
    },
    { catalog: salveCatalog }
  );
}

async function testWorkshopWaitlistFlow() {
  console.log("\n8. Workshop waitlist flow (POST /api/restock, live D1 seats, /events.html links)");
  const worker = (await import("../workers/checkout.js")).default;
  const mod = await import("../workers/routes/restock.js");
  const { hashEmail } = await import("../workers/state/retention.js");

  const workshopEvents = {
    upcoming: [],
    past: [],
    workshops: [
      {
        id: "herbal-salve-night-2099-05-10",
        name: "Herbal Salve Night",
        date: "2099-05-10",
        endDate: "2099-05-10",
        price: 45,
        spots: 12
      },
      {
        id: "past-workshop-2020-01-01",
        name: "Past Workshop",
        date: "2020-01-01",
        endDate: "2020-01-01",
        price: 40,
        spots: 10
      }
    ]
  };
  const ticketId = "ticket-herbal-salve-night-2099-05-10";
  const env = await makeEnv();

  await withMocks(
    async (calls) => {
      // 1. POST /api/restock accepts ticket-<workshopId> and stores signup in D1.
      const sub = await withConsole(() =>
        worker.fetch(
          post("/api/restock", {
            email: "waitlist@example.com",
            product_id: ticketId,
            product_name: "Herbal Salve Night"
          }),
          env,
          noCtx
        )
      );
      allLogLines.push(...sub.lines);
      eq(sub.value.status, 200, "POST /api/restock accepts ticket-<workshopId>");
      const stored = rows(env, "SELECT product_id, email FROM restock_signups");
      eq(
        stored,
        [{ product_id: ticketId, email: "waitlist@example.com" }],
        "workshop waitlist signup is stored under ticket-<workshopId>"
      );

      // Also seed a signup for an expired workshop to verify it is safely skipped.
      await seed(env, [["ticket-past-workshop-2020-01-01", "expired@example.com"]]);

      // 2. Live D1 inventory has 0 available seats while static CMS spots is 12 -> silent.
      await env.STATE_DB.prepare(
        "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, seed_at, synced_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      )
        .bind(ticketId, 0, 0, 12, 1, 1, 1)
        .run();

      const beforeZeroTick = calls.resend.length;
      const zeroTick = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY));
      allLogLines.push(...zeroTick.lines);
      eq(zeroTick.value.sent, 0, "runRestockAlerts stays silent when live D1 seats are 0");
      eq(
        calls.resend.length,
        beforeZeroTick,
        "no email is sent while live D1 seats are 0 even when static CMS spots > 0"
      );

      // 3. If availableCounts fails during a tick, skip the tick instead of falling back to CMS spots.
      const origPrepare = env.STATE_DB.prepare.bind(env.STATE_DB);
      env.STATE_DB.prepare = (sql) => {
        if (String(sql).includes("FROM inventory")) {
          throw new Error("simulated D1 inventory outage");
        }
        return origPrepare(sql);
      };
      try {
        const failedTick = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY));
        allLogLines.push(...failedTick.lines);
        eq(
          failedTick.value.skipped,
          "inventory-unavailable",
          "runRestockAlerts skips the tick when availableCounts fails"
        );
        eq(
          calls.resend.length,
          beforeZeroTick,
          "no false alert is sent on D1 inventory lookup failure"
        );
      } finally {
        env.STATE_DB.prepare = origPrepare;
      }

      // 4. Live D1 seats reopen (on_hand: 2, reserved: 0) -> sends alert linking to /events.html#<workshopId>.
      await env.STATE_DB.prepare("UPDATE inventory SET on_hand = 2 WHERE product_id = ?")
        .bind(ticketId)
        .run();

      const reopenedTick = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY));
      allLogLines.push(...reopenedTick.lines);
      eq(reopenedTick.value.sent, 1, "runRestockAlerts sends when live D1 workshop seats reopen");
      const sent = calls.resend[calls.resend.length - 1];
      eq(
        sent.message.to,
        "waitlist@example.com",
        "workshop waitlist alert goes to the right email"
      );
      const expectedUrl = `${SITE}/events.html#herbal-salve-night-2099-05-10`;
      assert(
        sent.message.html.includes(expectedUrl),
        "workshop alert HTML links to /events.html#<workshopId>"
      );
      assert(
        sent.message.text.includes(expectedUrl),
        "workshop alert plain text links to /events.html#<workshopId>"
      );
      assert(
        !sent.message.html.includes("/products/ticket-") &&
          !sent.message.text.includes("/products/ticket-"),
        "workshop alert never links to /products/ticket-*.html"
      );
      assert(
        /spot|seat/i.test(sent.message.subject) &&
          /spot|seat/i.test(sent.message.text) &&
          !/small batch/i.test(sent.message.text),
        "workshop alert uses open-seat wording instead of small-batch product wording"
      );
      eq(
        sent.headers["Idempotency-Key"],
        `restock-${ticketId}-${await hashEmail("waitlist@example.com")}`,
        "workshop alert uses standard restock idempotency key"
      );
    },
    { events: workshopEvents }
  );
}

async function testInventoryAwareFifoWaves() {
  console.log("\n9. Inventory-aware FIFO wave batching, cooldowns, and low-stock copy");
  const mod = await import("../workers/routes/restock.js");
  const { addRestockSignup } = await import("../workers/state/restock-signups.js");
  const { suppressEmail } = await import("../workers/state/retention.js");
  const { setJobState } = await import("../workers/state/job-state.js");

  const HOUR_MS = 60 * 60 * 1000;

  // --- 9a. Helper contracts -------------------------------------------------
  eq(mod.RESTOCK_WAVE_MULTIPLIER, 2, "default wave multiplier is 2");
  eq(mod.RESTOCK_WAVE_COOLDOWN_MS, 4 * HOUR_MS, "default wave cooldown is 4 hours");
  eq(mod.restockWaveJobKey("tank-top"), "restock-wave:tank-top", "product wave job key");
  eq(
    mod.restockWaveJobKey("tank-top", "2 oz"),
    "restock-wave:tank-top::2-oz",
    "variant wave job key uses optionKey"
  );

  eq(mod.restockWaveLimit(1, 50), 2, "1 unit -> wave of 2");
  eq(mod.restockWaveLimit(2, 50), 4, "2 units -> wave of 4");
  eq(mod.restockWaveLimit(3, 50), 6, "3 units -> wave of 6");
  eq(mod.restockWaveLimit(30, 50), 50, "wave capped at RESTOCK_BATCH_LIMIT (50)");
  eq(mod.restockWaveLimit(3, 4), 4, "wave capped by remaining tick budget");
  eq(mod.restockWaveLimit(0, 50), 0, "0 units -> wave of 0");
  eq(mod.restockWaveLimit(null, 50), 50, "uncounted (null) falls back to RESTOCK_BATCH_LIMIT");
  eq(mod.restockWaveLimit(null, 12), 12, "uncounted (null) respects remaining tick budget");

  const optProduct = {
    id: "salve",
    name: "Salve",
    inStock: true,
    variants: {
      name: "Size",
      options: [
        { label: "2oz", stock: 1, soldOut: false },
        { label: "4oz", stock: 3, soldOut: false }
      ]
    }
  };
  eq(
    mod.variantStockLevel(optProduct, "2oz", new Map([["salve::2oz", 2]])),
    2,
    "variantStockLevel returns live option count"
  );
  eq(
    mod.variantStockLevel(
      optProduct,
      "",
      new Map([
        ["salve::2oz", 2],
        ["salve::4oz", 1]
      ])
    ),
    3,
    "variantStockLevel sums live option counts when variant is empty"
  );
  eq(
    mod.variantStockLevel({ id: "mto", name: "MTO" }, "", null),
    null,
    "variantStockLevel returns null for uncounted buyable products"
  );
  eq(
    mod.variantStockLevel({ id: "soon", name: "Soon", stock: 5, comingSoon: true }, "", null),
    0,
    "variantStockLevel returns 0 for comingSoon"
  );
  eq(
    mod.variantStockLevel({ id: "off", name: "Off", stock: 5, inStock: false }, "", null),
    0,
    "variantStockLevel returns 0 for inStock:false"
  );

  // --- 9b. Optional low-stock email copy ------------------------------------
  const lowProd1 = mod.restockAlertEmail({ id: "tank-top", name: "Tank Top" }, INTRO, SITE, "", 1);
  assert(
    lowProd1.html.includes(
      "Only 1 is currently in stock at the shop, available first come, first served."
    ) &&
      lowProd1.text.includes(
        "Only 1 is currently in stock at the shop, available first come, first served."
      ),
    "product email reflects 1 remaining unit in neutral shop voice without promising a hold"
  );
  const lowProd3 = mod.restockAlertEmail({ id: "tank-top", name: "Tank Top" }, INTRO, SITE, "", 3);
  assert(
    lowProd3.text.includes(
      "Only 3 are currently in stock at the shop, available first come, first served."
    ),
    "product email reflects plural low stock count"
  );
  const highProd = mod.restockAlertEmail({ id: "tank-top", name: "Tank Top" }, INTRO, SITE, "", 10);
  assert(
    !highProd.text.includes("currently in stock at the shop"),
    "product email omits low-stock note when stock exceeds threshold"
  );
  const uncountedProd = mod.restockAlertEmail(
    { id: "sleep-salve", name: "Sleep Salve" },
    INTRO,
    SITE,
    "",
    null
  );
  assert(
    !uncountedProd.text.includes("currently in stock at the shop"),
    "uncounted product email omits low-stock note"
  );
  const lowSeat1 = mod.restockAlertEmail(
    { id: "ticket-salve-night", name: "Salve Night", isTicket: true, workshopId: "salve-night" },
    INTRO,
    SITE,
    "",
    1
  );
  assert(
    lowSeat1.text.includes(
      "Only 1 seat is currently open at Y'allternative Living, and spots are first come, first served."
    ) &&
      lowSeat1.html.includes("Only 1 seat is currently open at Y&#39;allternative Living") &&
      !/small batch/i.test(lowSeat1.text),
    "workshop email reflects 1 open seat in neutral voice without hold promises or small-batch wording"
  );

  // --- 9c. Counted product FIFO waves, cooldown gating, and depletion -------
  await withMocks(async (calls) => {
    const env = await makeEnv();
    const pairs = [];
    for (let i = 1; i <= 20; i += 1) {
      pairs.push(["tank-top", `u${String(i).padStart(2, "0")}@example.com`]);
    }
    await seed(env, pairs, 1770000000000);
    await env.STATE_DB.prepare(
      "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, seed_at, synced_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
      .bind("tank-top", 2, 0, 2, 1, 1, 1)
      .run();

    // Tick 1: 2 live units -> 4 oldest signups in FIFO order, 16 remain pending.
    const t1 = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY));
    allLogLines.push(...t1.lines);
    eq(t1.value.sent, 4, "2 live units sends exactly 4 emails (2 * WAVE_MULTIPLIER)");
    eq(
      calls.resend.map((c) => c.message.to),
      ["u01@example.com", "u02@example.com", "u03@example.com", "u04@example.com"],
      "wave 1 emails the 4 oldest signups in strict FIFO order"
    );
    assert(
      calls.resend[0].message.text.includes("Only 2 are currently in stock at the shop"),
      "wave 1 email reflects 2 remaining units"
    );
    eq(
      rows(env, "SELECT id FROM restock_signups WHERE notified_at IS NULL").length,
      16,
      "16 signups remain un-notified (notified_at IS NULL)"
    );
    eq(
      rows(env, "SELECT value FROM job_state WHERE job = ?", "restock-wave:tank-top"),
      [{ value: String(NINE_AM_NY) }],
      "cooldown timestamp is recorded in job_state"
    );

    // Tick 2 (+1h) and Tick 3 (+3h): inside 4-hour cooldown -> 0 sends even with positive stock.
    const beforeCooldown = calls.resend.length;
    const t2 = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY + HOUR_MS));
    const t3 = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY + 3 * HOUR_MS));
    allLogLines.push(...t2.lines, ...t3.lines);
    eq(t2.value.sent, 0, "tick +1h inside cooldown sends 0 emails");
    eq(t3.value.sent, 0, "tick +3h inside cooldown sends 0 emails");
    eq(calls.resend.length, beforeCooldown, "no Resend calls during cooldown");

    // Tick 4 (+4h): cooldown expired, 1 live unit left -> next 2 oldest signups.
    await env.STATE_DB.prepare("UPDATE inventory SET on_hand = 1 WHERE product_id = ?")
      .bind("tank-top")
      .run();
    const t4 = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY + 4 * HOUR_MS));
    allLogLines.push(...t4.lines);
    eq(t4.value.sent, 2, "after cooldown expires with 1 unit left, sends wave of 2");
    eq(
      calls.resend.slice(beforeCooldown).map((c) => c.message.to),
      ["u05@example.com", "u06@example.com"],
      "wave 2 emails the next 2 oldest signups in FIFO order"
    );
    eq(
      rows(env, "SELECT id FROM restock_signups WHERE notified_at IS NULL").length,
      14,
      "14 signups remain queued"
    );

    // Stock depletes to 0 before next cooldown expires -> Tick 5 (+8h) sends 0 and keeps all 14 queued.
    await env.STATE_DB.prepare("UPDATE inventory SET on_hand = 0 WHERE product_id = ?")
      .bind("tank-top")
      .run();
    const beforeDepleted = calls.resend.length;
    const t5 = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY + 8 * HOUR_MS));
    allLogLines.push(...t5.lines);
    eq(t5.value.sent, 0, "depleted stock sends 0 emails after cooldown expires");
    eq(calls.resend.length, beforeDepleted, "no Resend calls when stock dropped to 0");
    eq(
      rows(env, "SELECT id FROM restock_signups WHERE notified_at IS NULL").length,
      14,
      "remaining 14 shoppers stay queued for the next restock"
    );
  });

  // --- 9d. Single workshop seat reopening (1 seat, 15 signups -> 2 oldest) --
  const workshopEvents = {
    upcoming: [],
    past: [],
    workshops: [
      {
        id: "salve-workshop-2099-06-01",
        name: "Salve Workshop",
        date: "2099-06-01",
        endDate: "2099-06-01",
        price: 45,
        spots: 10
      }
    ]
  };
  await withMocks(
    async (calls) => {
      const env = await makeEnv();
      const ticketId = "ticket-salve-workshop-2099-06-01";
      const pairs = [];
      for (let i = 1; i <= 15; i += 1) {
        pairs.push([ticketId, `seat${String(i).padStart(2, "0")}@example.com`]);
      }
      await seed(env, pairs, 1770000000000);
      await env.STATE_DB.prepare(
        "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, seed_at, synced_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      )
        .bind(ticketId, 1, 0, 10, 1, 1, 1)
        .run();

      const t1 = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY));
      allLogLines.push(...t1.lines);
      eq(t1.value.sent, 2, "1 reopened workshop seat notifies only the 2 oldest signups");
      eq(
        calls.resend.map((c) => c.message.to),
        ["seat01@example.com", "seat02@example.com"],
        "workshop wave respects FIFO order"
      );
      eq(
        rows(env, "SELECT id FROM restock_signups WHERE notified_at IS NULL").length,
        13,
        "other 13 workshop waitlist signups stay queued"
      );
    },
    { events: workshopEvents }
  );

  // --- 9e. Per-variant independent cooldowns --------------------------------
  const variantCatalog = {
    products: [
      {
        id: "tank-top",
        name: "Y'all Tank Top",
        category: "apparel",
        inStock: true,
        variants: {
          name: "Size",
          options: [
            { label: "S", priceDelta: 0, soldOut: false, stock: 1 },
            { label: "M", priceDelta: 0, soldOut: false, stock: 2 }
          ]
        }
      }
    ],
    bundles: [],
    shop: { freeShippingThreshold: 40 }
  };
  await withMocks(
    async (calls) => {
      const env = await makeEnv();
      for (let i = 1; i <= 4; i += 1) {
        await addRestockSignup(
          env.STATE_DB,
          { productId: "tank-top", variant: "S", email: `s${i}@example.com` },
          1770000000000 + i
        );
      }
      for (let i = 1; i <= 6; i += 1) {
        await addRestockSignup(
          env.STATE_DB,
          { productId: "tank-top", variant: "M", email: `m${i}@example.com` },
          1770000000100 + i
        );
      }
      // Put variant S in cooldown; variant M should still send its wave.
      await setJobState(
        env.STATE_DB,
        "restock-wave:tank-top::s",
        String(NINE_AM_NY - HOUR_MS),
        NINE_AM_NY - HOUR_MS
      );
      const t1 = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY));
      allLogLines.push(...t1.lines);
      eq(t1.value.sent, 4, "variant S cooldown does not block variant M wave (2 units -> 4)");
      eq(
        calls.resend.map((c) => c.message.to),
        ["m1@example.com", "m2@example.com", "m3@example.com", "m4@example.com"],
        "variant M sends its 4 oldest signups while variant S stays cooled down"
      );
    },
    { catalog: variantCatalog }
  );

  // --- 9f. Suppressed/bounced rows do not consume wave slots or stall queue -
  await withMocks(async (calls) => {
    const env = await makeEnv();
    await suppressEmail(env.STATE_DB, "sup1@example.com", "unsubscribe");
    await suppressEmail(env.STATE_DB, "bounce1@example.com", "bounce");
    await seed(
      env,
      [
        ["tank-top", "sup1@example.com"],
        ["tank-top", "bounce1@example.com"],
        ["tank-top", "v1@example.com"],
        ["tank-top", "v2@example.com"],
        ["tank-top", "v3@example.com"],
        ["tank-top", "v4@example.com"],
        ["tank-top", "v5@example.com"],
        ["tank-top", "v6@example.com"]
      ],
      1770000000000
    );
    const t1 = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY));
    allLogLines.push(...t1.lines);
    eq(t1.value.skipped, 2, "suppressed and bounced rows are skipped and closed");
    eq(t1.value.sent, 4, "and do not consume wave slots -- all 4 valid shoppers still send");
    eq(
      calls.resend.map((c) => c.message.to),
      ["v1@example.com", "v2@example.com", "v3@example.com", "v4@example.com"],
      "exact 4 oldest valid shoppers receive wave 1"
    );
    eq(
      rows(
        env,
        "SELECT email FROM restock_signups WHERE notified_at IS NULL ORDER BY created_at"
      ).map((r) => r.email),
      ["v5@example.com", "v6@example.com"],
      "v5 and v6 remain pending while suppressed rows are closed"
    );
  });

  // Suppressed-only wave does NOT record a cooldown timestamp.
  await withMocks(async (calls) => {
    const env = await makeEnv();
    await suppressEmail(env.STATE_DB, "only-sup@example.com", "unsubscribe");
    await seed(env, [["tank-top", "only-sup@example.com"]], 1770000000000);
    const t1 = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY));
    allLogLines.push(...t1.lines);
    eq(t1.value.sent, 0, "suppressed-only wave sends 0 emails");
    eq(t1.value.skipped, 1, "and skips 1");
    eq(
      rows(env, "SELECT job FROM job_state WHERE job = ?", "restock-wave:tank-top"),
      [],
      "suppressed-only wave does NOT record a cooldown in job_state"
    );
    // A valid shopper who signs up next hour is emailed immediately without waiting 4 hours.
    await seed(env, [["tank-top", "fresh@example.com"]], 1770000001000);
    const t2 = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY + HOUR_MS));
    allLogLines.push(...t2.lines);
    eq(t2.value.sent, 1, "valid shopper on next tick is not stalled by suppressed-only tick");
    eq(calls.resend[0].message.to, "fresh@example.com", "and receives the alert");
  });

  // Transient Resend failure does NOT record a cooldown timestamp.
  await withMocks(
    async () => {
      const env = await makeEnv();
      const pairs = [];
      for (let i = 1; i <= 10; i += 1) pairs.push(["tank-top", `fail${i}@example.com`]);
      await seed(env, pairs, 1770000000000);
      const t1 = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY));
      allLogLines.push(...t1.lines);
      eq(t1.value.sent, 0, "transient Resend outage sends 0 emails");
      eq(t1.value.failed, 4, "stops attempting after wave limit (4)");
      eq(
        rows(env, "SELECT job FROM job_state WHERE job = ?", "restock-wave:tank-top"),
        [],
        "transient failure does NOT record a cooldown in job_state"
      );
      eq(
        rows(env, "SELECT id FROM restock_signups WHERE notified_at IS NULL").length,
        10,
        "all 10 signups remain pending for retry"
      );
    },
    { resendFails: true }
  );

  // --- 9g. Uncounted fallback writes no cooldown and drains 50/tick ---------
  await withMocks(async () => {
    const env = await makeEnv();
    const pairs = [];
    for (let i = 1; i <= 55; i += 1) pairs.push(["sleep-salve", `mto${i}@example.com`]);
    await seed(env, pairs, 1770000000000);
    const t1 = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY));
    allLogLines.push(...t1.lines);
    eq(t1.value.sent, 50, "uncounted item drains full RESTOCK_BATCH_LIMIT (50) on tick 1");
    eq(
      rows(env, "SELECT job FROM job_state WHERE job LIKE 'restock-wave:%'"),
      [],
      "uncounted item does not write a wave cooldown key"
    );
    const t2 = await withConsole(() => mod.runRestockAlerts(env, noCtx, NINE_AM_NY + HOUR_MS));
    allLogLines.push(...t2.lines);
    eq(t2.value.sent, 5, "uncounted item drains remaining 5 immediately on next tick");
  });
}

/* ==========================================================================
   Runner
   ========================================================================== */

(async () => {
  await testSignupStore();
  await testRoute();
  await testTemplatesAndStock();
  await testRestockAlerts();
  await testLowStockCheck();
  await testLowStockUsesLiveInventory();
  await testVariantRestockFlow();
  await testWorkshopWaitlistFlow();
  await testInventoryAwareFifoWaves();
  testNoPiiInLogs();
  await testCronWiring();

  const { resetSchemaMemo } = await import("../workers/state/migrations.js");
  resetSchemaMemo();

  if (passed === 0) {
    console.error("\nworker-restock.test.js: NO assertions ran -- that is a failure, not a pass.");
    process.exit(1);
  }
  console.log(`\nworker-restock.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})().catch((err) => {
  console.error("worker-restock.test.js crashed:", err);
  process.exit(1);
});
