/**
 * @fileoverview The inventory ledger (workers/state/inventory.js), its hooks
 * (workers/routes/inventory.js) and the way checkout.js and stripe-webhook.js
 * call them -- against the real modules over an in-memory D1
 * (scripts/lib/d1-emulator.js), so every line under test is the shipped one.
 *
 *   1. seed and owner-correction re-seed
 *   2. reserve, and the race for the last unit
 *   3. commit / expire-release / refund-restock, each exactly once
 *   4. the stale-hold sweep
 *   5. checkout: the ledger caps the cart, a lost race is a 400 the drawer
 *      can act on, and a dead ledger fails OPEN
 *   6. the webhook hooks
 *   7. GET /api/inventory: shape, no-store, rate limit, 503 without D1
 *
 * Run: node scripts/worker-inventory.test.js
 */

const { DatabaseSync } = require("node:sqlite");
const { makeD1 } = require("./lib/d1-emulator.js");
const {
  collectingCtx,
  createWorkerEnvFactory,
  makeMigratedDb
} = require("./lib/worker-test-env.js");

const workerModule = require("../workers/checkout.js");
const checkoutWorker = workerModule.default || workerModule;
const storefrontApiModule = require("../workers/storefront-api/index.js");
const storefrontApiWorker = storefrontApiModule.default || storefrontApiModule;
const worker = {
  fetch(request, env, ctx) {
    const p = new URL(request.url).pathname;
    const target =
      p === "/api/inventory" || p === "/inventory" ? storefrontApiWorker : checkoutWorker;
    return target.fetch(request, env, ctx);
  },
  scheduled(controller, env, ctx) {
    return checkoutWorker.scheduled(controller, env, ctx);
  }
};

let passed = 0;
let failed = 0;

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) passed++;
  else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

