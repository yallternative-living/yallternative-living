#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Unit tests for assets/js/bundle-card-utils.js.
 * Covers UMD exports (window.YL_BUNDLE_UTILS + module.exports),
 * isProductBuyable, isBundleAvailable, bundleCardSelection,
 * refreshBundleCardPrice, syncBundleCardOptions, formatBundleMissingError,
 * and bindBundleCardInteractions (including exact click side-effect order
 * and yl-language-changed alert re-translation).
 *
 * Run: node scripts/bundle-card-utils.test.js
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { Window } = require("happy-dom");

const ROOT = path.resolve(__dirname, "..");
const BUNDLE_UTILS_PATH = path.join(ROOT, "assets/js/bundle-card-utils.js");
const bundleUtils = require("../assets/js/bundle-card-utils.js");

let passed = 0;
let failed = 0;

function assert(cond, label) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error("  ✗ " + label);
  }
}

function eq(actual, expected, label) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed++;
  } else {
    failed++;
    console.error(
      `  ✗ ${label}\n      expected: ${JSON.stringify(expected)}\n      actual:   ${JSON.stringify(actual)}`
    );
  }
}

console.log("Running bundle-card-utils.js unit tests...\n");

/* 1. UMD export verification */
for (const fnName of [
  "isProductBuyable",
  "isBundleAvailable",
  "bundleCardSelection",
  "refreshBundleCardPrice",
  "syncBundleCardOptions",
  "formatBundleMissingError",
  "bindBundleCardInteractions"
]) {
  assert(
    typeof bundleUtils[fnName] === "function",
    `module.exports exposes ${fnName} as a function`
  );
}

{
  const src = fs.readFileSync(BUNDLE_UTILS_PATH, "utf8");
  const sandbox = { window: {} };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: "bundle-card-utils.js" });
  assert(
    sandbox.window.YL_BUNDLE_UTILS && typeof sandbox.window.YL_BUNDLE_UTILS === "object",
    "UMD publishes window.YL_BUNDLE_UTILS in browser environment"
  );
  assert(
    typeof sandbox.window.YL_BUNDLE_UTILS.isProductBuyable === "function" &&
      typeof sandbox.window.YL_BUNDLE_UTILS.bindBundleCardInteractions === "function",
    "window.YL_BUNDLE_UTILS exposes shared bundle helpers"
  );
}

/* 2. isProductBuyable */
assert(bundleUtils.isProductBuyable(null) === true, "isProductBuyable(null) returns true");
assert(
  bundleUtils.isProductBuyable({ id: "a", inStock: true, stock: 5 }) === true,
  "isProductBuyable returns true for in-stock product"
);
assert(
  bundleUtils.isProductBuyable({ id: "a", comingSoon: true, stock: 5 }) === false,
  "isProductBuyable returns false for comingSoon product"
);
assert(
  bundleUtils.isProductBuyable({ id: "a", inStock: false, stock: 5 }) === false,
  "isProductBuyable returns false when inStock === false"
);
assert(
  bundleUtils.isProductBuyable({ id: "a", inStock: true, stock: 0 }) === false,
  "isProductBuyable returns false when stock <= 0"
);
assert(
  bundleUtils.isProductBuyable({
    id: "a",
    inStock: true,
    stock: 5,
    variants: {
      options: [
        { label: "2 oz", soldOut: true },
        { label: "4 oz", stock: 0 }
      ]
    }
  }) === false,
  "isProductBuyable returns false when every variant option is sold out or stock <= 0"
);
assert(
  bundleUtils.isProductBuyable({
    id: "a",
    inStock: true,
    stock: 5,
    variants: {
      options: [
        { label: "2 oz", soldOut: true },
        { label: "4 oz", stock: 3 }
      ]
    }
  }) === true,
  "isProductBuyable returns true when at least one variant option is available"
);

