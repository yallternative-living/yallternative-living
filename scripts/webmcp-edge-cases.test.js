#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Adversarial unit tests for assets/js/webmcp-tools.js covering:
 *   - stockByOption zero-stock rejection & per-option maxQty clamping
 *   - Legacy stockByOption options without numeric stock & non-stockByOption fallback
 *   - Gift-card, comingSoon, sold-out, missing-product, and invalid-qty guards
 *   - serializeWrite concurrent call ordering & recovery after errors
 *   - fallbackMedicalRoute without YL_SEARCH
 *   - Direct unregisterWebMcpTools cleanup & idempotency
 *
 * Loads static catalog fixtures from scripts/fixtures/catalog/ to comply with
 * scripts/live-data-test-policy.test.js.
 *
 * Run: node scripts/webmcp-edge-cases.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const fixtureProducts = JSON.parse(
  fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/products.json"), "utf8")
);
const fixtureContent = JSON.parse(
  fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/content.json"), "utf8")
);
const fixtureSearchSrc = fs.readFileSync(
  path.join(ROOT, "scripts/fixtures/catalog/search-data.js"),
  "utf8"
);
const webmcp = require(path.join(ROOT, "assets/js/webmcp-tools.js"));

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}: ${err && err.message ? err.message : err}`);
  }
}

async function testAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}: ${err && err.message ? err.message : err}`);
  }
}

function hydrateFixtureSearchIndex(productsPayload) {
  const win = {
    YL_PRODUCTS: productsPayload,
    YL_EVENTS: { upcoming: [], workshops: [] }
  };
  vm.runInContext(fixtureSearchSrc, vm.createContext({ window: win }));
  return win.YL_SEARCH_INDEX;
}

function createFakeCart() {
  const calls = [];
  const items = [];
  return {
    calls,
    items: () => items.slice(),
    add: (entry) => {
      calls.push(entry);
      items.push(entry);
    }
  };
}

function createToolMap(extraProducts, cartOverride) {
  const productsCopy = fixtureProducts.products.map((p) => structuredClone(p));
  if (Array.isArray(extraProducts)) {
    productsCopy.push(...extraProducts);
  }
  const productsPayload = Object.assign({}, fixtureProducts, { products: productsCopy });
  const searchIndex = hydrateFixtureSearchIndex(productsPayload);
  const cart = cartOverride !== undefined ? cartOverride : createFakeCart();
  const win = {
    YL_PRODUCTS: productsPayload,
    YL_CONTENT: structuredClone(fixtureContent),
    YL_SEARCH_INDEX: searchIndex,
    YLCart: cart
  };
  const tools = webmcp.createWebMcpTools({ window: win });
  const byName = {};
  tools.forEach((t) => {
    byName[t.name] = t;
  });
  return { byName, cart, win };
}

