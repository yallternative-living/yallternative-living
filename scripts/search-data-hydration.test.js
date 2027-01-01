#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Unit tests for the Batch 25 runtime hydration IIFE in
 * scripts/fixtures/catalog/search-data.js.
 *
 * Executes the fixture IIFE in isolated VM contexts to verify:
 * 1. Absent-global safety (empty products & events, intact static sections)
 * 2. productOverlays merging (autoKeywords, keywords override/fallback,
 *    categoryLabel precedence, ingredientsLabel override/default)
 * 3. bundleOverlays merging (bundle-<id> prefix, overlay pricing, image
 *    fallback chain, category/tags/keywords/url)
 * 4. isUpcoming event classification and event field fallbacks
 * 5. Full hydration against scripts/fixtures/catalog/products.json & events.json
 *
 * Run: node scripts/search-data-hydration.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const FIXTURE_DIR = path.join(ROOT, "scripts", "fixtures", "catalog");
const SEARCH_FIXTURE_PATH = path.join(FIXTURE_DIR, "search-data.js");
const SEARCH_FIXTURE_SRC = fs.readFileSync(SEARCH_FIXTURE_PATH, "utf8");
const FIXTURE_PRODUCTS = JSON.parse(
  fs.readFileSync(path.join(FIXTURE_DIR, "products.json"), "utf8")
);
const FIXTURE_EVENTS = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "events.json"), "utf8"));

/**
 * Evaluate the search-data.js fixture in a fresh VM sandbox with optional
 * window.YL_PRODUCTS and window.YL_EVENTS globals.
 * @param {!Object=} windowGlobals
 * @return {!Object}
 */
function hydrateInSandbox(windowGlobals = {}) {
  const sandboxWindow = Object.assign({}, windowGlobals);
  const context = vm.createContext({ window: sandboxWindow });
  vm.runInContext(SEARCH_FIXTURE_SRC, context, { filename: "search-data.js" });
  return structuredClone(sandboxWindow.YL_SEARCH_INDEX);
}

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

console.log("=== Search Data Fixture Hydration Unit Tests ===");

test("returns empty products and events when window globals are absent", () => {
  const idx = hydrateInSandbox({});
  assert.ok(idx && typeof idx === "object", "YL_SEARCH_INDEX must be an object");
  assert.deepStrictEqual(idx.products, [], "products must be [] without window.YL_PRODUCTS");
  assert.deepStrictEqual(idx.events, [], "events must be [] without window.YL_EVENTS");
  assert.strictEqual(typeof idx.version, "string", "version must remain populated");
  assert.ok(Array.isArray(idx.journal) && idx.journal.length > 0, "journal stays populated");
  assert.ok(Array.isArray(idx.faq) && idx.faq.length > 0, "faq stays populated");
  assert.ok(idx.synonyms && typeof idx.synonyms === "object", "synonyms stay populated");
  assert.ok(
    idx.autoSynonyms && typeof idx.autoSynonyms === "object",
    "autoSynonyms stay populated"
  );
  assert.ok(
    Array.isArray(idx.medicalQueryTerms) && idx.medicalQueryTerms.length > 0,
    "medicalQueryTerms stay populated"
  );
});

test("handles malformed non-array YL_PRODUCTS and YL_EVENTS fields safely", () => {
  const idx = hydrateInSandbox({
    YL_PRODUCTS: { products: null, bundles: "invalid", categories: null },
    YL_EVENTS: { upcoming: null, past: {} }
  });
  assert.deepStrictEqual(idx.products, []);
  assert.deepStrictEqual(idx.events, []);
});

