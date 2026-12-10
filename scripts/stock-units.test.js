/**
 * @fileoverview One rule, three copies, held together.
 *
 * "Is this product's stock counted per size, and which count does a sale of
 * size X draw from?" is answered in three places that cannot share a module:
 *
 *   - workers/state/stock-units.js   the Worker (ESM), which takes the money
 *   - scripts/build-site-data.js     the build (CommonJS), which bakes the pages
 *   - assets/js/cart.js              the drawer (browser script)
 *
 * If they disagree, the page promises a count checkout will not honour. This
 * suite drives all three with the same catalogue and fails on any difference,
 * then checks what each does with the answer: the build's totals and
 * sold-out flags, and the drawer's per-size cap.
 *
 * Run: node scripts/stock-units.test.js
 */

global.window = global.window || {};
const cart = require("../assets/js/cart.js");
const build = require("./build-site-data.js");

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

const opt = (label, stock, extra) =>
  Object.assign({ label, priceDelta: 0 }, stock === undefined ? {} : { stock }, extra || {});
function fixtures() {
  return [
    {
      id: "all-counted",
      name: "All Counted",
      stock: 99,
      variants: { name: "Size", options: [opt("S", 1), opt("L", 3)] }
    },
    {
      id: "with-zero",
      name: "With Zero",
      variants: { name: "Size", options: [opt("2 oz", 0), opt("1 oz", 2)] }
    },
    {
      id: "switched-off",
      name: "Switched Off",
      variants: { name: "Size", options: [opt("4 oz", 5, { soldOut: true }), opt("8 oz", 2)] }
    },
    {
      id: "half-filled",
      name: "Half Filled",
      stock: 5,
      variants: { name: "Size", options: [opt("10 oz", 1), opt("24 oz")] }
    },
    {
      id: "none-counted",
      name: "None Counted",
      stock: 4,
      variants: { name: "Scent", options: [opt("Seduction"), opt("Y'all Means All")] }
    },
    {
      id: "null-count",
      name: "Null Count",
      stock: 4,
      variants: { name: "Size", options: [opt("S", 2), opt("M", null)] }
    },
    {
      id: "text-count",
      name: "Text Count",
      stock: 4,
      variants: { name: "Size", options: [opt("S", 2), opt("M", "3")] }
    },
    {
      id: "same-key",
      name: "Same Key",
      stock: 4,
      variants: { name: "Size", options: [opt("1 oz", 2), opt("1-OZ", 3)] }
    },
    {
      id: "long-label",
      name: "Long Label",
      variants: {
        name: "Blend",
        options: [
          opt("Black Lava & Pink Himalayan Salt (Protection + Self Love)", 2),
          opt("Black Lava Salt & Rosemary (Protect + Purify)", 0)
        ]
      }
    },
    { id: "no-options", name: "No Options", stock: 7 },
    {
      id: "empty-options",
      name: "Empty Options",
      stock: 7,
      variants: { name: "Size", options: [] }
    },
    { id: "uncounted", name: "Uncounted" }
  ];
}

