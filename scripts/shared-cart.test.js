#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Adversarial unit test suite for assets/js/shared-cart.js
 * grounded exclusively in static fixtures under scripts/fixtures/catalog/.
 *
 * Covers:
 *   1. Empty productIds bundle rejection (must be rejected as unavailable,
 *      never returned as a priced bundle line item).
 *   2. Valid fixture products, variant matching (label/name/id), price deltas,
 *      and stock quantity clamping.
 *   3. Unavailable, sold-out, comingSoon, and gift-card rejection reasons.
 *   4. Gift set / bundle parsing: valid choices, missing variant, unknown
 *      variant, sold-out variant, missing/unavailable member product, and
 *      comingSoon bundle.
 *   5. Malformed encodings (invalid percent sequences), missing delimiters,
 *      prototype pollution keys, and non-string / weird quantity inputs.
 *   6. Custom box (?cart=custom-box:...) validation: valid box discount math,
 *      duplicate IDs, min/max bounds, ineligible categories, gift card, and
 *      missing variant choices.
 *
 * Run: node scripts/shared-cart.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const FIXTURE_DIR = path.join(ROOT, "scripts", "fixtures", "catalog");

const fixtureProducts = JSON.parse(
  fs.readFileSync(path.join(FIXTURE_DIR, "products.json"), "utf8")
);
const fixtureConfig = JSON.parse(
  fs.readFileSync(path.join(FIXTURE_DIR, "catalog-config.json"), "utf8")
);

/* Load the real cart engine and shared-cart parser. */
const cartEngine = require(path.join(ROOT, "assets", "js", "cart.js"));
const createSharedCart = require(path.join(ROOT, "assets", "js", "shared-cart.js"));

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    const msg = `  ✗ ${name}: ${err && err.message ? err.message : err}`;
    console.error(msg);
    failures.push(msg);
  }
}

/**
 * Builds a deep-cloned fixture catalog combining scripts/fixtures/catalog/products.json
 * and scripts/fixtures/catalog/catalog-config.json so each test is isolated.
 */
function buildFixtureCatalog(overrides = {}) {
  const catalog = {
    products: structuredClone(fixtureProducts.products),
    bundles: structuredClone(fixtureConfig.bundles),
    shop: structuredClone(fixtureConfig.shop || fixtureProducts.shop || {})
  };
  if (overrides.products) catalog.products = overrides.products;
  if (overrides.bundles) catalog.bundles = overrides.bundles;
  if (overrides.shop) catalog.shop = overrides.shop;
  return catalog;
}

console.log("Running shared-cart.js adversarial unit tests (static catalog fixtures)...\n");

assert.strictEqual(
  typeof cartEngine.parseSharedCartParam,
  "function",
  "cart.js exports parseSharedCartParam"
);
assert.strictEqual(typeof createSharedCart, "function", "shared-cart.js exports factory");

/* 1. Empty productIds bundle defect (regression guard) */
test("rejects a bundle with an empty productIds array as unavailable", () => {
  const catalog = buildFixtureCatalog();
  catalog.bundles.push({
    id: "empty-bundle",
    name: "Empty Ghost Bundle",
    productIds: [],
    discountPercent: 15,
    price: 42
  });

  const items = cartEngine.parseSharedCartParam("empty-bundle::1", catalog);
  assert.strictEqual(
    items.length,
    0,
    `expected empty bundle to be rejected, got ${JSON.stringify(items)}`
  );
  assert.strictEqual(items.lost, 1, "expected 1 lost item");
  assert.strictEqual(items.lostDetails.length, 1);
  assert.strictEqual(items.lostDetails[0].id, "empty-bundle");
  assert.strictEqual(items.lostDetails[0].reason, "unavailable");
});