function assert(condition, label) {
  if (condition) passed++;
  else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

async function rejects(fn, codeOrRe, label) {
  try {
    await fn();
    failed++;
    console.error(`  ✗ ${label}\n      expected a rejection`);
  } catch (err) {
    const ok =
      codeOrRe instanceof RegExp
        ? codeOrRe.test(String(err && (err.message || err)))
        : err && err.code === codeOrRe;
    if (ok) passed++;
    else {
      failed++;
      console.error(`  ✗ ${label}\n      rejected with ${err && (err.code || err.message)}`);
    }
  }
}

/** Capture console.error / console.warn lines while `fn` runs. */
async function capture(fn) {
  const lines = [];
  const origError = console.error;
  const origWarn = console.warn;
  console.error = (...args) => lines.push(args.map(String).join(" "));
  console.warn = (...args) => lines.push(args.map(String).join(" "));
  try {
    await fn();
  } finally {
    console.error = origError;
    console.warn = origWarn;
  }
  return lines;
}

const mockCatalog = {
  products: [
    { id: "lavender-soak", name: "Lavender Soak", price: 18, category: "soaks" },
    { id: "last-three-balm", name: "Last Three Balm", price: 9, category: "salves", stock: 3 },
    { id: "single-tee", name: "Single Tee", price: 20, category: "apparel", stock: 1 },
    { id: "boxable-salve", name: "Boxable Salve", price: 12, category: "salves", stock: 2 },
    { id: "boxable-soak", name: "Boxable Soak", price: 12, category: "soaks", stock: 9 },
    { id: "boxable-body", name: "Boxable Body", price: 12, category: "body", stock: 9 }
  ],
  bundles: [],
  shop: {
    customBox: {
      minItems: 3,
      maxItems: 5,
      discountPercent: 10,
      eligibleCategories: ["salves", "soaks", "body"]
    },
    freeShippingThreshold: 40
  }
};
const mockEvents = { upcoming: [], past: [] };

const freshDb = () => makeMigratedDb({ resets: ["inventory"] });

const makeEnv = createWorkerEnvFactory({
  resets: ["inventory"],
  defaults: {
    SITE_ORIGIN: "https://yallternativeliving.com",
    STRIPE_SECRET_KEY: "sk_test_inventory"
  }
});

const noCtx = { waitUntil: () => {} };

/**
 * Drive one checkout through the real Worker with Stripe stubbed. Mirrors
 * scripts/worker-checkout.test.js's executeCheckout, trimmed to what the
 * ledger path needs. `beforeReserve(env)` runs after Stripe "creates" the
 * session and before the Worker reserves -- the concurrent second shopper.
 */
async function checkout(env, items, options = {}) {
  const expired = [];
  const deletedCoupons = [];
  const originalFetch = global.fetch;
  let sessionCount = 0;
  global.fetch = async (url, opts) => {
    const u = String(url);
    const method = (opts && opts.method) || "GET";
    if (u.includes("products.json")) {
      return {
        ok: true,
        clone: () => ({ body: null }),
        json: async () => options.catalog || mockCatalog
      };
    }
    if (u.includes("events.json")) {
      return { ok: true, clone: () => ({ body: null }), json: async () => mockEvents };
    }
    if (u.includes("/v1/coupons") && method === "DELETE") {
      deletedCoupons.push(u.split("/").pop());
      return { ok: true, status: 200, json: async () => ({ deleted: true }) };
    }
    if (u.includes("/expire")) {
      expired.push(u);
      return { ok: true, status: 200, json: async () => ({ status: "expired" }) };
    }
    if (u.includes("/v1/checkout/sessions")) {
      sessionCount += 1;
      const id = options.sessionId || `cs_test_${sessionCount}`;
      if (options.beforeReserve) await options.beforeReserve(env);
      return {
        ok: true,
        json: async () => ({ id, url: `https://checkout.stripe.com/pay/${id}` })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  try {
    const req = new Request("https://yallternativeliving.com/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://yallternativeliving.com" },
      body: JSON.stringify({ items })
    });
    const res = await worker.fetch(req, env, noCtx);
    return { status: res.status, data: await res.json(), expired, deletedCoupons };
  } finally {
    global.fetch = originalFetch;
  }
}

async function run() {
  const inv = await import("../workers/state/inventory.js");
  const routes = await import("../workers/routes/inventory.js");
  const { processStripeEvent } = await import("../workers/routes/stripe-webhook.js");
  const tracked = inv.trackedProductsOf(mockCatalog.products);

  console.log("\n1. seed and owner-correction re-seed");
  {
    const db = await freshDb();
    eq(
      tracked.map((p) => p.id),
      ["last-three-balm", "single-tee", "boxable-salve", "boxable-soak", "boxable-body"],
      "trackedProductsOf keeps only products with a finite numeric stock"
    );
    eq(
      inv.trackedProductsOf([{ id: "x", stock: null }, { id: "y", stock: "4" }, { id: "z" }]),
      [],
      "null, string and absent stock are all untracked"
    );
    const first = await inv.syncInventory(db, tracked, 1000);
    eq(first.changed, 5, "first sight of five tracked products seeds five rows");
    const rows = await inv.inventoryRows(db);
    const balm = rows.find((r) => r.product_id === "last-three-balm");
    eq(
      [balm.on_hand, balm.reserved, balm.seed_stock, balm.updated_at],
      [3, 0, 3, 1000],
      "a seeded row: on_hand = stock, seed_stock = stock, nothing reserved"
    );

    const again = await inv.syncInventory(db, tracked, 2000);
    eq(again.changed, 0, "the same catalog again writes nothing (isolate memo)");
    inv.resetInventoryMemo();
    const cold = await inv.syncInventory(db, tracked, 3000);
    eq(cold.changed, 0, "...and on a cold isolate the same catalog changes no row either");

    // A sale, then a rebuild that still says 3: the live count must survive.
    await inv.reserveInventory(db, "cs_seed_1", [{ productId: "last-three-balm", qty: 2 }]);
    await inv.commitInventory(db, "cs_seed_1");
    inv.resetInventoryMemo();
    await inv.syncInventory(db, tracked, 4000);
    const afterSale = (await inv.readAvailability(db, ["last-three-balm"])).get("last-three-balm");
    eq(afterSale.available, 1, "a rebuild with the same stock does not undo a sale");

    // The owner types a new count: that IS the count now.
    inv.resetInventoryMemo();
    const corrected = tracked.map((p) =>
      p.id === "last-three-balm" ? { id: p.id, stock: 12 } : p
    );
    const reseed = await inv.syncInventory(db, corrected, 5000);
    eq(reseed.changed, 1, "a changed stock in products.json re-seeds exactly that row");
    const fixed = (await inv.inventoryRows(db)).find((r) => r.product_id === "last-three-balm");
    eq(
      [fixed.on_hand, fixed.seed_stock, fixed.reserved],
      [12, 12, 0],
      "owner correction: on_hand = new stock, seed_stock = new stock"
    );

    // A correction below what is held for open sessions keeps the holds.
    await inv.reserveInventory(db, "cs_seed_2", [{ productId: "single-tee", qty: 1 }]);
    inv.resetInventoryMemo();
    const zeroed = tracked.map((p) => (p.id === "single-tee" ? { id: p.id, stock: 0 } : p));
    await inv.syncInventory(db, zeroed, 6000);
    const tee = (await inv.inventoryRows(db)).find((r) => r.product_id === "single-tee");
    eq(
      [tee.on_hand, tee.reserved, tee.seed_stock],
      [1, 1, 0],
      "a correction to 0 under an active hold keeps on_hand at the held units (CHECK holds)"
    );
    eq(
      (await inv.readAvailability(db, ["single-tee"])).get("single-tee").available,
      0,
      "...and nothing is available to a new shopper"
    );
  }

  console.log("\n2. reserve, and the race for the last unit");
  {
    const db = await freshDb();
    await inv.syncInventory(db, tracked);
    const held = await inv.reserveInventory(db, "cs_a", [
      { productId: "last-three-balm", qty: 2 },
      { productId: "lavender-soak", qty: 5 }
    ]);
    eq(
      held,
      { reserved: true, holds: [{ productId: "last-three-balm", qty: 2 }] },
      "reserve holds the tracked product and skips the untracked one"
    );
    const counts = await inv.availableCounts(db, ["last-three-balm", "lavender-soak"]);
    eq([...counts], [["last-three-balm", 1]], "available = on_hand - reserved; untracked absent");

    await rejects(
      () => inv.reserveInventory(db, "cs_a", [{ productId: "last-three-balm", qty: 1 }]),
      "hold_exists",
      "the same session cannot stack a second hold"
    );
    await rejects(
      () => inv.reserveInventory(db, "cs_b", [{ productId: "last-three-balm", qty: 2 }]),
      "insufficient_stock",
      "a second session asking for more than is left is refused"
    );
    const partial = await inv.reserveInventory(db, "cs_b", [
      { productId: "last-three-balm", qty: 1 },
      { productId: "single-tee", qty: 1 }
    ]);
    eq(partial.holds.length, 2, "...and gets the last unit when it asks for exactly that");

    // All-or-nothing across the list: one short product refuses the whole hold.
    await rejects(
      () =>
        inv.reserveInventory(db, "cs_c", [
          { productId: "boxable-soak", qty: 1 },
          { productId: "single-tee", qty: 1 }
        ]),
      "insufficient_stock",
      "a multi-product reserve is refused as a whole when one product is short"
    );
    const soak = (await inv.readAvailability(db, ["boxable-soak"])).get("boxable-soak");
    eq(soak.reserved, 0, "...and the product that had room was not held either");
    eq((await inv.holdRows(db, "cs_c")).length, 0, "...nor was any hold row written");

    /* THE RACE. The pre-read says there is room; between it and the write
       another session takes the unit. The CHECK (reserved <= on_hand) is
       what refuses the second writer, and the batch is rolled back whole. */
    const raceDb = await freshDb();
    await inv.syncInventory(raceDb, tracked);
    let reads = 0;
    const staleDb = {
      prepare(sql) {
        const stmt = raceDb.prepare(sql);
        if (/FROM inventory WHERE product_id IN/.test(sql)) {
          reads += 1;
          if (reads === 1) {
            // The pre-read: let the rival in before answering.
            return {
              bind: (...args) => {
                const bound = stmt.bind(...args);
                return {
                  async all() {
                    const answer = await bound.all();
                    await inv.reserveInventory(raceDb, "cs_rival", [
                      { productId: "single-tee", qty: 1 }
                    ]);
                    return answer;
                  }
                };
              }
            };
          }
        }
        return stmt;
      },
      batch: (statements) => raceDb.batch(statements)
    };
    let raceErr = null;
    try {
      await inv.reserveInventory(staleDb, "cs_loser", [
        { productId: "boxable-soak", qty: 1 },
        { productId: "single-tee", qty: 1 }
      ]);
    } catch (err) {
      raceErr = err;
    }
    eq(
      raceErr && raceErr.code,
      "insufficient_stock",
      "race: the write that finds the unit gone is refused by the CHECK constraint"
    );
    eq(raceErr && raceErr.productId, "single-tee", "...and names the product that ran out");
    assert(
      raceErr && raceErr.cause instanceof Error,
      "...and preserves the underlying D1 constraint error on err.cause"
    );
    const tee = (await inv.readAvailability(raceDb, ["single-tee"])).get("single-tee");
    eq([tee.onHand, tee.reserved], [1, 1], "...the rival's hold stands, once");
    eq((await inv.holdRows(raceDb, "cs_loser")).length, 0, "...and the loser's batch left no row");
    const soakAfter = (await inv.readAvailability(raceDb, ["boxable-soak"])).get("boxable-soak");
    eq(soakAfter.reserved, 0, "...not even for the product that had room");

    // Duplicate session id (UNIQUE constraint) preserves the underlying D1 error on err.cause.
    await inv.reserveInventory(raceDb, "cs_dup", [{ productId: "boxable-soak", qty: 1 }]);
    let dupErr = null;
    try {
      await inv.reserveInventory(raceDb, "cs_dup", [{ productId: "boxable-soak", qty: 1 }]);
    } catch (err) {
      dupErr = err;
    }
    eq(dupErr && dupErr.code, "hold_exists", "duplicate session hold is refused as hold_exists");
    assert(
      dupErr && dupErr.cause instanceof Error,
      "...and preserves the underlying D1 unique error on err.cause"
    );

    const directCause = new Error("synthetic db failure");
    const directInvErr = new inv.InventoryError("hold_exists", "Already held", "single-tee", {
      cause: directCause
    });
    assert(directInvErr.cause === directCause, "InventoryError forwards options.cause to super()");

    await rejects(
      () => inv.reserveInventory(db, "", [{ productId: "single-tee", qty: 1 }]),
      "invalid_session",
      "a hold needs a session id"
    );
    eq(
      await inv.reserveInventory(db, "cs_d", [{ productId: "nope", qty: 1 }]),
      { reserved: false, holds: [] },
      "a product with no inventory row is not held (untracked as far as the ledger knows)"
    );
  }

  console.log("\n3. commit / release / restock, each exactly once");
  {
    const db = await freshDb();
    await inv.syncInventory(db, tracked);
    await inv.reserveInventory(db, "cs_pay", [
      { productId: "last-three-balm", qty: 3 },
      { productId: "boxable-salve", qty: 1 }
    ]);
    const commit = await inv.commitInventory(db, "cs_pay");
    eq(
      commit,
      {
        committed: [
          { productId: "boxable-salve", qty: 1 },
          { productId: "last-three-balm", qty: 3 }
        ],
        alreadyCommitted: false,
        soldOut: ["last-three-balm"]
      },
      "commit reports what it sold and which products it took to zero"
    );
    const balm = (await inv.readAvailability(db, ["last-three-balm"])).get("last-three-balm");
    eq(
      [balm.onHand, balm.reserved, balm.available],
      [0, 0, 0],
      "commit: on_hand -= qty, reserved -= qty"
    );
    const again = await inv.commitInventory(db, "cs_pay");
    eq(
      again,
      { committed: [], alreadyCommitted: true, soldOut: [] },
      "a redelivered completion commits nothing again"
    );
    eq(
      await inv.commitInventory(db, "cs_never"),
      { committed: [], alreadyCommitted: false, soldOut: [] },
      "a session that never held anything commits nothing"
    );
    eq(
      (await inv.holdRows(db, "cs_pay")).map((r) => r.state),
      ["committed", "committed"],
      "the holds read committed"
    );

    // Release: an abandoned session.
    await inv.reserveInventory(db, "cs_walk", [{ productId: "boxable-salve", qty: 1 }]);
    eq(
      (await inv.readAvailability(db, ["boxable-salve"])).get("boxable-salve").available,
      0,
      "the last salve is held"
    );
    eq(
      await inv.releaseInventory(db, "cs_walk"),
      { released: [{ productId: "boxable-salve", qty: 1 }] },
      "release gives the held unit back"
    );
    const salve = (await inv.readAvailability(db, ["boxable-salve"])).get("boxable-salve");
    eq([salve.onHand, salve.reserved], [1, 0], "release: reserved -= qty, on_hand untouched");
    eq(await inv.releaseInventory(db, "cs_walk"), { released: [] }, "a second release is a no-op");
    eq(
      await inv.releaseInventory(db, "cs_pay"),
      { released: [] },
      "a committed hold is never released"
    );
    eq(
      await inv.releaseInventory(db, "cs_unknown"),
      { released: [] },
      "an expired session that never held anything is fine"
    );

    // Restock: a full refund.
    eq(
      await inv.restockInventory(db, "cs_pay"),
      {
        restocked: [
          { productId: "boxable-salve", qty: 1 },
          { productId: "last-three-balm", qty: 3 }
        ]
      },
      "restock puts a committed order back on the shelf"
    );
    const back = (await inv.readAvailability(db, ["last-three-balm"])).get("last-three-balm");
    eq([back.onHand, back.available], [3, 3], "restock: on_hand += qty");
    eq(
      await inv.restockInventory(db, "cs_pay"),
      { restocked: [] },
      "a second refund event restocks nothing"
    );
    const walkBefore = (await inv.readAvailability(db, ["single-tee"])).get("single-tee");
    eq(
      (await inv.restockInventory(db, "cs_walk")).restocked,
      [],
      "a released hold cannot be restocked"
    );
    const walkAfter = (await inv.readAvailability(db, ["single-tee"])).get("single-tee");
    eq(
      [walkAfter.onHand, walkAfter.reserved],
      [walkBefore.onHand, walkBefore.reserved],
      "...and refunding it moves no count"
    );
    eq(
      (await inv.holdRows(db, "cs_pay")).map((r) => r.state),
      ["restocked", "restocked"],
      "the holds read restocked"
    );
  }

  console.log("\n4. the stale-hold sweep");
  {
    const db = await freshDb();
    await inv.syncInventory(db, tracked);
    const t0 = 1_000_000;
    await inv.reserveInventory(db, "cs_old", [{ productId: "single-tee", qty: 1 }], t0);
    await inv.reserveInventory(
      db,
      "cs_new",
      [{ productId: "boxable-salve", qty: 1 }],
      t0 + inv.HOLD_TTL_MS
    );
    eq(await inv.sweepStaleHolds(db, t0 + inv.HOLD_TTL_MS - 1), 0, "nothing stale a minute early");
    eq(await inv.sweepStaleHolds(db, t0 + inv.HOLD_TTL_MS + 1), 1, "the 25h-old hold is released");
    eq(
      (await inv.readAvailability(db, ["single-tee", "boxable-salve"])).get("single-tee").available,
      1,
      "...its unit is on sale again"
    );
    eq((await inv.holdRows(db, "cs_new"))[0].state, "active", "...and the young hold is untouched");

    // Paid AFTER the sweep (the webhook was late, or retried hours later):
    // the order still takes its units. It used to commit nothing, silently.
    const lateDb = await freshDb();
    await inv.syncInventory(lateDb, tracked);
    await inv.reserveInventory(lateDb, "cs_late", [{ productId: "last-three-balm", qty: 2 }], t0);
    eq(await inv.sweepStaleHolds(lateDb, t0 + inv.HOLD_TTL_MS + 1), 1, "the hold is swept");
    const late = await inv.commitInventory(lateDb, "cs_late", t0 + inv.HOLD_TTL_MS + 2);
    eq(
      [late.committed, late.late, late.short, late.alreadyCommitted],
      [[{ productId: "last-three-balm", qty: 2 }], true, [], false],
      "a commit after the sweep still takes the paid units, and says it was late"
    );
    const lateRow = (await inv.readAvailability(lateDb, ["last-three-balm"])).get(
      "last-three-balm"
    );
    eq([lateRow.onHand, lateRow.reserved], [1, 0], "...on_hand 3 -> 1, nothing left reserved");
    const lateAgain = await inv.commitInventory(lateDb, "cs_late", t0 + inv.HOLD_TTL_MS + 3);
    eq(
      [lateAgain.committed, lateAgain.alreadyCommitted],
      [[], true],
      "...exactly once: a redelivery finds it committed"
    );

    // ...and when the swept units were sold again in the gap, the shortfall
    // is reported instead of the count going below what others hold.
    const shortDb = await freshDb();
    await inv.syncInventory(shortDb, tracked);
    await inv.reserveInventory(shortDb, "cs_first", [{ productId: "single-tee", qty: 1 }], t0);
    await inv.sweepStaleHolds(shortDb, t0 + inv.HOLD_TTL_MS + 1);
    await inv.reserveInventory(
      shortDb,
      "cs_rival",
      [{ productId: "single-tee", qty: 1 }],
      t0 + inv.HOLD_TTL_MS + 2
    );
    await inv.commitInventory(shortDb, "cs_rival", t0 + inv.HOLD_TTL_MS + 3);
    const short = await inv.commitInventory(shortDb, "cs_first", t0 + inv.HOLD_TTL_MS + 4);
    eq(
      [short.late, short.short],
      [true, [{ productId: "single-tee", qty: 1 }]],
      "a late commit for a unit already sold again reports it short"
    );
    const teeRow = (await inv.readAvailability(shortDb, ["single-tee"])).get("single-tee");
    eq([teeRow.onHand, teeRow.reserved], [0, 0], "...and the count stays at zero, not below");
    eq(short.committed, [], "...and it records no units as taken");
    // A full refund of that short order must not restock the unit it never
    // took: the committed hold used to keep the whole order's qty, so this
    // put a phantom tee back on sale (2026-12 audit).
    const shortRefund = await inv.restockInventory(shortDb, "cs_first", t0 + inv.HOLD_TTL_MS + 5);
    eq(shortRefund.restocked, [], "refunding the short order restocks nothing");
    const teeAfterRefund = (await inv.readAvailability(shortDb, ["single-tee"])).get("single-tee");
    eq(
      [teeAfterRefund.onHand, teeAfterRefund.available],
      [0, 0],
      "...so the empty shelf stays empty"
    );

    // REFUNDED BEFORE THE COMMIT. Stripe does not promise event order and
    // retries a failed checkout.session.completed for days, so a full refund
    // can be processed while the order's hold is still active, or already
    // swept. Restocking used to do nothing there, and the completion that
    // followed took the refunded order's units off the shelf for good.
    const refundFirstDb = await freshDb();
    await inv.syncInventory(refundFirstDb, tracked);
    await inv.reserveInventory(
      refundFirstDb,
      "cs_refund_first",
      [{ productId: "last-three-balm", qty: 2 }],
      t0
    );
    const rfBefore = (await inv.readAvailability(refundFirstDb, ["last-three-balm"])).get(
      "last-three-balm"
    );
    eq([rfBefore.onHand, rfBefore.reserved], [3, 2], "refund-first: the order holds 2 of 3");
    const rf = await inv.restockInventory(refundFirstDb, "cs_refund_first", t0 + 1);
    eq(rf.restocked, [], "refund-first: nothing was committed, so nothing is restocked");
    eq(
      rf.voided,
      [{ productId: "last-three-balm", qty: 2, was: "active" }],
      "refund-first: ...but the active hold is closed"
    );
    const rfLate = await inv.commitInventory(refundFirstDb, "cs_refund_first", t0 + 2);
    eq(rfLate.committed, [], "refund-first: the completion that follows takes nothing");
    eq(rfLate.refunded, true, "refund-first: ...and says the order was refunded");
    const rfAfter = (await inv.readAvailability(refundFirstDb, ["last-three-balm"])).get(
      "last-three-balm"
    );
    eq(
      [rfAfter.onHand, rfAfter.reserved, rfAfter.available],
      [3, 0, 3],
      "refund-first: all 3 stay on the shelf and on sale"
    );

    // ...and the same when the sweep had already released the hold.
    const sweptRefundDb = await freshDb();
    await inv.syncInventory(sweptRefundDb, tracked);
    await inv.reserveInventory(
      sweptRefundDb,
      "cs_swept_refund",
      [{ productId: "last-three-balm", qty: 2 }],
      t0
    );
    eq(
      await inv.sweepStaleHolds(sweptRefundDb, t0 + inv.HOLD_TTL_MS + 1),
      1,
      "refund-after-sweep: the hold is swept (the subject exists)"
    );
    const sr = await inv.restockInventory(
      sweptRefundDb,
      "cs_swept_refund",
      t0 + inv.HOLD_TTL_MS + 2
    );
    eq(
      sr.voided,
      [{ productId: "last-three-balm", qty: 2, was: "released" }],
      "refund-after-sweep: the released hold is closed"
    );
    const srLate = await inv.commitInventory(
      sweptRefundDb,
      "cs_swept_refund",
      t0 + inv.HOLD_TTL_MS + 3
    );
    eq(
      [srLate.committed, srLate.late],
      [[], undefined],
      "refund-after-sweep: the late completion is not a late commit any more"
    );
    const srAfter = (await inv.readAvailability(sweptRefundDb, ["last-three-balm"])).get(
      "last-three-balm"
    );
    eq(
      [srAfter.onHand, srAfter.available],
      [3, 3],
      "refund-after-sweep: the refunded order's units never leave the shelf"
    );

    // An unpaid session that expired is not a late commit: nothing calls
    // commit for it, and release-then-release stays a no-op.
    const expDb = await freshDb();
    await inv.syncInventory(expDb, tracked);
    await inv.reserveInventory(expDb, "cs_exp", [{ productId: "single-tee", qty: 1 }], t0);
    await inv.releaseInventory(expDb, "cs_exp", t0 + 1);
    eq(
      (await inv.releaseInventory(expDb, "cs_exp", t0 + 2)).released,
      [],
      "releasing an already-released hold changes nothing"
    );
  }

  console.log("\n5. checkout: capped by the ledger, refused on a lost race, open on a dead ledger");
  {
    const env = await makeEnv();
    const ok = await checkout(env, [{ id: "last-three-balm", qty: 2 }], { sessionId: "cs_one" });
    eq(ok.status, 200, "a checkout within the live count goes through");
    eq(
      (await inv.holdRows(env.STATE_DB, "cs_one")).map((r) => [r.product_id, r.qty, r.state]),
      [["last-three-balm", 2, "active"]],
      "...and holds the allocated quantity against the Stripe session"
    );
    eq(
      (await inv.readAvailability(env.STATE_DB, ["last-three-balm"])).get("last-three-balm")
        .available,
      1,
      "the ledger now shows one left although products.json still says 3"
    );

    // The next shopper is capped by the LEDGER, not by products.json.
    const capped = await checkout(env, [{ id: "last-three-balm", qty: 3 }], {
      sessionId: "cs_two"
    });
    eq(capped.status, 200, "a second checkout for 3 goes through...");
    eq(
      (await inv.holdRows(env.STATE_DB, "cs_two"))[0].qty,
      1,
      "...for the 1 unit the ledger has, not the 3 the static catalog claims"
    );

    // Now the count is gone: refused before Stripe is ever called.
    const gone = await checkout(env, [{ id: "last-three-balm", qty: 1 }], {
      sessionId: "cs_three"
    });
    eq(gone.status, 400, "with nothing left the line is refused with a 400");
    eq(
      gone.data.unavailable,
      [{ id: "last-three-balm", reason: "sold_out" }],
      "...in the unavailableDetails shape cart.js drops the line on"
    );
    eq(gone.expired.length, 0, "...and no Stripe session was created to expire");

    // The lost race: a rival takes the last unit between Stripe's answer
    // and this Worker's reserve.
    const raceEnv = await makeEnv();
    const lost = await checkout(raceEnv, [{ id: "single-tee", qty: 1 }], {
      sessionId: "cs_loser",
      beforeReserve: async (e) => {
        await inv.reserveInventory(e.STATE_DB, "cs_rival", [{ productId: "single-tee", qty: 1 }]);
      }
    });
    eq(
      lost.status,
      400,
      "the loser of the race gets a 400, not a 409 (400 is what drops the line)"
    );
    eq(lost.data.error, "Sold out: Single Tee", "...naming the product");
    eq(
      lost.data.unavailable,
      [{ id: "single-tee", reason: "sold_out" }],
      "...and the line, so the drawer removes exactly that one"
    );
    eq(lost.expired.length, 1, "...and its Stripe session was expired so it cannot be paid");
    assert(lost.expired[0].includes("cs_loser/expire"), "the expired session is the loser's");
    eq((await inv.holdRows(raceEnv.STATE_DB, "cs_loser")).length, 0, "no hold for the loser");

    // A box loses the race on a member: member_unavailable, naming the member.
    const boxEnv = await makeEnv();
    const box = {
      id: "custom-box",
      qty: 1,
      boxProductIds: ["boxable-salve", "boxable-soak", "boxable-body"]
    };
    const boxLost = await checkout(boxEnv, [box], {
      sessionId: "cs_boxloser",
      beforeReserve: async (e) => {
        await inv.reserveInventory(e.STATE_DB, "cs_rival", [
          { productId: "boxable-salve", qty: 2 }
        ]);
      }
    });
    eq(boxLost.status, 400, "a box whose member was taken is refused");
    eq(
      boxLost.data.unavailable,
      [{ id: "custom-box", reason: "member_unavailable", member: "boxable-salve" }],
      "...as member_unavailable naming the member, the shape the drawer already handles"
    );
    const fresh = await makeEnv();
    const twoBoxes = await checkout(fresh, [{ ...box, qty: 5 }], { sessionId: "cs_boxes" });
    eq(twoBoxes.status, 200, "five boxes wanted, two salves on hand: the order goes through");
    eq(
      (await inv.holdRows(fresh.STATE_DB, "cs_boxes")).map((r) => [r.product_id, r.qty]),
      [
        ["boxable-body", 2],
        ["boxable-salve", 2],
        ["boxable-soak", 2]
      ],
      "...capped to 2 boxes, holding one of each content per box"
    );

    // holdsFromAllocation on its own.
    eq(
      routes.holdsFromAllocation(
        [{ id: "tee" }, { id: "tee" }, { id: "custom-box" }, { id: "soak" }],
        [
          { qty: 2, holds: [{ productId: "tee", name: "Tee", units: 1 }] },
          { qty: 1, holds: [{ productId: "tee", name: "Tee", units: 1 }] },
          { qty: 2, holds: [{ productId: "salve", name: "Salve", units: 2 }] },
          { qty: 0, holds: [{ productId: "soak", name: "Soak", units: 1 }] }
        ],
        "custom-box"
      ),
      [
        { productId: "tee", name: "Tee", qty: 3, lineId: "tee", viaBox: false },
        { productId: "salve", name: "Salve", qty: 4, lineId: "custom-box", viaBox: true }
      ],
      "holdsFromAllocation sums per product across lines, boxes multiply units, zero lines drop"
    );

    /* FAIL OPEN. A D1 that throws on every query must leave checkout exactly
       where it was before the ledger: capped by products.json, session made. */
    const deadDb = {
      prepare() {
        throw new Error("D1_ERROR: storage unavailable");
      },
      batch() {
        throw new Error("D1_ERROR: storage unavailable");
      }
    };
    const deadEnv = await makeEnv({ STATE_DB: deadDb });
    let dead;
    const log = await capture(async () => {
      dead = await checkout(deadEnv, [{ id: "last-three-balm", qty: 5 }], { sessionId: "cs_dead" });
    });
    eq(dead.status, 200, "a dead ledger does not take checkout down");
    eq(dead.data.url, "https://checkout.stripe.com/pay/cs_dead", "...the session is made");
    assert(
      log.some((l) => l.includes("[INVENTORY]") && l.includes("falling back")),
      "...and the fallback is logged under the [INVENTORY] marker"
    );
    eq(dead.expired.length, 0, "...and nothing was unwound");

    // Reserve alone dying (seeded fine, the hold's batch dead) is the same story.
    const flakyEnv = await makeEnv();
    await inv.syncInventory(flakyEnv.STATE_DB, tracked);
    flakyEnv.STATE_DB.batch = async () => {
      throw new Error("D1_ERROR: batch failed");
    };
    let flaky;
    const flakyLog = await capture(async () => {
      flaky = await checkout(flakyEnv, [{ id: "last-three-balm", qty: 1 }], {
        sessionId: "cs_flaky"
      });
    });
    eq(flaky.status, 200, "a reserve that dies mid-write still lets the shopper pay");
    assert(
      flakyLog.some((l) => l.includes("[INVENTORY] reserving for cs_flaky failed")),
      "...and says so in the log"
    );

    // No STATE_DB at all: the static cap, silently.
    const noDb = await makeEnv({ STATE_DB: undefined });
    const unbound = await checkout(noDb, [{ id: "last-three-balm", qty: 9 }], {
      sessionId: "cs_nodb"
    });
    eq(unbound.status, 200, "without a STATE_DB binding checkout runs on products.json alone");
  }

  console.log("\n5b. gift sets, as the storefront sends them, hold their members");
  {
    /* Every other case here runs on the synthetic catalog above, whose
       `bundles` is empty and whose ids are the server's. That is how a gift
       set went unheld in production code with this suite green: cart.js
       sends the line as "bundle-<id>", allocateStock looked it up by that
       string in a map keyed on the bare id, missed, and held nothing. So
       this section drives a copy of the shop's own products.json with the
       payload cart.js builds (id "bundle-<id>", bundleVariants by member),
       every set in it. */
    const realCatalog = require("./fixtures/catalog/products.json");
    const realBundles = (realCatalog.bundles || []).filter(
      (b) => b && Array.isArray(b.productIds) && b.productIds.length
    );
    assert(realBundles.length > 0, "products.json has gift sets to test (absent = failure)");
    const MEMBER_STOCK = 4;
    for (const bundle of realBundles) {
      const catalog = structuredClone(realCatalog);
      const units = new Map();
      const bundleVariants = {};
      for (const memberId of bundle.productIds) {
        units.set(memberId, (units.get(memberId) || 0) + 1);
        const member = catalog.products.find((p) => p.id === memberId);
        assert(Boolean(member), `${bundle.id}: member ${memberId} is a real product`);
        if (!member) continue;
        member.stock = MEMBER_STOCK;
        const options = member.variants && member.variants.options;
        if (Array.isArray(options) && options.length) {
          const open = options.find((o) => o && !o.soldOut);
          if (open) bundleVariants[memberId] = open.label;
        }
      }
      const expectedSets = Math.min(
        ...[...units.values()].map((n) => Math.floor(MEMBER_STOCK / n))
      );
      const sessionId = `cs_set_${bundle.id}`;
      const env = await makeEnv();
      const line = { id: "bundle-" + bundle.id, qty: 9 };
      if (Object.keys(bundleVariants).length) line.bundleVariants = bundleVariants;
      const res = await checkout(env, [line], { sessionId, catalog });
      eq(res.status, 200, `${bundle.id}: a gift-set line checks out`);
      const holds = (await inv.holdRows(env.STATE_DB, sessionId))
        .map((r) => [r.product_id, r.qty, r.state])
        .sort();
      const expectedHolds = [...units.entries()]
        .map(([id, n]) => [id, expectedSets * n, "active"])
        .sort();
      eq(
        holds,
        expectedHolds,
        `${bundle.id}: 9 sets asked for, ${expectedSets} held on every member (not 9, not none)`
      );

      const paid = {
        id: `evt_set_${bundle.id}`,
        type: "checkout.session.completed",
        data: {
          object: {
            id: sessionId,
            payment_status: "paid",
            customer_details: { email: "buyer@example.com" },
            metadata: {}
          }
        }
      };
      const originalFetch = global.fetch;
      global.fetch = async () => ({
        ok: false,
        status: 404,
        json: async () => ({}),
        text: async () => ""
      });
      try {
        await capture(async () => {
          await processStripeEvent(paid, env, noCtx).catch((err) => err.partial);
        });
      } finally {
        global.fetch = originalFetch;
      }
      const after = await inv.readAvailability(env.STATE_DB, [...units.keys()]);
      eq(
        [...units.entries()].map(([id]) => [id, after.get(id) && after.get(id).onHand]).sort(),
        [...units.entries()].map(([id, n]) => [id, MEMBER_STOCK - expectedSets * n]).sort(),
        `${bundle.id}: the paid set takes its members off the shelf`
      );
    }
  }

  console.log("\n6. the webhook hooks");
  {
    const env = await makeEnv();
    await checkout(env, [{ id: "last-three-balm", qty: 3 }], { sessionId: "cs_hook" });
    const paid = {
      id: "evt_hook_paid",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_hook",
          payment_status: "paid",
          customer_details: { email: "buyer@example.com" },
          metadata: {}
        }
      }
    };
    const originalFetch = global.fetch;
    global.fetch = async () => ({
      ok: false,
      status: 404,
      json: async () => ({}),
      text: async () => ""
    });
    let outcome;
    let log;
    try {
      log = await capture(async () => {
        outcome = await processStripeEvent(paid, env, noCtx).catch((err) => err.partial);
      });
    } finally {
      global.fetch = originalFetch;
    }
    eq(
      outcome.inventory.committed,
      [{ productId: "last-three-balm", qty: 3 }],
      "checkout.session.completed commits the session's hold"
    );
    eq(outcome.inventory.soldOut, ["last-three-balm"], "...and reports the sell-out");
    assert(
      log.some((l) => l.includes("[INVENTORY_SOLD_OUT]") && l.includes("last-three-balm")),
      "the zero-stock owner alert is logged under [INVENTORY_SOLD_OUT]"
    );
    assert(
      log.some((l) => l.includes("owner-alert inventory-sold-out:last-three-balm")),
      "...and handed to alertOwner (routes/alerts.js), keyed per product"
    );
    const balm = (await inv.readAvailability(env.STATE_DB, ["last-three-balm"])).get(
      "last-three-balm"
    );
    eq([balm.onHand, balm.reserved], [0, 0], "the shelf is empty");

    // Unpaid completion: nothing moves.
    const env2 = await makeEnv();
    await checkout(env2, [{ id: "single-tee", qty: 1 }], { sessionId: "cs_unpaid" });
    const unpaid = {
      ...paid,
      id: "evt_unpaid",
      data: { object: { ...paid.data.object, id: "cs_unpaid", payment_status: "unpaid" } }
    };
    const deferred = await processStripeEvent(unpaid, env2, noCtx);
    assert(
      deferred.deferred && deferred.inventory && !("committed" in deferred.inventory),
      "an unpaid completion commits nothing"
    );
    eq(deferred.inventory, { extended: 1 }, "...and gives its hold the delayed-payment life");
    eq(
      (await inv.holdRows(env2.STATE_DB, "cs_unpaid"))[0].state,
      "active",
      "...still held for the async payment"
    );

    // Expiry releases.
    const expired = {
      id: "evt_exp",
      type: "checkout.session.expired",
      data: { object: { id: "cs_unpaid", metadata: {} } }
    };
    const exp = await processStripeEvent(expired, env2, noCtx).catch((err) => err.partial);
    eq(
      exp.inventory,
      { released: [{ productId: "single-tee", qty: 1 }], reason: "session_expired" },
      "checkout.session.expired releases the hold"
    );
    eq(
      (await inv.readAvailability(env2.STATE_DB, ["single-tee"])).get("single-tee").available,
      1,
      "...back on sale"
    );

    // async_payment_failed releases too.
    const env3 = await makeEnv();
    await checkout(env3, [{ id: "single-tee", qty: 1 }], { sessionId: "cs_fail" });
    const failedPay = {
      id: "evt_fail",
      type: "checkout.session.async_payment_failed",
      data: { object: { id: "cs_fail", metadata: {} } }
    };
    const fail = await processStripeEvent(failedPay, env3, noCtx).catch((err) => err.partial);
    eq(
      fail.inventory.released,
      [{ productId: "single-tee", qty: 1 }],
      "async_payment_failed releases the hold"
    );

    /* Red team, 2026-10-09: a DELAYED payment (ACH) completes "unpaid" and
       clears days later. The 35-minute sweep used to release its hold in
       between, so async_payment_succeeded committed nothing and 10 paid
       seats went back on sale. */
    {
      const achEnv = await makeEnv();
      const db = achEnv.STATE_DB;
      await inv.syncInventory(db, [{ id: "ticket-x", stock: 12 }]);
      const t0 = Date.now();
      await inv.reserveInventory(db, "cs_ach", [{ productId: "ticket-x", qty: 10 }], t0);
      const achSession = (status) => ({
        id: "cs_ach",
        payment_status: status,
        customer_details: { email: "buyer@example.com" },
        metadata: {}
      });
      const completed = await processStripeEvent(
        {
          id: "evt_ach_done",
          type: "checkout.session.completed",
          data: { object: achSession("unpaid") }
        },
        achEnv,
        noCtx
      );
      eq(completed.inventory, { extended: 1 }, "ACH: the unpaid completion extends the hold");
      eq(
        await inv.sweepStaleHolds(db, t0 + 36 * 60 * 1000),
        0,
        "ACH: the 35-minute sweep no longer releases a hold waiting on its payment"
      );
      eq(
        await inv.sweepStaleHolds(db, t0 + 3 * 86400e3),
        0,
        "...nor three days later, while the money is still clearing"
      );
      const again = await processStripeEvent(
        {
          id: "evt_ach_done_2",
          type: "checkout.session.completed",
          data: { object: achSession("unpaid") }
        },
        achEnv,
        noCtx
      );
      eq(again.inventory, { extended: 0 }, "ACH: a redelivered completion cannot extend it again");
      eq(
        (await inv.readAvailability(db, ["ticket-x"])).get("ticket-x").available,
        2,
        "...2 of 12 on sale while 10 are held"
      );
      const originalFetch = global.fetch;
      global.fetch = async () => ({
        ok: false,
        status: 404,
        json: async () => ({}),
        text: async () => ""
      });
      let succeeded;
      try {
        await capture(async () => {
          succeeded = await processStripeEvent(
            {
              id: "evt_ach_paid",
              type: "checkout.session.async_payment_succeeded",
              data: { object: achSession("paid") }
            },
            achEnv,
            noCtx
          ).catch((err) => err.partial);
        });
      } finally {
        global.fetch = originalFetch;
      }
      eq(
        succeeded.inventory.committed,
        [{ productId: "ticket-x", qty: 10 }],
        "ACH: async_payment_succeeded days later commits the 10 held seats"
      );
      const row = (await inv.readAvailability(db, ["ticket-x"])).get("ticket-x");
      eq([row.onHand, row.reserved, row.available], [2, 0, 2], "...and 2 stay on sale, not 12");

      // Bounded: a hold whose last event never comes is released in the end.
      await inv.reserveInventory(db, "cs_lost", [{ productId: "ticket-x", qty: 1 }], t0);
      eq((await inv.awaitDelayedPayment(db, "cs_lost")).extended, 1, "a second ACH hold waits");
      eq(
        await inv.sweepStaleHolds(db, t0 + inv.ASYNC_PAYMENT_HOLD_MS - 1),
        0,
        "...until ASYNC_PAYMENT_HOLD_MS after it was taken"
      );
      eq(
        await inv.sweepStaleHolds(db, t0 + inv.ASYNC_PAYMENT_HOLD_MS + 1),
        1,
        "...and is released then, if neither async event ever arrived"
      );
      assert(
        inv.ASYNC_PAYMENT_HOLD_MS > 7 * 86400e3 && inv.ASYNC_PAYMENT_HOLD_MS <= 30 * 86400e3,
        "the delayed-payment bound covers ACH plus Stripe's 3-day retries, and is bounded"
      );

      // async_payment_failed still releases an extended hold at once.
      await inv.reserveInventory(db, "cs_bounce", [{ productId: "ticket-x", qty: 2 }], t0);
      await inv.awaitDelayedPayment(db, "cs_bounce");
      const bounced = await processStripeEvent(
        {
          id: "evt_ach_fail",
          type: "checkout.session.async_payment_failed",
          data: { object: { id: "cs_bounce", metadata: {} } }
        },
        achEnv,
        noCtx
      ).catch((err) => err.partial);
      eq(
        bounced.inventory.released,
        [{ productId: "ticket-x", qty: 2 }],
        "ACH: async_payment_failed releases an extended hold straight away"
      );
    }

    // Refund: full restocks, partial does not; the session comes from Stripe.
    const refundEnv = await makeEnv();
    await checkout(refundEnv, [{ id: "single-tee", qty: 1 }], { sessionId: "cs_refund" });
    await inv.commitInventory(refundEnv.STATE_DB, "cs_refund");
    const chargeOf = (extra) => ({
      id: "evt_refund",
      type: "charge.refunded",
      data: { object: { id: "ch_1", amount: 2000, payment_intent: "pi_1", ...extra } }
    });
    const withStripe = async (fn) => {
      const orig = global.fetch;
      global.fetch = async (url) => {
        if (String(url).includes("/v1/checkout/sessions?payment_intent=pi_1")) {
          return { ok: true, json: async () => ({ data: [{ id: "cs_refund", metadata: {} }] }) };
        }
        return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
      };
      try {
        return await fn();
      } finally {
        global.fetch = orig;
      }
    };
    const partial = await withStripe(() =>
      processStripeEvent(
        chargeOf({ amount_refunded: 500, refunded: false }),
        refundEnv,
        noCtx
      ).catch((e) => e.partial)
    );
    eq(
      partial.inventory,
      { restocked: [], partialRefund: true },
      "a partial refund restocks nothing"
    );
    const full = await withStripe(() =>
      processStripeEvent(
        chargeOf({ amount_refunded: 2000, refunded: true }),
        refundEnv,
        noCtx
      ).catch((e) => e.partial)
    );
    eq(
      full.inventory,
      { restocked: [{ productId: "single-tee", qty: 1 }] },
      "a full refund restocks the order"
    );
    eq(
      (await inv.readAvailability(refundEnv.STATE_DB, ["single-tee"])).get("single-tee").available,
      1,
      "...the tee is back"
    );
    const replay = await withStripe(() =>
      processStripeEvent(
        chargeOf({ amount_refunded: 2000, refunded: true }),
        refundEnv,
        noCtx
      ).catch((e) => e.partial)
    );
    eq(replay.inventory, { restocked: [] }, "a redelivered refund restocks nothing more");

    // Without STATE_DB every hook says so and the webhook carries on.
    const bare = await makeEnv({ STATE_DB: undefined });
    eq(
      await routes.commitInventoryForSession({ id: "cs_x" }, bare),
      { skipped: "no-state-db" },
      "commit without D1 is skipped"
    );
    eq(
      await routes.releaseInventoryForSession({ id: "cs_x" }, bare),
      { skipped: "no-state-db" },
      "release without D1 is skipped"
    );
    eq(
      await routes.restockInventoryForRefund({ id: "ch" }, bare),
      { skipped: "no-state-db" },
      "restock without D1 is skipped"
    );
  }

  console.log("\n6b. a webhook claim left open by a dead delivery does not eat the retries");
  {
    /* The delivery that claimed the event died before finishing AND before
       releasing (D1 down under the release, or the isolate killed). The row
       sat in 'processing', every redelivery was answered `200 duplicate`,
       Stripe stopped, and the paid order never left the shelf. */
    const crypto = require("node:crypto");
    const { claimEvent, getEvent, STALE_CLAIM_MS } =
      await import("../workers/state/webhook-events.js");
    const env = await makeEnv({ STRIPE_WEBHOOK_SECRET: "whsec_inventory_test" });
    await checkout(env, [{ id: "last-three-balm", qty: 2 }], { sessionId: "cs_stranded" });
    const body = JSON.stringify({
      id: "evt_stranded_paid",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_stranded",
          payment_status: "paid",
          customer_details: { email: "buyer@example.com" },
          metadata: {}
        }
      }
    });
    const deliver = async () => {
      const t = Math.floor(Date.now() / 1000);
      const sig = crypto
        .createHmac("sha256", env.STRIPE_WEBHOOK_SECRET)
        .update(`${t}.${body}`)
        .digest("hex");
      const originalFetch = global.fetch;
      global.fetch = async () => ({
        ok: false,
        status: 404,
        headers: { get: () => null },
        json: async () => ({}),
        text: async () => ""
      });
      let res;
      try {
        await capture(async () => {
          res = await worker.fetch(
            new Request("https://yallternativeliving.com/api/stripe-webhook", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Stripe-Signature": `t=${t},v1=${sig}`
              },
              body
            }),
            env,
            noCtx
          );
        });
      } finally {
        global.fetch = originalFetch;
      }
      return { status: res.status, data: await res.json() };
    };
    const onHand = async () =>
      (await inv.readAvailability(env.STATE_DB, ["last-three-balm"])).get("last-three-balm").onHand;

    eq(
      await claimEvent(env.STATE_DB, "evt_stranded_paid", "checkout.session.completed"),
      true,
      "the delivery that died had claimed the event"
    );
    const busy = await deliver();
    eq(
      [busy.status, busy.data.error],
      [503, "in_progress"],
      "a redelivery while the claim is open is asked to retry, not told 200"
    );
    eq(await onHand(), 3, "...and nothing was fulfilled twice or at all yet");

    await env.STATE_DB.prepare(
      "UPDATE webhook_events SET claimed_at = claimed_at - ? WHERE event_id = ?"
    )
      .bind(STALE_CLAIM_MS + 1, "evt_stranded_paid")
      .run();
    const resumed = await deliver();
    eq(
      [resumed.status, resumed.data.received, resumed.data.duplicate],
      [200, true, undefined],
      "once the claim is abandoned the next redelivery takes it over and runs"
    );
    eq(await onHand(), 1, "...so the paid order comes off the shelf");
    eq((await getEvent(env.STATE_DB, "evt_stranded_paid")).status, "done", "...and is marked done");
    const again = await deliver();
    eq(
      [again.status, again.data.duplicate],
      [200, true],
      "a redelivery of the FINISHED event is the only one answered 200 duplicate"
    );
    eq(await onHand(), 1, "...without taking stock a second time");
  }

  console.log("\n7. GET /api/inventory");
  {
    const env = await makeEnv();
    const originalFetch = global.fetch;
    /* The calendar is read too: a workshop selling tickets on the site is a
       tracked entry like a product (workers/state/tickets.js). `eventsDown`
       stands in for an unreachable events.json. */
    let eventsDown = false;
    const mockEvents = {
      upcoming: [],
      past: [],
      workshops: [
        {
          name: "Potions Night",
          date: "2099-11-06",
          dateLabel: "November 6, 2099 · 6:30pm",
          location: "Landrum, SC",
          price: 60,
          spots: 12
        }
      ]
    };
    global.fetch = async (url) => {
      if (String(url).includes("products.json")) {
        return { ok: true, clone: () => ({ body: null }), json: async () => mockCatalog };
      }
      if (String(url).includes("events.json") && !eventsDown) {
        return { ok: true, clone: () => ({ body: null }), json: async () => mockEvents };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    const get = (e, ip = "1.1.1.1") =>
      worker.fetch(
        new Request("https://yallternativeliving.com/api/inventory", {
          method: "GET",
          headers: { "CF-Connecting-IP": ip }
        }),
        e,
        noCtx
      );
    try {
      await inv.syncInventory(env.STATE_DB, tracked);
      await inv.reserveInventory(env.STATE_DB, "cs_api", [{ productId: "single-tee", qty: 1 }]);
      const res = await get(env);
      eq(res.status, 200, "GET /api/inventory answers 200");
      eq(res.headers.get("Cache-Control"), "no-store", "...with Cache-Control: no-store");
      const body = await res.json();
      eq(
        body,
        {
          products: {
            "last-three-balm": { available: 3, tracked: true },
            "single-tee": { available: 0, tracked: true },
            "boxable-salve": { available: 2, tracked: true },
            "boxable-soak": { available: 9, tracked: true },
            "boxable-body": { available: 9, tracked: true },
            "ticket-potions-night-2099-11-06": { available: 12, tracked: true }
          }
        },
        "the shape is { products: { id: { available, tracked: true } } } for tracked products only, workshop tickets included"
      );
      assert(!("lavender-soak" in body.products), "an untracked product is absent, not zero");

      /* No calendar: no tickets in the index, and syncing that would mark the
         ticket row untracked so the next sync reseeds it -- forgetting tickets
         sold. The route refuses instead, and the row is left exactly as is. */
      await env.STATE_DB.prepare(
        "UPDATE inventory SET on_hand = 5 WHERE product_id = 'ticket-potions-night-2099-11-06'"
      ).run();
      inv.resetInventoryMemo();
      eventsDown = true;
      const down = await get(env, "2.2.2.2");
      eq(down.status, 503, "events.json unreachable: GET /api/inventory answers 503, no sync");
      eventsDown = false;
      inv.resetInventoryMemo();
      const back = await (await get(env, "3.3.3.3")).json();
      eq(
        back.products["ticket-potions-night-2099-11-06"],
        { available: 5, tracked: true },
        "...and the ticket count (7 of 12 sold) survives: the next sync does not reseed it"
      );

      const { INVENTORY_RATE_LIMIT } = routes;
      const originalNow = Date.now;
      const pinnedNow = originalNow();
      /* Pin wall time across the 31-request burst so crossing a 60s fixed-window
         boundary mid-loop cannot reset RateLimitCounter and flake the 429 check. */
      Date.now = () => pinnedNow;
      try {
        let last;
        for (let i = 0; i < INVENTORY_RATE_LIMIT.limit; i++) last = await get(env, "9.9.9.9");
        eq(
          last.status,
          200,
          `the ${INVENTORY_RATE_LIMIT.limit}th lookup in a minute is still answered`
        );
        const throttled = await get(env, "9.9.9.9");
        eq(throttled.status, 429, "...the next one is rate-limited");
        eq((await get(env, "8.8.8.8")).status, 200, "...per IP");
      } finally {
        Date.now = originalNow;
      }

      const noDb = await makeEnv({ STATE_DB: undefined });
      eq(
        (await get(noDb)).status,
        503,
        "without STATE_DB the route answers 503 (the shop keeps its static count)"
      );

      const post = await worker.fetch(
        new Request("https://yallternativeliving.com/api/inventory", {
          method: "POST",
          headers: {
            Origin: "https://yallternativeliving.com",
            "Content-Type": "application/json"
          },
          body: "{}"
        }),
        env,
        noCtx
      );
      eq(
        post.status,
        200,
        "POST reaches the same handler (the route table), for a client that cannot GET"
      );
    } finally {
      global.fetch = originalFetch;
    }
  }

  /* ======================================================================
     Red team, 2026-10-08: each row is guarded by its own file's fetch time.
     Workshop tickets come from events.json, products from products.json,
     cached separately. Stamping every row with the older of the two
     refused a fresh ticket correction whenever the products copy predated
     the last seed -- through the real loadCatalog/trackedProductsOf path.
     ====================================================================== */
  {
    const db = await freshDb();
    inv.resetInventoryMemo();
    const P1 = 100_000; // products.json copy, served first
    const E1 = 100_100; // events.json copy, 100s newer
    const tracked = (spots, eventsAt) =>
      inv.trackedProductsOf([
        { id: "shea", stock: 10 },
        { id: "ticket-night", stock: spots, isTicket: true, fetchedAt: eventsAt }
      ]);
    eq(
      tracked(12, E1).find((p) => p.id === "ticket-night").fetchedAt,
      E1,
      "trackedProductsOf keeps an entry's own fetch time"
    );
    await inv.syncInventory(db, tracked(12, E1), E1 + 5, P1);
    // The owner corrects the spots to 8. events.json is refetched; the
    // products copy is still the same edge-cached one.
    const E2 = E1 + 200;
    const fix = await inv.syncInventory(db, tracked(8, E2), E2 + 5, P1);
    eq(fix.changed, 1, "a ticket correction applies though the products copy is older");
    const rows = await inv.readAvailability(db, ["shea", "ticket-night"]);
    eq(
      [rows.get("shea").onHand, rows.get("ticket-night").onHand],
      [10, 8],
      "...the ticket row takes the new count and the product row is untouched"
    );
    // A stale events copy (older than the correction) still cannot undo it.
    inv.resetInventoryMemo();
    const stale = await inv.syncInventory(db, tracked(12, E1), E2 + 50, P1 + 400);
    eq(stale.changed, 0, "an older events.json copy cannot reseed the ticket backwards");
    eq(
      (await inv.readAvailability(db, ["ticket-night"])).get("ticket-night").onHand,
      8,
      "...the correction stands"
    );
  }

  /* ======================================================================
     Red team, 2026-09-09: reseed monotonicity, untrack/retrack, bind
     chunking, seed clamp, and the v7 -> v8 column migration on a live DB.
     ====================================================================== */
  {
    const db = await freshDb();
    const at = (stock) => [{ id: "guarded", stock }];
    // Seeded from a catalog served at t=100.
    await inv.syncInventory(db, at(12), 1000, 100);
    await inv.reserveInventory(db, "cs_g1", [{ productId: "guarded", qty: 3 }]);
    await inv.commitInventory(db, "cs_g1");
    // The owner corrects to 10; that catalog was served at t=300.
    inv.resetInventoryMemo();
    const corrected = await inv.syncInventory(db, at(10), 2000, 300);
    eq(corrected.changed, 1, "a newer catalog with a new count reseeds");
    // A colo still holding the pre-correction catalog (served at t=200)
    // syncs next. It used to flip the row back to 12 and erase the sale.
    inv.resetInventoryMemo();
    const stale = await inv.syncInventory(db, at(12), 3000, 200);
    eq(stale.changed, 0, "an OLDER catalog than the last reseed changes nothing");
    let row = (await inv.inventoryRows(db)).find((r) => r.product_id === "guarded");
    eq([row.on_hand, row.seed_stock, row.seed_at], [10, 10, 300], "...the correction stands");
    // The stale colo refreshes its cache (served at t=400): same 10, no-op.
    inv.resetInventoryMemo();
    eq(
      (await inv.syncInventory(db, at(10), 4000, 400)).changed,
      0,
      "a fresh copy of the same count is a no-op"
    );
    // A genuinely newer correction back to 12 (served at t=500) applies.
    inv.resetInventoryMemo();
    eq(
      (await inv.syncInventory(db, at(12), 5000, 500)).changed,
      1,
      "a newer correction, even to an old number, applies"
    );
    // No fetch time at all: the sync stamps `now`, still strictly forward.
    inv.resetInventoryMemo();
    eq(
      (await inv.syncInventory(db, at(9), 6000)).changed,
      1,
      "without a fetch time the sync uses now and still reseeds"
    );
    row = (await inv.inventoryRows(db)).find((r) => r.product_id === "guarded");
    eq(row.seed_at, 6000, "...recording now as seed_at");

    // Untrack, then re-track at the very same number: the count seeds fresh.
    const db2 = await freshDb();
    await inv.syncInventory(db2, at(12), 1000, 100);
    await inv.reserveInventory(db2, "cs_u1", [{ productId: "guarded", qty: 5 }]);
    await inv.commitInventory(db2, "cs_u1");
    inv.resetInventoryMemo();
    await inv.syncInventory(db2, [], 2000, 200);
    row = (await inv.inventoryRows(db2)).find((r) => r.product_id === "guarded");
    eq(
      row.seed_stock,
      inv.UNTRACKED_SEED,
      "a product the catalog stopped tracking is marked untracked"
    );
    eq(row.on_hand, 7, "...its count is left alone while untracked");
    inv.resetInventoryMemo();
    const retracked = await inv.syncInventory(db2, at(12), 3000, 300);
    eq(retracked.changed, 1, "tracking it again at the old number seeds fresh");
    row = (await inv.inventoryRows(db2)).find((r) => r.product_id === "guarded");
    eq([row.on_hand, row.seed_stock], [12, 12], "...to exactly what the owner typed");

    // D1 binds at most 100 parameters per statement.
    const db3 = await freshDb();
    const many = Array.from({ length: 150 }, (_, i) => ({ id: `p${i}`, stock: i + 1 }));
    const bulk = await inv.syncInventory(db3, many, 1000, 100);
    eq(bulk.changed, 150, "150 tracked products seed in one sync");
    const avail = await inv.readAvailability(
      db3,
      many.map((p) => p.id)
    );
    eq(avail.size, 150, "...and are read back across chunks");
    eq(avail.get("p149").available, 150, "...with the right counts");

    // A typo of a count is not a shelf.
    eq(
      inv.trackedProductsOf([{ id: "big", stock: 1e300 }])[0].stock,
      inv.MAX_SEED_STOCK,
      "an absurd stock is clamped to the ceiling"
    );

    // The live database is at v7 (no seed_at / synced_at); v8 must add them.
    const { applyMigrations, resetSchemaMemo, SCHEMA_VERSION } =
      await import("../workers/migrations-runner.js");
    const raw = new DatabaseSync(":memory:");
    raw.exec(`CREATE TABLE schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, applied_at INTEGER NOT NULL);
      INSERT INTO schema_version VALUES (1, 7, 0);
      CREATE TABLE inventory (product_id TEXT PRIMARY KEY, on_hand INTEGER NOT NULL CHECK (on_hand >= 0),
        reserved INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0 AND reserved <= on_hand),
        seed_stock INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO inventory VALUES ('legacy', 5, 0, 5, 0);`);
    const db4 = makeD1(raw);
    resetSchemaMemo();
    const migrated = await applyMigrations(db4, 7777);
    eq(
      [migrated.applied, migrated.version],
      [true, SCHEMA_VERSION],
      "a v7 database migrates to the current version"
    );
    const cols = raw
      .prepare("PRAGMA table_info(inventory)")
      .all()
      .map((c) => c.name);
    assert(
      cols.includes("seed_at") && cols.includes("synced_at"),
      "...gaining seed_at and synced_at"
    );
    resetSchemaMemo();
    const twice = await applyMigrations(db4, 7778);
    eq(twice.applied, false, "...and a second run is a no-op (no duplicate-column failure)");
    inv.resetInventoryMemo();
    eq(
      (await inv.syncInventory(db4, [{ id: "legacy", stock: 5 }], 8000, 100)).changed,
      0,
      "a migrated row with the same count is untouched"
    );
    inv.resetInventoryMemo();
    eq(
      (await inv.syncInventory(db4, [{ id: "legacy", stock: 7 }], 9000, 200)).changed,
      1,
      "...and a correction after migration reseeds (seed_at started at 0)"
    );
  }

  /* ======================================================================
     Red team, 2026-10-09: a workshop ticket's row is never marked
     untracked. A ticket leaves the tracked list for reasons that say
     nothing about its seats -- a colo's cached events.json from before it
     went on sale, or the day after its date -- and untracking it there
     reseeded the row to full spots on the next sync.
     ====================================================================== */
  console.log("\n8. ticket rows keep their count while off the list");
  {
    const { ticketEntriesOf } = await import("../workers/state/tickets.js");
    const W = { id: "candle-night-2026-11-06", name: "Candle Night", date: "2026-11-06" };
    const TICKET = "ticket-candle-night-2026-11-06";

    /* (a) The stale copy, through the real GET /api/inventory: one colo
       seeds from the copy served once tickets went on sale (T1), the
       opening rush sells 9 of 12, another colo still holds the copy served
       BEFORE the price was filled in (T0: no ticket on it at all), then
       that colo's cache refreshes. */
    const env = await makeEnv();
    const T0 = Date.parse("2026-10-09T15:00:00Z");
    const T1 = T0 + 4 * 60 * 1000;
    const before = { upcoming: [], past: [], workshops: [{ ...W, spots: 12 }] };
    const onSale = { upcoming: [], past: [], workshops: [{ ...W, spots: 12, price: 40 }] };
    let served = { body: onSale, at: T1 };
    const originalFetch = global.fetch;
    const originalNow = Date.now;
    /* Pin wall time to T1 so the 2026-11-06 workshop stays in the future
       regardless of when the suite runs (easternToday() reads Date.now()). */
    Date.now = () => T1;
    global.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith("products.json")) {
        return new Response(JSON.stringify(mockCatalog), {
          headers: { date: new Date(T0 - 3600e3).toUTCString() }
        });
      }
      if (u.endsWith("events.json")) {
        return new Response(JSON.stringify(served.body), {
          headers: { date: new Date(served.at).toUTCString() }
        });
      }
      return new Response("{}", { status: 404 });
    };
    let ip = 0;
    const live = async () => {
      const res = await worker.fetch(
        new Request("https://yallternativeliving.com/api/inventory", {
          headers: { "CF-Connecting-IP": `10.8.0.${++ip}` }
        }),
        env,
        noCtx
      );
      return (await res.json()).products || {};
    };
    try {
      eq((await live())[TICKET], { available: 12, tracked: true }, "stale copy: seeded at 12");
      await inv.reserveInventory(env.STATE_DB, "cs_rush", [{ productId: TICKET, qty: 9 }]);
      await inv.commitInventory(env.STATE_DB, "cs_rush");
      served = { body: before, at: T0 };
      const stale = await live();
      assert(!(TICKET in stale), "stale copy: a colo still holding the T0 copy lists no ticket");
      const row = (await inv.inventoryRows(env.STATE_DB)).find((r) => r.product_id === TICKET);
      eq(
        [row.on_hand, row.seed_stock],
        [3, 12],
        "...and its sync leaves the ticket row as it was (not marked untracked)"
      );
      served = { body: onSale, at: T1 };
      eq(
        (await live())[TICKET],
        { available: 3, tracked: true },
        "...so when that colo's cache refreshes, 3 of 12 are on sale -- not 12 again"
      );
    } finally {
      global.fetch = originalFetch;
      Date.now = originalNow;
    }

    /* (b) Off the list after its date, then listed again under the SAME id:
       the 9 seats sold stay sold. (Which edits keep the id is
       scripts/stamp-workshop-ids.js's call: a date moved on or before the
       night keeps it; a past night given a new date gets a fresh id and so
       a fresh row -- stamp-workshop-ids.test.js. This pins the ledger half:
       a row is never reset just for having been off the list.) */
    const db = await freshDb();
    const trackedOn = (events, today) =>
      inv.trackedProductsOf([{ id: "balm", stock: 3 }, ...ticketEntriesOf(events, today)]);
    const w = { ...W, price: 40, spots: 12 };
    let t = 1000;
    await inv.syncInventory(db, trackedOn({ workshops: [w] }, "2026-11-05"), ++t, t);
    await inv.reserveInventory(db, "cs_night", [{ productId: TICKET, qty: 9 }], t);
    await inv.commitInventory(db, "cs_night", t);
    const dayAfter = trackedOn({ workshops: [w] }, "2026-11-07");
    eq(
      dayAfter.map((p) => p.id),
      ["balm"],
      "postponed: the day after its date the ticket is off the tracked list"
    );
    await inv.syncInventory(db, dayAfter, ++t, t);
    let ticketRow = (await inv.inventoryRows(db)).find((r) => r.product_id === TICKET);
    eq([ticketRow.on_hand, ticketRow.seed_stock], [3, 12], "...and that sync leaves the row alone");
    const moved = trackedOn({ workshops: [{ ...w, date: "2026-11-13" }] }, "2026-11-07");
    assert(
      moved.some((p) => p.id === TICKET),
      "...listed again with a new date under the same id, it is back on the list"
    );
    await inv.syncInventory(db, moved, ++t, t);
    eq(
      (await inv.readAvailability(db, [TICKET])).get(TICKET).available,
      3,
      "...and 3 seats are on sale, not 12 (the 9 sold stay sold)"
    );

    // The owner's own correction still reseeds through the seed guard.
    const more = trackedOn({ workshops: [{ ...w, date: "2026-11-13", spots: 15 }] }, "2026-11-07");
    eq((await inv.syncInventory(db, more, ++t, t)).changed, 1, "a new spots count reseeds");
    ticketRow = (await inv.inventoryRows(db)).find((r) => r.product_id === TICKET);
    eq([ticketRow.on_hand, ticketRow.seed_stock], [15, 15], "...to what the owner typed");

    // A product dropped from the list is still marked untracked as before.
    await inv.syncInventory(db, [], ++t, t);
    const rows = await inv.inventoryRows(db);
    eq(
      rows.find((r) => r.product_id === "balm").seed_stock,
      inv.UNTRACKED_SEED,
      "a product the catalogue stopped tracking is still marked untracked"
    );
    eq(
      rows.find((r) => r.product_id === TICKET).seed_stock,
      15,
      "...in the same sync that leaves the ticket's row alone"
    );
  }

  /* ======================================================================
     Red team, 2026-10-09: ONE sync for every reader of the catalogue.
     syncFromCatalog refuses a catalogue whose calendar could not be read,
     or one with nothing in it, in both readers' shapes.
     ====================================================================== */
  console.log("\n9. syncFromCatalog: the one guarded sync");
  {
    assert(typeof inv.syncFromCatalog === "function", "syncFromCatalog is exported");
    const db = await freshDb();
    const products = [
      { id: "shea", stock: 10 },
      { id: "ticket-night", stock: 12, isTicket: true }
    ];
    const ok = await inv.syncFromCatalog(db, { products }, 1000);
    eq([ok.synced, ok.changed], [true, 2], "a whole catalogue (checkout's shape) is synced");
    eq(
      ok.tracked.map((p) => p.id),
      ["shea", "ticket-night"],
      "...and says which ids it tracked"
    );

    // The owner corrects shea while the calendar is down: nothing is written.
    const downCatalog = { products: [{ id: "shea", stock: 4 }] };
    Object.defineProperty(downCatalog, "ticketsUnavailable", { value: true });
    inv.resetInventoryMemo();
    const refused = await inv.syncFromCatalog(db, downCatalog, 2000);
    eq(
      [refused.synced, refused.reason, refused.changed],
      [false, "tickets-unavailable", 0],
      "a catalogue that could not read events.json is refused"
    );
    eq(
      refused.tracked.map((p) => p.id),
      ["shea"],
      "...still naming the ids to read"
    );
    const index = new Map([["shea", { id: "shea", stock: 4 }]]);
    Object.defineProperty(index, "ticketsUnavailable", { value: true });
    eq(
      (await inv.syncFromCatalog(db, index, 3000)).synced,
      false,
      "...in the product index's (Map) shape too"
    );
    eq(
      (await inv.syncFromCatalog(db, new Map(), 4000)).reason,
      "empty-catalog",
      "an empty catalogue is refused"
    );
    const rows = await inv.inventoryRows(db);
    eq(
      rows.map((r) => [r.product_id, r.on_hand, r.seed_stock, r.synced_at]),
      [
        ["shea", 10, 10, 1000],
        ["ticket-night", 12, 12, 1000]
      ],
      "...and none of the refusals wrote a row"
    );
    const back = new Map([
      ["shea", { id: "shea", stock: 4 }],
      ["ticket-night", { id: "ticket-night", stock: 12 }]
    ]);
    Object.defineProperty(back, "fetchedAt", { value: 5000 });
    const resumed = await inv.syncFromCatalog(db, back, 5000);
    eq([resumed.synced, resumed.changed], [true, 1], "the calendar back, the correction applies");

    // Steady-state cold start: zero row writes (no synced_at churn) and
    // transient D1 batch errors are retried transparently.
    inv.resetInventoryMemo();
    let batchStatements = 0;
    let totalRowWrites = 0;
    let transientFails = 1;
    const quietWarn = console.warn;
    console.warn = () => {};
    try {
      const spyDb = {
        prepare: (sql) => db.prepare(sql),
        async batch(stmts) {
          if (transientFails-- > 0) {
            throw new Error("D1_ERROR: internal error; reference = e_inv_sync");
          }
          batchStatements = stmts.length;
          const res = await db.batch(stmts);
          for (const r of res) totalRowWrites += (r && r.meta && r.meta.changes) || 0;
          return res;
        }
      };
      const steady = await inv.syncFromCatalog(spyDb, back, 6000);
      eq(transientFails, -1, "syncInventory retried the transient D1 batch error");
      eq([steady.synced, steady.changed], [true, 0], "steady-state cold sync changed nothing");
      eq(
        batchStatements,
        3,
        "batch carries only N upserts + 1 untrack statement (no per-row synced_at UPDATEs)"
      );
      eq(totalRowWrites, 0, "steady-state cold sync wrote zero rows in D1");
    } finally {
      console.warn = quietWarn;
    }
  }

  /* ======================================================================
     10. Production scheduled() beforeRelease callback for stale pi_ holds
     ====================================================================== */
  console.log("\n10. scheduled() beforeRelease cancels stale pi_ PaymentIntents");
  {
    const { reservePromoRedemption, countPromoRedemptions } =
      await import("../workers/state/promo-redemptions.js");
    const env = await makeEnv({
      STRIPE_SECRET_KEY: "sk_test_sched_pi",
      RESEND_API_KEY: undefined,
      SQUARE_ACCESS_TOKEN: undefined
    });
    const t0 = Date.now();
    const staleAt = t0 - inv.HOLD_TTL_MS - 60_000;

    await inv.syncInventory(env.STATE_DB, [{ id: "last-three-balm", stock: 3 }], staleAt);
    await inv.reserveInventory(
      env.STATE_DB,
      "pi_stale_cancel_ok",
      [{ productId: "last-three-balm", qty: 1 }],
      staleAt
    );
    await inv.reserveInventory(
      env.STATE_DB,
      "pi_stale_cancel_fail",
      [{ productId: "last-three-balm", qty: 1 }],
      staleAt
    );
    await reservePromoRedemption(
      env.STATE_DB,
      {
        sessionId: "pi_stale_cancel_ok",
        promoId: "promo_SCHED_OK",
        code: "SCHEDOK",
        maxPromoRedemptions: 1
      },
      staleAt
    );
    await reservePromoRedemption(
      env.STATE_DB,
      {
        sessionId: "pi_stale_cancel_fail",
        promoId: "promo_SCHED_FAIL",
        code: "SCHEDFAIL",
        maxPromoRedemptions: 1
      },
      staleAt
    );

    const cancelCalls = [];
    const originalFetch = global.fetch;
    global.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("/v1/payment_intents/") && u.endsWith("/cancel") && init.method === "POST") {
        cancelCalls.push(u);
        if (u.includes("pi_stale_cancel_ok")) {
          return new Response(JSON.stringify({ id: "pi_stale_cancel_ok", status: "canceled" }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        return new Response(JSON.stringify({ error: { message: "stripe_down" } }), {
          status: 500,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response("{}", { status: 404 });
    };

    try {
      const ctx = collectingCtx();
      const logs = await capture(async () => {
        await worker.scheduled({ scheduledTime: t0 }, env, ctx);
        await ctx.settle();
      });

      assert(
        cancelCalls.some((u) => u.includes("/v1/payment_intents/pi_stale_cancel_ok/cancel")),
        "scheduled() beforeRelease calls Stripe cancel for pi_stale_cancel_ok"
      );
      assert(
        cancelCalls.some((u) => u.includes("/v1/payment_intents/pi_stale_cancel_fail/cancel")),
        "scheduled() beforeRelease calls Stripe cancel for pi_stale_cancel_fail"
      );
      assert(
        logs.some((line) =>
          line.includes("could not cancel stale PaymentIntent pi_stale_cancel_fail")
        ),
        "scheduled() beforeRelease logs a warning when Stripe cancel fails"
      );

      const okHold = (await inv.holdRows(env.STATE_DB, "pi_stale_cancel_ok"))[0];
      const failHold = (await inv.holdRows(env.STATE_DB, "pi_stale_cancel_fail"))[0];
      eq(okHold.state, "released", "pi_stale_cancel_ok inventory hold is released after cancel");
      eq(
        failHold.state,
        "active",
        "pi_stale_cancel_fail inventory hold stays active when Stripe cancel fails"
      );

      const avail = (await inv.readAvailability(env.STATE_DB, ["last-three-balm"])).get(
        "last-three-balm"
      );
      eq(
        [avail.onHand, avail.reserved, avail.available],
        [3, 1, 2],
        "only the canceled pi_ hold's inventory is returned to availability"
      );

      eq(
        (await countPromoRedemptions(env.STATE_DB, "promo_SCHED_OK")).promoCount,
        0,
        "pi_stale_cancel_ok promo redemption is released after cancel"
      );
      eq(
        (await countPromoRedemptions(env.STATE_DB, "promo_SCHED_FAIL")).promoCount,
        1,
        "pi_stale_cancel_fail promo redemption stays held when Stripe cancel fails"
      );
    } finally {
      global.fetch = originalFetch;
    }
  }

  console.log(`\nworker-inventory.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