test("merges productOverlays (autoKeywords, ingredientsLabel) and applies label fallbacks", () => {
  const idx = hydrateInSandbox({
    YL_PRODUCTS: {
      categories: [
        { id: "salves", label: "Herbal Salves" },
        { id: "apparel", label: "Apparel" }
      ],
      products: [
        {
          id: "tank-top",
          name: "Tank Top",
          category: "apparel",
          price: 30,
          image: "assets/img/tank-top.jpg",
          keywords: ["tank", "shirt"],
          ingredients: []
        },
        {
          id: "frankincense-salve",
          name: "Frankincense Salve",
          category: "salves",
          price: 20,
          image: "assets/img/frankincense-salve.jpg",
          description: "Fallback description text",
          stock: 0,
          ingredients: ["Beeswax"]
        },
        {
          id: "custom-uncataloged-category",
          name: "Custom Category Item",
          category: "custom-cat",
          price: 15,
          image: "assets/img/custom.jpg",
          keywords: ["custom-kw"]
        },
        {
          id: "custom-no-category",
          name: "No Category Item",
          category: "",
          price: 12,
          image: "assets/img/none.jpg"
        }
      ],
      bundles: []
    }
  });

  assert.strictEqual(idx.products.length, 4);

  // tank-top has productOverlays.tank-top.ingredientsLabel = "Materials" and autoKeywords
  const tank = idx.products.find((p) => p.id === "tank-top");
  assert.strictEqual(
    tank.categoryLabel,
    "Apparel",
    "categoryLabel resolves from catalog.categories"
  );
  assert.strictEqual(
    tank.ingredientsLabel,
    "Materials",
    "ingredientsLabel resolves from productOverlays override"
  );
  assert.ok(
    Array.isArray(tank.autoKeywords) && tank.autoKeywords.length > 0,
    "autoKeywords hydrated from productOverlays"
  );
  const fixtureTank = FIXTURE_PRODUCTS.products.find((p) => p.id === "tank-top");
  assert.deepStrictEqual(
    tank.keywords,
    fixtureTank.keywords,
    "keywords hydrated from productOverlays override take precedence over raw p.keywords"
  );
  assert.strictEqual(tank.inStock, true);
  assert.strictEqual(tank.url, "products/tank-top.html");

  // frankincense-salve has autoKeywords overlay but no ingredientsLabel override -> defaults to "Ingredients"
  const salve = idx.products.find((p) => p.id === "frankincense-salve");
  assert.strictEqual(salve.categoryLabel, "Herbal Salves");
  assert.strictEqual(
    salve.ingredientsLabel,
    "Ingredients",
    "ingredientsLabel falls back to 'Ingredients' when overlay omits it"
  );
  assert.ok(
    Array.isArray(salve.autoKeywords) && salve.autoKeywords.includes("arnica"),
    "frankincense-salve receives productOverlays.autoKeywords"
  );
  assert.strictEqual(salve.blurb, "Fallback description text", "blurb falls back to description");
  assert.strictEqual(salve.inStock, false, "stock === 0 marks inStock false");

  // Uncataloged category falls back to raw p.category
  const customCat = idx.products.find((p) => p.id === "custom-uncataloged-category");
  assert.strictEqual(
    customCat.categoryLabel,
    "custom-cat",
    "categoryLabel falls back to raw p.category when not in catalog.categories"
  );
  assert.strictEqual(customCat.ingredientsLabel, "Ingredients");
  assert.deepStrictEqual(customCat.keywords, ["custom-kw"]);
  assert.deepStrictEqual(customCat.autoKeywords, []);

  // Missing category falls back to "Apothecary"
  const noCat = idx.products.find((p) => p.id === "custom-no-category");
  assert.strictEqual(
    noCat.categoryLabel,
    "Apothecary",
    "categoryLabel falls back to 'Apothecary' when category is empty"
  );
});