/* 3. isBundleAvailable */
{
  const pMap = new Map([
    [
      "salve",
      {
        id: "salve",
        inStock: true,
        variants: {
          options: [
            { label: "2 oz", soldOut: true },
            { label: "4 oz", stock: 2 }
          ]
        }
      }
    ],
    [
      "soldout-soak",
      {
        id: "soldout-soak",
        inStock: true,
        variants: {
          options: [
            { label: "8 oz", soldOut: true },
            { label: "16 oz", stock: 0 }
          ]
        }
      }
    ]
  ]);
  const bundleMembersAvailable = (b, map) =>
    Array.isArray(b.productIds) && b.productIds.every((id) => map.has(id));
  const bundleVariantMembers = (b, map) =>
    (b.productIds || [])
      .map((id) => map.get(id))
      .filter((p) => p?.variants?.options?.length)
      .map((p) => ({ productId: p.id, options: p.variants.options }));

  assert(
    bundleUtils.isBundleAvailable({ id: "ok-set", productIds: ["salve"] }, pMap, {
      bundleMembersAvailable,
      bundleVariantMembers
    }) === true,
    "isBundleAvailable returns true when members and at least one option per member are available"
  );
  assert(
    bundleUtils.isBundleAvailable({ id: "dead-set", productIds: ["salve", "soldout-soak"] }, pMap, {
      bundleMembersAvailable,
      bundleVariantMembers
    }) === false,
    "isBundleAvailable returns false when a variant member has no open options"
  );
  assert(
    bundleUtils.isBundleAvailable(null, pMap, {
      bundleMembersAvailable,
      bundleVariantMembers
    }) === false,
    "isBundleAvailable returns false for null bundle"
  );
}

/* 4. formatBundleMissingError */
{
  eq(
    bundleUtils.formatBundleMissingError("Salve — Size"),
    "Choose Salve — Size before adding this set.",
    "formatBundleMissingError uses English fallback without i18nTr"
  );
  eq(
    bundleUtils.formatBundleMissingError(""),
    "Choose an option before adding this set.",
    "formatBundleMissingError falls back to 'an option' when label is empty"
  );
  let captured = null;
  const localized = bundleUtils.formatBundleMissingError("Salve — Size", (key, vars, fb) => {
    captured = { key, vars, fb };
    return `Elige ${vars.option} antes de agregar este set.`;
  });
  eq(
    captured,
    {
      key: "tpl.bundleMissingOption",
      vars: { option: "Salve — Size" },
      fb: "Choose Salve — Size before adding this set."
    },
    "formatBundleMissingError calls i18nTr with tpl.bundleMissingOption"
  );
  eq(
    localized,
    "Elige Salve — Size antes de agregar este set.",
    "formatBundleMissingError returns i18nTr translation"
  );
}

/* 5. DOM tests: bundleCardSelection, refreshBundleCardPrice, syncBundleCardOptions, bindBundleCardInteractions */
function withDom(html, fn) {
  const win = new Window({ url: "https://example.test/products/test-salve.html" });
  const doc = win.document;
  doc.body.innerHTML = html;
  const prevWin = global.window;
  const prevDoc = global.document;
  global.window = win;
  global.document = doc;
  try {
    fn({ win, doc });
  } finally {
    global.window = prevWin;
    global.document = prevDoc;
    win.close();
  }
}

function makeBundleCardHtml({ setPrice = "23.00", fullPrice = "26.00", discount = "10" } = {}) {
  return `
    <section id="pdpBundlesSection">
      <article class="card bundle-card" data-bundle-id="duo-set">
        <fieldset class="bundle-variant-field" data-product-id="salve">
          <legend class="bundle-variant-label">Salve — Size</legend>
          <input type="radio" class="bundle-variant-radio" name="b-salve" value="2 oz" data-delta="0" data-product-id="salve" />
          <input type="radio" class="bundle-variant-radio" name="b-salve" value="4 oz" data-delta="6" data-product-id="salve" />
        </fieldset>
        <fieldset class="bundle-variant-field" data-product-id="soak">
          <legend class="bundle-variant-label">Soak — Size</legend>
          <input type="radio" class="bundle-variant-radio" name="b-soak" value="8 oz" data-delta="0" data-product-id="soak" />
          <input type="radio" class="bundle-variant-radio" name="b-soak" value="16 oz" data-delta="4" data-product-id="soak" />
        </fieldset>
        <p class="bundle-variant-error" role="alert" hidden></p>
        <span class="bundle-price-now">$23.00</span>
        <s class="bundle-full-price">$26.00</s>
        <button
          type="button"
          class="bundle-add-btn"
          data-item-id="bundle-duo-set"
          data-item-name="Duo Set"
          data-item-price="${setPrice}"
          data-item-image="assets/img/salve.jpg"
          data-item-categories="bundle"
          data-bundle-full-price="${fullPrice}"
          data-bundle-discount="${discount}"
          ${setPrice ? `data-bundle-price="${setPrice}"` : ""}
        >Add Set to Cart</button>
      </article>
    </section>
  `;
}