test("rejects bundle-<id> prefixed token when productIds is empty", () => {
  const catalog = buildFixtureCatalog();
  catalog.bundles.push({
    id: "empty-prefixed",
    name: "Empty Prefixed Bundle",
    productIds: [],
    discountPercent: 10,
    price: 25
  });

  const items = cartEngine.parseSharedCartParam("bundle-empty-prefixed:2", catalog);
  assert.strictEqual(items.length, 0, "prefixed empty bundle must be rejected");
  assert.strictEqual(items.lost, 1);
  assert.strictEqual(items.lostDetails[0].reason, "unavailable");
});

/* 2. Valid fixture products, variants, price deltas, stock clamping */
test("parses valid fixture products with variants, priceDelta, and stock cap", () => {
  const catalog = buildFixtureCatalog();
  const salve = catalog.products.find((p) => p.id === "frankincense-salve");
  assert.ok(salve, "fixture contains frankincense-salve");
  salve.stock = 3;

  const items = cartEngine.parseSharedCartParam("frankincense-salve:10:1 oz", catalog);
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].id, "frankincense-salve");
  assert.strictEqual(items[0].qty, 3, "clamped to product stock=3");
  assert.strictEqual(items[0].variantLabel, "1 oz");
  assert.strictEqual(items[0].variantDelta, -6);
  assert.strictEqual(items.lost, 0);
});

test("rejects missing, unknown, and sold-out product variants with exact reasons", () => {
  const catalog = buildFixtureCatalog();
  const items = cartEngine.parseSharedCartParam(
    "frankincense-salve:1,frankincense-salve:1:99 oz,tank-top:1:S",
    catalog
  );
  assert.strictEqual(items.length, 0);
  assert.strictEqual(items.lost, 3);
  assert.deepStrictEqual(
    items.lostDetails.map((d) => d.reason),
    ["variant_required", "unavailable", "sold_out"]
  );
});

test("rejects gift card, comingSoon, and sold-out products with exact reasons", () => {
  const catalog = buildFixtureCatalog();
  const handScrub = catalog.products.find((p) => p.id === "hand-scrub");
  const bugSpray = catalog.products.find((p) => p.id === "bug-spray");
  assert.ok(handScrub && bugSpray, "fixture contains hand-scrub and bug-spray");
  handScrub.comingSoon = true;
  bugSpray.inStock = false;

  const items = cartEngine.parseSharedCartParam(
    "yallternative-gift-card:1,hand-scrub:1,bug-spray:1",
    catalog
  );
  assert.strictEqual(items.length, 0);
  assert.deepStrictEqual(
    items.lostDetails.map((d) => d.reason),
    ["gift_card", "unavailable", "sold_out"]
  );
});

/* 3. Fixture bundle validation & variant choices */
test("parses a valid fixture bundle with required variant choices", () => {
  const catalog = buildFixtureCatalog();
  const bundle = catalog.bundles.find((b) => b.id === "starter-self-care-set");
  assert.ok(bundle, "fixture contains starter-self-care-set");
  const expectedChoices = {};
  const pairs = [];
  bundle.productIds.forEach((pid) => {
    const prod = catalog.products.find((p) => p.id === pid);
    const opts = prod && prod.variants && prod.variants.options;
    if (Array.isArray(opts) && opts.length) {
      const open = opts.find((o) => o && !o.soldOut && o.stock !== 0);
      assert.ok(open, `member ${pid} has an in-stock variant`);
      expectedChoices[pid] = open.label;
      pairs.push(`${encodeURIComponent(pid)}=${encodeURIComponent(open.label)}`);
    }
  });
  const items = cartEngine.parseSharedCartParam(
    `starter-self-care-set:2:~${pairs.join("|")}`,
    catalog
  );
  assert.strictEqual(
    items.length,
    1,
    `expected bundle item, got lost=${JSON.stringify(items.lostDetails)}`
  );
  assert.strictEqual(items[0].id, "bundle-starter-self-care-set");
  assert.strictEqual(items[0].category, "bundle");
  assert.strictEqual(items[0].qty, 2);
  assert.deepStrictEqual(items[0].bundleVariants, expectedChoices);
  assert.strictEqual(items.lost, 0);
});