test("merges bundleOverlays and applies image and pricing fallbacks", () => {
  const firstFixtureBundle = FIXTURE_PRODUCTS.bundles[0];
  assert.ok(firstFixtureBundle && firstFixtureBundle.id, "Fixture must have at least one bundle");

  const idx = hydrateInSandbox({
    YL_PRODUCTS: {
      categories: [],
      products: [
        {
          id: "sample-prod",
          name: "Sample Prod",
          category: "salves",
          price: 20,
          image: "assets/img/sample-prod.jpg"
        }
      ],
      bundles: [
        {
          id: firstFixtureBundle.id,
          name: firstFixtureBundle.name,
          price: firstFixtureBundle.price,
          productIds: ["sample-prod"],
          featured: true
        },
        {
          id: "synthetic-unlisted-bundle",
          name: "Synthetic Bundle",
          price: 42,
          productIds: ["sample-prod"],
          blurb: "Custom bundle blurb"
        },
        {
          id: "synthetic-orphan-bundle",
          name: "Orphan Bundle",
          productIds: ["does-not-exist"]
        }
      ]
    }
  });

  // 1 product + 3 bundles = 4
  assert.strictEqual(idx.products.length, 4);

  const overlaid = idx.products.find((p) => p.id === `bundle-${firstFixtureBundle.id}`);
  assert.ok(overlaid, "Known bundle must be hydrated with bundle- prefix");
  assert.strictEqual(overlaid.category, "gift-sets");
  assert.strictEqual(overlaid.categoryLabel, "Gift Sets & Bundles");
  assert.strictEqual(overlaid.price, firstFixtureBundle.price, "Bundle retains catalog price");
  assert.ok(overlaid.originalPrice > overlaid.price, "Overlay supplies originalPrice > price");
  assert.strictEqual(
    overlaid.image,
    "assets/img/sample-prod.jpg",
    "Bundle without own image falls back to first product image"
  );
  assert.strictEqual(overlaid.url, `shop.html#bundle-${firstFixtureBundle.id}`);
  assert.strictEqual(overlaid.featured, true);
  assert.ok(overlaid.tags.includes("bundle"));
  assert.ok(overlaid.keywords.includes("gift set"));

  const unlisted = idx.products.find((p) => p.id === "bundle-synthetic-unlisted-bundle");
  assert.strictEqual(unlisted.price, 42, "Falls back to b.price when no bundle overlay exists");
  assert.strictEqual(unlisted.originalPrice, 0, "Falls back to 0 when no originalPrice overlay");
  assert.strictEqual(unlisted.blurb, "Custom bundle blurb");

  const orphan = idx.products.find((p) => p.id === "bundle-synthetic-orphan-bundle");
  assert.strictEqual(
    orphan.image,
    "assets/img/gift-card.png",
    "Bundle without own image or resolvable first product falls back to gift-card.png"
  );
  assert.strictEqual(orphan.price, 0);
  assert.strictEqual(
    orphan.blurb,
    "Curated botanical bundle with special multi-item savings.",
    "Bundle without description/blurb uses default copy"
  );
});

test("classifies upcoming versus past events via isUpcoming and applies event fallbacks", () => {
  const idx = hydrateInSandbox({
    YL_EVENTS: {
      upcoming: [
        {
          id: "future-market",
          name: "Future Night Market",
          date: "2030-10-31",
          location: "Landrum, SC",
          note: "Bring a lantern."
        }
      ],
      past: [
        {
          id: "past-market",
          name: "Past Spring Market",
          date: "2025-04-12",
          dateLabel: "April 12, 2025",
          type: "Pop-Up",
          location: "Greenville, SC",
          zip: "29601",
          note: "Great turnout."
        }
      ]
    }
  });

  assert.strictEqual(idx.events.length, 2);

  const up = idx.events.find((e) => e.id === "future-market");
  assert.strictEqual(up.isUpcoming, true, "Upcoming event must have isUpcoming === true");
  assert.strictEqual(up.title, "Future Night Market");
  assert.strictEqual(up.dateLabel, "2030-10-31", "dateLabel falls back to date");
  assert.strictEqual(up.type, "Market", "type falls back to 'Market'");
  assert.strictEqual(up.description, "Bring a lantern.");
  assert.strictEqual(up.url, "events.html#future-market");

  const past = idx.events.find((e) => e.id === "past-market");
  assert.strictEqual(past.isUpcoming, false, "Past event must have isUpcoming === false");
  assert.strictEqual(past.dateLabel, "April 12, 2025");
  assert.strictEqual(past.type, "Pop-Up");
  assert.strictEqual(past.zip, "29601");
  assert.strictEqual(past.url, "events.html#past-market");
});

test("hydrates full fixture catalog and events into complete search index", () => {
  const idx = hydrateInSandbox({
    YL_PRODUCTS: structuredClone(FIXTURE_PRODUCTS),
    YL_EVENTS: structuredClone(FIXTURE_EVENTS)
  });

  const expectedProductCount =
    FIXTURE_PRODUCTS.products.length + (FIXTURE_PRODUCTS.bundles || []).length;
  const expectedEventCount =
    (FIXTURE_EVENTS.upcoming || []).length + (FIXTURE_EVENTS.past || []).length;

  assert.strictEqual(idx.products.length, expectedProductCount);
  assert.strictEqual(idx.events.length, expectedEventCount);
  assert.strictEqual(
    idx.events.filter((e) => e.isUpcoming).length,
    FIXTURE_EVENTS.upcoming.length,
    "Exact upcoming count matches fixture upcoming events"
  );
  assert.strictEqual(
    idx.events.filter((e) => !e.isUpcoming).length,
    FIXTURE_EVENTS.past.length,
    "Exact past count matches fixture past events"
  );
});

console.log(`\nsearch-data-hydration.test.js: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
