/**
 * @fileoverview Unit tests for inline PDP bundle cards, savings jump link,
 * Pick & Mix custom-box callout, and #set-/#bundle- deep-link handling.
 * Run: node scripts/pdp-bundles.test.js
 */

"use strict";

const fs = require("fs");
const path = require("path");
const build = require("./build-site-data.js");

const ROOT = path.resolve(__dirname, "..");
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

console.log("Running PDP bundle cards & custom-box unit tests...\n");

/* 1. Pure eligibility & rendering tests with synthetic fixture data */
const fixtureProducts = [
  {
    id: "test-salve",
    name: "Test Salve",
    category: "salves",
    price: 14,
    inStock: true,
    stock: 10,
    image: "assets/img/frankincense-salve.jpg",
    variants: {
      name: "Size",
      options: [
        { label: "2 oz tin", priceDelta: 0 },
        { label: "4 oz tin", priceDelta: 6 }
      ]
    }
  },
  {
    id: "test-scrub",
    name: "Test Scrub",
    category: "body",
    price: 12,
    inStock: true,
    stock: 8,
    image: "assets/img/hand-scrub.jpg"
  },
  {
    id: "test-soak",
    name: "Test Soak",
    category: "soaks",
    price: 10,
    inStock: true,
    stock: 5,
    image: "assets/img/lavender-soak.jpg"
  },
  {
    id: "test-tee",
    name: "Test Tee",
    category: "apparel",
    price: 25,
    inStock: true,
    stock: 4,
    image: "assets/img/unisex-tshirt.jpg"
  },
  {
    id: "test-soldout",
    name: "Sold Out Balm",
    category: "salves",
    price: 12,
    inStock: true,
    stock: 0,
    image: "assets/img/miracle-balm.jpg"
  },
  {
    id: "test-comingsoon",
    name: "Coming Soon Spray",
    category: "ritual",
    price: 15,
    comingSoon: true,
    image: "assets/img/cleansing-spray.jpg"
  },
  {
    id: "test-upgrade-only",
    name: "Upgrade Only Item",
    category: "body",
    price: 14,
    inStock: true,
    stock: 5,
    image: "assets/img/shea-butter.jpg",
    variants: {
      name: "Size",
      options: [
        { label: "Small", priceDelta: 0, soldOut: true },
        { label: "Large", priceDelta: 8 }
      ]
    }
  },
  {
    id: "yallternative-gift-card",
    name: "Gift Card",
    category: "gift-cards",
    price: 25,
    inStock: true,
    image: "assets/img/gift-card.png"
  }
];

const byId = Object.fromEntries(fixtureProducts.map((p) => [p.id, p]));
const fixtureShop = {
  customBox: {
    minItems: 3,
    maxItems: 5,
    discountPercent: 10,
    eligibleCategories: ["salves", "body", "soaks", "potions", "ritual"]
  }
};
const fixtureBundles = [
  {
    id: "duo-10",
    name: "Test Duo",
    productIds: ["test-salve", "test-scrub"],
    discountPercent: 10,
    price: 23,
    blurb: "Two favorites."
  },
  {
    id: "trio-15",
    name: "Test Trio",
    productIds: ["test-salve", "test-scrub", "test-soak"],
    discountPercent: 15,
    price: 30,
    blurb: "Three favorites."
  },
  {
    id: "blocked-soldout-bundle",
    name: "Blocked Set",
    productIds: ["test-salve", "test-soldout"],
    discountPercent: 10,
    price: 23,
    blurb: "Should be omitted because a member is sold out."
  },
  {
    id: "tee-bundle",
    name: "Tee Set",
    productIds: ["test-tee", "test-scrub"],
    discountPercent: 10,
    price: 33,
    blurb: "Apparel bundle."
  }
];

const salveSavings = build.getPdpBundleSavings(
  byId["test-salve"],
  fixtureBundles,
  byId,
  fixtureShop,
  fixtureProducts,
  {}
);
assert(
  salveSavings.bundles.length === 2,
  "Active product matches only active bundles (skips bundle with sold-out member)"
);
assert(salveSavings.customBox !== null, "Eligible apothecary product qualifies for customBox");
assert(salveSavings.maxDiscount === 15, "maxDiscount reflects highest matching bundle discount");

