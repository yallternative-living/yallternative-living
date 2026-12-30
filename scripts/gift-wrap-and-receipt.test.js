#!/usr/bin/env node
"use strict";

/**
 * Unit tests for configurable gift wrap & price-free gift receipt flow:
 * - shop.giftWrap catalog configuration
 * - cart.js giftWrapConfig, toCheckoutPayload, and buildBuyNowPayload
 * - workers/checkout.js resolveGiftWrap, standard Stripe Checkout, and Express Checkout
 *   (server-priced gift wrap, client tampering ignored, digital-only ignored,
 *   free-shipping & free-gift thresholds unaffected by gift wrap)
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;
const failures = [];

async function it(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    failures.push(`${name}: ${err && err.message ? err.message : err}`);
    console.log(`  ✗ ${name}\n    ${err && err.message ? err.message : err}`);
  }
}

(async () => {
  const catalogConfig = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets/data/catalog-config.json"), "utf8")
  );
  const productsJson = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8")
  );
  const fixtureCatalogConfig = JSON.parse(
    fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/catalog-config.json"), "utf8")
  );
  const cartEngine = require(path.join(ROOT, "assets/js/cart.js"));
  const utils = require(path.join(ROOT, "assets/js/storefront-utils.js"));
  const workerMod = await import("../workers/checkout.js");
  const worker = workerMod.default;
  const { resolveGiftWrap } = await import("../workers/checkout-internals.js");

  console.log("\n--- Catalog config: shop.giftWrap ---");
  await it("compiles live shop.giftWrap identically into products.json and satisfies admin/config.yml types", () => {
    const gw = catalogConfig.shop && catalogConfig.shop.giftWrap;
    if (gw !== undefined) {
      assert.ok(gw && typeof gw === "object", "live shop.giftWrap, when present, is an object");
      if (gw.enabled !== undefined) {
        assert.strictEqual(typeof gw.enabled, "boolean", "giftWrap.enabled is a boolean");
      }
      if (gw.label !== undefined) {
        assert.strictEqual(typeof gw.label, "string", "giftWrap.label is a string");
      }
      if (gw.description !== undefined) {
        assert.strictEqual(typeof gw.description, "string", "giftWrap.description is a string");
      }
      if (gw.price !== undefined) {
        assert.ok(
          Number.isFinite(Number(gw.price)) && Number(gw.price) >= 0 && Number(gw.price) <= 100,
          "giftWrap.price is a finite number between 0 and 100"
        );
      }
    }
    assert.deepStrictEqual(
      productsJson.shop && productsJson.shop.giftWrap,
      gw,
      "products.json carries compiled shop.giftWrap matching catalog-config.json"
    );
  });

  await it("resolves enabled giftWrap behavior against fixed catalog-config fixture", () => {
    const fixtureGw = fixtureCatalogConfig.shop && fixtureCatalogConfig.shop.giftWrap;
    assert.ok(
      fixtureGw && typeof fixtureGw === "object",
      "fixture catalog-config.json has shop.giftWrap"
    );
    assert.strictEqual(fixtureGw.enabled, true, "fixture giftWrap.enabled is true");
    assert.strictEqual(typeof fixtureGw.label, "string");
    assert.ok(fixtureGw.label.trim().length > 0, "fixture giftWrap.label is non-empty");
    assert.strictEqual(typeof fixtureGw.description, "string");
    assert.ok(fixtureGw.description.trim().length > 0, "fixture giftWrap.description is non-empty");
    assert.ok(
      Number.isFinite(Number(fixtureGw.price)) && Number(fixtureGw.price) > 0,
      "fixture giftWrap.price > 0"
    );
    const clientCfg = utils.getGiftWrapConfig(fixtureCatalogConfig.shop);
    assert.ok(clientCfg && clientCfg.priceCents > 0, "getGiftWrapConfig resolves fixture giftWrap");
    const serverCfg = resolveGiftWrap({ shop: fixtureCatalogConfig.shop });
    assert.ok(serverCfg && serverCfg.priceCents > 0, "resolveGiftWrap resolves fixture giftWrap");
  });

  console.log("\n--- Pure helpers: getGiftWrapConfig / resolveGiftWrap ---");
  await it("parses valid giftWrap config and returns null when disabled or non-positive", () => {
    const cfg = utils.getGiftWrapConfig({
      giftWrap: {
        enabled: true,
        label: "Add gift wrapping",
        description: "Kraft paper and twine",
        price: 5
      }
    });
    assert.strictEqual(cfg.price, 5);
    assert.strictEqual(cfg.priceCents, 500);
    assert.strictEqual(cfg.label, "Add gift wrapping");
    assert.strictEqual(utils.getGiftWrapConfig({ giftWrap: { enabled: false, price: 5 } }), null);
    assert.strictEqual(utils.getGiftWrapConfig({ giftWrap: { enabled: true, price: 0 } }), null);
    assert.strictEqual(utils.getGiftWrapConfig({}), null);

    const srv = resolveGiftWrap({
      shop: {
        giftWrap: {
          enabled: true,
          label: "Add gift wrapping",
          description: "Kraft paper and twine",
          price: 5
        }
      }
    });
    assert.strictEqual(srv.priceCents, 500);
    assert.strictEqual(srv.lineName, "Gift wrapping");
    assert.strictEqual(resolveGiftWrap({ shop: { giftWrap: { enabled: false, price: 5 } } }), null);
    assert.strictEqual(resolveGiftWrap({ shop: {} }), null);
  });

  console.log("\n--- Client payload: toCheckoutPayload & buildBuyNowPayload ---");
  await it("includes hidePrices (default true) and giftWrap in toCheckoutPayload when isGiftOrder is true", () => {
    const p1 = cartEngine.toCheckoutPayload(
      [{ id: "sleep-salve", qty: 1 }],
      null,
      null,
      true,
      "",
      null,
      { giftWrap: true, hidePrices: true }
    );
    assert.strictEqual(p1.isGiftOrder, true);
    assert.strictEqual(p1.is_gift_order, true);
    assert.strictEqual(p1.hidePrices, true);
    assert.strictEqual(p1.hide_prices, true);
    assert.strictEqual(p1.giftWrap, true);
    assert.strictEqual(p1.gift_wrap, true);

    const p2 = cartEngine.toCheckoutPayload(
      [{ id: "sleep-salve", qty: 1 }],
      null,
      null,
      true,
      "Hi",
      null,
      { giftWrap: false, hidePrices: false }
    );
    assert.strictEqual(p2.hidePrices, false);
    assert.strictEqual(p2.hide_prices, false);
    assert.strictEqual(p2.giftWrap, undefined);
    assert.strictEqual(p2.gift_wrap, undefined);

    const p3 = cartEngine.toCheckoutPayload(
      [{ id: "sleep-salve", qty: 1 }],
      null,
      null,
      false,
      "Ignored",
      null,
      { giftWrap: true, hidePrices: true }
    );
    assert.strictEqual(p3.isGiftOrder, undefined);
    assert.strictEqual(p3.giftWrap, undefined);
    assert.strictEqual(p3.hidePrices, undefined);
  });

  console.log("\n--- Worker checkout: standard Stripe Checkout & Express Checkout ---");
  const testCatalog = {
    products: [
      { id: "salve-a", name: "Test Salve", price: 38, category: "salves", stock: 10 },
      { id: "salve-b", name: "Big Salve", price: 58, category: "salves", stock: 10 },
      {
        id: "yallternative-gift-card",
        name: "Digital Gift Card",
        price: 25,
        category: "gift-cards",
        variants: { name: "Amount", options: [{ label: "Preset $25", priceDelta: 0 }] }
      }
    ],
    bundles: [],
    shop: {
      freeShippingThreshold: 40,
      freeGift: { threshold: 60, name: "Free Handcrafted Pocket Salve" },
      giftWrap: {
        enabled: true,
        label: "Add gift wrapping",
        description: "Hand-wrapped in kraft paper, twine, and dried botanical sprig.",
        price: 5
      }
    }
  };

  function makeEnv() {
    return {
      SITE_ORIGIN: "https://yallternativeliving.com",
      STRIPE_SECRET_KEY: "sk_test_giftwrap_123",
      STRIPE_TAX_ENABLED: "false",
      fetchImpl: async () => ({ ok: false, status: 404 })
    };
  }

  async function withMockedFetch(fn) {
    const realFetch = global.fetch;
    const calls = [];
    global.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith("/assets/data/products.json")) {
        return { ok: true, status: 200, json: async () => testCatalog };
      }
      if (u.endsWith("/assets/data/events.json")) {
        return { ok: true, status: 200, json: async () => ({ upcoming: [] }) };
      }
      if (u.includes("api.stripe.com/v1/checkout/sessions")) {
        const params = new URLSearchParams(String(init.body || ""));
        calls.push({ kind: "session", params });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: "cs_test_giftwrap123",
            url: "https://checkout.stripe.com/c/pay/cs_test_giftwrap123"
          })
        };
      }
      if (u.includes("api.stripe.com/v1/payment_intents")) {
        const params = new URLSearchParams(String(init.body || ""));
        calls.push({ kind: "pi", params });
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: "pi_test_giftwrap123", client_secret: "pi_test_secret_123" })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    try {
      return await fn(calls);
    } finally {
      global.fetch = realFetch;
    }
  }

  await it("Standard Checkout appends server-priced gift wrap, ignores client price tampering, and keeps gift wrap out of free-shipping threshold", async () => {
    await withMockedFetch(async (calls) => {
      // $38 physical item + $5 gift wrap = $43 total, but merchandise subtotal is $38 (< $40 free shipping)!
      const req = new Request("https://yallternativeliving.com/api/checkout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://yallternativeliving.com"
        },
        body: JSON.stringify({
          items: [{ id: "salve-a", qty: 1 }],
          is_gift_order: true,
          gift_wrap: true,
          gift_wrap_price: 0.01,
          hide_prices: true,
          gift_message: ""
        })
      });
      const res = await worker.fetch(req, makeEnv(), { waitUntil: () => {} });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(calls.length, 1);
      const p = calls[0].params;
      assert.strictEqual(p.get("metadata[is_gift_order]"), "true");
      assert.strictEqual(p.get("metadata[gift_wrap]"), "true");
      assert.strictEqual(p.get("metadata[hide_prices]"), "true");
      assert.strictEqual(p.get("line_items[1][price_data][product_data][name]"), "Gift wrapping");
      assert.strictEqual(p.get("line_items[1][price_data][unit_amount]"), "500");
      assert.strictEqual(p.get("line_items[1][quantity]"), "1");
      // Free shipping threshold is $40; merchandise is $38, so shipping must still be $10 (1000 cents)!
      assert.strictEqual(
        p.get("shipping_options[0][shipping_rate_data][fixed_amount][amount]"),
        "1000",
        "gift wrap does not unlock free shipping"
      );
    });
  });

  await it("Standard Checkout keeps gift wrap excluded from the $60 free-gift threshold", async () => {
    await withMockedFetch(async (calls) => {
      // $58 physical item + $5 gift wrap = $63 total, but merchandise subtotal is $58 (< $60 free gift)!
      const req = new Request("https://yallternativeliving.com/api/checkout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://yallternativeliving.com"
        },
        body: JSON.stringify({
          items: [{ id: "salve-b", qty: 1 }],
          is_gift_order: true,
          gift_wrap: true,
          hide_prices: true
        })
      });
      const res = await worker.fetch(req, makeEnv(), { waitUntil: () => {} });
      assert.strictEqual(res.status, 200);
      const p = calls[0].params;
      assert.strictEqual(p.get("metadata[free_gift]"), null, "gift wrap does not unlock free gift");
      assert.strictEqual(p.get("line_items[1][price_data][product_data][name]"), "Gift wrapping");
      assert.strictEqual(p.get("line_items[1][price_data][unit_amount]"), "500");
    });
  });

  await it("Standard Checkout ignores gift wrap on digital-only carts", async () => {
    await withMockedFetch(async (calls) => {
      const req = new Request("https://yallternativeliving.com/api/checkout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://yallternativeliving.com"
        },
        body: JSON.stringify({
          items: [
            {
              id: "yallternative-gift-card",
              qty: 1,
              variant: "Preset $25",
              giftRecipientEmail: "friend@example.com"
            }
          ],
          is_gift_order: true,
          gift_wrap: true
        })
      });
      const res = await worker.fetch(req, makeEnv(), { waitUntil: () => {} });
      assert.strictEqual(res.status, 200);
      const p = calls[0].params;
      assert.strictEqual(p.get("metadata[is_gift_order]"), null);
      assert.strictEqual(p.get("metadata[gift_wrap]"), null);
      assert.strictEqual(p.get("line_items[1][price_data][product_data][name]"), null);
    });
  });

  await it("Express Checkout (quote & create) adds server-priced gift wrap, preserves metadata, and excludes gift wrap from reward thresholds", async () => {
    await withMockedFetch(async (calls) => {
      const baseBody = {
        items: [{ id: "salve-a", qty: 1 }],
        is_gift_order: true,
        gift_wrap: true,
        gift_wrap_price: 1,
        hide_prices: true,
        gift_message: "",
        shippingAddress: {
          country: "US",
          state: "SC",
          postal_code: "29356",
          city: "Landrum",
          line1: "10 Main St"
        }
      };

      const quoteReq = new Request("https://yallternativeliving.com/api/express-checkout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://yallternativeliving.com"
        },
        body: JSON.stringify({ ...baseBody, action: "quote" })
      });
      const quoteRes = await worker.fetch(quoteReq, makeEnv(), { waitUntil: () => {} });
      assert.strictEqual(quoteRes.status, 200);
      const quote = await quoteRes.json();
      // $38 salve + $5 gift wrap = $43 subtotalCents; $10 shipping (since physical merchandise is $38 < $40) => $53 total
      assert.strictEqual(quote.subtotalCents, 4300);
      assert.strictEqual(quote.shippingCents, 1000);
      assert.strictEqual(quote.amountCents, 5300);
      assert.ok(
        quote.lineItems.some((li) => li.name === "Gift wrapping" && li.amount === 500),
        "quote displayLineItems includes server-priced Gift wrapping"
      );

      const createReq = new Request("https://yallternativeliving.com/api/express-checkout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://yallternativeliving.com"
        },
        body: JSON.stringify({ ...baseBody, action: "create" })
      });
      const createRes = await worker.fetch(createReq, makeEnv(), { waitUntil: () => {} });
      assert.strictEqual(createRes.status, 200);
      assert.strictEqual(calls.length, 1);
      const p = calls[0].params;
      assert.strictEqual(p.get("amount"), "5300");
      assert.strictEqual(p.get("metadata[is_gift_order]"), "true");
      assert.strictEqual(p.get("metadata[gift_wrap]"), "true");
      assert.strictEqual(p.get("metadata[hide_prices]"), "true");
    });
  });

  await it("Standard Checkout omits $0 free gift line item and records declined metadata on opt-out", async () => {
    const prevFreeGift = testCatalog.shop.freeGift;
    const prevProducts = testCatalog.products.slice();
    testCatalog.products.push(
      {
        id: "frankincense-salve",
        name: "Y'all Heal Now Miracle Frankincense Salve",
        price: 20,
        category: "salves",
        stock: 10,
        ingredients: ["Beeswax", "Almond Oil"],
        ingredientsNote: "Contains almond oil (tree nut)."
      },
      {
        id: "sleep-salve",
        name: "Hush Y'all Magnesium Arnica Sleep Salve",
        price: 20,
        category: "salves",
        stock: 10,
        ingredients: ["Shea Butter", "Sweet Almond Oil", "Beeswax"]
      }
    );
    testCatalog.shop.freeGift = {
      threshold: 60,
      name: "Free Handcrafted Pocket Salve",
      options: ["frankincense-salve", "sleep-salve"]
    };
    try {
      await withMockedFetch(async (calls) => {
        const req = new Request("https://yallternativeliving.com/api/checkout", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://yallternativeliving.com"
          },
          body: JSON.stringify({
            items: [{ id: "salve-b", qty: 2 }],
            free_gift_opt_out: true
          })
        });
        const res = await worker.fetch(req, makeEnv(), { waitUntil: () => {} });
        assert.strictEqual(res.status, 200);
        const p = calls[0].params;
        assert.strictEqual(p.get("metadata[free_gift]"), "declined");
        assert.strictEqual(p.get("metadata[free_gift_id]"), null);
        assert.strictEqual(p.get("line_items[1][price_data][product_data][name]"), null);
      });

      await withMockedFetch(async (calls) => {
        const req = new Request("https://yallternativeliving.com/api/checkout", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://yallternativeliving.com"
          },
          body: JSON.stringify({
            items: [{ id: "salve-b", qty: 2 }],
            freeGiftId: "sleep-salve"
          })
        });
        const res = await worker.fetch(req, makeEnv(), { waitUntil: () => {} });
        assert.strictEqual(res.status, 200);
        const p = calls[0].params;
        assert.strictEqual(p.get("metadata[free_gift]"), "true");
        assert.strictEqual(p.get("metadata[free_gift_id]"), "sleep-salve");
        assert.strictEqual(
          p.get("line_items[1][price_data][product_data][name]"),
          "Free Handcrafted Pocket Salve — Hush Y'all Magnesium Arnica Sleep Salve (gift)"
        );
        assert.ok(
          String(p.get("line_items[1][price_data][product_data][description]") || "").includes(
            "Sweet Almond Oil"
          ),
          "Stripe line item description includes selected salve ingredients"
        );
        assert.strictEqual(p.get("line_items[1][price_data][unit_amount]"), "0");
      });

      await withMockedFetch(async (calls) => {
        const req = new Request("https://yallternativeliving.com/api/checkout", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://yallternativeliving.com"
          },
          body: JSON.stringify({
            items: [{ id: "salve-b", qty: 2 }],
            freeGiftId: "unknown-salve-id"
          })
        });
        const res = await worker.fetch(req, makeEnv(), { waitUntil: () => {} });
        assert.strictEqual(res.status, 200, "unknown freeGiftId does not reject checkout");
        const p = calls[0].params;
        assert.strictEqual(p.get("metadata[free_gift]"), "true");
        assert.strictEqual(
          p.get("metadata[free_gift_id]"),
          "frankincense-salve",
          "unknown freeGiftId falls back to default configured salve"
        );
        assert.ok(
          String(p.get("line_items[1][price_data][product_data][description]") || "").includes(
            "Contains almond oil (tree nut)."
          ),
          "fallback salve description includes ingredientsNote"
        );
      });

      // Sold-out requested formula falls back to next in-stock configured option
      const sleepItem = testCatalog.products.find((p) => p.id === "sleep-salve");
      sleepItem.stock = 0;
      await withMockedFetch(async (calls) => {
        const req = new Request("https://yallternativeliving.com/api/checkout", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://yallternativeliving.com"
          },
          body: JSON.stringify({
            items: [{ id: "salve-b", qty: 2 }],
            freeGiftId: "sleep-salve"
          })
        });
        const res = await worker.fetch(req, makeEnv(), { waitUntil: () => {} });
        assert.strictEqual(res.status, 200);
        const p = calls[0].params;
        assert.strictEqual(
          p.get("metadata[free_gift_id]"),
          "frankincense-salve",
          "sold-out requested freeGiftId falls back to next in-stock salve"
        );
      });
    } finally {
      testCatalog.shop.freeGift = prevFreeGift;
      testCatalog.products = prevProducts;
    }
  });

  console.log(`\ngift-wrap-and-receipt.test.js: ${passed} passed, ${failed} failed`);
  if (failed) {
    console.log("FAILED:\n  " + failures.join("\n  "));
    process.exit(1);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