const formatMoney = (n) => "$" + Number(n).toFixed(2);
const bundlePriceFor = (b, baseFull, deltaSum) => {
  const d = Number(deltaSum) || 0;
  if (typeof b.price === "number" && isFinite(b.price))
    return Math.round((b.price + d) * 100) / 100;
  const pct = Number(b.discountPercent) || 0;
  return Math.round((baseFull + d) * (1 - pct / 100) * 100) / 100;
};
const markOptionSoldOut = (radio, sold) => {
  if (sold) {
    radio.disabled = true;
    radio.setAttribute("data-sold-out", "true");
  } else {
    radio.disabled = false;
    radio.removeAttribute("data-sold-out");
  }
};

withDom(makeBundleCardHtml(), ({ doc }) => {
  const card = doc.querySelector(".bundle-card");
  const initialSel = bundleUtils.bundleCardSelection(card);
  eq(initialSel.total, 2, "bundleCardSelection counts all variant groups");
  eq(initialSel.missingFields.length, 2, "bundleCardSelection reports all missing groups");
  eq(initialSel.deltaSum, 0, "bundleCardSelection starts with 0 deltaSum");

  // Select upgraded options and verify price refresh
  const salve4 = card.querySelector('input[value="4 oz"]');
  const soak16 = card.querySelector('input[value="16 oz"]');
  salve4.checked = true;
  soak16.checked = true;

  const sel = bundleUtils.refreshBundleCardPrice(card, { bundlePriceFor, formatMoney });
  eq(sel.chosen, { salve: "4 oz", soak: "16 oz" }, "refreshBundleCardPrice returns chosen map");
  eq(sel.missing, null, "refreshBundleCardPrice clears missing when all chosen");
  eq(
    card.querySelector(".bundle-price-now").textContent,
    "$33.00",
    "refreshBundleCardPrice adds upgrade deltas to explicit set price"
  );
  eq(
    card.querySelector(".bundle-full-price").textContent,
    "$36.00",
    "refreshBundleCardPrice updates full-price strikethrough"
  );
  eq(
    card.querySelector(".bundle-add-btn").getAttribute("data-item-price"),
    "33.00",
    "refreshBundleCardPrice updates button data-item-price"
  );

  // syncBundleCardOptions displaces a checked sold-out radio and refreshes price
  const pMap = new Map([
    [
      "salve",
      {
        id: "salve",
        variants: {
          options: [
            { label: "2 oz", soldOut: false },
            { label: "4 oz", soldOut: true }
          ]
        }
      }
    ],
    [
      "soak",
      {
        id: "soak",
        variants: {
          options: [
            { label: "8 oz", soldOut: false },
            { label: "16 oz", soldOut: false }
          ]
        }
      }
    ]
  ]);
  bundleUtils.syncBundleCardOptions(card, pMap, {
    markOptionSoldOut,
    bundlePriceFor,
    formatMoney
  });
  assert(salve4.checked === false, "syncBundleCardOptions unchecks newly sold-out radio");
  assert(salve4.disabled === true, "syncBundleCardOptions disables newly sold-out radio");
  eq(
    card.querySelector(".bundle-price-now").textContent,
    "$27.00",
    "syncBundleCardOptions refreshes price after displacing checked option"
  );
});