async function run() {
  const worker = await import("../workers/state/stock-units.js");
  const products = fixtures();
  if (!products.length) throw new Error("no fixtures: nothing would be compared");

  // 1. The three copies answer the same question the same way.
  let optionCountedSeen = 0;
  for (const p of products) {
    const expected = worker.isOptionCounted(p);
    if (expected) optionCountedSeen += 1;
    eq(
      build.isOptionCounted(p),
      expected,
      `${p.id}: the build agrees with the Worker on whether sizes are counted`
    );
    eq(
      cart.optionCounted(p),
      expected,
      `${p.id}: the drawer agrees with the Worker on whether sizes are counted`
    );
    for (const o of (p.variants && p.variants.options) || []) {
      eq(
        build.stockOptionKey(o.label),
        worker.optionKey(o.label),
        `${p.id}/${o.label}: the build's option key is the Worker's`
      );
      eq(
        cart.stockOptionKey(o.label),
        worker.optionKey(o.label),
        `${p.id}/${o.label}: the drawer's option key is the Worker's`
      );
    }
  }
  eq(
    optionCountedSeen,
    4,
    "the fixtures include option-counted products (0 would compare nothing)"
  );
  eq(
    products.filter((p) => worker.isOptionCounted(p)).map((p) => p.id),
    ["all-counted", "with-zero", "switched-off", "long-label"],
    "sizes are counted separately only when EVERY option has a whole-number count"
  );

  // 2. The build's normalised product is what the Worker says is left.
  const built = build.normalizeOptionStock(fixtures());
  const raw = new Map(products.map((p) => [p.id, p]));
  for (const p of built) {
    const source = raw.get(p.id);
    if (worker.isOptionCounted(source)) {
      eq(p.stockByOption, true, `${p.id}: the build marks it stockByOption`);
      eq(
        p.stock,
        worker.productStock(source),
        `${p.id}: the build's total is the Worker's productStock`
      );
      for (const o of p.variants.options) {
        const unit = worker.unitFor(source, o.label);
        eq(o.stock, unit.stock, `${p.id}/${o.label}: the build keeps the size's own count`);
        eq(
          Boolean(o.soldOut),
          unit.stock <= 0 ||
            source.variants.options.find((x) => x.label === o.label).soldOut === true,
          `${p.id}/${o.label}: sold out exactly when its count is 0 or its switch is off`
        );
      }
    } else {
      eq(p.stockByOption, undefined, `${p.id}: a product counted as a whole is left alone`);
      eq(p.stock, source.stock, `${p.id}: ...its own stock untouched`);
      eq(
        JSON.stringify(p.variants),
        JSON.stringify(source.variants),
        `${p.id}: ...and its options untouched`
      );
    }
  }
  const zero = built.find((p) => p.id === "with-zero").variants.options[0];
  eq(
    [zero.soldOut, zero.countSoldOut],
    [true, true],
    "a size at 0 is switched off, marked as switched off by its count"
  );
  const off = built.find((p) => p.id === "switched-off").variants.options[0];
  eq(
    [off.soldOut, off.countSoldOut],
    [true, undefined],
    "a size switched off by hand is not marked as count-driven"
  );
  eq(
    build.selectedStock(built.find((p) => p.id === "all-counted")),
    1,
    "the page is built with the pre-selected size's count (S: 1), not the total (4)"
  );
  eq(
    build.selectedStock(built.find((p) => p.id === "with-zero")),
    2,
    "...skipping a size that is sold out"
  );
  eq(
    build.selectedStock(built.find((p) => p.id === "no-options")),
    7,
    "...and a plain product's own count"
  );

  // 3. The drawer caps a line by the size it names, on the Worker's unit.
  global.window.YL_PRODUCTS = { products: built };
  for (const p of built) {
    const source = raw.get(p.id);
    for (const o of (p.variants && p.variants.options) || []) {
      const line = cart.applyOptionStock({ id: p.id, variantLabel: o.label, qty: 1, maxQty: 50 });
      if (worker.isOptionCounted(source)) {
        const unit = worker.unitFor(source, o.label);
        eq(
          line.stockKey,
          unit.id,
          `${p.id}/${o.label}: the drawer's stock key is the Worker's unit id`
        );
        eq(
          line.maxQty,
          /* 0, not null: a size at 0 used to come back uncapped (null), so
             the drawer would take any number of a size with none left. */
          unit.stock > 0 ? unit.stock : 0,
          `${p.id}/${o.label}: the drawer's cap is that size's count`
        );
      } else {
        eq(
          [line.stockKey, line.maxQty],
          [undefined, 50],
          `${p.id}/${o.label}: a product counted as a whole keeps the cap it was given`
        );
      }
    }
  }

  let list = [];
  const add = (id, variantLabel, qty, maxQty) => {
    list = cart.addToList(list, { id, variantLabel, qty, maxQty: maxQty || null, price: 10 });
  };
  const qtys = () => list.map((it) => [it.id, it.variantLabel, it.qty]);
  add("all-counted", "S", 2, 4);
  eq(
    qtys(),
    [["all-counted", "S", 1]],
    "2 of a size with 1 left: the drawer holds 1, whatever cap the button carried"
  );
  add("all-counted", "L", 3, 4);
  eq(
    qtys(),
    [
      ["all-counted", "S", 1],
      ["all-counted", "L", 3]
    ],
    "the other size takes its own 3: two sizes no longer share one cap"
  );
  add("all-counted", "L", 2, 4);
  eq(qtys()[1], ["all-counted", "L", 3], "...and stops at its own count");
  add("all-counted", "S", 1, 4);
  eq(qtys()[0], ["all-counted", "S", 1], "the sold-through size cannot grow");

  list = [];
  add("half-filled", "10 oz", 3, 5);
  add("half-filled", "24 oz", 3, 5);
  eq(
    qtys(),
    [
      ["half-filled", "10 oz", 3],
      ["half-filled", "24 oz", 2]
    ],
    "a half-filled product's sizes still share the product's one count (5), as before"
  );

  list = [];
  add("none-counted", "Seduction", 3, 4);
  add("none-counted", "Y'all Means All", 3, 4);
  eq(
    qtys().map((q) => q[2]),
    [3, 1],
    "a product counted as a whole still shares its count across scents"
  );

  delete global.window.YL_PRODUCTS;

  console.log(`\nstock-units.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