const jumpHtml = build.renderPdpBundleJumpHtml(byId["test-salve"], salveSavings);
assert(jumpHtml.includes('href="#pdpBundlesSection"'), "Jump link targets #pdpBundlesSection");
assert(jumpHtml.includes("Save up to 15%"), "Jump link summarizes highest bundle discount");
assert(jumpHtml.includes("custom box"), "Jump link mentions custom box eligibility");

const sectionHtml = build.renderPdpBundlesSectionHtml(byId["test-salve"], salveSavings, byId, {});
assert(sectionHtml.includes('id="pdpBundlesSection"'), "Section carries #pdpBundlesSection id");
assert(sectionHtml.includes('data-bundle-id="duo-10"'), "Section renders first matching bundle");
assert(sectionHtml.includes('data-bundle-id="trio-15"'), "Section renders second matching bundle");
assert(sectionHtml.includes("Save 15%"), "Bundle card displays savings percentage badge");
assert(
  sectionHtml.includes("bundle-variant-group") &&
    sectionHtml.includes('class="bundle-variant-radio"'),
  "Bundle card renders required radio-pill variant picker"
);
assert(
  sectionHtml.includes('href="../shop.html?box=test-salve#custom-box-section"'),
  "Custom-box card links to shop.html with ?box=<id>#custom-box-section"
);

const teeSavings = build.getPdpBundleSavings(
  byId["test-tee"],
  fixtureBundles,
  byId,
  fixtureShop,
  fixtureProducts,
  {}
);
assert(teeSavings.bundles.length === 1, "Apparel product in a bundle still gets bundle card");
assert(teeSavings.customBox === null, "Apparel product omits custom-box eligibility");

const upgradeOnlySavings = build.getPdpBundleSavings(
  byId["test-upgrade-only"],
  fixtureBundles,
  byId,
  fixtureShop,
  fixtureProducts,
  {}
);
assert(
  upgradeOnlySavings.customBox === null,
  "Product with only upgraded open variants is excluded from customBox"
);

const invertedBoxShop = {
  customBox: {
    minItems: 6,
    maxItems: 4,
    discountPercent: 10,
    eligibleCategories: ["salves", "body", "soaks"]
  }
};
const invertedBoxSavings = build.getPdpBundleSavings(
  byId["test-salve"],
  fixtureBundles,
  byId,
  invertedBoxShop,
  fixtureProducts,
  {}
);
assert(
  invertedBoxSavings.customBox === null,
  "Inverted customBox range (minItems > maxItems) returns customBox: null"
);

for (const omittedId of ["test-soldout", "test-comingsoon", "yallternative-gift-card"]) {
  const s = build.getPdpBundleSavings(
    byId[omittedId],
    fixtureBundles,
    byId,
    fixtureShop,
    fixtureProducts,
    {}
  );
  assert(
    s.bundles.length === 0 && s.customBox === null,
    `Ineligible product '${omittedId}' gets zero bundles and no customBox`
  );
  assert(
    build.renderPdpBundleJumpHtml(byId[omittedId], s) === "",
    `Ineligible product '${omittedId}' omits jump link`
  );
  assert(
    build.renderPdpBundlesSectionHtml(byId[omittedId], s, byId, {}) === "",
    `Ineligible product '${omittedId}' omits #pdpBundlesSection`
  );
}

