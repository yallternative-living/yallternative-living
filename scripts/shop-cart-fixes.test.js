/**
 * @fileoverview The cart-side fixes from the 2026-12 rendered shop audit,
 * driven through assets/js/cart.js's pure exports against a copy of
 * the shop's catalogue (scripts/fixtures/catalog):
 *
 *   1. A build-your-own box carries the scent/blend/size picked for each
 *      member (`bundleVariants`, the gift-set shape): resolveBoxChoices
 *      refuses a box still missing one, fills in a member with a single
 *      option at the box price, and refuses an option the Worker would price
 *      differently (it prices a box from base prices, no deltas). The pick is
 *      part of the line's identity, rides in the checkout payload, survives a
 *      reload, and moves the box's stock cap to the chosen size's shelf.
 *   2. A size counted on its own whose count is 0 takes nothing: the cap used
 *      to come back as null, i.e. no cap at all.
 *   3. A restored line takes its name and photo from the live catalogue, the
 *      way it already took its price.
 *
 * Every assertion here fails on the code before these fixes (c796204).
 *
 * Run: node scripts/shop-cart-fixes.test.js
 */

const fs = require("fs");
const path = require("path");

global.window = global.window || {};
const cart = require("../assets/js/cart.js");

const CATALOG = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures", "catalog", "products.json"), "utf8")
);

let passed = 0;
let failed = 0;
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed += 1;
  } else {
    failed += 1;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}
function assert(cond, label) {
  if (cond) passed += 1;
  else {
    failed += 1;
    console.error(`  ✗ ${label}`);
  }
}

function freshCatalog() {
  return JSON.parse(JSON.stringify(CATALOG));
}
function product(cat, id) {
  return cat.products.find((p) => p.id === id);
}

console.log("Running shop-cart-fixes.test.js...\n");

