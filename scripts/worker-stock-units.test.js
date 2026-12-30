/**
 * @fileoverview Stock counted per size (workers/state/stock-units.js) and
 * every Worker path that has to honour it -- against the real modules over an
 * in-memory D1 (scripts/lib/d1-emulator.js), so each line under test is the
 * shipped one.
 *
 *   1. the rule: when a product's sizes are counted separately, and which
 *      count a sale draws from
 *   2. the ledger seeds one row per size
 *   3. checkout: one size selling out leaves the other buyable; a gift set
 *      and a custom box draw from the right size; a half-filled set of
 *      counts is read the old, product-wide way
 *   4. GET /api/inventory answers per size
 *   5. the Square register: a variation resolves to its size's count
 *   6. the feeds and the low-stock note read what is left across sizes
 *
 * Run: node scripts/worker-stock-units.test.js
 */

const { DatabaseSync } = require("node:sqlite");
const { makeD1, makeNamespace } = require("./lib/d1-emulator.js");

const workerModule = require("../workers/checkout.js");
const checkoutInternals = require("../workers/checkout-internals.js");
const worker = workerModule.default || workerModule;

let passed = 0;
let failed = 0;

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed += 1;
    console.log(`  ✓ ${label}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${label}\n      expected: ${e}\n      actual:   ${a}`);
  }
}

function assert(condition, label) {
  eq(Boolean(condition), true, label);
}

/* A tee counted by size (S: 1, L: 3) whose product-wide `stock` is a stale
   99 the rule must ignore; a salve counted by size with one size switched
   off by hand; a soak with a count on only ONE size (half-filled: read the
   old way, off the product's own 5); and plain products for the box. */