/* 1b. Unit tests for renderRelatedProductsHtml exclusion & fallback logic */
{
  const synthProducts = [
    { id: "main-item", name: "Main Item", category: "salves", price: 15, image: "a.jpg" },
    {
      id: "ritual-a",
      name: "Ritual A",
      category: "salves",
      price: 12,
      image: "b.jpg",
      featured: true
    },
    {
      id: "bundle-b",
      name: "Bundle B",
      category: "salves",
      price: 14,
      image: "c.jpg",
      featured: true
    },
    { id: "fresh-1", name: "Fresh 1", category: "salves", price: 10, image: "d.jpg" },
    { id: "fresh-2", name: "Fresh 2", category: "body", price: 12, image: "e.jpg", featured: true },
    {
      id: "fresh-3",
      name: "Fresh 3",
      category: "soaks",
      price: 10,
      image: "f.jpg",
      featured: true
    },
    { id: "fresh-4", name: "Fresh 4", category: "potions", price: 18, image: "g.jpg" },
    {
      id: "yallternative-gift-card",
      name: "Gift Card",
      category: "gift-cards",
      price: 25,
      image: "h.jpg",
      featured: true
    }
  ];
  const extractIds = (html) =>
    Array.from(html.matchAll(/class="card related-card" data-id="([^"]+)"/g)).map((m) => m[1]);

  const dedupedBoth = extractIds(
    build.renderRelatedProductsHtml(
      synthProducts[0],
      synthProducts,
      {},
      {},
      {
        ritualIds: ["ritual-a"],
        bundleIds: ["bundle-b"]
      }
    )
  );
  assert(
    dedupedBoth.length === 4 &&
      !dedupedBoth.includes("ritual-a") &&
      !dedupedBoth.includes("bundle-b") &&
      !dedupedBoth.includes("yallternative-gift-card"),
    "renderRelatedProductsHtml excludes both ritualIds and bundleIds when >= 4 fresh candidates remain"
  );

  // When excluding bundleIds leaves fewer than 4 candidates, keep ritualIds excluded
  // and allow bundleIds back in to fill 4 cards.
  const tightPool = synthProducts.slice(0, 6); // main-item + ritual-a + bundle-b + fresh-1..3
  const fallbackIds = extractIds(
    build.renderRelatedProductsHtml(
      tightPool[0],
      tightPool,
      {},
      {},
      {
        ritualIds: ["ritual-a"],
        bundleIds: ["bundle-b"]
      }
    )
  );
  assert(
    fallbackIds.length === 4 &&
      !fallbackIds.includes("ritual-a") &&
      fallbackIds.includes("bundle-b"),
    "renderRelatedProductsHtml keeps 4 cards by relaxing bundleIds when < 4 candidates remain, while still excluding ritualIds"
  );
}

/* 2. Verify generated products/*.html against live catalog rules */
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
const liveById = Object.fromEntries(catalog.products.map((p) => [p.id, p]));
let eligibleChecked = 0;
let omittedChecked = 0;
let ritualOrderChecked = 0;

for (const p of catalog.products) {
  const htmlPath = path.join(ROOT, "products", p.id + ".html");
  assert(fs.existsSync(htmlPath), `Generated PDP exists for ${p.id}`);
  const html = fs.readFileSync(htmlPath, "utf8");
  const infoIdx = html.indexOf('class="pdp-info"');
  const reviewsIdx = html.indexOf('id="pdpReviews"');
  const bundlesIdx = html.indexOf('id="pdpBundlesSection"');
  const ritualIdx = html.indexOf('id="pdpRitualSection"');
  const relatedIdx = html.indexOf('class="pdp-related');

  assert(
    infoIdx !== -1 && reviewsIdx !== -1 && infoIdx < reviewsIdx,
    `${p.id}.html places #pdpReviews after .pdp-info`
  );

  const expected = build.getPdpBundleSavings(
    p,
    catalog.bundles,
    liveById,
    catalog.shop,
    catalog.products,
    {}
  );
  const shouldShow = expected.bundles.length > 0 || Boolean(expected.customBox);
  if (shouldShow) {
    eligibleChecked++;
    assert(html.includes('class="pdp-bundle-jump"'), `${p.id}.html renders .pdp-bundle-jump`);
    assert(html.includes('id="pdpBundlesSection"'), `${p.id}.html renders #pdpBundlesSection`);
    assert(
      html.indexOf('id="pdpDispatch"') < html.indexOf('class="pdp-bundle-jump"') &&
        html.indexOf('class="pdp-bundle-jump"') < html.indexOf('class="pdp-blurb"'),
      `${p.id}.html places jump link below buy box / dispatch and before blurb`
    );
    assert(infoIdx < bundlesIdx, `${p.id}.html places #pdpBundlesSection below .pdp-info`);
    assert(reviewsIdx < bundlesIdx, `${p.id}.html places #pdpReviews before #pdpBundlesSection`);
  } else {
    omittedChecked++;
    assert(!html.includes('class="pdp-bundle-jump"'), `${p.id}.html omits .pdp-bundle-jump`);
    assert(!html.includes('id="pdpBundlesSection"'), `${p.id}.html omits #pdpBundlesSection`);
  }

  if (ritualIdx !== -1) {
    ritualOrderChecked++;
    assert(reviewsIdx < ritualIdx, `${p.id}.html places #pdpReviews before #pdpRitualSection`);
    if (bundlesIdx !== -1) {
      assert(
        bundlesIdx < ritualIdx,
        `${p.id}.html places #pdpBundlesSection before #pdpRitualSection`
      );
    }
    if (relatedIdx !== -1) {
      const ritualSlice = html.slice(ritualIdx, html.indexOf("</section>", ritualIdx));
      const relatedSlice = html.slice(relatedIdx, html.indexOf("</section>", relatedIdx));
      const ritualIds = Array.from(
        ritualSlice.matchAll(/class="pdp-ritual-item[^"]*"\s+data-product-id="([^"]+)"/g)
      )
        .map((m) => m[1])
        .filter((id) => id !== p.id);
      const relatedIds = Array.from(
        relatedSlice.matchAll(/class="card related-card"\s+data-id="([^"]+)"/g)
      ).map((m) => m[1]);
      const overlap = relatedIds.filter((id) => ritualIds.includes(id));
      assert(
        ritualIds.length > 0 && relatedIds.length === 4 && overlap.length === 0,
        `${p.id}.html .pdp-related (4 cards) does not duplicate #pdpRitualSection items (${overlap.join(", ")})`
      );
    }
  }
}