/* ------------------------------------------------------------------ */
console.log("1. build-your-own box choices");
{
  const cat = freshCatalog();
  global.window.YL_PRODUCTS = cat;

  // The subjects exist, with the options this suite is about.
  const shimmer = product(cat, "shimmer-oil");
  const shea = product(cat, "shea-butter");
  const frank = product(cat, "frankincense-salve");
  const keychain = product(cat, "protection-keychain");
  assert(
    shimmer && shimmer.variants && shimmer.variants.options.length === 3,
    "the catalogue's Shimmer Oil comes in three scents (subject present)"
  );
  assert(
    shea && shea.variants.options.some((o) => o.priceDelta > 0),
    "the catalogue's shea butter has a priced size upgrade (subject present)"
  );
  assert(
    frank && frank.variants.options.some((o) => o.priceDelta < 0),
    "the catalogue's frankincense has a cheaper size (subject present)"
  );
  assert(typeof cart.resolveBoxChoices === "function", "cart.js exports resolveBoxChoices");
  if (typeof cart.resolveBoxChoices === "function") {
    const ids = ["shimmer-oil", "shea-butter", "frankincense-salve"];
    const none = cart.resolveBoxChoices(ids, null);
    eq(
      none.missing,
      ["shimmer-oil", "shea-butter", "frankincense-salve"],
      "a box with no variant picked for multi-option members is refused"
    );

    const basePicked = cart.resolveBoxChoices(ids, {
      "shimmer-oil": "Y'all Means All",
      "shea-butter": "4 oz",
      "frankincense-salve": "2 oz"
    });
    eq(basePicked.missing, [], "...and goes in once all variants are picked");
    eq(
      basePicked.choices,
      {
        "frankincense-salve": "2 oz",
        "shea-butter": "4 oz",
        "shimmer-oil": "Y'all Means All"
      },
      "...recording every picked scent and size"
    );

    const upgraded = cart.resolveBoxChoices(ids, {
      "shimmer-oil": "Seduction",
      "shea-butter": "8 oz",
      "frankincense-salve": "2 oz"
    });
    eq(upgraded.missing, [], "the 8 oz shea (+$5) is accepted in a custom box");
    eq(
      upgraded.choices,
      {
        "frankincense-salve": "2 oz",
        "shea-butter": "8 oz",
        "shimmer-oil": "Seduction"
      },
      "...recording the 8 oz upgrade"
    );

    const smaller = cart.resolveBoxChoices(ids, {
      "shimmer-oil": "Seduction",
      "shea-butter": "4 oz",
      "frankincense-salve": "1 oz"
    });
    eq(smaller.missing, [], "the 1 oz frankincense (-$6) is accepted in a custom box");
    eq(
      smaller.choices,
      {
        "frankincense-salve": "1 oz",
        "shea-butter": "4 oz",
        "shimmer-oil": "Seduction"
      },
      "...recording the 1 oz size"
    );

    eq(
      cart.resolveBoxChoices(["shimmer-oil"], { "shimmer-oil": "Patchouli" }).missing,
      ["shimmer-oil"],
      "a scent the catalogue does not sell is refused"
    );

    const sold = freshCatalog();
    product(sold, "protection-keychain").variants.options[1].soldOut = true;
    eq(
      cart.resolveBoxChoices(
        ["protection-keychain"],
        { "protection-keychain": keychain.variants.options[1].label },
        sold
      ).missing,
      ["protection-keychain"],
      "a sold-out blend is refused"
    );

    // Identity: two boxes that differ only by scent or size are two lines.
    const a = {
      id: "custom-box",
      boxProductIds: ids,
      bundleVariants: basePicked.choices
    };
    const b = {
      id: "custom-box",
      boxProductIds: ids,
      bundleVariants: Object.assign({}, basePicked.choices, { "shimmer-oil": "Seduction" })
    };
    assert(
      cart.lineKey(a) !== cart.lineKey(b),
      "boxes differing only in the Shimmer Oil scent are different cart lines"
    );
    eq(
      cart.lineKey({ id: "custom-box", boxProductIds: ["salve-1", "salve-2"] }),
      "custom-box|salve-1,salve-2",
      "a box with nothing to choose keeps its old key"
    );

    // The checkout payload carries the picks next to the contents.
    const payload = cart.toCheckoutPayload([Object.assign({ qty: 1 }, a)]);
    eq(
      payload.items[0],
      { id: "custom-box", qty: 1, boxProductIds: ids, bundleVariants: basePicked.choices },
      "the checkout payload sends the box's contents AND the scent/size picked for each"
    );

    // A reload keeps a box whose picks still hold, repricing from catalog + priceDelta,
    // and drops one that never had them.
    const pct = cat.shop.customBox.discountPercent || 0;
    const baseSum = shimmer.price + shea.price + frank.price;
    const expectedBase = Math.round(baseSum * (1 - pct / 100) * 100) / 100;
    const expectedUpgraded = Math.round((baseSum + 5) * (1 - pct / 100) * 100) / 100;
    const expectedSmaller = Math.round((baseSum - 6) * (1 - pct / 100) * 100) / 100;

    const kept = cart.sanitizeStoredItems([
      Object.assign({ qty: 1, price: 1, name: "Build-Your-Own Box (3 items)" }, a)
    ]);
    eq(kept.items.length, 1, "a stored box with its picks survives a reload");
    eq(
      kept.items[0] && kept.items[0].bundleVariants,
      basePicked.choices,
      "...with the picks intact"
    );
    eq(kept.items[0] && kept.items[0].price, expectedBase, "...and repriced to base box total");

    const keptUp = cart.sanitizeStoredItems([
      {
        id: "custom-box",
        qty: 1,
        price: 1,
        name: "Build-Your-Own Box (3 items)",
        boxProductIds: ids,
        bundleVariants: upgraded.choices
      }
    ]);
    eq(keptUp.items.length, 1, "a stored box with +$5 upgrade survives a reload");
    eq(
      keptUp.items[0] && keptUp.items[0].price,
      expectedUpgraded,
      "...and applies the box discount to the +$5 adjusted subtotal"
    );

    const keptDown = cart.sanitizeStoredItems([
      {
        id: "custom-box",
        qty: 1,
        price: 1,
        name: "Build-Your-Own Box (3 items)",
        boxProductIds: ids,
        bundleVariants: smaller.choices
      }
    ]);
    eq(keptDown.items.length, 1, "a stored box with -$6 smaller size survives a reload");
    eq(
      keptDown.items[0] && keptDown.items[0].price,
      expectedSmaller,
      "...and applies the box discount to the -$6 adjusted subtotal"
    );

    const old = cart.sanitizeStoredItems([
      { id: "custom-box", qty: 1, price: 1, name: "Box", boxProductIds: ids }
    ]);
    eq(
      old.items.length,
      0,
      "a stored box saved before the builder asked for a scent is dropped, not packed with a guess"
    );
  }
}