(async () => {
  console.log("=== webmcp-tools.js adversarial edge-case tests ===");

  await testAsync(
    "stockByOption rejects zero-stock option without soldOut flag and clamps qty/maxQty to matchedOpt.stock",
    async () => {
      const sizedTee = {
        id: "fixture-sized-tee",
        name: "Fixture Sized Tee",
        category: "apparel",
        price: 30,
        stock: 9,
        stockByOption: true,
        inStock: true,
        variants: {
          name: "Size",
          options: [
            { label: "S", priceDelta: 0, stock: 0 },
            { label: "M", priceDelta: 0, stock: 2 },
            { label: "L", priceDelta: 2, stock: 7 }
          ]
        }
      };

      const { byName, cart } = createToolMap([sizedTee]);

      // get_product_details reflects option-level zero stock as soldOut: true
      const details = byName.get_product_details.execute({ productId: "fixture-sized-tee" });
      assert.strictEqual(details.inStock, true);
      assert.strictEqual(details.variants.options[0].soldOut, true, "size S stock:0 is soldOut");
      assert.strictEqual(details.variants.options[1].soldOut, false, "size M stock:2 is available");

      // Missing variant lists only non-zero-stock options
      const missingVar = await byName.add_to_cart.execute({ productId: "fixture-sized-tee" });
      assert.strictEqual(missingVar.ok, false);
      assert.deepStrictEqual(missingVar.validOptions, ["M", "L"]);

      // Zero-stock option S is rejected even without soldOut: true
      const zeroOpt = await byName.add_to_cart.execute({
        productId: "fixture-sized-tee",
        variant: "S",
        qty: 1
      });
      assert.strictEqual(zeroOpt.ok, false);
      assert.ok(
        zeroOpt.error.includes("sold out"),
        `Expected sold out error, got: ${zeroOpt.error}`
      );
      assert.deepStrictEqual(zeroOpt.validOptions, ["M", "L"]);
      assert.strictEqual(cart.calls.length, 0);

      // Requesting qty 5 for size M (stock: 2) clamps qty and maxQty to 2, not product-wide 9
      const clampedAdd = await byName.add_to_cart.execute({
        productId: "fixture-sized-tee",
        variant: "M",
        qty: 5
      });
      assert.strictEqual(clampedAdd.ok, true);
      assert.strictEqual(clampedAdd.added.qty, 2, "qty clamped to matchedOpt.stock");
      assert.strictEqual(cart.calls.length, 1);
      assert.strictEqual(cart.calls[0].qty, 2);
      assert.strictEqual(cart.calls[0].maxQty, 2, "maxQty uses matchedOpt.stock");
    }
  );

  await testAsync(
    "stockByOption product with positive p.stock but all options stock:0 reports inStock:false and rejects add_to_cart",
    async () => {
      const allZeroTee = {
        id: "fixture-all-zero-tee",
        name: "Fixture All-Zero Tee",
        category: "apparel",
        price: 30,
        stock: 5,
        stockByOption: true,
        inStock: true,
        variants: {
          name: "Size",
          options: [
            { label: "S", priceDelta: 0, stock: 0 },
            { label: "M", priceDelta: 0, stock: 0 }
          ]
        }
      };

      const { byName, cart } = createToolMap([allZeroTee]);

      const details = byName.get_product_details.execute({ productId: "fixture-all-zero-tee" });
      assert.strictEqual(details.inStock, false);

      const search = byName.search_catalog.execute({ query: "All-Zero Tee" });
      const hit = search.items.find((i) => i.id === "fixture-all-zero-tee");
      assert.ok(hit, "product appears in search results");
      assert.strictEqual(
        hit.inStock,
        false,
        "search result marks all-zero stockByOption out of stock"
      );

      const res = await byName.add_to_cart.execute({
        productId: "fixture-all-zero-tee",
        variant: "M",
        qty: 1
      });
      assert.strictEqual(res.ok, false);
      assert.ok(res.error.includes("sold out"));
      assert.strictEqual(cart.calls.length, 0);
    }
  );

  await testAsync(
    "legacy stockByOption option without numeric stock and non-stockByOption products fall back to p.stock",
    async () => {
      const legacySized = {
        id: "fixture-legacy-sized",
        name: "Fixture Legacy Sized",
        category: "apparel",
        price: 25,
        stock: 3,
        stockByOption: true,
        inStock: true,
        variants: {
          name: "Size",
          options: [{ label: "L", priceDelta: 0 }]
        }
      };
      const standardProduct = {
        id: "fixture-standard-item",
        name: "Fixture Standard Item",
        category: "salves",
        price: 18,
        stock: 4,
        inStock: true,
        variants: {
          name: "Size",
          options: [{ label: "2 oz", priceDelta: 0 }]
        }
      };

      const { byName, cart } = createToolMap([legacySized, standardProduct]);

      const legacyDetails = byName.get_product_details.execute({
        productId: "fixture-legacy-sized"
      });
      assert.strictEqual(legacyDetails.inStock, true);
      assert.strictEqual(legacyDetails.variants.options[0].soldOut, false);

      const legacyAdd = await byName.add_to_cart.execute({
        productId: "fixture-legacy-sized",
        variant: "L",
        qty: 8
      });
      assert.strictEqual(legacyAdd.ok, true);
      assert.strictEqual(legacyAdd.added.qty, 3);
      assert.strictEqual(cart.calls[0].maxQty, 3);

      const stdAdd = await byName.add_to_cart.execute({
        productId: "fixture-standard-item",
        variant: "2 oz",
        qty: 9
      });
      assert.strictEqual(stdAdd.ok, true);
      assert.strictEqual(stdAdd.added.qty, 4);
      assert.strictEqual(cart.calls[1].maxQty, 4);
    }
  );

  await testAsync(
    "add_to_cart rejects gift cards, comingSoon, sold-out products, missing cart, and invalid qty values",
    async () => {
      const comingSoonProd = {
        id: "fixture-coming-soon",
        name: "Fixture Coming Soon Salve",
        category: "salves",
        price: 22,
        stock: 10,
        comingSoon: true
      };
      const soldOutProd = {
        id: "fixture-sold-out",
        name: "Fixture Sold Out Soak",
        category: "soaks",
        price: 12,
        stock: 0,
        inStock: false
      };

      const { byName, cart } = createToolMap([comingSoonProd, soldOutProd]);

      // Gift card rejection
      const gcRes = await byName.add_to_cart.execute({ productId: "yallternative-gift-card" });
      assert.strictEqual(gcRes.ok, false);
      assert.ok(gcRes.error.includes("/shop.html#gift-cards"));

      // comingSoon rejection
      const csRes = await byName.add_to_cart.execute({ productId: "fixture-coming-soon" });
      assert.strictEqual(csRes.ok, false);
      assert.ok(csRes.error.includes("coming soon"));

      // Sold-out product rejection
      const soRes = await byName.add_to_cart.execute({ productId: "fixture-sold-out" });
      assert.strictEqual(soRes.ok, false);
      assert.ok(soRes.error.includes("sold out"));

      // Missing productId
      const emptyId = await byName.add_to_cart.execute({});
      assert.strictEqual(emptyId.ok, false);

      // Invalid qty values
      for (const badQty of [0, -1, 1.5, "abc", NaN, Infinity]) {
        const res = await byName.add_to_cart.execute({
          productId: "frankincense-salve",
          variant: "2 oz",
          qty: badQty
        });
        assert.strictEqual(res.ok, false, `qty=${String(badQty)} must be rejected`);
        assert.ok(res.error.includes("positive integer"), `qty=${String(badQty)} error copy`);
      }

      // Valid qty above MAX_ADD_QTY (10) is clamped to 10
      const clampedMax = await byName.add_to_cart.execute({
        productId: "frankincense-salve",
        variant: "2 oz",
        qty: 25
      });
      assert.strictEqual(clampedMax.ok, true);
      assert.strictEqual(clampedMax.added.qty, 10);
      assert.strictEqual(cart.calls.length, 1);

      // Missing YLCart
      const { byName: noCartTools } = createToolMap([], null);
      const noCartRes = await noCartTools.add_to_cart.execute({
        productId: "frankincense-salve",
        variant: "2 oz"
      });
      assert.strictEqual(noCartRes.ok, false);
      assert.ok(noCartRes.error.includes("Cart is not available"));
    }
  );

  await testAsync(
    "serializeWrite executes concurrent add_to_cart calls in strict FIFO order and recovers after errors",
    async () => {
      const log = [];
      let callNum = 0;
      const items = [];
      const customCart = {
        items: () => items.slice(),
        add: (entry) => {
          callNum++;
          log.push(`add:${callNum}:${entry.variantLabel}`);
          if (callNum === 1) {
            throw new Error("simulated transient cart error");
          }
          items.push(entry);
        }
      };

      const { byName } = createToolMap([], customCart);

      const p1 = byName.add_to_cart
        .execute({ productId: "frankincense-salve", variant: "2 oz", qty: 1 })
        .then(
          () => {
            log.push("p1:resolved");
            return { ok: true };
          },
          (err) => {
            log.push("p1:rejected");
            return { rejected: err.message };
          }
        );

      const p2 = byName.add_to_cart
        .execute({ productId: "frankincense-salve", variant: "1 oz", qty: 1 })
        .then((res) => {
          log.push("p2:resolved");
          return res;
        });

      const p3 = byName.add_to_cart
        .execute({ productId: "frankincense-salve", variant: "2 oz", qty: 2 })
        .then((res) => {
          log.push("p3:resolved");
          return res;
        });

      const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
      assert.strictEqual(r1.rejected, "simulated transient cart error");
      assert.strictEqual(r2.ok, true, "second queued write succeeds after first throws");
      assert.strictEqual(r3.ok, true, "third queued write succeeds in order");
      assert.strictEqual(r2.cart.itemCount, 1);
      assert.strictEqual(r3.cart.itemCount, 3);
      assert.deepStrictEqual(log, [
        "add:1:2 oz",
        "p1:rejected",
        "add:2:1 oz",
        "p2:resolved",
        "add:3:2 oz",
        "p3:resolved"
      ]);
    }
  );

  test("fallbackMedicalRoute runs when YL_SEARCH is absent for pure medical, mixed, and non-medical queries", () => {
    const { byName, win } = createToolMap([]);
    assert.strictEqual(win.YL_SEARCH, undefined, "YL_SEARCH is absent");
    assert.ok(
      Array.isArray(win.YL_SEARCH_INDEX.medicalQueryTerms) &&
        win.YL_SEARCH_INDEX.medicalQueryTerms.length > 0,
      "fixture search index includes medicalQueryTerms"
    );

    // Pure medical query -> empty items + compliance disclaimer
    const pureMed = byName.search_catalog.execute({ query: "eczema" });
    assert.deepStrictEqual(pureMed.items, []);
    assert.ok(
      pureMed.notice && pureMed.notice.includes("not medicines"),
      "pure medical query emits compliance notice"
    );

    // Mixed medical + product query -> strips medical term, returns matching product + disclaimer
    const mixedMed = byName.search_catalog.execute({ query: "eczema frankincense" });
    assert.ok(
      mixedMed.items.some((i) => i.id === "frankincense-salve"),
      "stripped query still finds frankincense-salve"
    );
    assert.ok(
      mixedMed.notice && mixedMed.notice.includes("not medicines"),
      "mixed medical query emits compliance notice"
    );

    // Non-medical fallback query -> returns matching catalog products without medical notice
    const nonMed = byName.search_catalog.execute({ query: "frankincense", category: "salves" });
    assert.ok(nonMed.items.some((i) => i.id === "frankincense-salve"));
    assert.strictEqual(nonMed.notice, undefined);
  });

  test("direct unregisterWebMcpTools aborts active AbortController and is idempotent", () => {
    const registered = [];
    const mockMc = {
      registerTool: (tool, opts) => {
        registered.push({ name: tool.name, signal: opts && opts.signal });
      }
    };
    const { win } = createToolMap([]);
    const res = webmcp.registerWebMcpTools({
      document: { modelContext: mockMc },
      navigator: {},
      window: win
    });

    assert.strictEqual(res.registered, true);
    assert.strictEqual(res.count, 5);
    assert.strictEqual(res.controller.signal.aborted, false);
    assert.ok(registered.every((r) => r.signal === res.controller.signal));

    webmcp.unregisterWebMcpTools();
    assert.strictEqual(res.controller.signal.aborted, true, "direct unregister aborts controller");

    // Second call when no controller is active is a safe no-op
    assert.doesNotThrow(() => webmcp.unregisterWebMcpTools());
  });

  await testAsync(
    "add_to_cart accounts for existing cart qty and rejects negative, NaN, or fractional stock anomalies",
    async () => {
      const capTee = {
        id: "fixture-cap-tee",
        name: "Fixture Cap Tee",
        category: "apparel",
        price: 25,
        stock: 10,
        stockByOption: true,
        inStock: true,
        variants: {
          name: "Size",
          options: [
            { label: "M", priceDelta: 0, stock: 2 },
            { label: "L", priceDelta: 0, stock: 2.9 },
            { label: "XL", priceDelta: 0, stock: NaN }
          ]
        }
      };
      const negProduct = {
        id: "fixture-neg-stock",
        name: "Fixture Negative Stock",
        category: "salves",
        price: 15,
        stock: -2,
        inStock: true
      };
      const { byName, cart } = createToolMap([capTee, negProduct]);

      // Negative product stock is treated as out of stock
      assert.strictEqual(
        byName.get_product_details.execute({ productId: "fixture-neg-stock" }).inStock,
        false
      );
      const negRes = await byName.add_to_cart.execute({ productId: "fixture-neg-stock", qty: 1 });
      assert.strictEqual(negRes.ok, false);

      // Fill size M up to stock cap (2)
      const first = await byName.add_to_cart.execute({
        productId: "fixture-cap-tee",
        variant: "M",
        qty: 2
      });
      assert.strictEqual(first.ok, true);
      assert.strictEqual(first.added.qty, 2);

      // Second add for size M is rejected cleanly instead of claiming added.qty: 2
      const second = await byName.add_to_cart.execute({
        productId: "fixture-cap-tee",
        variant: "M",
        qty: 2
      });
      assert.strictEqual(second.ok, false);
      assert.strictEqual(second.maxQty, 2);
      assert.strictEqual(cart.calls.length, 1);

      // Fractional option stock (2.9) floors to integer 2
      const frac = await byName.add_to_cart.execute({
        productId: "fixture-cap-tee",
        variant: "L",
        qty: 5
      });
      assert.strictEqual(frac.ok, true);
      assert.strictEqual(frac.added.qty, 2);
      assert.strictEqual(cart.calls[1].maxQty, 2);

      // NaN option stock falls back to finite product stock (10), never passes maxQty: null
      const nanRes = await byName.add_to_cart.execute({
        productId: "fixture-cap-tee",
        variant: "XL",
        qty: 3
      });
      assert.strictEqual(nanRes.ok, true);
      assert.strictEqual(cart.calls[2].maxQty, 10);
    }
  );

  console.log(`\nwebmcp-edge-cases.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