/* 6. bindBundleCardInteractions: side-effect order, missing error, language switch, sold-out, addItem */
withDom(makeBundleCardHtml(), ({ win, doc }) => {
  const sec = doc.getElementById("pdpBundlesSection");
  const card = sec.querySelector(".bundle-card");
  const btn = card.querySelector(".bundle-add-btn");
  const err = card.querySelector(".bundle-variant-error");
  const salve2 = card.querySelector('input[value="2 oz"]');
  const soak16 = card.querySelector('input[value="16 oz"]');

  const order = [];
  const addedItems = [];
  let lang = "en";
  let bundleAvail = true;

  win.YLCart = {
    addItem(item) {
      order.push("addItem");
      addedItems.push(item);
    }
  };

  const pMap = new Map([
    [
      "duo-set",
      {
        id: "duo-set",
        productIds: ["salve", "soak"]
      }
    ],
    [
      "salve",
      {
        id: "salve",
        inStock: true,
        variants: {
          options: [
            { label: "2 oz", soldOut: false },
            { label: "4 oz", soldOut: false }
          ]
        }
      }
    ],
    [
      "soak",
      {
        id: "soak",
        inStock: true,
        variants: {
          options: [
            { label: "8 oz", soldOut: false },
            { label: "16 oz", soldOut: false }
          ]
        }
      }
    ]
  ]);

  bundleUtils.bindBundleCardInteractions(sec, {
    bundlePriceFor,
    formatMoney,
    getProductMap: () => pMap,
    i18nTr: (key, vars, fb) =>
      lang === "es" ? `Elige ${vars.option} antes de agregar este set.` : fb,
    markOptionSoldOut,
    syncBundleCardOptions(c, map) {
      order.push("syncBundleCardOptions");
      bundleUtils.syncBundleCardOptions(c, map, {
        markOptionSoldOut,
        bundlePriceFor,
        formatMoney
      });
    },
    isBundleAvailable() {
      order.push("isBundleAvailable");
      return bundleAvail;
    },
    refreshBundleCardPrice(c) {
      order.push("refreshBundleCardPrice");
      return bundleUtils.refreshBundleCardPrice(c, { bundlePriceFor, formatMoney });
    }
  });

  // 6a. Click with missing options shows error and marks missing fields
  btn.click();
  eq(
    order,
    ["syncBundleCardOptions", "isBundleAvailable", "refreshBundleCardPrice"],
    "Click with missing options runs sync -> isBundleAvailable -> refreshPrice and stops before addItem"
  );
  assert(err.hidden === false, "Missing options unhides .bundle-variant-error");
  eq(
    err.textContent,
    "Choose Salve — Size before adding this set.",
    "Missing options displays localized alert for first missing field"
  );
  assert(
    card.querySelector('[data-product-id="salve"]').classList.contains("is-missing"),
    "Missing field gets .is-missing class"
  );
  eq(addedItems.length, 0, "Missing options blocks YLCart.addItem");

  // 6b. Language change updates visible error alert
  lang = "es";
  doc.dispatchEvent(new win.CustomEvent("yl-language-changed"));
  eq(
    err.textContent,
    "Elige Salve — Size antes de agregar este set.",
    "yl-language-changed re-translates visible .bundle-variant-error"
  );

  // 6c. Selecting radios clears .is-missing, updates price, and clears error once complete
  salve2.checked = true;
  salve2.dispatchEvent(new win.Event("change", { bubbles: true }));
  assert(
    !card.querySelector('[data-product-id="salve"]').classList.contains("is-missing"),
    "change event removes .is-missing from selected field"
  );
  assert(err.hidden === false, "error stays visible while another required field is still missing");

  soak16.checked = true;
  soak16.dispatchEvent(new win.Event("change", { bubbles: true }));
  assert(
    err.hidden === true && err.textContent === "",
    "change clears error once all fields chosen"
  );
  eq(
    card.querySelector(".bundle-price-now").textContent,
    "$27.00",
    "change updates card price live on radio selection"
  );

  // 6d. Sold-out bundle blocks addItem
  order.length = 0;
  bundleAvail = false;
  btn.click();
  eq(
    order,
    ["syncBundleCardOptions", "isBundleAvailable"],
    "Sold-out bundle stops right after isBundleAvailable"
  );
  assert(err.hidden === false, "Sold-out bundle shows error");
  eq(
    err.textContent,
    "This gift set is currently sold out.",
    "Sold-out bundle shows sold-out copy"
  );
  eq(addedItems.length, 0, "Sold-out bundle does not call YLCart.addItem");

  // 6e. Valid click runs exact side-effect order and calls YLCart.addItem
  order.length = 0;
  bundleAvail = true;
  btn.click();
  eq(
    order,
    ["syncBundleCardOptions", "isBundleAvailable", "refreshBundleCardPrice", "addItem"],
    "Valid click preserves exact side-effect order: sync -> available -> refreshPrice -> addItem"
  );
  assert(err.hidden === true && err.textContent === "", "Valid click clears error");
  eq(
    addedItems[0],
    {
      id: "bundle-duo-set",
      name: "Duo Set",
      price: 27,
      image: "assets/img/salve.jpg",
      category: "bundle",
      bundleVariants: { salve: "2 oz", soak: "16 oz" },
      qty: 1
    },
    "Valid click passes expected payload to window.YLCart.addItem"
  );
});

console.log(`\nbundle-card-utils.js unit tests: ${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