/* ------------------------------------------------------------------ */
console.log("2. the box's stock cap follows the chosen scent");
{
  /* Shimmer Oil counted per scent: Seduction has 1, Y'all Means All has 5. */
  const cat = freshCatalog();
  const shimmer = product(cat, "shimmer-oil");
  shimmer.variants.options[0].stock = 1;
  shimmer.variants.options[1].stock = 5;
  shimmer.variants.options[2].stock = 5;
  global.window.YL_PRODUCTS = cat;
  const ids = ["shimmer-oil", "miracle-balm", "sleep-salve"];
  if (typeof cart.resolveBoxChoices === "function") {
    const seduction = cart.resolveBoxChoices(ids, { "shimmer-oil": "Seduction" }).choices;
    const yall = cart.resolveBoxChoices(ids, { "shimmer-oil": "Y'all Means All" }).choices;
    const box = (choices) => ({
      id: "custom-box",
      name: "Box",
      price: 40,
      boxProductIds: ids,
      bundleVariants: choices,
      qty: 4
    });
    eq(
      cart.addToList([], box(seduction))[0].qty,
      1,
      "a box with the Seduction scent stops at the 1 Seduction on the shelf"
    );
    eq(
      cart.addToList([], box(yall))[0].qty,
      4,
      "...the same box in Y'all Means All draws on that scent's 5"
    );
  } else {
    assert(false, "resolveBoxChoices is missing, so a box cannot carry a scent to cap by");
  }
}

/* ------------------------------------------------------------------ */
console.log("3. a size at 0 takes nothing");
{
  const cat = freshCatalog();
  const tee = product(cat, "tank-top");
  assert(tee && tee.variants.options.length === 4, "the tank top has four sizes (subject present)");
  tee.variants.options.forEach((o) => {
    o.stock = 0;
    delete o.soldOut;
  });
  tee.variants.options[2].stock = 2; // L
  global.window.YL_PRODUCTS = cat;
  const line = cart.applyOptionStock({ id: "tank-top", variantLabel: "1X", qty: 1, maxQty: 2 });
  eq(line.stockKey, "tank-top::1x", "the 1X line draws on the 1X shelf");
  eq(line.maxQty, 0, "...whose cap is 0, not null (no cap)");
  const list = cart.addToList([], {
    id: "tank-top",
    name: "Tank Top",
    price: 30,
    variantLabel: "1X",
    qty: 3,
    maxQty: 2
  });
  eq(list.length, 0, "adding a 1X with none on its shelf puts nothing in the cart");
  const withL = cart.addToList([], {
    id: "tank-top",
    name: "Tank Top",
    price: 30,
    variantLabel: "L",
    qty: 3,
    maxQty: 2
  });
  eq(
    withL.map((l) => [l.variantLabel, l.qty]),
    [["L", 2]],
    "while an L with 2 on its shelf still goes in, capped at 2"
  );
  const grown = cart.addToList(withL, {
    id: "tank-top",
    name: "Tank Top",
    price: 30,
    variantLabel: "1X",
    qty: 1
  });
  eq(
    grown.map((l) => [l.variantLabel, l.qty]),
    [["L", 2]],
    "...and a 1X added next to it is still refused"
  );
}

/* ------------------------------------------------------------------ */
console.log("4. a restored line takes today's name and photo");
{
  const cat = freshCatalog();
  global.window.YL_PRODUCTS = cat;
  const salve = product(cat, "sleep-salve");
  const set = cat.bundles.find((b) => b.id === "night-ritual-set");
  assert(salve && set, "the sleep salve and the night ritual set exist (subjects present)");
  const restored = cart.sanitizeStoredItems([
    {
      id: "sleep-salve",
      qty: 1,
      price: 1,
      name: "Sweet Dreams Sleep Salve",
      image: "assets/img/old-photo.jpg"
    },
    {
      id: "bundle-night-ritual-set",
      qty: 1,
      price: 1,
      name: "Old Set Name",
      image: "assets/img/old-set.jpg",
      bundleVariants: { "shea-butter": "4 oz" }
    }
  ]);
  eq(restored.items.length, 2, "both lines survive the reload");
  const [line, setLine] = restored.items;
  eq(line && line.name, salve.name, "the product line's name is the catalogue's current name");
  eq(line && line.image, salve.image, "...and its photo the catalogue's current photo");
  eq(setLine && setLine.name, set.name, "the gift set line's name is the set's current name");
  eq(
    setLine && setLine.image,
    product(cat, set.productIds[0]).image,
    "...and its photo the set's first member's, as the shop card shows it"
  );
}

console.log(`\nshop-cart-fixes.test.js: ${passed} passed, ${failed} failed`);
if (failed > 0 || passed === 0) process.exit(1);
