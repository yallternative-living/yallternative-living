/**
 * @fileoverview Parity unit test for the shared merchant-feed variant mapper
 * (`workers/state/merchant-variants.js`) across the live Cloudflare Worker feed
 * (`workers/routes/live-feeds.js`) and the static feed builder
 * (`scripts/build-site-data.js`).
 *
 * Run: node scripts/merchant-feed-parity.test.js
 */
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SITE_ORIGIN = "https://yallternativeliving.com";

const sharedMapper = require("../workers/state/merchant-variants.js");
const buildScript = require("./build-site-data.js");

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error("  ✗ FAIL:", msg);
  }
}

function eq(actual, expected, msg) {
  if (actual === expected) {
    passed++;
  } else {
    failed++;
    console.error(
      `  ✗ FAIL: ${msg}\n    expected: ${JSON.stringify(expected)}\n    actual:   ${JSON.stringify(actual)}`
    );
  }
}

function decodeXml(value) {
  return String(value || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .trim();
}

function extractTag(block, tag) {
  const m = block.match(new RegExp(`<g:${tag}>([\\s\\S]*?)</g:${tag}>`));
  return m ? decodeXml(m[1]) : "";
}

function extractProductDetails(block) {
  const details = [];
  const re = /<g:product_detail>([\s\S]*?)<\/g:product_detail>/g;
  let m;
  while ((m = re.exec(block)) !== null) {
    details.push({
      section: extractTag(m[1], "section_name"),
      name: extractTag(m[1], "attribute_name"),
      value: extractTag(m[1], "attribute_value")
    });
  }
  return details;
}

function parseFeedItems(xml) {
  const blocks = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
  return blocks.map((block) => ({
    id: extractTag(block, "id"),
    itemGroupId: extractTag(block, "item_group_id"),
    title: extractTag(block, "title"),
    availability: extractTag(block, "availability"),
    size: extractTag(block, "size"),
    color: extractTag(block, "color"),
    material: extractTag(block, "material"),
    pattern: extractTag(block, "pattern"),
    ageGroup: extractTag(block, "age_group"),
    gender: extractTag(block, "gender"),
    productDetails: extractProductDetails(block)
  }));
}

function categoryLabelMap(categories) {
  const map = {};
  for (const c of Array.isArray(categories) ? categories : []) {
    if (c && c.id) map[c.id] = c.label || c.id;
  }
  return map;
}

function assertNoVariantCollisions(items, feedLabel) {
  const groups = new Map();
  const collisions = [];
  const emptyAttrs = [];

  for (const item of items) {
    assert(
      item.id.length > 0 && item.id.length <= 50,
      `${feedLabel} <g:id> "${item.id}" is between 1 and 50 chars (got ${item.id.length})`
    );
    assert(
      !item.id.endsWith("-"),
      `${feedLabel} <g:id> "${item.id}" does not end with a trailing hyphen`
    );

    if (!item.itemGroupId) continue;
    const tuple = [item.size, item.color, item.pattern, item.material, item.ageGroup, item.gender];
    if (tuple.every((v) => !v)) {
      emptyAttrs.push(`${item.itemGroupId}/${item.id}`);
    }
    const key = tuple.map((v) => v.toLowerCase()).join("|");
    if (!groups.has(item.itemGroupId)) groups.set(item.itemGroupId, new Map());
    const seen = groups.get(item.itemGroupId);
    if (seen.has(key)) {
      collisions.push(`${item.itemGroupId}: ${seen.get(key)} vs ${item.id} (${key})`);
    } else {
      seen.set(key, item.id);
    }
  }

  eq(
    emptyAttrs.length,
    0,
    `${feedLabel} has 0 variant-group items missing all variant attributes (${emptyAttrs.join(", ")})`
  );
  eq(
    collisions.length,
    0,
    `${feedLabel} has 0 colliding variant attribute tuples (${collisions.join("; ")})`
  );
  return groups;
}

function assertFeedParity(liveItems, staticItems, label) {
  eq(
    liveItems.length,
    staticItems.length,
    `${label}: live (${liveItems.length}) and static (${staticItems.length}) emit same item count`
  );
  const liveById = new Map(liveItems.map((it) => [it.id, it]));
  const staticById = new Map(staticItems.map((it) => [it.id, it]));
  eq(liveById.size, liveItems.length, `${label}: live feed <g:id> values are all unique`);
  eq(staticById.size, staticItems.length, `${label}: static feed <g:id> values are all unique`);

  for (const [id, staticItem] of staticById.entries()) {
    const liveItem = liveById.get(id);
    assert(Boolean(liveItem), `${label}: live feed contains <g:id> "${id}"`);
    if (!liveItem) continue;
    eq(liveItem.itemGroupId, staticItem.itemGroupId, `${label} [${id}]: item_group_id parity`);
    eq(liveItem.size, staticItem.size, `${label} [${id}]: g:size parity`);
    eq(liveItem.color, staticItem.color, `${label} [${id}]: g:color parity`);
    eq(liveItem.material, staticItem.material, `${label} [${id}]: g:material parity`);
    eq(liveItem.pattern, staticItem.pattern, `${label} [${id}]: g:pattern parity`);
    eq(liveItem.ageGroup, staticItem.ageGroup, `${label} [${id}]: g:age_group parity`);
    eq(liveItem.gender, staticItem.gender, `${label} [${id}]: g:gender parity`);
    eq(
      JSON.stringify(liveItem.productDetails),
      JSON.stringify(staticItem.productDetails),
      `${label} [${id}]: g:product_detail parity`
    );
  }
}

(async function main() {
  const { buildMerchantFeedXml } = await import("../workers/routes/live-feeds.js");

  console.log("1. Shared module exports & wiring");
  eq(
    buildScript.VARIANT_DIMENSION_REGISTRY,
    sharedMapper.VARIANT_DIMENSION_REGISTRY,
    "build-site-data.js re-exports the exact VARIANT_DIMENSION_REGISTRY from workers/state/merchant-variants.js"
  );
  eq(
    buildScript.resolveVariantDimension,
    sharedMapper.resolveVariantDimension,
    "build-site-data.js re-exports resolveVariantDimension from shared module"
  );
  eq(
    buildScript.resolveVariantOptionAttrs,
    sharedMapper.resolveVariantOptionAttrs,
    "build-site-data.js re-exports resolveVariantOptionAttrs from shared module"
  );
  eq(
    buildScript.variantFeedId,
    sharedMapper.variantFeedId,
    "build-site-data.js re-exports variantFeedId from shared module"
  );
  eq(sharedMapper.VARIANT_ATTR_MAX_LEN.material, 200, "material max length is 200");
  eq(sharedMapper.VARIANT_ATTR_MAX_LEN.pattern, 100, "pattern max length is 100");
  eq(
    sharedMapper.VARIANT_OVERRIDE_KEYS.join(","),
    "size,color,material,pattern",
    "VARIANT_OVERRIDE_KEYS lists size, color, material, pattern"
  );
  eq(
    sharedMapper.truncateFeedAttr("  hello world  ", 5),
    "hello",
    "truncateFeedAttr trims and slices to maxLen"
  );
  eq(
    sharedMapper.variantFeedId("protection-keychain", "Black Lava Salt & Myrrh (Protect + Guard)"),
    "protection-keychain-black-lava-salt-myrrh-protect",
    "variantFeedId trims trailing hyphen after 50-char slice"
  );

  console.log("2. Live vs static parity on compiled catalog (assets/data/products.json)");
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
  const liveXml = buildMerchantFeedXml(catalog, null, SITE_ORIGIN);
  const staticXml = buildScript.generateMerchantFeed(
    catalog.products,
    categoryLabelMap(catalog.categories),
    SITE_ORIGIN,
    catalog.shop
  );

  const liveItems = parseFeedItems(liveXml);
  const staticItems = parseFeedItems(staticXml);

  const liveGroups = assertNoVariantCollisions(liveItems, "live catalog feed");
  const staticGroups = assertNoVariantCollisions(staticItems, "static catalog feed");
  eq(
    liveGroups.size,
    staticGroups.size,
    `live (${liveGroups.size}) and static (${staticGroups.size}) have same number of variant groups`
  );
  assertFeedParity(liveItems, staticItems, "live catalog");

  // Structural PDP JSON-LD variesBy parity for any live multi-variant product with pattern/material
  for (const groupId of liveGroups.keys()) {
    const items = liveItems.filter((it) => it.itemGroupId === groupId);
    const pdpPath = path.join(ROOT, "products", `${groupId}.html`);
    assert(fs.existsSync(pdpPath), `products/${groupId}.html exists for live variant group`);
    const pdpHtml = fs.readFileSync(pdpPath, "utf8");
    if (items.length > 0 && items.every((it) => it.pattern && it.pattern.length > 0)) {
      assert(
        pdpHtml.includes('"https://schema.org/pattern"'),
        `products/${groupId}.html preserves https://schema.org/pattern variesBy`
      );
    }
    if (items.length > 0 && items.every((it) => it.material && it.material.length > 0)) {
      assert(
        pdpHtml.includes('"https://schema.org/material"'),
        `products/${groupId}.html preserves https://schema.org/material variesBy`
      );
    }
  }

  console.log("2b. Fixed-catalog fixture parity (scripts/fixtures/catalog/products.json)");
  const fixtureCatalog = JSON.parse(
    fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/products.json"), "utf8")
  );
  const fixtureLiveXml = buildMerchantFeedXml(fixtureCatalog, null, SITE_ORIGIN);
  const fixtureStaticXml = buildScript.generateMerchantFeed(
    fixtureCatalog.products,
    categoryLabelMap(fixtureCatalog.categories),
    SITE_ORIGIN,
    fixtureCatalog.shop
  );
  const fixtureLiveItems = parseFeedItems(fixtureLiveXml);
  const fixtureStaticItems = parseFeedItems(fixtureStaticXml);

  assert(
    fixtureLiveItems.length >= 20,
    `fixture feed emits >= 20 items (got ${fixtureLiveItems.length})`
  );
  const fixtureLiveGroups = assertNoVariantCollisions(fixtureLiveItems, "fixture live feed");
  const fixtureStaticGroups = assertNoVariantCollisions(fixtureStaticItems, "fixture static feed");
  eq(
    fixtureLiveGroups.size,
    fixtureStaticGroups.size,
    `fixture live (${fixtureLiveGroups.size}) and static (${fixtureStaticGroups.size}) have same number of variant groups`
  );
  assert(
    fixtureLiveGroups.size >= 2,
    `fixture catalog has >= 2 variant groups (got ${fixtureLiveGroups.size})`
  );
  assertFeedParity(fixtureLiveItems, fixtureStaticItems, "fixture catalog");

  // Verify fixture shimmer-oil scent variants & PDP JSON-LD variesBy generation
  const shimmerItems = fixtureLiveItems.filter((it) => it.itemGroupId === "shimmer-oil");
  assert(
    shimmerItems.length >= 2,
    `fixture shimmer-oil emits >= 2 variant items (got ${shimmerItems.length})`
  );
  assert(
    shimmerItems.every(
      (it) =>
        it.pattern.length > 0 &&
        it.productDetails.length === 1 &&
        it.productDetails[0].section === "Variant" &&
        it.productDetails[0].name === "Scent" &&
        it.productDetails[0].value === it.pattern
    ),
    "all fixture shimmer-oil feed items emit distinct g:pattern and Scent g:product_detail"
  );

  // Verify fixture protection-keychain blend variants & clean 49-char ID
  const keychainItems = fixtureLiveItems.filter((it) => it.itemGroupId === "protection-keychain");
  assert(
    keychainItems.length >= 2,
    `fixture protection-keychain emits >= 2 variant items (got ${keychainItems.length})`
  );
  assert(
    keychainItems.every(
      (it) =>
        it.material.length > 0 &&
        it.color === "Black" &&
        it.ageGroup === "adult" &&
        it.gender === "unisex" &&
        !it.size &&
        it.productDetails.length === 1 &&
        it.productDetails[0].section === "Variant" &&
        it.productDetails[0].name === "Blend" &&
        it.productDetails[0].value === it.material
    ),
    "all fixture protection-keychain feed items emit g:material, Blend g:product_detail, and apparel tags"
  );
  assert(
    keychainItems.some((it) => it.id === "protection-keychain-black-lava-salt-myrrh-protect"),
    "fixture live feed emits protection-keychain-black-lava-salt-myrrh-protect without trailing hyphen"
  );
  assert(
    fixtureStaticItems.some((it) => it.id === "protection-keychain-black-lava-salt-myrrh-protect"),
    "fixture static feed emits protection-keychain-black-lava-salt-myrrh-protect without trailing hyphen"
  );

  console.log(
    "3. Synthetic edge-case fixtures (scent, blend, size, color, long slugs, single-option)"
  );
  const syntheticCatalog = {
    shop: { freeShippingThreshold: 40 },
    categories: [
      { id: "body", label: "Body & Skin" },
      { id: "potions", label: "Potions & Spellwork" },
      { id: "salves", label: "Salves" },
      { id: "apparel", label: "Apparel" },
      { id: "ritual", label: "Ritual" }
    ],
    products: [
      {
        id: "scent-oil",
        name: "Ritual Scent Oil",
        category: "body",
        price: 18,
        blurb: "Botanical oil.",
        image: "assets/img/shimmer-oil.jpg",
        inStock: true,
        stock: 5,
        variants: {
          name: "Scent",
          options: [
            { label: "Cedar & Clove", priceDelta: 0 },
            { label: "Sweet Orange & Smoke", priceDelta: 2, color: "Amber" }
          ]
        }
      },
      {
        id: "blend-jar",
        name: "Pocket Spell Jar",
        category: "potions",
        price: 12,
        blurb: "Sealed pocket jar.",
        image: "assets/img/protection-keychain.jpg",
        inStock: true,
        variants: {
          name: "Blend",
          options: [
            { label: "Black Salt & Mugwort", priceDelta: 0 },
            { label: "Rose Quartz & Lavender", priceDelta: 1 }
          ]
        }
      },
      {
        id: "size-salve",
        name: "Herbal Salve",
        category: "salves",
        price: 16,
        blurb: "Comes in a 2 oz tin.",
        image: "assets/img/frankincense-salve.jpg",
        inStock: true,
        variants: {
          name: "Size",
          options: [
            { label: "2 oz", priceDelta: 0 },
            { label: "1 oz", priceDelta: -4 }
          ]
        }
      },
      {
        id: "apparel-color-tee",
        name: "Southern Goth Tee",
        category: "apparel",
        price: 28,
        blurb: "Soft cotton tee.",
        image: "assets/img/unisex-tshirt.jpg",
        inStock: true,
        variants: {
          name: "Color",
          options: [
            { label: "Oxblood", priceDelta: 0, size: "L" },
            { label: "Charcoal", priceDelta: 0, size: "XL" }
          ]
        }
      },
      {
        id: "non-apparel-color-candle",
        name: "Altar Taper Candle",
        category: "ritual",
        price: 14,
        blurb: "Beeswax taper.",
        image: "assets/img/cleansing-spray.jpg",
        inStock: true,
        variants: {
          name: "Color",
          options: [
            { label: "Obsidian", priceDelta: 0 },
            { label: "Bone White", priceDelta: 0 }
          ]
        }
      },
      {
        id: "very-long-product-sku-prefix-for-boundary",
        name: "Long Slug Product",
        category: "potions",
        price: 15,
        blurb: "Tests 50-char hyphen boundary truncation.",
        image: "assets/img/protection-keychain.jpg",
        inStock: true,
        variants: {
          name: "Blend",
          options: [
            { label: "Alpha-Beta-Gamma-Delta", priceDelta: 0 },
            { label: "Omega-Theta-Sigma-Zeta", priceDelta: 0 }
          ]
        }
      },
      {
        id: "single-option-size-salve",
        name: "Single Option Salve",
        category: "salves",
        price: 15,
        blurb: "Only one size.",
        image: "assets/img/frankincense-salve.jpg",
        inStock: true,
        variants: {
          name: "Size",
          options: [{ label: "2 oz", priceDelta: 0 }]
        }
      },
      {
        id: "single-option-scent-oil",
        name: "Single Option Oil",
        category: "body",
        price: 18,
        blurb: "Only one scent.",
        image: "assets/img/shimmer-oil.jpg",
        inStock: true,
        variants: {
          name: "Scent",
          options: [{ label: "Vetiver", priceDelta: 2 }]
        }
      },
      {
        id: "non-variant-extremely-long-sku-landing-on-hyphen-boundary-here",
        name: "No Variant Long SKU",
        category: "ritual",
        price: 10,
        blurb: "Plain product.",
        image: "assets/img/cleansing-spray.jpg",
        inStock: true
      }
    ]
  };

  const synLiveItems = parseFeedItems(buildMerchantFeedXml(syntheticCatalog, null, SITE_ORIGIN));
  const synStaticItems = parseFeedItems(
    buildScript.generateMerchantFeed(
      syntheticCatalog.products,
      categoryLabelMap(syntheticCatalog.categories),
      SITE_ORIGIN,
      syntheticCatalog.shop
    )
  );

  assertNoVariantCollisions(synLiveItems, "synthetic live feed");
  assertNoVariantCollisions(synStaticItems, "synthetic static feed");
  assertFeedParity(synLiveItems, synStaticItems, "synthetic");

  // Spot-check apparel color override vs non-apparel color emission
  const oxbloodTee = synLiveItems.find((it) => it.id === "apparel-color-tee-oxblood");
  assert(
    Boolean(oxbloodTee && oxbloodTee.color === "Oxblood" && oxbloodTee.size === "L"),
    "apparel color variant emits attrs.color (Oxblood) instead of hardcoded Black"
  );
  const obsidianCandle = synLiveItems.find((it) => it.id === "non-apparel-color-candle-obsidian");
  assert(
    Boolean(obsidianCandle && obsidianCandle.color === "Obsidian" && !obsidianCandle.ageGroup),
    "non-apparel color variant emits g:color without apparel age_group/gender"
  );
  const amberOil = synLiveItems.find((it) => it.id === "scent-oil-sweet-orange-smoke");
  assert(
    Boolean(amberOil && amberOil.pattern === "Sweet Orange & Smoke" && amberOil.color === "Amber"),
    "explicit opt.color override emits g:color alongside g:pattern on non-apparel scent variant"
  );
  const singleSize = synLiveItems.find((it) => it.id === "single-option-size-salve");
  assert(
    Boolean(singleSize && !singleSize.itemGroupId && singleSize.size === "2 oz"),
    "single-option Size product omits item_group_id and emits g:size"
  );
  const singleScent = synLiveItems.find((it) => it.id === "single-option-scent-oil");
  assert(
    Boolean(singleScent && !singleScent.itemGroupId && !singleScent.pattern),
    "single-option Scent product omits item_group_id and variant pattern"
  );

  // Verify live D1 stock overlay still flips availability without altering variant attributes
  const liveMap = new Map([["scent-oil", 0]]);
  const overlaidItems = parseFeedItems(
    buildMerchantFeedXml(syntheticCatalog, liveMap, SITE_ORIGIN)
  );
  const cedarOil = overlaidItems.find((it) => it.id === "scent-oil-cedar-clove");
  assert(
    Boolean(
      cedarOil &&
      cedarOil.availability === "out_of_stock" &&
      cedarOil.pattern === "Cedar & Clove" &&
      cedarOil.productDetails.length === 1
    ),
    "live D1 stock overlay marks zero-stock variant out_of_stock while preserving mapped attributes"
  );

  console.log(`\nmerchant-feed-parity.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