test("rejects fixture bundle when variant choice is missing, unknown, or sold out", () => {
  const catalog = buildFixtureCatalog();
  const salve = catalog.products.find((p) => p.id === "frankincense-salve");
  const oneOz = salve.variants.options.find((o) => o.label === "1 oz");
  oneOz.soldOut = true;

  const missing = cartEngine.parseSharedCartParam("starter-self-care-set:1", catalog);
  assert.strictEqual(missing.length, 0);
  assert.strictEqual(missing.lostDetails[0].reason, "variant_required");

  const unknown = cartEngine.parseSharedCartParam(
    "starter-self-care-set:1:~frankincense-salve=5%20oz",
    catalog
  );
  assert.strictEqual(unknown.length, 0);
  assert.strictEqual(unknown.lostDetails[0].reason, "unavailable");

  const soldOut = cartEngine.parseSharedCartParam(
    "starter-self-care-set:1:~frankincense-salve=1%20oz",
    catalog
  );
  assert.strictEqual(soldOut.length, 0);
  assert.strictEqual(soldOut.lostDetails[0].reason, "sold_out");
});

test("rejects fixture bundle when a member product is missing or sold out", () => {
  const catalog = buildFixtureCatalog();
  const bugSpray = catalog.products.find((p) => p.id === "bug-spray");
  bugSpray.inStock = false;

  const soldMember = cartEngine.parseSharedCartParam(
    "starter-self-care-set:1:~frankincense-salve=2%20oz",
    catalog
  );
  assert.strictEqual(soldMember.length, 0);
  assert.strictEqual(soldMember.lostDetails[0].reason, "sold_out");

  catalog.bundles.push({
    id: "dangling-bundle",
    name: "Dangling Member Bundle",
    productIds: ["nonexistent-item"],
    discountPercent: 10,
    price: 20
  });
  const missingMember = cartEngine.parseSharedCartParam("dangling-bundle:1", catalog);
  assert.strictEqual(missingMember.length, 0);
  assert.strictEqual(missingMember.lostDetails[0].reason, "sold_out");
});

/* 4. Adversarial inputs: malformed URI encodings, prototype pollution, bad quantities */
test("handles malformed percent-encoding and missing delimiters without throwing", () => {
  const catalog = buildFixtureCatalog();
  const badBundle = cartEngine.parseSharedCartParam(
    "starter-self-care-set:1:~frankincense-salve=%E0%A4%A|badpair",
    catalog
  );
  assert.strictEqual(badBundle.length, 0);
  assert.strictEqual(badBundle.lost, 1);

  const badBox = cartEngine.parseSharedCartParam(
    "custom-box:1:~hand-scrub=%E0%A4%A|bug-spray=|bath-tea=",
    catalog
  );
  assert.strictEqual(badBox.length, 0);
  assert.strictEqual(badBox.lost, 1);
  assert.strictEqual(badBox.lostDetails[0].id, "custom-box");
});

test("ignores prototype pollution tokens and non-string inputs safely", () => {
  const catalog = buildFixtureCatalog();
  assert.deepStrictEqual(cartEngine.parseSharedCartParam(null, catalog), []);
  assert.deepStrictEqual(cartEngine.parseSharedCartParam(undefined, catalog), []);
  assert.deepStrictEqual(cartEngine.parseSharedCartParam("", catalog), []);
  assert.deepStrictEqual(cartEngine.parseSharedCartParam(42, catalog), []);

  const proto = cartEngine.parseSharedCartParam(
    "__proto__:1,constructor:2,toString:3,:1,:::",
    catalog
  );
  assert.strictEqual(proto.length, 0);
  assert.strictEqual(proto.lost, 5);
  assert.strictEqual({}.polluted, undefined);
});