assert(
  catalog.products.length > 0 && eligibleChecked + omittedChecked === catalog.products.length,
  `Checked all ${catalog.products.length} live generated PDPs (${eligibleChecked} eligible, ${omittedChecked} omitted, ${ritualOrderChecked} with ritual sections)`
);

/* 2b. Verify subject floors against frozen fixture catalog */
{
  const fixtureCatalog = JSON.parse(
    fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/products.json"), "utf8")
  );
  const fixtureById = Object.fromEntries(fixtureCatalog.products.map((p) => [p.id, p]));
  let fixtureEligible = 0;
  let fixtureOmitted = 0;
  let fixtureRitual = 0;
  for (const p of fixtureCatalog.products) {
    const expected = build.getPdpBundleSavings(
      p,
      fixtureCatalog.bundles,
      fixtureById,
      fixtureCatalog.shop,
      fixtureCatalog.products,
      {}
    );
    if (expected.bundles.length > 0 || Boolean(expected.customBox)) {
      fixtureEligible++;
    } else {
      fixtureOmitted++;
    }
    if (Array.isArray(p.pairsWith) && p.pairsWith.some((id) => Boolean(fixtureById[id]))) {
      fixtureRitual++;
    }
  }
  assert(fixtureEligible >= 10, `Fixture catalog has ${fixtureEligible} eligible PDPs`);
  assert(fixtureOmitted >= 5, `Fixture catalog has ${fixtureOmitted} omitted PDPs`);
  assert(fixtureRitual >= 8, `Fixture catalog has ${fixtureRitual} PDPs with ritual pairings`);
}

/* 3. Verify shop-filters.js hash regex and pdp.css rules */
const shopFiltersSrc = fs.readFileSync(path.join(ROOT, "assets/js/shop-filters.js"), "utf8");
assert(
  shopFiltersSrc.includes("/^#(?:set|bundle)-([a-z0-9-]+)$/"),
  "shop-filters.js showSetFromHash resolves both #set-<id> and #bundle-<id>"
);

const pdpBundlesCss = fs.readFileSync(path.join(ROOT, "assets/css/pdp-bundles.css"), "utf8");
for (const sel of [
  ".pdp-bundle-jump",
  ".pdp-bundles-section",
  ".bundle-savings-badge",
  ".pdp-custom-box-card",
  ':root[data-theme="light"] .pdp-bundle-jump'
]) {
  assert(pdpBundlesCss.includes(sel), `pdp-bundles.css contains ${sel}`);
}

console.log(`\nPDP bundle unit tests: ${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