const catalog = {
  products: [
    {
      id: "sized-tee",
      name: "Sized Tee",
      price: 20,
      category: "apparel",
      stock: 99,
      variants: {
        name: "Size",
        options: [
          { label: "S", priceDelta: 0, stock: 1 },
          { label: "L", priceDelta: 0, stock: 3 }
        ]
      }
    },
    {
      id: "sized-salve",
      name: "Sized Salve",
      price: 12,
      category: "salves",
      variants: {
        name: "Size",
        options: [
          { label: "2 oz", priceDelta: 0, stock: 4, soldOut: true },
          { label: "1 oz", priceDelta: -4, stock: 2, squareSku: "SALVE-SMALL" }
        ]
      }
    },
    {
      id: "half-soak",
      name: "Half Soak",
      price: 12,
      category: "soaks",
      stock: 5,
      variants: {
        name: "Size",
        options: [
          { label: "10 oz", priceDelta: 0, stock: 1 },
          { label: "24 oz", priceDelta: 8 }
        ]
      }
    },
    { id: "plain-body", name: "Plain Body", price: 12, category: "body", stock: 9 },
    { id: "plain-soak", name: "Plain Soak", price: 12, category: "soaks", stock: 9 },
    { id: "made-to-order", name: "Made To Order", price: 9, category: "salves" }
  ],
  bundles: [
    {
      id: "tee-set",
      name: "Tee Set",
      productIds: ["sized-tee", "plain-body"],
      discountPercent: 10
    }
  ],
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
const noCtx = { waitUntil: () => {} };

async function freshDb() {
  const { applyMigrations, resetSchemaMemo } = await import("../workers/state/migrations.js");
  const { resetInventoryMemo } = await import("../workers/state/inventory.js");
  resetSchemaMemo();
  resetInventoryMemo();
  const db = makeD1(new DatabaseSync(":memory:"));
  await applyMigrations(db);
  return db;
}

async function makeEnv() {
  const { GiftCardLedger } = await import("../workers/state/gift-card-ledger.js");
  const { RateLimitCounter } = await import("../workers/state/rate-limit.js");
  return {
    SITE_ORIGIN: "https://yallternativeliving.com",
    STRIPE_SECRET_KEY: "sk_test_units",
    STATE_DB: await freshDb(),
    GIFT_CARD_LEDGER: makeNamespace(GiftCardLedger),
    RATE_LIMIT_COUNTER: makeNamespace(RateLimitCounter)
  };
}

function stubSite(overrideCatalog) {
  const originalFetch = global.fetch;
  let sessionCount = 0;
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes("products.json")) {
      return {
        ok: true,
        clone: () => ({ body: null }),
        json: async () => overrideCatalog || catalog
      };
    }
    if (u.includes("events.json")) {
      return { ok: true, clone: () => ({ body: null }), json: async () => mockEvents };
    }
    if (u.includes("/v1/checkout/sessions")) {
      sessionCount += 1;
      const id = stubSite.nextSessionId || `cs_units_${sessionCount}`;
      stubSite.nextSessionId = null;
      return { ok: true, json: async () => ({ id, url: `https://checkout.stripe.com/pay/${id}` }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return () => {
    global.fetch = originalFetch;
  };
}

async function checkout(env, items, sessionId, overrideCatalog) {
  const restore = stubSite(overrideCatalog);
  stubSite.nextSessionId = sessionId;
  try {
    const req = new Request("https://yallternativeliving.com/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://yallternativeliving.com" },
      body: JSON.stringify({ items })
    });
    const res = await worker.fetch(req, env, noCtx);
    return { status: res.status, data: await res.json() };
  } finally {
    restore();
  }
}

async function run() {
  const units = await import("../workers/state/stock-units.js");
  const inv = await import("../workers/state/inventory.js");
  const sync = await import("../workers/state/square-sync.js");
  const feeds = await import("../workers/routes/live-feeds.js");
  const restock = await import("../workers/routes/restock.js");

  const byId = new Map(catalog.products.map((p) => [p.id, p]));
  const tee = byId.get("sized-tee");
  const salve = byId.get("sized-salve");
  const half = byId.get("half-soak");
  const holdsOf = async (env, sessionId) =>
    (await inv.holdRows(env.STATE_DB, sessionId)).map((r) => [r.product_id, r.qty, r.state]).sort();
  const available = async (env, id) => {
    const row = (await inv.readAvailability(env.STATE_DB, [id])).get(id);
    return row ? row.available : null;
  };

  console.log("\n1. the rule");
  {
    eq(units.optionKey("1 oz"), "1-oz", "an option key is the label, lower-cased and hyphenated");
    eq(
      units.optionKey("  Y'all Means All "),
      "y-all-means-all",
      "...punctuation and edges dropped"
    );
    eq(
      units.normalizeVariantLabel("  2 OZ  "),
      "2oz",
      "normalizeVariantLabel lowercases and strips all whitespace"
    );
    eq(units.normalizeVariantLabel(null), "", "normalizeVariantLabel treats null as empty string");
    eq(
      units.normalizeVariantLabel(undefined),
      "",
      "normalizeVariantLabel treats undefined as empty string"
    );
    eq(
      units.findVariantOption(salve, "2oz").label,
      "2 oz",
      "findVariantOption matches stripped whitespace labels against catalog options"
    );
    eq(
      units.findVariantOption(salve, "  1   OZ ").label,
      "1 oz",
      "findVariantOption ignores case and internal whitespace"
    );
    eq(
      units.findVariantOption(salve, ""),
      null,
      "findVariantOption returns null for an empty label"
    );
    eq(
      units.findVariantOption(salve, "   "),
      null,
      "findVariantOption returns null for a whitespace-only label"
    );
    eq(
      units.findVariantOption(salve, null),
      null,
      "findVariantOption returns null for a null label"
    );
    eq(
      units.findVariantOption(salve, undefined),
      null,
      "findVariantOption returns null for an undefined label"
    );
    eq(
      units.findVariantOption(salve, "4 oz"),
      null,
      "findVariantOption returns null for an unknown label"
    );
    eq(
      units.findVariantOption(byId.get("plain-body"), "L"),
      null,
      "findVariantOption returns null for a product without options"
    );
    eq(
      units.optionStock(tee, tee.variants.options[1]),
      3,
      "optionStock falls back to clamped catalog opt.stock when counts is omitted"
    );
    eq(
      units.optionStock(tee, tee.variants.options[1], new Map([["sized-tee::s", 0]])),
      3,
      "optionStock falls back to catalog opt.stock when counts lacks the unit key"
    );
    eq(
      units.optionStock(tee, tee.variants.options[1], new Map([["sized-tee::l", 7]])),
      7,
      "optionStock reads live count by unitId when present"
    );
    eq(
      units.optionStock(tee, tee.variants.options[1], new Map([["sized-tee::l", -4]])),
      0,
      "optionStock clamps negative live counts to 0"
    );
    eq(
      units.optionStock(tee, tee.variants.options[1], new Map([["sized-tee::l", 2.9]])),
      2,
      "optionStock floors fractional live counts"
    );
    eq(
      units.optionStock(tee, { label: "L", stock: -2 }),
      0,
      "optionStock clamps negative catalog stock to 0"
    );
    eq(
      units.optionStock(tee, { label: "L", stock: 3.8 }),
      3,
      "optionStock floors fractional catalog stock"
    );
    eq(
      units.optionStock(tee, { label: "L" }),
      0,
      "optionStock returns 0 when catalog stock is missing"
    );
    eq(
      units.optionStock(null, { label: "L", stock: 3 }),
      0,
      "optionStock returns 0 when entry is missing"
    );
    eq(units.unitId("sized-tee", "L"), "sized-tee::l", "a size's unit id is <product>::<size>");
    eq(
      units.splitUnitId("sized-tee::l"),
      { productId: "sized-tee", optionKey: "l" },
      "...and splits back"
    );
    eq(
      units.splitUnitId("plain-body"),
      { productId: "plain-body", optionKey: null },
      "a product's own id has no option part"
    );
    assert(
      units.isOptionCounted(tee),
      "every size carrying a count makes the product option-counted"
    );
    assert(!units.isOptionCounted(half), "a count on only some sizes does not");
    assert(!units.isOptionCounted(byId.get("plain-body")), "a product with no sizes is not");
    assert(
      !units.isOptionCounted({
        id: "dupe",
        variants: {
          options: [
            { label: "1 oz", stock: 1 },
            { label: "1-OZ", stock: 2 }
          ]
        }
      }),
      "two sizes that would share one ledger row are read the old way"
    );
    eq(
      units.unitFor(tee, "L"),
      { id: "sized-tee::l", productId: "sized-tee", label: "L", name: "Sized Tee (L)", stock: 3 },
      "a sale of L draws from L's own count, not the product's stale 99"
    );
    eq(
      units.unitFor(tee, " l ").id,
      "sized-tee::l",
      "the label is matched the way checkout matches it"
    );
    eq(
      units.unitFor(salve).id,
      "sized-salve::1-oz",
      "with no size named, the first size still on sale is the one drawn from"
    );
    eq(
      units.unitFor(half, "10 oz"),
      { id: "half-soak", productId: "half-soak", label: null, name: "Half Soak", stock: 5 },
      "a half-filled product draws from its one product-wide count whatever the size"
    );
    eq(units.unitFor(byId.get("made-to-order")), null, "an uncounted product has no unit");
    eq(
      units.unitsOf(tee).map((u) => [u.id, u.stock]),
      [
        ["sized-tee::s", 1],
        ["sized-tee::l", 3]
      ],
      "an option-counted product has one unit per size"
    );
    eq(units.productStock(tee), 4, "what the product has left is the sum of its sizes");
    eq(
      units.productStock(salve),
      2,
      "...leaving out a size switched off with Sold out?, whatever its count"
    );
    eq(
      units.productStock(tee, new Map([["sized-tee::s", 0]])),
      3,
      "...by the ledger's number where it has one"
    );
    eq(
      units.productStock(byId.get("made-to-order")),
      undefined,
      "an uncounted product is undefined, not 0"
    );
    eq(
      units.resolveUnit(byId, "sized-tee::l").unit.name,
      "Sized Tee (L)",
      "a unit id resolves to its size"
    );
    eq(units.resolveUnit(byId, "sized-tee::xxl"), null, "an unknown size resolves to nothing");
    eq(
      units.resolveUnit(byId, "sized-tee"),
      null,
      "the product-wide id of an option-counted product is not a unit"
    );
    eq(
      units.resolveUnit(byId, "plain-body").unit.id,
      "plain-body",
      "a plain product is its own unit"
    );
  }

  console.log("\n2. the ledger seeds one row per size");
  {
    const tracked = inv.trackedProductsOf(catalog.products);
    eq(
      tracked.map((t) => [t.id, t.stock]),
      [
        ["sized-tee::s", 1],
        ["sized-tee::l", 3],
        ["sized-salve::2-oz", 4],
        ["sized-salve::1-oz", 2],
        ["half-soak", 5],
        ["plain-body", 9],
        ["plain-soak", 9]
      ],
      "tracked entries are per size where sizes are counted, per product elsewhere"
    );
    const db = await freshDb();
    await inv.syncFromCatalog(db, catalog);
    const rows = (await inv.inventoryRows(db)).map((r) => r.product_id).sort();
    assert(
      rows.includes("sized-tee::s") && rows.includes("sized-tee::l"),
      "a row is seeded per size"
    );
    assert(!rows.includes("sized-tee"), "...and none for the product as a whole");
  }

  console.log("\n3. checkout");
  {
    const env = await makeEnv();
    const first = await checkout(env, [{ id: "sized-tee", variant: "S", qty: 2 }], "cs_s");
    eq(first.status, 200, "asking for 2 of a size with 1 left goes through");
    eq(
      await holdsOf(env, "cs_s"),
      [["sized-tee::s", 1, "active"]],
      "...holding the 1 that size has, on that size's own row"
    );
    eq(await available(env, "sized-tee::l"), 3, "the other size's count is untouched");

    const gone = await checkout(env, [{ id: "sized-tee", variant: "S", qty: 1 }], "cs_s2");
    eq(gone.status, 400, "the sold-out size is refused");
    eq(
      gone.data.unavailable,
      [{ id: "sized-tee", reason: "sold_out", variant: "S" }],
      "...naming the size, so the drawer drops exactly that line"
    );

    // The race: S looked free when availability was read, then another
    // shopper held it before this session's reserve ran. That refusal comes
    // from the reserve, not the read, and it too must name the size -- it
    // did not, and the drawer dropped L along with S (2026-12 audit).
    const invRoute = await import("../workers/routes/inventory.js");
    const raceHolds = invRoute.holdsFromAllocation(
      [
        { id: "sized-tee", variant: "S", qty: 1 },
        { id: "sized-tee", variant: "L", qty: 1 }
      ],
      [
        {
          qty: 1,
          holds: [{ productId: "sized-tee::s", name: "Sized Tee (S)", units: 1, label: "S" }]
        },
        {
          qty: 1,
          holds: [{ productId: "sized-tee::l", name: "Sized Tee (L)", units: 1, label: "L" }]
        }
      ],
      "custom-box"
    );
    const raced = await invRoute.reserveForCheckout(env, "cs_race", raceHolds);
    eq(
      [raced.ok, raced.refusal],
      [false, { id: "sized-tee", reason: "sold_out", variant: "S" }],
      "a size lost to a reserve race is refused by size, not the whole product"
    );

    const other = await checkout(env, [{ id: "sized-tee", variant: "L", qty: 2 }], "cs_l");
    eq(other.status, 200, "the other size is still buyable");
    eq(await holdsOf(env, "cs_l"), [["sized-tee::l", 2, "active"]], "...and holds its own row");

    const paid = await inv.commitInventory(env.STATE_DB, "cs_l");
    eq(
      paid.committed.map((h) => [h.productId, h.qty]),
      [["sized-tee::l", 2]],
      "payment commits the size's units"
    );
    eq(await available(env, "sized-tee::l"), 1, "...leaving 1 L on the shelf");

    // Two sizes in one cart no longer share a cap.
    const both = await makeEnv();
    const mixed = await checkout(
      both,
      [
        { id: "sized-tee", variant: "S", qty: 1 },
        { id: "sized-tee", variant: "L", qty: 3 }
      ],
      "cs_mixed"
    );
    eq(mixed.status, 200, "a cart with both sizes goes through");
    eq(
      await holdsOf(both, "cs_mixed"),
      [
        ["sized-tee::l", 3, "active"],
        ["sized-tee::s", 1, "active"]
      ],
      "...each line held against its own size, 4 units in all"
    );

    // A size the catalogue itself says is at zero.
    const zeroCatalog = structuredClone(catalog);
    zeroCatalog.products[0].variants.options[0].stock = 0;
    const zeroEnv = await makeEnv();
    const zero = await checkout(
      zeroEnv,
      [{ id: "sized-tee", variant: "S", qty: 1 }],
      "cs_zero",
      zeroCatalog
    );
    eq(zero.status, 400, "a size whose count is 0 in the CMS is refused");
    eq(zero.data.error, "Sold out: Sized Tee (S)", "...by name and size");
    eq(
      zero.data.unavailable,
      [{ id: "sized-tee", reason: "sold_out", variant: "S" }],
      "...in the shape the drawer acts on"
    );
    const zeroL = await checkout(
      zeroEnv,
      [{ id: "sized-tee", variant: "L", qty: 1 }],
      "cs_zero_l",
      zeroCatalog
    );
    eq(zeroL.status, 200, "...while its other size still sells");

    // A gift set takes the size chosen for its member.
    const setEnv = await makeEnv();
    const set = await checkout(
      setEnv,
      [{ id: "bundle-tee-set", qty: 5, bundleVariants: { "sized-tee": "L" } }],
      "cs_set"
    );
    eq(set.status, 200, "a gift set with a sized member checks out");
    eq(
      await holdsOf(setEnv, "cs_set"),
      [
        ["plain-body", 3, "active"],
        ["sized-tee::l", 3, "active"]
      ],
      "...capped by the chosen size (3 L), holding that size and the plain member"
    );
    eq(
      await available(setEnv, "sized-tee::s"),
      1,
      "...and not touching the size it did not choose"
    );

    /* A box may hold any in-stock size and prices it with its catalog delta.
       The salve's 2 oz size is soldOut, leaving only 1 oz (-$4, stock 2):
       the box auto-selects 1 oz, holds 2 units on sized-salve::1 oz, and
       applies the 10% box discount to (12 - 4) + 12 + 12 = 32 -> 2880 cents. */
    const boxEnv = await makeEnv();
    const box = await checkout(
      boxEnv,
      [{ id: "custom-box", qty: 5, boxProductIds: ["sized-salve", "plain-soak", "plain-body"] }],
      "cs_box"
    );
    eq(box.status, 200, "a box whose sized member has one non-zero-delta size on sale checks out");
    eq(
      await holdsOf(boxEnv, "cs_box"),
      [
        ["plain-body", 2, "active"],
        ["plain-soak", 2, "active"],
        ["sized-salve::1-oz", 2, "active"]
      ],
      "...capped by the 2 units on the 1 oz shelf"
    );
    eq(
      checkoutInternals.resolveCustomBoxCents(catalog, ["sized-salve", "plain-soak", "plain-body"]),
      2880,
      "...and priced with the -$4 delta folded in before the 10% box discount"
    );

    /* When every size of a member is soldOut, the box is refused with 400. */
    const soldOutSalveCatalog = structuredClone(catalog);
    soldOutSalveCatalog.products[1].variants.options.forEach((o) => {
      o.soldOut = true;
    });
    const soldOutBoxEnv = await makeEnv();
    const soldOutBox = await checkout(
      soldOutBoxEnv,
      [{ id: "custom-box", qty: 5, boxProductIds: ["sized-salve", "plain-soak", "plain-body"] }],
      "cs_box_soldout",
      soldOutSalveCatalog
    );
    eq(soldOutBox.status, 400, "a box whose sized member has no open sizes is refused");
    eq(soldOutBox.data.error, "Sold out: Sized Salve", "...by the member's name");
    eq(
      soldOutBox.data.unavailable,
      [{ id: "custom-box", reason: "member_unavailable", member: "sized-salve" }],
      "...in the shape the drawer acts on"
    );
    eq(await holdsOf(soldOutBoxEnv, "cs_box_soldout"), [], "...holding nothing");

    /* A member in two scents at one price, counted separately (Rose 1,
       Sage 3): the box must say which, and holds the one it says. */
    const scentCatalog = structuredClone(catalog);
    scentCatalog.products.push({
      id: "scented-body",
      name: "Scented Body",
      price: 12,
      category: "body",
      variants: {
        name: "Scent",
        options: [
          { label: "Rose", priceDelta: 0, stock: 1 },
          { label: "Sage", priceDelta: 0, stock: 3 }
        ]
      }
    });
    const scentIds = ["scented-body", "plain-soak", "plain-body"];
    const unpickedEnv = await makeEnv();
    const unpicked = await checkout(
      unpickedEnv,
      [{ id: "custom-box", qty: 1, boxProductIds: scentIds }],
      "cs_box_unpicked",
      scentCatalog
    );
    eq(unpicked.status, 400, "a box member with two scents needs a pick");
    eq(
      unpicked.data.error,
      "Please choose a scent for the Scented Body in your box.",
      "...and the refusal says which"
    );
    const pickedEnv = await makeEnv();
    const picked = await checkout(
      pickedEnv,
      [
        {
          id: "custom-box",
          qty: 5,
          boxProductIds: scentIds,
          bundleVariants: { "scented-body": "Sage" }
        }
      ],
      "cs_box_picked",
      scentCatalog
    );
    eq(picked.status, 200, "a box with its scent picked checks out");
    eq(
      await holdsOf(pickedEnv, "cs_box_picked"),
      [
        ["plain-body", 3, "active"],
        ["plain-soak", 3, "active"],
        ["scented-body::sage", 3, "active"]
      ],
      "...capped by the 3 the picked scent has, holding that scent"
    );
    eq(
      await available(pickedEnv, "scented-body::rose"),
      1,
      "...and not touching the scent it did not pick"
    );

    // A half-filled set of counts is read the old way: one product-wide row.
    const halfEnv = await makeEnv();
    const halfRes = await checkout(
      halfEnv,
      [
        { id: "half-soak", variant: "10 oz", qty: 3 },
        { id: "half-soak", variant: "24 oz", qty: 3 }
      ],
      "cs_half"
    );
    eq(halfRes.status, 200, "a product with a count on only one size still checks out");
    eq(
      await holdsOf(halfEnv, "cs_half"),
      [["half-soak", 5, "active"]],
      "...its sizes sharing the product's own 5, exactly as before"
    );
  }

  console.log("\n4. GET /api/inventory");
  {
    const env = await makeEnv();
    const restore = stubSite();
    try {
      await inv.syncFromCatalog(env.STATE_DB, catalog);
      await inv.reserveInventory(env.STATE_DB, "cs_api", [{ productId: "sized-tee::l", qty: 2 }]);
      const res = await worker.fetch(
        new Request("https://yallternativeliving.com/api/inventory", {
          method: "GET",
          headers: { "CF-Connecting-IP": "9.9.9.9" }
        }),
        env,
        noCtx
      );
      eq(res.status, 200, "GET /api/inventory answers 200");
      const body = await res.json();
      eq(
        body.products["sized-tee"],
        { available: 2, tracked: true, options: { S: 1, L: 1 } },
        "a sized product answers what is left across sizes, and each size's own count by label"
      );
      eq(
        body.products["sized-salve"],
        { available: 2, tracked: true, options: { "2 oz": 4, "1 oz": 2 } },
        "...its total leaving out the size switched off by hand"
      );
      eq(
        body.products["plain-body"],
        { available: 9, tracked: true },
        "a plain product answers as it always did"
      );
      eq(
        body.products["half-soak"],
        { available: 5, tracked: true },
        "a half-filled product answers product-wide, with no per-size counts"
      );
      assert(
        !Object.keys(body.products).some((k) => k.includes("::")),
        "no ledger unit id leaks into the page's answer"
      );
    } finally {
      restore();
    }
  }

  console.log("\n5. the Square register");
  {
    const index = new Map(
      catalog.products
        .concat(catalog.bundles)
        .map((p) => [
          p.id,
          Object.assign({ squareSkus: p.id === "sized-tee" ? ["TEE-ANY"] : [], productIds: [] }, p)
        ])
    );
    eq(
      sync.resolveSku("sized-tee/L", index),
      { id: "sized-tee::l", kind: "product", productId: "sized-tee" },
      "a SKU ending in the size resolves to that size's unit"
    );
    eq(
      sync.resolveSku("sized-tee", index, "S").id,
      "sized-tee::s",
      "a SKU naming only the product takes the size from the Square variation's name"
    );
    eq(
      sync.resolveSku("TEE-ANY", index, "l").id,
      "sized-tee::l",
      "...and so does a SKU listed under the product's Square SKUs"
    );
    eq(
      sync.resolveSku("salve-small", index).id,
      "sized-salve::1-oz",
      "a size's own Square SKU resolves to it"
    );
    eq(
      sync.resolveSku("sized-tee", index),
      null,
      "a sized product's variation that names no size is unmapped, not guessed"
    );
    eq(
      sync.resolveSku("sized-tee/XXL", index, "XXL"),
      null,
      "...and so is one naming a size the shop does not have"
    );
    eq(
      sync.resolveSku("half-soak/10 oz", index),
      { id: "half-soak", kind: "product" },
      "a half-filled product still resolves to the product, as before"
    );
    eq(
      sync.resolveSku("plain-body", index),
      { id: "plain-body", kind: "product" },
      "a plain product is unchanged"
    );
    eq(
      sync.expandLine({ id: "tee-set", kind: "bundle" }, 2, index),
      [
        { productId: "sized-tee::s", qty: 2 },
        { productId: "plain-body", qty: 2 }
      ],
      "a set rung up at the register counts a sized member off its on-sale size"
    );
    // ...unless the register line names the size: a "Tee Set" variation called
    // "L" (or SKU "tee-set/L") used to take the S tee off the shelf anyway.
    eq(
      sync.expandLine({ id: "tee-set", kind: "bundle", sizeHints: ["tee-set/L"] }, 1, index),
      [
        { productId: "sized-tee::l", qty: 1 },
        { productId: "plain-body", qty: 1 }
      ],
      "a set whose SKU names a size counts that size of its sized member"
    );
    eq(
      sync.expandLine(
        { id: "tee-set", kind: "bundle", sizeHints: ["tee-set", "Large / l"] },
        1,
        index
      )[0],
      { productId: "sized-tee::l", qty: 1 },
      "...and so does a set whose variation name carries the size among other words"
    );
    eq(
      sync.expandLine(
        { id: "tee-set", kind: "bundle", sizeHints: ["tee-set", "Regular"] },
        1,
        index
      )[0],
      { productId: "sized-tee::s", qty: 1 },
      "...while a line naming no size of that member still takes the pre-selected size"
    );
    {
      const { resolveLines: resolveSetLines } = await import("../workers/routes/square-webhook.js");
      const setDb = await freshDb();
      await inv.syncFromCatalog(setDb, catalog);
      await sync.upsertCatalogRows(setDb, [
        {
          variationId: "SQ-SET-L",
          sku: "tee-set",
          itemName: "Tee Set",
          variationName: "L",
          productId: "tee-set"
        }
      ]);
      const setLines = await resolveSetLines({}, setDb, index, [
        { variationId: "SQ-SET-L", qty: 1, name: "Tee Set", variationName: "L" }
      ]);
      eq(
        setLines.mapped,
        [
          { productId: "sized-tee::l", qty: 1 },
          { productId: "plain-body", qty: 1 }
        ],
        "a register sale of the L Tee Set deducts the L tee, end to end"
      );
    }

    // A register sale of one variation moves only that size.
    const db = await freshDb();
    await inv.syncFromCatalog(db, catalog);
    const applied = await inv.deductOnHand(db, [{ productId: "sized-tee::l", qty: 2 }]);
    eq(
      applied.applied.map((a) => [a.productId, a.qty]),
      [["sized-tee::l", 2]],
      "a register sale of L is deducted from L"
    );
    const after = await inv.readAvailability(db, ["sized-tee::l", "sized-tee::s"]);
    eq(
      [after.get("sized-tee::l").available, after.get("sized-tee::s").available],
      [1, 1],
      "...and S keeps its count"
    );

    // A variation the register learned BEFORE the tee's sizes were counted
    // separately is remembered against the whole product, a ledger row the
    // switch retired. Its next sale must land on the size, not on that dead
    // row (2026-12 audit: it did until the hourly reconcile remapped it).
    const { resolveLines } = await import("../workers/routes/square-webhook.js");
    const remapDb = await freshDb();
    await inv.syncFromCatalog(remapDb, catalog);
    await sync.upsertCatalogRows(remapDb, [
      {
        variationId: "SQ-OLD-L",
        sku: "sized-tee/L",
        itemName: "Sized Tee",
        variationName: "L",
        productId: "sized-tee"
      }
    ]);
    const lines = await resolveLines({}, remapDb, index, [
      { variationId: "SQ-OLD-L", qty: 1, name: "Sized Tee", variationName: "L" }
    ]);
    eq(
      [lines.mapped, lines.unmapped.length],
      [[{ productId: "sized-tee::l", qty: 1 }], 0],
      "a stale remembered mapping is re-resolved to the size at sale time"
    );
    eq(
      (await sync.catalogRows(remapDb, ["SQ-OLD-L"])).get("SQ-OLD-L").productId,
      "sized-tee::l",
      "...and the corrected mapping is stored"
    );
    const emptyIndexLines = await resolveLines({}, remapDb, new Map(), [
      { variationId: "SQ-OLD-L", qty: 1, name: "Sized Tee", variationName: "L" }
    ]);
    eq(
      [
        emptyIndexLines.mapped,
        (await sync.catalogRows(remapDb, ["SQ-OLD-L"])).get("SQ-OLD-L").productId
      ],
      [[{ productId: "sized-tee::l", qty: 1 }], "sized-tee::l"],
      "an unreachable catalogue (empty index) never unmaps a remembered row"
    );
  }

  console.log("\n6. feeds and the low-stock note");
  {
    const live = new Map([
      ["sized-tee::s", 0],
      ["sized-tee::l", 2]
    ]);
    const out = feeds.buildCatalogJson(catalog, live, "https://yallternativeliving.com");
    const feedTee = (out.products || []).find((p) => p.id === "sized-tee");
    assert(Boolean(feedTee), "the catalogue feed lists the sized tee (absent = failure)");
    if (feedTee) {
      eq(
        feedTee.variants.options.map((o) => [o.label, o.inStock]),
        [
          ["S", false],
          ["L", true]
        ],
        "the feed marks the size the ledger has none of as out of stock, and the other as in"
      );
    }
    const allGone = feeds.buildCatalogJson(
      catalog,
      new Map([
        ["sized-tee::s", 0],
        ["sized-tee::l", 0]
      ]),
      "https://yallternativeliving.com"
    );
    const goneTee = (allGone.products || []).find((p) => p.id === "sized-tee");
    assert(
      goneTee && goneTee.variants.options.every((o) => o.inStock === false),
      "with every size at zero the whole product is out of stock"
    );
    eq(restock.stockLevel(tee), 4, "the low-stock note reads what is left across sizes");
    eq(restock.stockLevel(half), 5, "...and a plain or half-filled product's own count");
    eq(restock.stockLevel(byId.get("made-to-order")), null, "...and null for one nothing counts");
  }

  console.log(`\n${"=".repeat(64)}`);
  console.log(`worker-stock-units.test.js: ${passed} passed, ${failed} failed`);
  console.log("=".repeat(64));
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