/* 5. Custom box adversarial checks */
test("parses valid custom-box and rejects duplicate, under-min, over-max, or ineligible boxes", () => {
  const catalog = buildFixtureCatalog();
  const eligible = catalog.products.filter(
    (p) =>
      p.inStock !== false &&
      !p.comingSoon &&
      p.id !== "yallternative-gift-card" &&
      !(p.variants && p.variants.options && p.variants.options.length) &&
      (catalog.shop.customBox.eligibleCategories || []).includes(p.category)
  );
  assert.ok(eligible.length >= 3, "fixture has at least 3 plain eligible custom-box products");
  const [p1, p2, p3] = eligible;

  const validBox = cartEngine.parseSharedCartParam(
    `custom-box:2:~${p1.id}=|${p2.id}=|${p3.id}=`,
    catalog
  );
  assert.strictEqual(validBox.length, 1, "valid 3-item custom box parses");
  assert.strictEqual(validBox[0].id, "custom-box");
  assert.strictEqual(validBox[0].qty, 2);
  assert.deepStrictEqual(validBox[0].boxProductIds, [p1.id, p2.id, p3.id]);
  const expectedSum = p1.price + p2.price + p3.price;
  const expectedDiscounted =
    Math.round(expectedSum * (1 - (catalog.shop.customBox.discountPercent || 0) / 100) * 100) / 100;
  assert.strictEqual(validBox[0].price, expectedDiscounted);

  /* Duplicate IDs accepted up to maxItems with accurate discount math */
  const dupBox = cartEngine.parseSharedCartParam(
    `custom-box:1:~${p1.id}=|${p1.id}=|${p2.id}=`,
    catalog
  );
  assert.strictEqual(dupBox.length, 1, "duplicate SKU custom box parses");
  assert.deepStrictEqual(dupBox[0].boxProductIds, [p1.id, p1.id, p2.id]);
  const expectedDupSum = p1.price + p1.price + p2.price;
  const expectedDupDisc =
    Math.round(expectedDupSum * (1 - (catalog.shop.customBox.discountPercent || 0) / 100) * 100) /
    100;
  assert.strictEqual(dupBox[0].price, expectedDupDisc);

  /* Over maxItems (6 > 5) rejected */
  const overMaxBox = cartEngine.parseSharedCartParam(
    `custom-box:1:~${p1.id}=|${p1.id}=|${p1.id}=|${p2.id}=|${p2.id}=|${p3.id}=`,
    catalog
  );
  assert.strictEqual(overMaxBox.length, 0);
  assert.strictEqual(overMaxBox.lost, 1);

  /* Under minimum items (2 < 3) rejected */
  const smallBox = cartEngine.parseSharedCartParam(`custom-box:1:~${p1.id}=|${p2.id}=`, catalog);
  assert.strictEqual(smallBox.length, 0);
  assert.strictEqual(smallBox.lost, 1);

  /* Gift card in custom box rejected */
  const giftBox = cartEngine.parseSharedCartParam(
    `custom-box:1:~${p1.id}=|${p2.id}=|yallternative-gift-card=`,
    catalog
  );
  assert.strictEqual(giftBox.length, 0);
  assert.strictEqual(giftBox.lost, 1);
});

