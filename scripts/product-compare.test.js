#!/usr/bin/env node
/**
 * @fileoverview Standalone unit tests for assets/js/product-compare.js.
 * Uses static inline fixtures and a local happy-dom harness (zero reads of live
 * assets/data/ or generated assets/js/*-data.js files).
 *
 * Covers:
 *   - renderCompareTableHtml() stock-cap emission (product stock, sizeStockLeft,
 *     missing/non-positive stock, and backward-compatible fallback without sizeStockLeft)
 *   - end-to-end YLCart maxQty parsing and quantity clamping from a rendered modal button
 *   - initProductCompare() modal variant change updates (custom1 value, price, and
 *     data-item-max-quantity set/remove for stockByOption products)
 *   - stale sessionStorage ID pruning in syncUI(), toggleCompareId(), and open(), plus
 *     preserving sessionStorage when getProductMap() is empty/unloaded
 *   - tray button states, card toggles, 3-item cap, modal open/remove, and clear flows
 *
 * Run: node scripts/product-compare.test.js
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { Window } = require("happy-dom");

const ROOT = path.resolve(__dirname, "..");
const COMPARE_SRC = fs.readFileSync(path.join(ROOT, "assets/js/product-compare.js"), "utf8");
const UTILS_SRC = fs.readFileSync(path.join(ROOT, "assets/js/storefront-utils.js"), "utf8");
const CART_ENGINE_SRC = fs.readFileSync(path.join(ROOT, "assets/js/cart-engine.js"), "utf8");
const CART_SRC = fs.readFileSync(path.join(ROOT, "assets/js/cart.js"), "utf8");

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}: ${err && err.stack ? err.stack : err}`);
  }
}

function makeSizeStockLeft(p, label) {
  if (!p || p.stockByOption !== true || !p.variants) return p ? p.stock : undefined;
  const options = Array.isArray(p.variants.options) ? p.variants.options : [];
  let chosen = null;
  let firstOpen = null;
  options.forEach((o) => {
    if (!o) return;
    if (label !== null && label !== undefined && o.label === label) chosen = o;
    if (!firstOpen && !o.soldOut) firstOpen = o;
  });
  const opt = chosen && !chosen.soldOut ? chosen : firstOpen;
  return opt && typeof opt.stock === "number" ? opt.stock : 0;
}

function makeVariantAttrs(p) {
  if (!p || !p.variants || !Array.isArray(p.variants.options)) return "";
  const avail = p.variants.options.filter((o) => o && !o.soldOut);
  if (!avail.length) return "";
  const optsStr = avail
    .map((o) => {
      const d = Number(o.priceDelta) || 0;
      const sign = d >= 0 ? "+" : "";
      return `${o.label}[${sign}${d.toFixed(2)}]`;
    })
    .join("|");
  return (
    ` data-item-custom1-name="${p.variants.name || "Option"}"` +
    ` data-item-custom1-options="${optsStr}"` +
    ` data-item-custom1-value="${avail[0].label}"`
  );
}

function makeFixtures() {
  return [
    {
      id: "fixture-limited-salve",
      name: "Fixture Limited Salve",
      price: 18,
      category: "Salves",
      image: "assets/img/fixture-salve.jpg",
      inStock: true,
      stock: 2,
      scent: "Pine & Cedar",
      allergens: ["beeswax"],
      tags: ["sensitive-safe"],
      ingredients: ["Olive oil", "Beeswax"],
      rating: { value: 4.9, count: 12 }
    },
    {
      id: "fixture-sized-tank",
      name: "Fixture Sized Tank",
      price: 28,
      category: "Apparel",
      image: "assets/img/fixture-tank.jpg",
      inStock: true,
      stock: 4,
      stockByOption: true,
      variants: {
        name: "Size",
        options: [
          { label: "S", priceDelta: 0, soldOut: true, stock: 0 },
          { label: "L", priceDelta: 0, soldOut: false, stock: 3 },
          { label: "1X", priceDelta: 2, soldOut: false, stock: 1 },
          { label: "2X", priceDelta: 4, soldOut: false }
        ]
      }
    },
    {
      id: "fixture-uncapped-soak",
      name: "Fixture Uncapped Soak",
      price: 15,
      category: "Soaks",
      image: "assets/img/fixture-soak.jpg",
      inStock: true
    },
    {
      id: "fixture-extra-balm",
      name: "Fixture Extra Balm",
      price: 14,
      category: "Balms",
      image: "assets/img/fixture-balm.jpg",
      inStock: true,
      stock: 5
    }
  ];
}

function createHarness(opts = {}) {
  const win = new Window({ url: "https://yallternativeliving.com/shop.html" });
  const doc = win.document;

  const products = opts.products !== undefined ? opts.products : makeFixtures();
  let productMap = new Map(products.map((p) => [p.id, p]));

  const cardsHtml = products
    .map(
      (p) =>
        `<button type="button" class="card-compare-btn" data-compare-id="${p.id}" aria-pressed="false" aria-label="Compare ${p.name}"><span>Compare</span></button>`
    )
    .join("");
  doc.write(`<!doctype html><html lang="en"><body><main>${cardsHtml}</main></body></html>`);
  doc.close();

  if (Array.isArray(opts.initialIds)) {
    win.sessionStorage.setItem("yl-compare", JSON.stringify(opts.initialIds));
  }

  let showModalCalls = 0;
  let closeCalls = 0;
  const origCreateElement = doc.createElement.bind(doc);
  doc.createElement = function (tag) {
    const el = origCreateElement(tag);
    if (String(tag).toLowerCase() === "dialog") {
      el.showModal = function () {
        showModalCalls++;
        el.open = true;
        el.setAttribute("open", "");
      };
      el.close = function () {
        closeCalls++;
        el.open = false;
        el.removeAttribute("open");
        el.dispatchEvent(new win.Event("close"));
      };
    }
    return el;
  };

  const sandbox = {
    window: win,
    document: doc,
    sessionStorage: win.sessionStorage,
    localStorage: win.localStorage,
    Event: win.Event,
    CustomEvent: win.CustomEvent,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    console,
    setTimeout,
    clearTimeout
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(COMPARE_SRC, sandbox, { filename: "assets/js/product-compare.js" });

  const shared = {
    qsa: (sel, root) => Array.from((root || doc).querySelectorAll(sel)),
    attrEsc: (s) =>
      String(s == null ? "" : s)
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;"),
    rootAbsLink: (u) => "/" + String(u || "").replace(/^\/+/, ""),
    rootAbsImage: (u) => "/" + String(u || "").replace(/^\/+/, ""),
    getProductMap: () => productMap,
    priceHTML: (p) => `$${Number(p.price || 0).toFixed(2)}`,
    cardPriceHTML: (p, label) => {
      const opt = (p.variants?.options || []).find((o) => o && o.label === label);
      const total = Number(p.price || 0) + (opt ? Number(opt.priceDelta || 0) : 0);
      return `$${total.toFixed(2)}`;
    },
    variantAttrs: makeVariantAttrs,
    focusElementFallback: () => {},
    ensureCss: (_href, _opts, cb) => {
      if (typeof cb === "function") cb();
    }
  };
  if (opts.omitSizeStockLeft !== true) {
    shared.sizeStockLeft = makeSizeStockLeft;
  }
  if (opts.sharedOverrides) {
    Object.assign(shared, opts.sharedOverrides);
  }

  const api = win.YL_PRODUCT_COMPARE(shared);

  return {
    win,
    doc,
    sandbox,
    api,
    products,
    setProductMap(nextMap) {
      productMap = nextMap;
    },
    getShowModalCalls: () => showModalCalls,
    getCloseCalls: () => closeCalls,
    destroy() {
      win.happyDOM.close();
    }
  };
}

async function main() {
  console.log("Running product-compare.js unit tests (happy-dom + static inline fixtures)...");

  await test("renderCompareTableHtml emits data-item-max-quantity for positive product stock and omits when absent", () => {
    const h = createHarness();
    try {
      const [salve, tank, soak] = h.products;
      const html = h.api.renderCompareTableHtml([salve, tank, soak]);
      const wrap = h.doc.createElement("div");
      wrap.innerHTML = html;

      const salveBtn = wrap.querySelector('.yl-add-item[data-item-id="fixture-limited-salve"]');
      const tankBtn = wrap.querySelector('.yl-add-item[data-item-id="fixture-sized-tank"]');
      const soakBtn = wrap.querySelector('.yl-add-item[data-item-id="fixture-uncapped-soak"]');

      assert(salveBtn, "renders Add to Cart button for limited-stock salve");
      assert.strictEqual(
        salveBtn.getAttribute("data-item-max-quantity"),
        "2",
        "emits data-item-max-quantity=2 for stock: 2 product"
      );

      assert(tankBtn, "renders Add to Cart button for stockByOption tank");
      assert.strictEqual(
        tankBtn.getAttribute("data-item-custom1-value"),
        "L",
        "selects first non-sold-out option L"
      );
      assert.strictEqual(
        tankBtn.getAttribute("data-item-max-quantity"),
        "3",
        "emits first available option stock count (3) via sizeStockLeft"
      );

      assert(soakBtn, "renders Add to Cart button for uncapped soak");
      assert.strictEqual(
        soakBtn.getAttribute("data-item-max-quantity"),
        null,
        "omits data-item-max-quantity when product has no positive stock cap"
      );

      // Respects pickedVariants when computing initial option stock cap
      const htmlPicked = h.api.renderCompareTableHtml([tank], { "fixture-sized-tank": "1X" });
      wrap.innerHTML = htmlPicked;
      const tankPickedBtn = wrap.querySelector('.yl-add-item[data-item-id="fixture-sized-tank"]');
      assert.strictEqual(tankPickedBtn.getAttribute("data-item-custom1-value"), "1X");
      assert.strictEqual(
        tankPickedBtn.getAttribute("data-item-max-quantity"),
        "1",
        "emits picked option stock count (1) for 1X"
      );
    } finally {
      h.destroy();
    }
  });

  await test("renderCompareTableHtml stays backward-compatible without sh.sizeStockLeft and falls back to p.stock", () => {
    const h = createHarness({ omitSizeStockLeft: true });
    try {
      const [salve, , soak] = h.products;
      const html = h.api.renderCompareTableHtml([salve, soak]);
      const wrap = h.doc.createElement("div");
      wrap.innerHTML = html;

      const salveBtn = wrap.querySelector('.yl-add-item[data-item-id="fixture-limited-salve"]');
      const soakBtn = wrap.querySelector('.yl-add-item[data-item-id="fixture-uncapped-soak"]');
      assert.strictEqual(
        salveBtn.getAttribute("data-item-max-quantity"),
        "2",
        "falls back to p.stock when sizeStockLeft is absent"
      );
      assert.strictEqual(
        soakBtn.getAttribute("data-item-max-quantity"),
        null,
        "omits data-item-max-quantity when p.stock is undefined"
      );
    } finally {
      h.destroy();
    }
  });

  await test("YLCart reads data-item-max-quantity=2 from compare modal button and clamps qty at 2", () => {
    const h = createHarness({ initialIds: ["fixture-limited-salve", "fixture-uncapped-soak"] });
    try {
      // Load real storefront-utils.js + cart.js into the same happy-dom sandbox
      h.sandbox.window.YL_PRODUCTS = h.products;
      h.sandbox.navigator = h.win.navigator;
      h.sandbox.location = h.win.location;
      h.sandbox.history = h.win.history;
      h.sandbox.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
      h.sandbox.requestAnimationFrame = (fn) => fn();
      vm.runInNewContext(UTILS_SRC, h.sandbox, { filename: "assets/js/storefront-utils.js" });
      vm.runInNewContext(CART_ENGINE_SRC, h.sandbox, { filename: "assets/js/cart-engine.js" });
      vm.runInNewContext(CART_SRC, h.sandbox, { filename: "assets/js/cart.js" });

      h.api.initProductCompare();
      const openBtn = h.doc.querySelector(".yl-compare-open-btn");
      assert(openBtn && !openBtn.disabled, "Compare button is enabled for 2 live products");
      openBtn.click();

      const modal = h.doc.getElementById("ylCompareModal");
      const addBtn = modal.querySelector('.yl-add-item[data-item-id="fixture-limited-salve"]');
      assert(addBtn, "compare modal rendered limited-stock Add to Cart button");
      assert.strictEqual(addBtn.getAttribute("data-item-max-quantity"), "2");

      // Click Add to Cart 3 times — YLCart must record maxQty: 2 and clamp qty at 2
      addBtn.click();
      addBtn.click();
      addBtn.click();

      const items = h.win.YLCart.items();
      assert.strictEqual(items.length, 1, "one cart line created");
      assert.strictEqual(items[0].id, "fixture-limited-salve");
      assert.strictEqual(items[0].maxQty, 2, "YLCart sets maxQty to 2");
      assert.strictEqual(items[0].qty, 2, "YLCart clamps quantity at 2 instead of 99");
    } finally {
      h.destroy();
    }
  });

  await test("modal variant change updates data-item-max-quantity for stockByOption products and removes it when uncapped", () => {
    const h = createHarness({ initialIds: ["fixture-sized-tank", "fixture-limited-salve"] });
    try {
      h.api.initProductCompare();
      h.doc.querySelector(".yl-compare-open-btn").click();

      const modal = h.doc.getElementById("ylCompareModal");
      const select = modal.querySelector(
        '.yl-compare-variant-select[data-compare-variant-for="fixture-sized-tank"]'
      );
      const addBtn = modal.querySelector('.yl-add-item[data-item-id="fixture-sized-tank"]');
      const priceEl = modal.querySelector('[data-compare-price-for="fixture-sized-tank"]');

      assert(select && addBtn && priceEl, "modal renders select, add button, and price cell");
      assert.strictEqual(addBtn.getAttribute("data-item-custom1-value"), "L");
      assert.strictEqual(addBtn.getAttribute("data-item-max-quantity"), "3");
      assert.strictEqual(priceEl.textContent, "$28.00");

      // Switch to 1X (stock: 1, +$2)
      select.value = "1X";
      select.dispatchEvent(new h.win.Event("change", { bubbles: true }));
      assert.strictEqual(addBtn.getAttribute("data-item-custom1-value"), "1X");
      assert.strictEqual(addBtn.getAttribute("data-item-max-quantity"), "1");
      assert.strictEqual(priceEl.textContent, "$30.00");

      // Switch to 2X (no stock number -> sizeStockLeft returns 0 -> remove attribute)
      select.value = "2X";
      select.dispatchEvent(new h.win.Event("change", { bubbles: true }));
      assert.strictEqual(addBtn.getAttribute("data-item-custom1-value"), "2X");
      assert.strictEqual(
        addBtn.getAttribute("data-item-max-quantity"),
        null,
        "removes data-item-max-quantity when selected option has no positive cap"
      );
      assert.strictEqual(priceEl.textContent, "$32.00");

      // Switch back to L (stock: 3)
      select.value = "L";
      select.dispatchEvent(new h.win.Event("change", { bubbles: true }));
      assert.strictEqual(addBtn.getAttribute("data-item-custom1-value"), "L");
      assert.strictEqual(addBtn.getAttribute("data-item-max-quantity"), "3");
      assert.strictEqual(priceEl.textContent, "$28.00");
    } finally {
      h.destroy();
    }
  });

  await test("initProductCompare prunes retired sessionStorage IDs, disables Compare (1/3), and frees slots", () => {
    const h = createHarness({ initialIds: ["fixture-limited-salve", "retired-product-999"] });
    try {
      h.api.initProductCompare();

      assert.deepStrictEqual(
        JSON.parse(h.win.sessionStorage.getItem("yl-compare")),
        ["fixture-limited-salve"],
        "prunes retired ID from sessionStorage"
      );

      const bar = h.doc.getElementById("ylCompareBar");
      const openBtn = bar.querySelector(".yl-compare-open-btn");
      assert(bar && !bar.hidden, "tray is visible for 1 remaining live item");
      assert.strictEqual(openBtn.textContent, "Compare (1/3)");
      assert.strictEqual(
        openBtn.disabled,
        true,
        "Compare button is disabled with only 1 live item"
      );

      // Adding 2 more live items succeeds without retired ID blocking slot 3
      const r1 = h.api.toggleCompareId("fixture-sized-tank");
      const r2 = h.api.toggleCompareId("fixture-uncapped-soak");
      assert.strictEqual(r1.added, true);
      assert.strictEqual(r1.full, false);
      assert.strictEqual(r2.added, true);
      assert.strictEqual(r2.full, false);
      assert.strictEqual(r2.ids.length, 3);
    } finally {
      h.destroy();
    }
  });

  await test("initProductCompare clears sessionStorage and keeps tray hidden when all stored IDs are retired", () => {
    const h = createHarness({ initialIds: ["retired-1", "retired-2"] });
    try {
      h.api.initProductCompare();
      assert.strictEqual(
        h.win.sessionStorage.getItem("yl-compare"),
        null,
        "removes yl-compare key when all IDs are retired"
      );
      assert.strictEqual(
        h.doc.getElementById("ylCompareBar"),
        null,
        "does not render compare tray when no live items remain"
      );
    } finally {
      h.destroy();
    }
  });

  await test("preserves sessionStorage compare IDs when getProductMap() is empty or unloaded", () => {
    const h = createHarness({
      products: [],
      initialIds: ["fixture-limited-salve", "fixture-sized-tank"]
    });
    try {
      h.api.initProductCompare();
      assert.deepStrictEqual(
        JSON.parse(h.win.sessionStorage.getItem("yl-compare")),
        ["fixture-limited-salve", "fixture-sized-tank"],
        "does not wipe sessionStorage when product map is empty"
      );
      assert.deepStrictEqual(Array.from(h.api.getCompareIds()), [
        "fixture-limited-salve",
        "fixture-sized-tank"
      ]);
    } finally {
      h.destroy();
    }
  });

  await test("toggleCompareId prunes stale IDs before enforcing the 3-item cap", () => {
    const h = createHarness({
      initialIds: ["fixture-limited-salve", "fixture-sized-tank", "retired-item"]
    });
    try {
      const res = h.api.toggleCompareId("fixture-uncapped-soak");
      assert.strictEqual(res.full, false, "retired ID does not block the 3rd slot");
      assert.strictEqual(res.added, true);
      const ids = Array.from(res.ids);
      assert.deepStrictEqual(ids, [
        "fixture-limited-salve",
        "fixture-sized-tank",
        "fixture-uncapped-soak"
      ]);
      assert.deepStrictEqual(JSON.parse(h.win.sessionStorage.getItem("yl-compare")), ids);
    } finally {
      h.destroy();
    }
  });

  await test("open() prunes stale IDs added after init, syncs tray to disabled, and does not open modal", () => {
    const h = createHarness({ initialIds: ["fixture-limited-salve", "fixture-sized-tank"] });
    try {
      h.api.initProductCompare();
      const openBtn = h.doc.querySelector(".yl-compare-open-btn");
      assert.strictEqual(openBtn.disabled, false);

      // Simulate catalog shrinking or stale storage written before click
      h.win.sessionStorage.setItem(
        "yl-compare",
        JSON.stringify(["fixture-limited-salve", "retired-after-init"])
      );
      openBtn.click();

      assert.strictEqual(
        h.getShowModalCalls(),
        0,
        "does not open modal with fewer than 2 live items"
      );
      assert.strictEqual(h.doc.getElementById("ylCompareModal"), null);
      assert.deepStrictEqual(JSON.parse(h.win.sessionStorage.getItem("yl-compare")), [
        "fixture-limited-salve"
      ]);
      assert.strictEqual(openBtn.disabled, true, "syncs tray button to disabled after pruning");
      assert.strictEqual(openBtn.textContent, "Compare (1/3)");
    } finally {
      h.destroy();
    }
  });

  await test("card toggle buttons, tray full state, modal remove (3->2->1), and clear flows work end to end", () => {
    const h = createHarness();
    try {
      h.api.initProductCompare();
      const cardBtns = Array.from(h.doc.querySelectorAll(".card-compare-btn"));
      assert.strictEqual(cardBtns.length, 4);

      // Select 1st item
      cardBtns[0].click();
      const bar = h.doc.getElementById("ylCompareBar");
      const openBtn = bar.querySelector(".yl-compare-open-btn");
      const summary = bar.querySelector(".yl-compare-bar-summary");
      assert(!bar.hidden, "tray visible after first selection");
      assert.strictEqual(cardBtns[0].getAttribute("aria-pressed"), "true");
      assert(cardBtns[0].classList.contains("is-comparing"));
      assert.strictEqual(openBtn.disabled, true);
      assert.strictEqual(openBtn.textContent, "Compare (1/3)");
      assert(summary.textContent.includes("1 picked"));

      // Select 2nd and 3rd items
      cardBtns[1].click();
      assert.strictEqual(openBtn.disabled, false);
      assert.strictEqual(openBtn.textContent, "Compare (2/3)");

      cardBtns[2].click();
      assert.strictEqual(openBtn.textContent, "Compare (3/3)");

      // Attempting 4th item shows full message and keeps 3 items
      cardBtns[3].click();
      assert.strictEqual(cardBtns[3].getAttribute("aria-pressed"), "false");
      assert(summary.textContent.includes("3 is the most you can compare"));
      assert.strictEqual(h.api.getCompareIds().length, 3);

      // Open modal with 3 items
      openBtn.click();
      assert.strictEqual(h.getShowModalCalls(), 1);
      const modal = h.doc.getElementById("ylCompareModal");
      assert(modal && modal.open, "modal is open");
      assert.strictEqual(modal.querySelectorAll("[data-compare-remove]").length, 3);

      // Remove 1st item (3 -> 2): modal stays open and re-renders with 2 items
      modal.querySelector('[data-compare-remove="fixture-limited-salve"]').click();
      assert.strictEqual(h.getCloseCalls(), 0, "modal stays open with 2 remaining items");
      assert.strictEqual(modal.querySelectorAll("[data-compare-remove]").length, 2);
      assert.strictEqual(openBtn.textContent, "Compare (2/3)");
      assert.strictEqual(cardBtns[0].getAttribute("aria-pressed"), "false");

      // Remove 2nd item (2 -> 1): modal closes and Compare button disables
      modal.querySelector('[data-compare-remove="fixture-sized-tank"]').click();
      assert.strictEqual(h.getCloseCalls(), 1, "modal closes when fewer than 2 items remain");
      assert.strictEqual(openBtn.textContent, "Compare (1/3)");
      assert.strictEqual(openBtn.disabled, true);

      // Clear button empties storage, hides tray, and resets remaining card button
      bar.querySelector(".yl-compare-clear-btn").click();
      assert.strictEqual(h.win.sessionStorage.getItem("yl-compare"), null);
      assert.strictEqual(bar.hidden, true);
      assert.strictEqual(cardBtns[2].getAttribute("aria-pressed"), "false");
    } finally {
      h.destroy();
    }
  });

  await test("compare modal renders Unit Price row, N/A fallback, and updates on variant change", () => {
    const cardUtils = require("../assets/js/product-card-utils.js");
    const consumableProducts = [
      {
        id: "fixture-salve-multi",
        name: "Fixture Salve",
        price: 20,
        category: "Salves",
        image: "assets/img/fixture-salve.jpg",
        inStock: true,
        variants: {
          name: "Size",
          options: [
            { label: "2 oz", priceDelta: 0 },
            { label: "1 oz", priceDelta: -6 }
          ]
        }
      },
      {
        id: "fixture-tee-apparel",
        name: "Fixture Tee",
        price: 30,
        category: "Apparel",
        image: "assets/img/fixture-tee.jpg",
        inStock: true,
        variants: {
          name: "Size",
          options: [
            { label: "S", priceDelta: 0 },
            { label: "L", priceDelta: 0 }
          ]
        }
      }
    ];
    const h = createHarness({
      products: consumableProducts,
      initialIds: ["fixture-salve-multi", "fixture-tee-apparel"],
      sharedOverrides: {
        unitPrice: (p, lbl) => {
          const opts = p.variants?.options || [];
          const opt = opts.find((o) => o.label === lbl) || opts[0];
          const up =
            opt &&
            cardUtils.getUnitPricing(
              opt.label,
              p.price + (Number(opt.priceDelta) || 0),
              opts,
              p.price
            );
          if (!up) return "";
          const base = `$${up.perUnit.toFixed(2)} per ${up.unit}`;
          return up.savingsPct > 0
            ? `<span>${base}</span> <span class="yl-compare-savings">Save ${up.savingsPct}%</span>`
            : `<span>${base}</span>`;
        }
      }
    });
    try {
      h.api.initProductCompare();
      h.doc.querySelector(".yl-compare-open-btn").click();
      const modal = h.doc.getElementById("ylCompareModal");
      const headers = Array.from(modal.querySelectorAll("tbody th")).map((th) => th.textContent);
      const priceIdx = headers.indexOf("Price");
      const unitIdx = headers.indexOf("Unit Price");
      assert.strictEqual(unitIdx, priceIdx + 1, "Unit Price row sits directly below Price");

      const salveCell = modal.querySelector('[data-compare-unit-price-for="fixture-salve-multi"]');
      const teeCell = modal.querySelector('[data-compare-unit-price-for="fixture-tee-apparel"]');
      assert(salveCell.textContent.includes("$10.00 per oz"), "shows $10.00 per oz for 2 oz salve");
      assert(salveCell.textContent.includes("Save 29%"), "shows Save 29% badge for 2 oz salve");
      assert.strictEqual(teeCell.textContent.trim(), "N/A", "shows N/A for non-consumable apparel");

      const sel = modal.querySelector('[data-compare-variant-for="fixture-salve-multi"]');
      sel.value = "1 oz";
      sel.dispatchEvent(new h.win.Event("change", { bubbles: true }));
      assert(
        salveCell.textContent.includes("$14.00 per oz"),
        "variant change updates unit price cell to $14.00 per oz"
      );
      assert(
        !salveCell.textContent.includes("Save"),
        "baseline 1 oz size does not show a Save badge"
      );
    } finally {
      h.destroy();
    }
  });

  await test("H13: initProductCompare survives a throwing sessionStorage getter", () => {
    const h = createHarness();
    try {
      Object.defineProperty(h.win, "sessionStorage", {
        configurable: true,
        get() {
          throw new Error("SecurityError: storage denied");
        }
      });
      h.api.initProductCompare();
      const added = h.api.toggleCompareId("fixture-limited-salve");
      assert.strictEqual(
        added.added,
        true,
        "gracefully toggles without throwing when storage denied"
      );
    } finally {
      h.destroy();
    }
  });

  console.log(`\nproduct-compare.test.js: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("product-compare.test.js crashed:", err);
  process.exit(1);
});