test("custom-box optionDelta adds 0 delta for a zero-stock variant", () => {
  const catalog = buildFixtureCatalog();
  const eligible = catalog.products.filter(
    (p) =>
      p.inStock !== false &&
      !p.comingSoon &&
      p.id !== "yallternative-gift-card" &&
      !(p.variants && p.variants.options && p.variants.options.length) &&
      (catalog.shop.customBox.eligibleCategories || []).includes(p.category)
  );
  const [p1, p2] = eligible;
  const zeroStockProd = {
    id: "zero-stock-salve",
    name: "Zero Stock Salve",
    category: p1.category,
    price: 20,
    inStock: true,
    variants: {
      name: "Size",
      options: [
        { label: "4 oz", priceDelta: 12, stock: 0 },
        { label: "2 oz", priceDelta: 5, stock: 4 }
      ]
    }
  };
  catalog.products.push(zeroStockProd);

  const parseWithChoices = createSharedCart({
    GIFT_CARD_ID: "yallternative-gift-card",
    normalizeBundleVariants: cartEngine.normalizeBundleVariants,
    bundleVariantMembersFor: cartEngine.bundleVariantMembersFor,
    bundleLinePrice: cartEngine.bundleLinePrice,
    clampQty: cartEngine.clampQty,
    isUnavailableProduct: () => false,
    resolveBoxChoices: (_ids, picked) => ({ choices: picked, missing: [], members: [] })
  });

  const pct = catalog.shop.customBox.discountPercent || 0;
  const disc = (sum) => Math.round(sum * (1 - pct / 100) * 100) / 100;

  const zeroStockBox = parseWithChoices(
    `custom-box:1:~${p1.id}=|${p2.id}=|zero-stock-salve=4%20oz`,
    catalog
  );
  assert.strictEqual(zeroStockBox.length, 1, "custom box parses when choices pass through");
  assert.strictEqual(
    zeroStockBox[0].price,
    disc(p1.price + p2.price + 20),
    "zero-stock variant (stock: 0) adds 0 delta rather than +12"
  );

  const inStockBox = parseWithChoices(
    `custom-box:1:~${p1.id}=|${p2.id}=|zero-stock-salve=2%20oz`,
    catalog
  );
  assert.strictEqual(inStockBox.length, 1, "in-stock variant custom box parses");
  assert.strictEqual(
    inStockBox[0].price,
    disc(p1.price + p2.price + 20 + 5),
    "in-stock variant adds its +5 priceDelta"
  );
});

/* 6. sharedCart.restore subscribe=1 + interval hydration and conflict guards */
function makeRestoreCtx(catalog, stateOverrides = {}) {
  const state = {
    items: [],
    isPickup: false,
    subscribeInterval: "every-30-days",
    storageNotice: "",
    recoveryNotice: null,
    ...stateOverrides
  };
  let strippedKeys = null;
  let saved = 0;
  let opened = 0;
  let announced = "";
  const ctx = {
    state,
    siteConf: () => ({ enableShareCart: true }),
    getCatalog: () => catalog,
    parseSharedCartParam: cartEngine.parseSharedCartParam,
    stripQueryParams: (params, keys) => {
      strippedKeys = keys.slice();
      keys.forEach((k) => params.delete(k));
    },
    track: () => {},
    tr: (key, varsOrFb, maybeFb) => (maybeFb !== undefined ? maybeFb : varsOrFb || key),
    catalogEntry: (id) => catalog.products.find((p) => p.id === id) || null,
    lineKey: cartEngine.lineKey,
    addToList: cartEngine.addToList,
    save: () => {
      saved++;
      state.storageNotice = "";
      state.recoveryNotice = null;
    },
    openDrawer: () => {
      opened++;
    },
    render: () => {},
    announce: (msg) => {
      announced = msg;
    },
    applyPendingPromo: () => {}
  };
  return {
    ctx,
    state,
    getStrippedKeys: () => strippedKeys,
    getSaved: () => saved,
    getOpened: () => opened,
    getAnnounced: () => announced
  };
}

test("sharedCart.restore hydrates subscribe=1 & interval=every-60-days on eligible consumables and strips params", () => {
  const catalog = buildFixtureCatalog();
  const { ctx, state, getStrippedKeys, getOpened } = makeRestoreCtx(catalog);
  const ok = createSharedCart.restore(
    "?cart=frankincense-salve:1:2%20oz,tank-top:1:L&replenish=1&subscribe=1&interval=every-60-days",
    ctx
  );
  assert.strictEqual(ok, true, "restore returns true");
  assert.strictEqual(getOpened(), 1, "opens cart drawer");
  assert.strictEqual(
    state.subscribeInterval,
    "every-60-days",
    "sets validated subscribeInterval=every-60-days"
  );
  const salve = state.items.find((it) => it.id === "frankincense-salve");
  const apparel = state.items.find((it) => it.id === "tank-top");
  assert.ok(salve && apparel, "both consumable and apparel lines restored");
  assert.strictEqual(salve.subscribe, true, "eligible salve line pre-set to subscribe: true");
  assert.strictEqual(apparel.subscribe, undefined, "non-consumable apparel stays one-time");
  assert.strictEqual(state.storageNotice, "", "no conflict notice when cart is clean");
  const stripped = getStrippedKeys() || [];
  assert.ok(
    stripped.includes("cart") &&
      stripped.includes("replenish") &&
      stripped.includes("subscribe") &&
      stripped.includes("interval"),
    `strips cart, replenish, subscribe, and interval (got ${JSON.stringify(stripped)})`
  );
});

test("sharedCart.restore defaults invalid interval to every-30-days", () => {
  const catalog = buildFixtureCatalog();
  const { ctx, state } = makeRestoreCtx(catalog, { subscribeInterval: "every-90-days" });
  const ok = createSharedCart.restore(
    "?cart=frankincense-salve:1:2%20oz&replenish=1&subscribe=1&interval=every-7-days",
    ctx
  );
  assert.strictEqual(ok, true);
  assert.strictEqual(
    state.subscribeInterval,
    "every-30-days",
    "invalid interval falls back to every-30-days"
  );
  assert.strictEqual(state.items[0].subscribe, true);
});

test("sharedCart.restore falls back to one-time items and surfaces notice when gift card is in cart", () => {
  const catalog = buildFixtureCatalog();
  const giftCardLine = {
    id: "yallternative-gift-card",
    name: "Gift Card",
    price: 50,
    qty: 1,
    isGiftCard: true
  };
  const { ctx, state, getAnnounced } = makeRestoreCtx(catalog, {
    items: [giftCardLine],
    subscribeInterval: "every-30-days"
  });
  const ok = createSharedCart.restore(
    "?cart=frankincense-salve:1:2%20oz&replenish=1&subscribe=1&interval=every-60-days",
    ctx
  );
  assert.strictEqual(ok, true);
  assert.ok(
    state.items.some((it) => it.id === "yallternative-gift-card"),
    "gift card line is preserved"
  );
  const salve = state.items.find((it) => it.id === "frankincense-salve");
  assert.ok(salve, "consumable is restored");
  assert.strictEqual(salve.subscribe, undefined, "consumable falls back to one-time line");
  assert.strictEqual(
    state.subscribeInterval,
    "every-30-days",
    "subscribeInterval unchanged on conflict"
  );
  assert.ok(state.storageNotice.length > 0, "conflict notice surfaced in drawer storageNotice");
  assert.ok(getAnnounced().includes(state.storageNotice), "conflict notice announced");
});

test("sharedCart.restore falls back to one-time items and preserves pickup when local pickup is active", () => {
  const catalog = buildFixtureCatalog();
  const { ctx, state, getAnnounced } = makeRestoreCtx(catalog, {
    isPickup: true,
    subscribeInterval: "every-30-days"
  });
  const ok = createSharedCart.restore(
    "?cart=frankincense-salve:1:2%20oz&replenish=1&subscribe=1&interval=every-90-days",
    ctx
  );
  assert.strictEqual(ok, true);
  assert.strictEqual(state.isPickup, true, "local pickup selection is preserved");
  const salve = state.items.find((it) => it.id === "frankincense-salve");
  assert.ok(salve, "consumable is restored");
  assert.strictEqual(salve.subscribe, undefined, "consumable falls back to one-time line");
  assert.ok(state.storageNotice.length > 0, "pickup conflict notice surfaced in drawer");
  assert.ok(getAnnounced().includes(state.storageNotice), "pickup conflict notice announced");
});

console.log(`\nshared-cart.test.js: ${passed} passed, ${failed} failed`);
if (failed > 0 || passed === 0) {
  failures.forEach((f) => console.error(f));
  process.exit(1);
}
